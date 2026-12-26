import { ConnectionController, ConnectionState } from './ConnectionController.service';
import { GameHelperService } from './game-helper.service';
import { SettingsService } from './settings.service';
import { VoiceController } from './voice-controller.service';
import { BackgroundMode } from '@awesome-cordova-plugins/background-mode/ngx';

function setup() {
	spyOn(GameHelperService.prototype, 'load');
	const settings = jasmine.createSpyObj<SettingsService>('settings', ['get']);
	settings.get.and.returnValue(jasmine.createSpyObj('config', [], { selectedMicrophone: { deviceId: 'default' } }));
	const voice = jasmine.createSpyObj<VoiceController>('voice', ['reset']);
	const background = jasmine.createSpyObj<BackgroundMode>('background', ['enable', 'disable', 'setDefaults']);
	const connection = new ConnectionController(settings);
	const helper = new GameHelperService(undefined, undefined, connection, voice, background, settings);
	spyOn(connection, 'connect');
	return { connection, helper, background };
}

describe('microphone lifecycle', () => {
	it('cancels the join while permission is pending', async () => {
		const { connection, helper, background } = setup();
		spyOn(helper, 'requestPermissions').and.resolveTo(true);
		const start = spyOn(connection.audioController, 'startAudio');
		const pending = helper.connect();
		helper.disconnect(false);
		await pending;
		expect(start).not.toHaveBeenCalled();
		expect(connection.connect).not.toHaveBeenCalled();
		expect(background.enable).not.toHaveBeenCalled();
	});

	it('stops every late microphone track even before a socket is connected', async () => {
		const { connection } = setup();
		const audio = connection.audioController;
		const tracks = [
			jasmine.createSpyObj<MediaStreamTrack>('first', ['stop']),
			jasmine.createSpyObj<MediaStreamTrack>('second', ['stop']),
		];
		const stream = jasmine.createSpyObj<MediaStream>('capture', ['getTracks']);
		stream.getTracks.and.returnValue(tracks);
		spyOn(navigator.mediaDevices, 'getUserMedia').and.resolveTo(stream);
		const pending = audio.startAudio();
		connection.disconnect(true);
		await pending;
		for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1);
		expect(audio.stream).toBeUndefined();
	});

	it('reports a failed microphone start without joining the server', async () => {
		const { connection, helper, background } = setup();
		spyOn(helper, 'requestPermissions').and.resolveTo(true);
		spyOn(connection.audioController, 'startAudio').and.rejectWith(new Error('device unavailable'));
		await helper.connect();
		expect(connection.connectionState).toBe(ConnectionState.error);
		expect(helper.getError()).toBe('device unavailable');
		expect(connection.connect).not.toHaveBeenCalled();
		expect(background.enable).not.toHaveBeenCalled();
	});
});
