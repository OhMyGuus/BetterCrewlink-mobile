import { EventEmitter as EventEmitterO } from 'events';
import { io, Socket } from 'socket.io-client';
import { AmongUsState, numberStringMap, Player } from '../common/AmongUsState';
import type { ClientEvents, ServerEvents, IncomingSignal } from '../common/protocol/events';
import { record, acceptsSignal, isPeerSignal } from '../common/protocol/peerSignal';
import { readHostFrame } from '../voice/readHostFrame';
import { ILobbySettings } from '../common/ISettings';
import { Client, SocketClientMap } from './smallInterfaces';
import { DEFAULT_ICE_CONFIG, DEFAULT_ICE_CONFIG_TURN, ClientPeerConfig, defaultLobbySettings } from '../voice/types';
import PeerConnection from '../lib/PeerConnection';
import { validateClientPeerConfig } from '../lib/validateClientPeerConfig';
import { Injectable } from '@angular/core';
import AudioController from './AudioController.service';
import { SettingsService } from './settings.service';
import { GameInfo } from '../common/GameInfo';
import { environment } from '../../environments/environment';

type VoiceSocket = Socket<ServerEvents, ClientEvents>;
const ICE_DISCONNECT_TIMEOUT_MS = 12000;
const PEER_CONNECT_TIMEOUT_MS = 30000;
const PEER_RETRY_DELAY_MS = 1000;
const MAX_PEER_RETRY_DELAY_MS = 15000;

function isRelay(server: RTCIceServer): boolean {
	const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
	return urls.some((url) => /^turns?:/i.test(url));
}

export enum ConnectionState {
	disconnected = 0,
	connecting = 1,
	conencted = 2,
	error = 3,
}

export enum ConnectingStage {
	connectingToVoiceServer = 0,
	startingMicrophone = 1,
	searchingForHost = 2,
	waitingForHostToEnable = 3,
	WaitingForGameData = 4,
	waitingForYouToJoin = 5,
	parsingGameData = 6,
	FullyConnected = 7,
}

export declare interface IConnectionController {
	currentGameState: AmongUsState;
	connectionState: ConnectionState;
	connectingStage: ConnectingStage;
	connect(voiceserver: string, gamecode: string, username: string, deviceID: string, natFix: boolean);
}

/**
 * Transport layer only: the socket connection, the peer-connection lifecycle (Phase 3's
 * timers/retry/glare machinery), and the small set of state fields (`currentGameState`,
 * `localPLayer`, `lobbySettings`, ...) other services read and write. Game-state processing,
 * per-player audio, and impostor radio live in VoiceController, which subscribes to the
 * `hostUpdate`/`peerData`/`player_talk` events this class emits - mirroring desktop's
 * ConnectionController/VoiceController split.
 */
@Injectable({
	providedIn: 'root',
})
export class ConnectionController implements IConnectionController {
	socketIOClient: VoiceSocket;
	public currentGameState: AmongUsState;
	public oldGameState: AmongUsState;

	private clients: SocketClientMap = {};
	private peers = new Map<string, PeerConnection>();
	private peerConnectionIds = new Map<string, string>();
	private peerOffers = new Map<string, string>();
	private iceDisconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peerConnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peerRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peerRetryAttempts = new Map<string, number>();
	private iceConfig: RTCConfiguration = DEFAULT_ICE_CONFIG;

	amongusUsername: string;
	currentGameCode: string;
	connectingStage = 0;
	connectionState = ConnectionState.disconnected;
	gamecode: string;
	lastPing = -1;
	localPLayer: Player;
	deviceID: string;
	public lobbySettings: ILobbySettings = { ...defaultLobbySettings };
	natFix = false;
	/** True between sending the lobby `join` and the server accepting it (its `setClients` reply). */
	joinPending = false;
	public audioController: AudioController;
	/** Written by MobileHostService; read here to filter game-state frames to the selected host. */
	public currentHost: string | undefined;
	public error: string | undefined;
	public events = new EventEmitterO();
	constructor(private settingsService: SettingsService) {
		this.audioController = new AudioController(this, settingsService);
	}

