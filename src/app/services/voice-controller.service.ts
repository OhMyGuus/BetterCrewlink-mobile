import { Injectable } from '@angular/core';
import { AmongUsState, GameState, numberStringMap, Player } from '../common/AmongUsState';
import { ILobbySettings } from '../common/ISettings';
import { PlayerConnectionState, PlayerSetting } from './smallInterfaces';
import { ConnectingStage, ConnectionController, ConnectionState } from './ConnectionController.service';
import { MobileHostService } from './mobile-host.service';
import { readLobbySettings } from '../common/readLobbySettings';
import { SettingsService } from './settings.service';
import { defaultLobbySettings } from '../voice/types';
import { voiceRange } from '../voice/voiceRange';
import { initialPhase, nextPhase } from '../voice/voicePhase';
import { disguiseStrength } from '../voice/voiceEffects';
import { canFilterVoices, filteredOut, nextListeningMode, type ListeningMode } from '../voice/listening';

const lobbyFields = Object.keys(defaultLobbySettings) as (keyof ILobbySettings)[];
const maxGraceSeconds = 10;

const radioOnAudio = new Audio('assets/sounds/radio_on.wav');
radioOnAudio.volume = 0.02;
const radioOffAudio = new Audio('assets/sounds/radio_beep2.wav');
radioOffAudio.volume = 0.09;

interface VoicePlayerState {
	talking: boolean;
	visibleColor?: number;
	audible: boolean;
	/** Latched: once true during TASKS it stays true until the round returns to LOBBY/DISCUSSION. */
	isDead: boolean;
	settings: PlayerSetting | undefined;
}

export interface RenderablePlayer {
	player: Player;
	settings: PlayerSetting | undefined;
	isDead: boolean;
	talking: boolean;
	audible: boolean;
	/** Desktop-parity presence indicator shown as a badge on the avatar. */
	connectionState: PlayerConnectionState;
}

