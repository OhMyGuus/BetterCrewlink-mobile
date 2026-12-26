import { EventEmitter as EventEmitterO } from 'events';
import { AmongUsState, Player } from '../common/AmongUsState';
import { ILobbySettings, ISettings } from '../common/ISettings';
import { IDeviceInfo } from './smallInterfaces';
import { ConnectingStage, ConnectionController } from './ConnectionController.service';
import { SettingsService } from './settings.service';
import { calculateVoiceAudio } from '../voice/spatialAudio';
import { disguiseStrength, VoiceEffects } from '../voice/voiceEffects';
import { connectMixLimiter } from '../voice/mixLimiter';
import { PeerAudioNodes } from '../voice/types';
import VAD from './vad';

const REVERB_URL = 'assets/sounds/reverb.ogx';

const GAIN_RAMP_SECONDS = 0.02;
const PAN_DEPTH = 0.5;

function rampGain(peer: PeerAudioNodes, target: number): void {
	// AudioParam.value can still be at the start of a scheduled fade.
	if (peer.targetGain === target) return;
	const param = peer.gain.gain;
	const current = param.value;
	const now = peer.gain.context.currentTime;
	param.cancelScheduledValues(now);
	param.setValueAtTime(current, now);
	param.linearRampToValueAtTime(target, now + GAIN_RAMP_SECONDS);
	peer.targetGain = target;
}

export default class AudioController {
	constructor(
		private connectionController: ConnectionController,
		private settingsService: SettingsService
	) {}

	audioDeviceId = 'default';
	/** Outbound stream sent to peers - the raw mic stream, or a processed one when mic gain is enabled. */
	stream: MediaStream;
	permissionRequested: boolean;
	audioMuted: boolean;
	microphoneMuted: boolean;
	localTalking = false;
	private speechDetected = false;
	private voiceDisguised = false;
	/** True while the local player is holding down impostor radio; overrides mic mute, matching desktop. */
	radioTransmitting = false;
	public events: EventEmitterO = new EventEmitterO();

	// Single shared context + master bus for everything this controller plays, mirroring
	// desktop's AudioController. Replaces mobile's previous one-AudioContext-per-peer model,
	// which leaked a context on every connect/reconnect and made master/ghost volume impossible
	// to apply (there was no single node all peers passed through).
	private context?: AudioContext;
	private masterGain?: GainNode;
	private masterDestination?: MediaStreamAudioDestinationNode;
	private masterElement?: HTMLAudioElement;
	private useContextSink = false;
	private ghostReverb?: ConvolverNode;
	private readonly effects = new VoiceEffects();
	private exactRange = false;
	private peers = new Map<string, PeerAudioNodes>();
	// Input chain (desktop's createInputChain): raw mic stream -> optional microphoneGain ->
	// optional processed MediaStreamDestination. `stream` above is the last stage's output.
	private inputStream?: MediaStream;
	private inputSource?: MediaStreamAudioSourceNode;
	private microphoneGain?: GainNode;
	private inputDestination?: MediaStreamAudioDestinationNode;
	private maxDistance = 2;
	private captureGeneration = 0;
	private awaitingGameState = false;
	private audioListener?: ReturnType<typeof VAD>;
	private audioElementsContainer = document.getElementById('AudioElements');