	/**
	 * Mobile's gameinfo payload. Mirrors desktop's sendGameInfo, but the game-side fields are
	 * unknowable without Among Us process access, so they stay at defaults; appVersion is our
	 * own version and platform is 'mobile' inside an APK or 'web' in a browser build.
	 */
	private buildGameInfo(): GameInfo {
		return {
			appVersion: environment.appVersion,
			broadcastVersion: -1,
			offsetsVersion: -1,
			is64bit: false,
			platform: this.settingsService.IsMobile ? 'mobile' : 'web',
			mod: 'NONE',
			mods: [],
		};
	}

	public sendGameInfo(gameInfo: GameInfo): void {
		this.socketIOClient?.emit('gameinfo', gameInfo);
	}

	updateConnectingStage(state: ConnectingStage) {
		if (this.connectingStage === state) {
			this.connectingStage += 1;
		}
		this.updateViews();
	}

	public getClient(socketId: string): Client | undefined {
		return this.clients[socketId];
	}

	get playerSocketIds(): numberStringMap {
		const map: numberStringMap = {};
		for (const socketId of Object.keys(this.clients)) {
			map[this.clients[socketId].clientId] = socketId;
		}
		return map;
	}

	getPlayer(clientId: number): Player | undefined {
		return this.currentGameState?.players.find((o) => o.clientId === clientId);
	}

	connect(voiceserver: string, gamecode: string, username: string, deviceID: string, natFix: boolean) {
		console.log('Connect called??');
		this.destroyAllPeers();
		this.clients = {};
		this.lobbySettings = { ...defaultLobbySettings };
		this.connectingStage = 0;
		this.lastPing = Date.now();
		this.connectionState = ConnectionState.connecting;
		this.gamecode = gamecode;
		this.amongusUsername = username;
		this.deviceID = deviceID;
		this.currentHost = undefined;
		this.natFix = natFix;
		this.currentGameState = undefined;
		this.oldGameState = undefined;
		this.error = undefined;
		this.joinPending = false;
		this.events.emit('connecting');
		this.initialize(voiceserver);
	}

	disconnect(disconnectAudio: boolean) {
		if (disconnectAudio) this.audioController.disconnect();
		if (this.connectionState === ConnectionState.disconnected) {
			return;
		}
		this.connectionState = ConnectionState.disconnected;
		this.gamecode = '';
		this.amongusUsername = '';
		this.socketIOClient?.emit('leave');
		this.socketIOClient?.disconnect();
		this.destroyAllPeers();
		this.clients = {};
	}

	private clearPeerTimer(timers: Map<string, ReturnType<typeof setTimeout>>, socketId: string): void {
		const timer = timers.get(socketId);
		if (timer !== undefined) clearTimeout(timer);
		timers.delete(socketId);
	}

	private destroyPeer(socketId: string): void {
		this.clearPeerTimer(this.iceDisconnectTimers, socketId);
		this.clearPeerTimer(this.peerConnectTimers, socketId);
		this.clearPeerTimer(this.peerRetryTimers, socketId);
		this.peerConnectionIds.delete(socketId);
		this.peerOffers.delete(socketId);

		const connection = this.peers.get(socketId);
		if (!connection) return;

		// Remove ownership before close callbacks can run.
		this.peers.delete(socketId);
		connection.destroy();
		this.audioController.removePeer(socketId);
	}

	private disconnectPeer(socketId: string): void {
		this.destroyPeer(socketId);
		this.peerRetryAttempts.delete(socketId);
	}

	private destroyAllPeers(): void {
		for (const socketId of new Set([...this.peers.keys(), ...this.peerRetryTimers.keys()])) {
			this.disconnectPeer(socketId);
		}
	}

	private canReconnectPeer(socketId: string): boolean {
		return Boolean(
			this.connectionState !== ConnectionState.disconnected &&
			this.audioController.stream &&
			this.socketIOClient?.connected &&
			this.socketIOClient.id !== socketId &&
			this.gamecode &&
			this.clients[socketId]
		);
	}