/** Strips rich-text tags (desktop's `name.split(/<.*?>/).join('')`) and normalizes whitespace/case. */
export function normalizeUsername(name: string): string {
	return name
		.replace(/<[^>]*>/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

export function matchLocalPlayer(
	players: Player[],
	username: string
): { player: Player | undefined; ambiguous: boolean } {
	const target = normalizeUsername(username);
	const matches = players.filter((candidate) => normalizeUsername(candidate.name) === target);
	return { player: matches[0], ambiguous: matches.length > 1 };
}

/**
 * Stable per-player settings key: desktop's `playerConfigId` (a PUID hash) when the host sent
 * one, else the name hash older hosts computed. Volume/mute persisted under this key follows
 * the person, not their current display name.
 */
export function playerSettingsKey(player: Player): number {
	return player.playerConfigId ?? player.nameHash;
}

/**
 * Orchestrates game-state processing, per-player audio and impostor radio - mirroring desktop's
 * VoiceController, which sits on top of ConnectionController the same way. ConnectionController
 * owns the transport and a few shared state fields (currentGameState, localPLayer, lobbySettings);
 * this class is the logic that reads and updates them, plus the per-player render/audio state
 * (talking, audible, latched-dead, cached per-player volume) that used to live on the deleted
 * SocketElement.
 */
@Injectable({
	providedIn: 'root',
})
export class VoiceController {
	private playerStates = new Map<number, VoicePlayerState>();
	private impostorRadioClientId = -1;
	private impostorRadioPressed = false;
	private radioTransmitting = false;
	private phase = initialPhase();
	private mode: ListeningMode = 'all';

	get listeningMode(): ListeningMode {
		return this.mode;
	}

	get canFilter(): boolean {
		const { currentGameState, localPLayer } = this.connectionController;
		return !!currentGameState && canFilterVoices(currentGameState.gameState, localPLayer);
	}

	cycleListeningMode(): void {
		const { currentGameState, localPLayer } = this.connectionController;
		if (!this.canFilter || !currentGameState || !localPLayer) return;
		this.mode = nextListeningMode(this.mode);
		this.updatePeerAudio(currentGameState, localPLayer);
		this.connectionController.events.emit('onChange');
	}

	constructor(
		private connectionController: ConnectionController,
		private mobileHostService: MobileHostService,
		private settingsService: SettingsService
	) {
		this.connectionController.events.on(
			'hostUpdate',
			(state: AmongUsState, lobbySettings: ILobbySettings | undefined) => {
				try {
					this.onLobbySettingsChange(lobbySettings);
					this.onGameState(state);
				} catch (e) {
					this.suspendVoice();
					console.error('ERROR:', e);
					this.connectionController.error = e.message;
					this.connectionController.connectionState = ConnectionState.error;
				}
			}
		);
		this.connectionController.events.on('hostStale', () => this.suspendVoice());
		this.connectionController.events.on('peerData', (socketId: string, data: Record<string, unknown>) => {
			this.onPeerData(socketId, data);
		});
		this.connectionController.events.on('player_talk', (clientId: number, talking: boolean) => {
			const player = this.connectionController.getPlayer(clientId);
			if (!player) return;
			const state = this.getOrCreatePlayerState(clientId);
			state.talking = talking;
			this.updateIndicator(state, player);
		});
	}

	private getOrCreatePlayerState(clientId: number): VoicePlayerState {
		let state = this.playerStates.get(clientId);
		if (!state) {
			state = { talking: false, audible: false, isDead: false, settings: undefined };
			this.playerStates.set(clientId, state);
		}
		return state;
	}

	private updateIndicator(state: VoicePlayerState, player?: Player): void {
		const { currentGameState, lobbySettings } = this.connectionController;
		const show =
			state.talking &&
			state.audible &&
			player &&
			!player.disconnected &&
			currentGameState &&
			!disguiseStrength(currentGameState.gameState, player, lobbySettings.voiceDisguise);
		const color = show ? player.colorId : undefined;
		if (color === state.visibleColor) return;
		if (state.visibleColor !== undefined)
			this.connectionController.events.emit('visible_talk', state.visibleColor, false);
		state.visibleColor = color;
		if (color !== undefined) this.connectionController.events.emit('visible_talk', color, true);
	}

	/** Resets impostor-radio state; call on disconnect. */
	public reset(): void {
		this.mode = 'all';
		this.phase = initialPhase();
		for (const state of this.playerStates.values()) this.updateIndicator(state);
		this.playerStates.clear();
		this.impostorRadioClientId = -1;
		this.impostorRadioPressed = false;
		this.radioTransmitting = false;
		this.connectionController.audioController.setRadioTransmitting(false);
	}

	private onLobbySettingsChange(settings: ILobbySettings | undefined): void {
		if (!settings) return;
		const current = this.connectionController.lobbySettings;
		// A complete frame from another host may omit optional rules.
		if (!lobbyFields.some((key) => current[key] !== (settings[key] ?? defaultLobbySettings[key]))) return;
		const next = { ...defaultLobbySettings, ...settings };
		next.gracePeriod = Number.isFinite(next.gracePeriod) ? Math.min(maxGraceSeconds, Math.max(0, next.gracePeriod)) : 0;
		if (!Number.isFinite(next.maxDistance) || next.maxDistance <= 0)
			next.maxDistance = defaultLobbySettings.maxDistance;
		this.connectionController.lobbySettings = next;
	}

	private suspendVoice(): void {
		const controller = this.connectionController;
		controller.audioController.setAwaitingGameState(true);
		controller.audioController.silenceAllPeers();
		this.applyImpostorRadio(false);
		this.reset();
		controller.currentGameState = undefined;
		controller.oldGameState = undefined;
		controller.events.emit('onChange');
	}

	private onGameState(state: AmongUsState): void {
		const connectionController = this.connectionController;
		connectionController.oldGameState = connectionController.currentGameState;
		connectionController.currentGameState = state;
		this.phase = nextPhase(this.phase, state.gameState, connectionController.lobbySettings, Date.now());

		const { player: newLocalPlayer, ambiguous } = matchLocalPlayer(state.players, connectionController.amongusUsername);
		if (ambiguous) {
			console.warn(
				`Multiple players in the lobby match the configured name "${connectionController.amongusUsername}"; using the first match.`
			);
		}

		connectionController.updateConnectingStage(ConnectingStage.WaitingForGameData);
		if (!newLocalPlayer || newLocalPlayer.disconnected) {
			this.suspendVoice();
			return;
		}
		connectionController.audioController.setVoiceDisguised(
			disguiseStrength(state.gameState, newLocalPlayer, connectionController.lobbySettings.voiceDisguise) > 0
		);
		connectionController.audioController.setAwaitingGameState(false);
		connectionController.updateConnectingStage(ConnectingStage.waitingForYouToJoin);

		if (
			connectionController.connectionState === ConnectionState.conencted &&
			connectionController.localPLayer &&
			(connectionController.localPLayer.id !== newLocalPlayer.id ||
				connectionController.localPLayer.clientId !== newLocalPlayer.clientId)
		) {
			// Re-claim our account identity too, not just the ids: the server keys bans/spoof
			// detection off friendCode/playerUid/playerIdentifier (desktop's emitId).
			connectionController.emitId(
				newLocalPlayer.id,
				newLocalPlayer.clientId,
				newLocalPlayer.friendCode,
				newLocalPlayer.playerUid,
				newLocalPlayer.playerIdentifier
			);
		}

		if (
			!canFilterVoices(state.gameState, newLocalPlayer) ||
			connectionController.oldGameState?.lobbyCode !== state.lobbyCode ||
			connectionController.localPLayer?.clientId !== newLocalPlayer.clientId
		)
			this.mode = 'all';
		connectionController.localPLayer = newLocalPlayer;

		if (
			!connectionController.joinPending &&
			(connectionController.connectionState === ConnectionState.connecting ||
				connectionController.currentGameCode !== connectionController.gamecode)
		) {
			connectionController.currentGameCode = connectionController.gamecode;
			connectionController.joinGameRoom(
				newLocalPlayer.id,
				newLocalPlayer.clientId,
				newLocalPlayer.friendCode,
				newLocalPlayer.playerUid,
				newLocalPlayer.playerIdentifier
			);
			// The game screen only loads once the server accepts the join (ConnectionController's
			// setClients handler flips us to connected); a rejected join is kicked instead.
			connectionController.updateConnectingStage(ConnectingStage.parsingGameData);
		}

		this.updateMaxDistance(state, newLocalPlayer);
		this.updatePlayerDeadStates(state, newLocalPlayer);
		this.updatePeerAudio(state, newLocalPlayer);
		this.updateImpostorRadioTransmission();
		this.cleanupImpostorRadio(state, newLocalPlayer);
	}

	/**
	 * Latches the dead flag for every other player, including ones with no voice peer, so the
	 * player grid can render disconnected players with the correct alive/dead sprite. This used
	 * to live in `updatePeerAudio`, which only visits players that have a peer.
	 */
	private updatePlayerDeadStates(state: AmongUsState, myPlayer: Player): void {
		for (const player of state.players) {
			if (player.clientId === myPlayer.clientId) continue;
			const playerState = this.getOrCreatePlayerState(player.clientId);
			playerState.isDead = this.computeLatchedDead(playerState.isDead, player.isDead, myPlayer);
		}
	}

	private updateMaxDistance(state: AmongUsState, myPlayer: Player): void {
		const lobbySettings = this.connectionController.lobbySettings;
		// Only the desktop host's own view has a measured radius.
		const radius = !myPlayer.isLocal && lobbySettings.visionMultiplier > 0 ? -1 : state.lightRadius;
		const range = voiceRange(lobbySettings, state.gameState, radius, myPlayer.isImpostor);
		this.connectionController.audioController.setMaxDistance(range.distance, range.exact);
	}

	private computeLatchedDead(current: boolean, isNowDead: boolean, myPlayer: Player): boolean {
		const connectionController = this.connectionController;
		if (current && !isNowDead) {
			return false;
		}
		if (
			isNowDead &&
			(myPlayer.isDead ||
				connectionController.oldGameState?.gameState === GameState.DISCUSSION ||
				connectionController.oldGameState?.gameState === GameState.LOBBY)
		) {
			return true;
		}
		return current;
	}

	private updatePeerAudio(state: AmongUsState, myPlayer: Player): void {
		const settings = this.settingsService.get();
		const lobbySettings = this.connectionController.lobbySettings;
		const playerSocketIds = this.connectionController.playerSocketIds;
		const audioController = this.connectionController.audioController;
		const handledPeerIds: string[] = [];
		const inGracePeriod = this.phase.gracePeriodEndsAt > Date.now();
		for (const state of this.playerStates.values()) state.audible = false;

		for (const player of state.players) {
			if (player.clientId === myPlayer.clientId) continue;
			const peerId = playerSocketIds[player.clientId];
			if (!peerId || !audioController.hasPeer(peerId)) continue;

			handledPeerIds.push(peerId);
			const playerState = this.getOrCreatePlayerState(player.clientId);
			if (!playerState.settings) {
				playerState.settings = this.settingsService.getPlayerSettings(playerSettingsKey(player));
			}
			player.isbetter = this.mobileHostService.isKnownDesktopHost(peerId);

			let endGain = audioController.applyVoiceAudio(
				peerId,
				state,
				settings,
				lobbySettings,
				myPlayer,
				player,
				this.impostorRadioClientId,
				inGracePeriod
			);
			if (endGain === null) {
				endGain = 0;
			}
			if (playerState.settings?.isMuted || filteredOut(this.mode, player)) {
				endGain = 0;
			}
			if (endGain > 0) {
				if (playerState.settings) {
					endGain *= playerState.settings.volume / 100;
				}
				if (myPlayer.isDead && !player.isDead) {
					endGain *= settings.crewVolumeAsGhost / 100;
				}
				endGain *= settings.masterVolume / 100;
			}
			audioController.setPeerGain(peerId, endGain);
			playerState.audible = endGain > 0;
			this.updateIndicator(playerState, player);
		}
		for (const state of this.playerStates.values()) if (!state.audible) this.updateIndicator(state);
		audioController.silencePeersExcept(handledPeerIds);
	}

	/**
	 * Renders the player grid from `state.players`, cross-referenced with this controller's
	 * audio/talking state. Every other player is returned - including ones with no voice
	 * connection - so the grid matches desktop (which renders the full lobby and flags each
	 * player with a Wi-Fi/link badge). Only the *badge* depends on the peer: disconnected
	 * players still render, they just aren't audible and never reach the native overlay
	 * (which is driven solely by talking events from connected peers).
	 */
	public getRenderablePlayers(): RenderablePlayer[] {
		const state = this.connectionController.currentGameState;
		const myPlayer = this.connectionController.localPLayer;
		if (!state?.players || !myPlayer) return [];

		const playerSocketIds = this.connectionController.playerSocketIds;

		return state.players
			.filter((player) => player.clientId !== myPlayer.clientId)
			.map((player) => {
				const playerState = this.getOrCreatePlayerState(player.clientId);
				return {
					player,
					settings: playerState.settings,
					isDead: playerState.isDead,
					talking: playerState.visibleColor !== undefined,
					audible: playerState.audible,
					connectionState: this.getPlayerConnectionState(player.clientId, playerSocketIds),
				};
			})
			.sort((a, b) => a.player.colorId - b.player.colorId);
	}

	/**
	 * Mirrors desktop VoiceView's per-player check:
	 * `!connected ? 'disconnected' : audioConnected[peer] ? 'connected' : 'novoice'`.
	 * "Connected" means the voice server still lists a client whose `clientId` matches the
	 * player; "novoice" means that client exists but no audio stream/peer is established.
	 */
	private getPlayerConnectionState(clientId: number, playerSocketIds: numberStringMap): PlayerConnectionState {
		const peerId = playerSocketIds[clientId];
		const connected = peerId !== undefined && this.connectionController.getClient(peerId)?.clientId === clientId;
		if (!connected) return 'disconnected';
		return this.connectionController.audioController.hasPeer(peerId) ? 'connected' : 'novoice';
	}

	// --- Impostor radio, ported from desktop v3.2.1 VoiceController.applyImpostorRadio/cleanupImpostorRadio. ---
	// Desktop binds this to a held hotkey; mobile has no keyboard, so `applyImpostorRadio` is
	// driven by a hold-to-transmit button instead (see game.component.ts). `!player.isLocal` in
	// desktop's version means "not the desktop host's own character" - meaningless on mobile,
	// where `isLocal` reflects the *host's* perspective, not the phone's. Replaced throughout with
	// `player.clientId !== myPlayer.clientId`, mobile's actual "not me" check.

	/** Call with `true` on press, `false` on release (including forced release on blur/disconnect). */
	public applyImpostorRadio(pressing: boolean): void {
		this.impostorRadioPressed = pressing;
		this.updateImpostorRadioTransmission();
	}

	private updateImpostorRadioTransmission(): void {
		const connectionController = this.connectionController;
		const state = connectionController.currentGameState;
		const myPlayer = connectionController.localPLayer;
		const granted =
			this.impostorRadioPressed &&
			state?.gameState === GameState.TASKS &&
			myPlayer !== undefined &&
			myPlayer.isImpostor &&
			!myPlayer.isDead &&
			(this.impostorRadioClientId === -1 || this.impostorRadioClientId === myPlayer.clientId) &&
			connectionController.lobbySettings.impostorRadioEnabled;

		if (granted === this.radioTransmitting) return;
		this.radioTransmitting = granted;
		connectionController.audioController.setRadioTransmitting(granted);
		this.impostorRadioClientId = granted && myPlayer ? myPlayer.clientId : -1;

		void (granted ? radioOnAudio : radioOffAudio).play().catch(() => {
			/* autoplay blocked */
		});

		const playerSocketIds = connectionController.playerSocketIds;
		const targets = (state?.players ?? [])
			.filter((player) => player.clientId !== myPlayer?.clientId && !player.bugged)
			.map((player) => playerSocketIds[player.clientId])
			.filter((peerId): peerId is string => Boolean(peerId));
		connectionController.sendToPeers(targets, JSON.stringify({ impostorRadio: granted }));
	}

	private cleanupImpostorRadio(state: AmongUsState, myPlayer: Player | undefined): void {
		if (this.impostorRadioClientId === -1) return;

		if (!state.players || !myPlayer || state.gameState !== GameState.TASKS) {
			this.impostorRadioClientId = -1;
			return;
		}
		if (this.impostorRadioClientId === myPlayer.clientId) return;

		const peerId = this.connectionController.playerSocketIds[this.impostorRadioClientId];
		const stillActive =
			Boolean(peerId) &&
			this.connectionController.audioController.hasPeer(peerId) &&
			state.players.some(
				(player) =>
					player.clientId !== myPlayer.clientId &&
					player.clientId === this.impostorRadioClientId &&
					player.isImpostor &&
					!player.isDead &&
					!player.disconnected &&
					!player.bugged
			);

		if (!stillActive) {
			this.impostorRadioClientId = -1;
		}
	}

	private onPeerData(socketId: string, data: Record<string, unknown>): void {
		if (Object.prototype.hasOwnProperty.call(data, 'impostorRadio')) {
			const clientId = this.connectionController.getClient(socketId)?.clientId;
			if (clientId === undefined) return;
			if (this.impostorRadioClientId === -1 && data.impostorRadio) {
				this.impostorRadioClientId = clientId;
			} else if (this.impostorRadioClientId === clientId && !data.impostorRadio) {
				this.impostorRadioClientId = -1;
			}
			return;
		}

		if (Object.prototype.hasOwnProperty.call(data, 'maxDistance')) {
			// A defensive/parity path: mobile's primary lobby-settings source is the selected
			// Mobile Host's gameState broadcast, but any connected desktop peer that's the actual
			// Among Us game host also pushes its lobby settings over the data channel 1s after
			// connecting (desktop-to-desktop parity behavior) - only trust it from that host.
			const state = this.connectionController.currentGameState;
			const senderClientId = this.connectionController.getClient(socketId)?.clientId;
			if (!state || senderClientId === undefined || senderClientId !== state.hostId) return;
			this.onLobbySettingsChange(readLobbySettings(data, defaultLobbySettings));
		}
	}
}