	async startAudio() {
		if (this.stream) {
			this.connectionController.updateConnectingStage(ConnectingStage.startingMicrophone);
			return;
		}

		const generation = ++this.captureGeneration;
		this.ensureOutputBus();

		const settings = this.settingsService.get();
		const audio: MediaTrackConstraintSet = {
			deviceId: this.connectionController.deviceID,
			autoGainControl: settings.autoGainControl,
			echoCancellation: settings.echoCancellation,
			noiseSuppression: settings.noiseSuppression,
		};
		const inputStream = await navigator.mediaDevices.getUserMedia({ video: false, audio });
		if (generation !== this.captureGeneration) {
			for (const track of inputStream.getTracks()) track.stop();
			return;
		}
		this.inputStream = inputStream;
		this.stream = inputStream;

		const context = this.context;
		const inputSource = context.createMediaStreamSource(inputStream);
		this.inputSource = inputSource;

		// Desktop's createInputChain: only wire a manual gain stage when a mic setting asks for
		// one and AGC isn't already doing it; the processed stream becomes what peers receive.
		if ((settings.microphoneGainEnabled || settings.micSensitivityEnabled) && !settings.autoGainControl) {
			const microphoneGain = context.createGain();
			const destination = context.createMediaStreamDestination();
			inputSource.connect(microphoneGain);
			microphoneGain.gain.value = settings.microphoneGainEnabled ? settings.microphoneGain / 100 : 1;
			microphoneGain.connect(destination);
			this.microphoneGain = microphoneGain;
			this.inputDestination = destination;
			this.stream = destination.stream;
		}

		const audioListener = VAD(context, inputSource, undefined, {
			onVoiceStart: () => {
				if (this.microphoneGain) {
					const current = this.settingsService.get();
					if (current.micSensitivityEnabled && !current.autoGainControl) {
						this.microphoneGain.gain.value = current.microphoneGainEnabled ? current.microphoneGain / 100 : 1;
					}
				}
				this.speechDetected = true;
				this.syncTalking();
			},
			onVoiceStop: () => {
				if (this.microphoneGain) {
					const current = this.settingsService.get();
					if (current.micSensitivityEnabled && !current.autoGainControl) {
						this.microphoneGain.gain.value = 0;
					}
				}
				this.speechDetected = false;
				this.syncTalking();
			},
			stereo: false,
		});
		audioListener.options.minNoiseLevel =
			settings.micSensitivityEnabled && !settings.autoGainControl ? settings.micSensitivity : 0.15;
		audioListener.options.maxNoiseLevel = 1;
		audioListener.init();
		this.audioListener = audioListener;

		this.applyTrackEnabled();
		this.connectionController.updateConnectingStage(ConnectingStage.startingMicrophone);
	}

	/** Applies live changes to mic gain/sensitivity without tearing the input chain down. */
	updateMicrophoneSettings(settings: ISettings): void {
		if (!this.microphoneGain?.gain) return;
		if (settings.autoGainControl) return;
		if (!settings.microphoneGainEnabled && !settings.micSensitivityEnabled) return;

		if (!settings.micSensitivityEnabled) {
			this.microphoneGain.gain.value = settings.microphoneGainEnabled ? settings.microphoneGain / 100 : 1;
		}
		if (this.audioListener?.options) {
			this.audioListener.options.minNoiseLevel = settings.micSensitivityEnabled ? settings.micSensitivity : 0.15;
			this.audioListener.init();
		}
	}

	/** Routes output to a selected speaker/headset where the platform supports sink selection. */
	setSpeaker(deviceId: string | undefined): void {
		const sinkId = !deviceId || deviceId.toLowerCase() === 'default' ? '' : deviceId;
		const onError = (error: unknown) => console.warn('Failed to set audio output device', error);

		if (this.useContextSink) {
			const context = this.context as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | undefined;
			context?.setSinkId?.(sinkId).catch(onError);
			return;
		}

		this.masterElement?.setSinkId(sinkId).catch(onError);
	}

	/** Held impostor radio overrides mic mute, mirroring desktop's setRadioTransmitting/applyTrackEnabled. */
	setRadioTransmitting(transmitting: boolean): void {
		this.radioTransmitting = transmitting;
		this.applyTrackEnabled();
	}

	setAwaitingGameState(waiting: boolean): void {
		if (waiting === this.awaitingGameState) return;
		this.awaitingGameState = waiting;
		this.applyTrackEnabled();
	}

	setVoiceDisguised(disguised: boolean): void {
		if (this.voiceDisguised === disguised) return;
		this.voiceDisguised = disguised;
		this.syncTalking();
	}

	private syncTalking(): void {
		const talking = this.speechDetected && !this.voiceDisguised && !!this.stream?.getAudioTracks()[0]?.enabled;
		if (talking === this.localTalking) return;
		this.localTalking = talking;
		this.events.emit('local_talk', talking);
		this.connectionController?.socketIOClient?.emit('VAD', talking);
	}

	private applyTrackEnabled(): void {
		const track = this.stream?.getAudioTracks()[0];
		if (!track) return;
		track.enabled = !this.awaitingGameState && (this.radioTransmitting || (!this.microphoneMuted && !this.audioMuted));
		this.syncTalking();
	}