	private retryPeer(socketId: string, connection: PeerConnection, reason: string): void {
		if (this.peers.get(socketId) !== connection) return;
		this.destroyPeer(socketId);
		if (!this.canReconnectPeer(socketId)) {
			this.peerRetryAttempts.delete(socketId);
			return;
		}

		const attempt = this.peerRetryAttempts.get(socketId) ?? 0;
		const delay = Math.min(PEER_RETRY_DELAY_MS * 2 ** Math.min(attempt, 4), MAX_PEER_RETRY_DELAY_MS);
		this.peerRetryAttempts.set(socketId, attempt + 1);
		console.warn('Reconnecting peer', socketId, 'in', delay, 'ms:', reason);
		this.peerRetryTimers.set(
			socketId,
			setTimeout(() => {
				this.peerRetryTimers.delete(socketId);
				if (!this.canReconnectPeer(socketId) || this.peers.has(socketId)) return;
				this.createPeerConnection(socketId, true, this.clients[socketId]);
			}, delay)
		);
	}

	/** Replaces the incoming client list, disconnecting any peer/timer no longer present in it. */
	private setClients(clients: SocketClientMap): void {
		this.clients = clients;
		for (const socketId of new Set([...this.peers.keys(), ...this.peerRetryTimers.keys()])) {
			if (!clients[socketId]) {
				this.disconnectPeer(socketId);
			}
		}
		this.updateViews();
	}

	private updateViews() {
		this.events.emit('onChange');
	}

	/** Sends a JSON payload to specific connected peers (used for impostor radio messages). */
	public sendToPeers(peerIds: string[], payload: string): void {
		for (const peerId of peerIds) {
			const peer = this.peers.get(peerId);
			if (peer?.writable) peer.send(payload);
		}
	}

	/** Joins the voice room once the local player is known. */
	public joinGameRoom(
		playerId: number,
		clientId: number,
		friendCode = '',
		playerUid = '',
		playerIdentifier = ''
	): void {
		this.joinPending = true;
		this.socketIOClient.emit('join', this.gamecode, playerId, clientId, this.amongusUsername);
		this.emitId(playerId, clientId, friendCode, playerUid, playerIdentifier);
	}

	/**
	 * (Re-)claims our Among Us account identity with the voice server - desktop's `emitId`.
	 * 3.2.0+ servers read friendCode/playerUid/playerIdentifier off `id` for account bans and
	 * spoof detection, and other clients use them to key per-player settings by account rather
	 * than by display name. Omitting them makes the server treat us as a pre-3.2.0 client.
	 */
	public emitId(playerId: number, clientId: number, friendCode = '', playerUid = '', playerIdentifier = ''): void {
		this.socketIOClient?.emit('id', playerId, clientId, friendCode, playerUid, playerIdentifier);
	}

	private applyPeerConfig(config: ClientPeerConfig): void {
		const valid = validateClientPeerConfig(config);
		const relays = valid ? config.iceServers.filter(isRelay) : [];
		const missingCredentials = relays.some((server) => !server.username?.trim() || !server.credential);
		if (config?.forceRelayOnly && (!relays.length || missingCredentials)) {
			this.disconnect(true);
			this.error = 'The voice server supplied no usable TURN configuration.';
			this.connectionState = ConnectionState.error;
			this.updateViews();
			return;
		}
		if (!valid || missingCredentials) {
			console.warn('Ignoring malformed peer configuration.', validateClientPeerConfig.errors);
			return;
		}
		this.iceConfig = {
			iceTransportPolicy: config.forceRelayOnly ? 'relay' : 'all',
			iceServers: config.iceServers,
		};
	}

	private peerConfig(): RTCConfiguration {
		if (!this.natFix || this.iceConfig.iceTransportPolicy === 'relay') return this.iceConfig;
		if (!this.iceConfig.iceServers?.some(isRelay)) return DEFAULT_ICE_CONFIG_TURN;
		return { ...this.iceConfig, iceTransportPolicy: 'relay' };
	}

