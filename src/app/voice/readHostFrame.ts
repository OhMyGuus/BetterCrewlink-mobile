import { decodeMobileFrame, playable } from '../common/protocol/mobileFrame';
import { readLobbySettings } from '../common/readLobbySettings';
import type { MobileData, Player } from '../common/AmongUsState';
import { CameraLocation, MapType } from '../common/AmongusMap';
import { defaultLobbySettings } from '../voice/types';
import type { ModsType } from '../common/Mods';

function modType(value: string | undefined): ModsType {
	switch (value) {
		case 'TOWN_OF_US_MIRA':
		case 'TOWN_OF_US':
		case 'THE_OTHER_ROLES':
		case 'LAS_MONJAS':
		case 'EHR':
		case 'SUBMERGED':
		case 'OTHER':
			return value;
		default:
			return 'NONE';
	}
}

/** A mobile listener has no access to the sender's local memory or account fields. */
export function readHostFrame(input: unknown, code: string): MobileData | undefined {
	const frame = decodeMobileFrame(input, code);
	if (!frame) return;
	const state = frame.gameState;
	if (state.gameState === undefined || !Number.isInteger(state.hostId)) return;
	const players: Player[] = [];
	for (const raw of state.players) {
		if (!playable(raw)) return;
		players.push({
			id: raw.id,
			clientId: raw.clientId,
			name: raw.name,
			x: raw.x,
			y: raw.y,
			isDead: raw.isDead,
			disconnected: raw.disconnected,
			isImpostor: raw.isImpostor,
			inVent: raw.inVent,
			isLocal: raw.isLocal ?? false,
			bugged: raw.bugged ?? false,
			isDummy: raw.isDummy ?? false,
			colorId: raw.colorId ?? 0,
			shiftedColor: raw.shiftedColor ?? -1,
			hatId: raw.hatId ?? '',
			skinId: raw.skinId ?? '',
			visorId: raw.visorId ?? '',
			petId: raw.petId ?? 0,
			nameHash: raw.nameHash ?? raw.clientId,
			playerConfigId: raw.playerConfigId ?? raw.nameHash ?? raw.clientId,
			ptr: 0,
			objectPtr: 0,
			taskPtr: 0,
			friendCode: '',
			playerUid: '',
			playerIdentifier: '',
			isbetter: false,
		});
	}
	return {
		gameState: {
			gameState: state.gameState,
			oldGameState: state.oldGameState ?? state.gameState,
			lobbyCode: code,
			lobbyCodeInt: state.lobbyCodeInt ?? 0,
			isHost: state.isHost ?? false,
			clientId: state.clientId ?? -1,
			hostId: state.hostId ?? -1,
			comsSabotaged: state.comsSabotaged ?? false,
			currentCamera: state.currentCamera ?? CameraLocation.NONE,
			map: state.map ?? MapType.UNKNOWN,
			lightRadius: state.lightRadius ?? -1,
			lightRadiusChanged: state.lightRadiusChanged ?? false,
			closedDoors: state.closedDoors,
			maxPlayers: state.maxPlayers ?? players.length,
			mod: modType(state.mod),
			oldMeetingHud: state.oldMeetingHud ?? false,
			players,
		},
		lobbySettings: readLobbySettings(frame.lobbySettings, defaultLobbySettings),
	};
}