	private ensureOutputBus() {
		if (this.context) return;

		const AudioContextCtor = window.webkitAudioContext || window.AudioContext;
		const context = new AudioContextCtor();
		this.context = context;
		void context.resume().catch(() => {
			/* resumed on first user gesture instead */
		});

		const masterGain = context.createGain();
		const limiter = connectMixLimiter(masterGain);
		this.masterGain = masterGain;

		this.useContextSink = 'setSinkId' in AudioContext.prototype;
		if (this.useContextSink) {
			limiter.connect(context.destination);
		} else {
			const masterDestination = context.createMediaStreamDestination();
			limiter.connect(masterDestination);
			const element = document.createElement('audio');
			element.setAttribute('autoplay', '');
			element.setAttribute('playsinline', 'true');
			element.srcObject = masterDestination.stream;
			this.audioElementsContainer?.appendChild(element);
			this.masterDestination = masterDestination;
			this.masterElement = element;
		}

		this.setSpeaker(this.settingsService.get().selectedSpeaker?.deviceId);
		void this.loadConvolverBuffer();
	}

	private async loadConvolverBuffer() {
		const context = this.context;
		if (!context) return;
		try {
			const response = await fetch(REVERB_URL);
			const buffer = await context.decodeAudioData(await response.arrayBuffer());
			if (context !== this.context || !this.masterGain) return;
			const reverb = context.createConvolver();
			reverb.buffer = buffer;
			reverb.connect(this.masterGain);
			this.ghostReverb = reverb;
		} catch (error) {
			console.warn('Failed to load reverb impulse response', error);
		}
	}

	changeMuteState(microphoneMuted: boolean, audioMuted: boolean) {
		this.microphoneMuted = microphoneMuted;
		this.audioMuted = audioMuted;

		if (this.audioMuted) {
			this.silenceAllPeers();
		}
		this.applyTrackEnabled();
	}

	setMaxDistance(maxDistance: number, exact = false): void {
		if (this.maxDistance === maxDistance && this.exactRange === exact) return;
		this.maxDistance = maxDistance;
		this.exactRange = exact;
		for (const peer of this.peers.values()) {
			this.configureRange(peer.pan);
		}
	}

	private configureRange(pan: PannerNode): void {
		// Web Audio measures in 3D while the game radius lies in the XY plane.
		pan.refDistance = this.exactRange ? PAN_DEPTH : 0.1;
		pan.maxDistance = this.exactRange ? Math.hypot(this.maxDistance, PAN_DEPTH) : this.maxDistance;
	}

	hasPeer(peerId: string): boolean {
		return this.peers.has(peerId);
	}

	addPeer(peerId: string, stream: MediaStream): void {
		if (this.peers.get(peerId)?.stream === stream) return;
		this.removePeer(peerId);

		this.ensureOutputBus();
		const context = this.context;
		const masterGain = this.masterGain;
		if (!context || !masterGain) return;

		// Mobile WebViews are pickier than desktop's Electron/Chromium about actually pulling
		// data from a MediaStreamTrack that's only wired into a WebAudio graph - keep the stream
		// attached (hidden, unplayed through the DOM) to an <audio> element too, matching the
		// pre-refactor mobile behavior this replaces.
		const dummyAudioElement = document.createElement('audio');
		dummyAudioElement.setAttribute('playsinline', 'true');
		dummyAudioElement.srcObject = stream;
		this.audioElementsContainer?.appendChild(dummyAudioElement);

		const source = context.createMediaStreamSource(stream);

		const gain = context.createGain();
		gain.gain.value = 0;

		const pan = context.createPanner();
		this.configureRange(pan);
		pan.panningModel = 'equalpower';
		pan.distanceModel = 'linear';
		pan.rolloffFactor = 1;
		pan.positionZ.value = -PAN_DEPTH;

		const muffle = context.createBiquadFilter();
		muffle.type = 'lowpass';

		source.connect(pan);
		pan.connect(gain);
		gain.connect(masterGain);

		this.peers.set(peerId, {
			stream,
			dummyAudioElement,
			gain,
			targetGain: 0,
			positionX: 0,
			positionY: 0,
			pan,
			muffle,
			muffleConnected: false,
			reverbConnected: false,
			source,
		});
	}

	removePeer(peerId: string): void {
		const peer = this.peers.get(peerId);
		if (!peer) return;
		this.peers.delete(peerId);
		this.effects.remove(peer);

		this.teardownAudioElement(peer.dummyAudioElement);
		peer.source.disconnect();
		peer.pan.disconnect();
		peer.gain.disconnect();
		peer.muffle.disconnect();
	}