	private createPeerConnection(
		socketId: string,
		initiator: boolean,
		client: Client,
		connectionId: string | undefined = initiator ? crypto.randomUUID() : undefined
	): PeerConnection {
		this.destroyPeer(socketId);
		// A player refreshing gets a new socket ID. Retire the old socket's retries too.
		const clients = { ...this.clients };
		for (const [otherSocketId, otherClient] of Object.entries(this.clients)) {
			if (otherSocketId !== socketId && otherClient.clientId === client.clientId) {
				delete clients[otherSocketId];
			}
		}
		this.setClients({ ...clients, [socketId]: client });

		const connection = new PeerConnection({
			stream: this.audioController.stream,
			initiator,
			config: this.peerConfig(),
		});
		this.peers.set(socketId, connection);
		if (connectionId !== undefined) this.peerConnectionIds.set(socketId, connectionId);
		this.peerConnectTimers.set(
			socketId,
			setTimeout(() => this.retryPeer(socketId, connection, 'connection timed out'), PEER_CONNECT_TIMEOUT_MS)
		);

		connection.on('connect', () => {
			if (this.peers.get(socketId) !== connection) return;
			this.clearPeerTimer(this.peerConnectTimers, socketId);
			this.clearPeerTimer(this.iceDisconnectTimers, socketId);
			this.peerRetryAttempts.delete(socketId);
		});

		connection.on('iceStateChange', (iceState: RTCIceConnectionState) => {
			if (this.peers.get(socketId) !== connection) return;
			if (iceState === 'failed' || iceState === 'closed') {
				this.retryPeer(socketId, connection, `ICE ${iceState}`);
				return;
			}
			if (iceState === 'connected' || iceState === 'completed') {
				this.clearPeerTimer(this.iceDisconnectTimers, socketId);
				return;
			}

			if (iceState === 'disconnected' && !this.iceDisconnectTimers.has(socketId)) {
				this.iceDisconnectTimers.set(
					socketId,
					setTimeout(() => this.retryPeer(socketId, connection, 'ICE stayed disconnected'), ICE_DISCONNECT_TIMEOUT_MS)
				);
			}
		});

		connection.on('stream', (stream: MediaStream) => {
			if (this.peers.get(socketId) !== connection) return;
			this.audioController.addPeer(socketId, stream);
		});

		connection.on('signal', (data) => {
			if (this.peers.get(socketId) !== connection || !this.socketIOClient?.connected) return;
			this.socketIOClient.emit('signal', { data: { ...data, connectionId }, to: socketId });
		});

		connection.on('data', (data) => {
			if (this.peers.get(socketId) !== connection) return;
			try {
				this.events.emit('peerData', socketId, JSON.parse(data) as Record<string, unknown>);
			} catch (error) {
				console.warn('Failed to parse peer data', error);
			}
		});

		connection.on('close', () => this.retryPeer(socketId, connection, 'connection closed'));

		connection.on('error', (error) => {
			this.retryPeer(socketId, connection, error.message);
		});

		return connection;
	}

	private listenForPeers(): void {
		this.socketIOClient.on('join', (socketId: string, client: Client) => {
			console.log('[client.join]', { socketId, client });
			this.setClients({ ...this.clients, [socketId]: client });
			if (!this.canReconnectPeer(socketId) || this.peers.has(socketId) || this.peerRetryTimers.has(socketId)) {
				return;
			}
			this.createPeerConnection(socketId, true, client);
		});
	}

