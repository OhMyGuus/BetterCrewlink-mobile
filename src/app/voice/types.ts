import { ILobbySettings } from '../common/ISettings';
import { defaultVoiceRules } from '../common/voiceRules';

export interface PeerAudioNodes {
	stream: MediaStream;
	dummyAudioElement: HTMLAudioElement;
	gain: GainNode;
	targetGain: number;
	positionX: number;
	positionY: number;
	pan: PannerNode;
	muffle: BiquadFilterNode;
	source: MediaStreamAudioSourceNode;
	reverbConnected: boolean;
	muffleConnected: boolean;
}

export const defaultLobbySettings: ILobbySettings = {
	...defaultVoiceRules,
	maxDistance: 5.32,
	haunting: false,
	hearImpostorsInVents: false,
	impostersHearImpostersInvent: false,
	impostorRadioEnabled: false,
	impostorRadioPrivate: false,
	commsSabotage: false,
	deadOnly: false,
	hearThroughCameras: false,
	wallsBlockAudio: false,
	muffleClosedDoors: false,
	globalGhostVoice: false,
	externalVoiceChat: false,
	meetingGhostOnly: false,
	ghostsCanTalkIngame: false,
	gracePeriod: 0,
	voiceDisguise: 0,
	visionHearing: false,
	visionMultiplier: 0,
	publicLobby_on: false,
	publicLobby_title: '',
	publicLobby_language: 'en',
};

export interface ClientPeerConfig {
	forceRelayOnly: boolean;
	iceServers: RTCIceServer[];
}

export const DEFAULT_ICE_CONFIG: RTCConfiguration = {
	iceTransportPolicy: 'all',
	iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export const DEFAULT_ICE_CONFIG_TURN: RTCConfiguration = {
	iceTransportPolicy: 'relay',
	iceServers: [
		{
			urls: 'turn:turn.bettercrewl.ink:3478',
			username: 'M9DRVaByiujoXeuYAAAG',
			credential: 'TpHR9HQNZ8taxjb3',
		},
	],
};