	private teardownAudioElement(element: HTMLAudioElement): void {
		element.pause();
		if (element.srcObject) {
			(element.srcObject as MediaStream).getTracks().forEach((track) => track.stop());
		}
		element.removeAttribute('src');
		element.srcObject = null;
		element.load();
		element.remove();
	}

	silenceAllPeers(): void {
		for (const peer of this.peers.values()) {
			rampGain(peer, 0);
		}
	}

	silencePeersExcept(peerIds: string[]): void {
		for (const [peerId, peer] of this.peers) {
			if (!peerIds.includes(peerId)) {
				rampGain(peer, 0);
			}
		}
	}

	setPeerGain(peerId: string, gain: number): void {
		const peer = this.peers.get(peerId);
		if (peer) rampGain(peer, gain);
	}

	/**
	 * Returns the pre-volume gain for the peer, or `null` when the peer has no audio graph yet.
	 */
	applyVoiceAudio(
		peerId: string,
		state: AmongUsState,
		settings: ISettings,
		activeLobbySettings: ILobbySettings,
		me: Player,
		other: Player,
		impostorRadioClientId: number,
		inGracePeriod = false
	): number | null {
		const peer = this.peers.get(peerId);
		const destination = this.masterGain;
		if (!peer || !destination) return null;

		// Mobile-only: a local "mute all incoming audio" toggle desktop doesn't have.
		if (this.audioMuted) {
			rampGain(peer, 0);
			return 0;
		}

		const { pan, muffle } = peer;
		const result = calculateVoiceAudio({
			state,
			settings,
			activeLobbySettings,
			me,
			other,
			maxDistance: this.maxDistance,
			impostorRadioClientId,
			inGracePeriod,
		});

		if (result.muffle) {
			const { type, frequency, q } = result.muffle;
			if (muffle.type !== type) muffle.type = type;
			if (muffle.frequency.value !== frequency) muffle.frequency.value = frequency;
			if (muffle.Q.value !== q) muffle.Q.value = q;
		}

		const wantReverb = result.reverb === null ? peer.reverbConnected : result.reverb;
		const wantMuffle = result.muffle === null ? peer.muffleConnected : result.muffle !== false;
		this.effects.route(
			peer,
			destination,
			wantReverb ? this.ghostReverb : undefined,
			wantMuffle,
			result.gain > 0 ? disguiseStrength(state.gameState, other, activeLobbySettings.voiceDisguise) : 0
		);

		if (result.panPosition) {
			const [x, y] = result.panPosition;
			if (peer.positionX !== x || peer.positionY !== y) {
				const time = pan.context.currentTime;
				if (peer.positionX !== x) pan.positionX.setValueAtTime(x, time);
				if (peer.positionY !== y) pan.positionY.setValueAtTime(y, time);
				peer.positionX = x;
				peer.positionY = y;
			}
		}

		return result.gain;
	}

	disconnect() {
		this.captureGeneration++;
		this.awaitingGameState = false;
		this.radioTransmitting = false;
		this.speechDetected = false;
		this.voiceDisguised = false;
		this.localTalking = false;
		this.audioListener?.destroy();
		this.audioListener = undefined;

		this.inputSource?.disconnect();
		this.inputSource = undefined;

		this.microphoneGain?.disconnect();
		this.microphoneGain = undefined;

		this.inputDestination?.stream.getTracks().forEach((track) => track.stop());
		this.inputDestination?.disconnect();
		this.inputDestination = undefined;

		if (this.inputStream) {
			this.inputStream.getTracks().forEach((track) => track.stop());
			this.inputStream = undefined;
		}
		this.stream = undefined;
		for (const peerId of Array.from(this.peers.keys())) {
			this.removePeer(peerId);
		}
	}

	async requestPermissions() {
		if (!this.permissionRequested) {
			const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
			stream.getTracks().forEach((track) => {
				track.stop();
			});
			this.permissionRequested = true;
		}
	}

	async getDevices(output = true): Promise<IDeviceInfo[]> {
		await this.requestPermissions();
		let deviceId = 0;
		return (await navigator.mediaDevices.enumerateDevices())
			.filter((o) => (o.kind === 'audiooutput' && output) || o.kind === 'audioinput')
			.sort((a, b) => b.kind.localeCompare(a.kind))
			.map((o) => {
				const id = deviceId++;
				return {
					id,
					kind: o.kind,
					label: o.label || `mic ${o.kind.charAt(5)} ${id}`,
					deviceId: o.deviceId,
				};
			});
	}
}