	private initialize(serverUrl: string) {
		this.socketIOClient?.disconnect();
		console.log('[Connect] got called');
		this.socketIOClient = io(serverUrl, {
			transports: ['websocket'],
		});

		this.socketIOClient.on('error', (error) => {
			console.log('[client.error', error);
		});
		const socket = this.socketIOClient;
		this.listenForPeers();
		socket.on('connect', async () => {
			if (this.socketIOClient !== socket || this.connectionState === ConnectionState.disconnected) return;
			const id = socket.id;
			const isCurrent = () =>
				this.socketIOClient === socket &&
				socket.connected &&
				socket.id === id &&
				this.connectionState === ConnectionState.connecting;
			this.connectionState = ConnectionState.connecting;
			this.updateConnectingStage(ConnectingStage.connectingToVoiceServer);
			try {
				await this.audioController.startAudio();
			} catch (error) {
				if (!isCurrent()) return;
				this.disconnect(true);
				this.error = error instanceof Error ? error.message : 'Microphone unavailable';
				this.connectionState = ConnectionState.error;
				this.updateViews();
				return;
			}
			if (!isCurrent() || !this.audioController.stream) return;
			const temporaryId = Date.now();
			socket.emit('join', this.gamecode + '_mobile', temporaryId, temporaryId, this.amongusUsername);
			this.sendGameInfo(this.buildGameInfo());
		});
		socket.on('disconnect', (reason: string) => {
			console.log('[client.disconnect]', reason);
			if (this.socketIOClient !== socket) return;
			this.joinPending = false;
			this.destroyAllPeers();
			// Drop everything the host told us: a dropped socket must not leave the game screen
			// (player grid, roles, impostor radio) rendered from stale state.
			this.currentGameState = undefined;
			this.oldGameState = undefined;
			this.localPLayer = undefined;
			this.currentHost = undefined;
			this.currentGameCode = undefined;
			this.lobbySettings = { ...defaultLobbySettings };
			if (this.connectionState !== ConnectionState.disconnected) {
				if (reason === 'io server disconnect') {
					// The server closed the socket on purpose (e.g. it rejected our player claim as
					// a duplicate/spoof). socket.io does not auto-reconnect here, and neither do we.
					this.events.emit('kicked');
				} else {
					this.connectingStage = 0;
					this.connectionState = ConnectionState.connecting;
				}
			}
			this.setClients({});
		});

		this.iceConfig = DEFAULT_ICE_CONFIG;
		socket.on('clientPeerConfig', (config: ClientPeerConfig) => {
			if (this.socketIOClient === socket && socket.connected) this.applyPeerConfig(config);
		});

		this.socketIOClient.on('setClient', (socketId: string, client: Client) => {
			console.log('[client.setClient]', { socketId, client });
			this.setClients({ ...this.clients, [socketId]: client });
		});

		this.socketIOClient.on('setClients', (clients: SocketClientMap) => {
			console.log('[client.setClients]', { clients });
			if (this.joinPending) {
				// The server answers an accepted join with the lobby's client list.
				this.joinPending = false;
				this.connectionState = ConnectionState.conencted;
			}
			this.setClients(clients);
		});

		this.socketIOClient.on('VAD', (data: { activity: boolean; client: Client; socketId: string }) => {
			this.events.emit('player_talk', data.client.clientId, data.activity);
		});

		socket.on('signal', (signal) => this.handleSignal(signal));
	}
	private handleSignal(signal: IncomingSignal): void {
		if (!signal || !record(signal.data) || typeof signal.from !== 'string' || !signal.from) return;
		const { data, from } = signal;
		if ('mobileHostInfo' in data) {
			const info = data.mobileHostInfo;
			if (
				!record(info) ||
				info.isHostingMobile !== true ||
				(info.isGameHost !== undefined && typeof info.isGameHost !== 'boolean')
			)
				return;
			this.events.emit('mobileHostBeacon', from, { isHostingMobile: true, isGameHost: info.isGameHost === true });
			this.updateConnectingStage(ConnectingStage.searchingForHost);
			return;
		}
		if ('gameState' in data) {
			if (from !== this.currentHost) return;
			const frame = readHostFrame(data, this.gamecode);
			if (!frame) return;
			this.lastPing = Date.now();
			this.updateConnectingStage(ConnectingStage.waitingForHostToEnable);
			this.events.emit('hostUpdate', frame.gameState, frame.lobbySettings);
			return;
		}
		if (!this.canReconnectPeer(from)) return;
		if (!isPeerSignal(data)) return;
		const existing = this.peers.get(from);
		if (
			!acceptsSignal(data, {
				peer: existing,
				offer: this.peerOffers.get(from),
				connectionId: this.peerConnectionIds.get(from),
				localId: this.socketIOClient.id ?? '',
				remoteId: from,
			})
		)
			return;
		if (data.type === 'offer') {
			const peerClient = this.getClient(from);
			if (!peerClient) return;
			const connection = this.createPeerConnection(from, false, peerClient, data.connectionId);
			this.peerOffers.set(from, data.sdp);
			void connection.signal(data);
		} else if (existing) {
			void existing.signal(data);
		}
	}
}
