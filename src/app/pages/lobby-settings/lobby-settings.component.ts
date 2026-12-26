import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { GameHelperService } from '../../services/game-helper.service';
import { ILobbySettings } from '../../common/ISettings';
import { GameState } from '../../common/AmongUsState';
import { defaultVoiceRules } from '../../common/voiceRules';

interface LobbyToggle {
	label: string;
	value: boolean;
}

@Component({
	selector: 'app-lobby-settings',
	templateUrl: './lobby-settings.component.html',
	styleUrls: ['./lobby-settings.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false,
})
export class LobbySettingsComponent implements OnInit, OnDestroy {
	private onChangeListener = () => this.changeDetectorRef.detectChanges();

	constructor(
		public gameHelper: GameHelperService,
		private changeDetectorRef: ChangeDetectorRef
	) {}

	ngOnInit() {
		this.gameHelper.events.on('onChange', this.onChangeListener);
	}

	ngOnDestroy() {
		this.gameHelper.events.off('onChange', this.onChangeListener);
	}

	get lobbySettings(): ILobbySettings | undefined {
		return this.gameHelper.cManager.currentGameState ? this.gameHelper.cManager.lobbySettings : undefined;
	}

	/** Active PC host's in-game name, when the game state lets us resolve it. */
	get activeHostName(): string | undefined {
		const state = this.gameHelper.cManager.currentGameState;
		if (!state) return undefined;
		const hostPlayer = state.players.find((player) => player.clientId === state.hostId);
		return hostPlayer?.name;
	}

	/** The mobile user's matched player is the Among Us game host - mobile can't own lobby settings. */
	get localPlayerIsGameHost(): boolean {
		const state = this.gameHelper.cManager.currentGameState;
		const me = this.gameHelper.cManager.localPLayer;
		return Boolean(state && me && state.hostId === me.clientId);
	}

	/** True once connected and receiving game data; the page is read-only before that. */
	get connected(): boolean {
		return Boolean(this.gameHelper.cManager.currentGameState);
	}

	toggles(): LobbyToggle[] {
		const settings = this.lobbySettings;
		if (!settings) return [];
		return [
			{ label: 'Vision hearing', value: settings.visionHearing },
			{ label: 'Walls block audio', value: settings.wallsBlockAudio },
			{ label: 'Muffle closed doors', value: settings.muffleClosedDoors },
			{ label: 'Global ghost voice', value: settings.globalGhostVoice },
			{ label: 'External voice chat', value: settings.externalVoiceChat },
			{ label: 'Camera filter', value: settings.cameraFilter ?? defaultVoiceRules.cameraFilter },
			{ label: 'Hear through cameras', value: settings.hearThroughCameras },
			{ label: 'Haunting', value: settings.haunting },
			{ label: 'Hear impostors in vents', value: settings.hearImpostorsInVents },
			{ label: 'Impostors hear each other in vents', value: settings.impostersHearImpostersInvent },
			{ label: 'Comms sabotage', value: settings.commsSabotage },
			{ label: 'Ghost-only mode', value: settings.deadOnly },
			{ label: 'Meetings-only mode', value: settings.meetingGhostOnly },
			{ label: 'Impostor radio', value: settings.impostorRadioEnabled },
			{ label: 'Private impostor radio', value: settings.impostorRadioPrivate },
		];
	}

	voiceRules(): { label: string; value: string }[] {
		const rules = { ...defaultVoiceRules, ...this.lobbySettings };
		const channel = {
			nearby: 'Nearby',
			global: 'Global',
			globalExceptComms: 'Nearby during comms sabotage, otherwise global',
		};
		return [
			{ label: 'Crew ghosts hear', value: rules.crewGhostHear },
			{ label: 'Crew ghosts speak to', value: rules.crewGhostTalk },
			{ label: 'Impostor ghosts hear', value: rules.impostorGhostHear },
			{ label: 'Impostor ghosts speak to', value: rules.impostorGhostTalk },
			{ label: 'Ghosts hear', value: rules.ghostHearStatus },
			{
				label: 'Ghosts speak to',
				value: rules.ghostTalkStatus === 'default' ? 'Dead players and haunting' : rules.ghostTalkStatus,
			},
			{ label: 'Impostor channel', value: channel[rules.impostorChannel] },
			{ label: 'Vent filter for listeners', value: rules.ventFilter },
			{ label: 'Grace period', value: (rules.gracePeriod ?? 0) + ' s' },
			{ label: 'Voice disguise strength', value: (rules.voiceDisguise ?? 0) + '%' },
		];
	}

	maxDistance(): number | undefined {
		return this.lobbySettings?.maxDistance;
	}

	gameStateLabel(): string {
		const state = this.gameHelper.cManager.currentGameState?.gameState;
		switch (state) {
			case GameState.LOBBY:
				return 'Lobby';
			case GameState.TASKS:
				return 'Tasks';
			case GameState.DISCUSSION:
				return 'Discussion';
			case GameState.MENU:
				return 'Menu';
			default:
				return 'Unknown';
		}
	}
}
