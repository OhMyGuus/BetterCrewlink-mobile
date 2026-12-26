import { VoiceEffects } from './voiceEffects';

function createPeer(ctx: OfflineAudioContext) {
	return { gain: ctx.createGain(), muffle: ctx.createBiquadFilter(), muffleConnected: false, reverbConnected: false };
}

describe('Voice effects', () => {
	it('shifts a test tone on the left without leaking audio into the right channel', async () => {
		const sampleRate = 48000;
		const ctx = new OfflineAudioContext(2, sampleRate, sampleRate);
		const effects = new VoiceEffects();
		const peer = createPeer(ctx);
		const tone = ctx.createOscillator();
		tone.frequency.value = 500;
		const stereo = ctx.createChannelMerger(2);
		tone.connect(stereo, 0, 0);
		stereo.connect(peer.gain);
		effects.route(peer, ctx.destination, undefined, false, 100);
		tone.start();
		const output = await ctx.startRendering();
		const left = output.getChannelData(0);
		const right = output.getChannelData(1);
		let cycles = 0;
		let energy = 0;
		for (let i = sampleRate / 2; i < sampleRate; i++) {
			if (left[i] >= 0 && left[i - 1] < 0) cycles++;
			energy += left[i] ** 2;
		}
		expect(Math.abs(cycles * 2 - 375)).toBeLessThan(5);
		expect(energy / (sampleRate / 2)).toBeGreaterThan(0.35);
		expect(right.every((sample) => sample === 0)).toBeTrue();
		effects.remove(peer);
	});

	it('shares one shifter between fourteen peers and releases it after the last route changes', () => {
		const ctx = new OfflineAudioContext(2, 4800, 48000);
		const effects = new VoiceEffects();
		const source = spyOn(ctx, 'createBufferSource').and.callThrough();
		const peers = Array.from({ length: 14 }, () => createPeer(ctx));
		for (const peer of peers) effects.route(peer, ctx.destination, undefined, false, 0);
		expect(source).not.toHaveBeenCalled();
		for (const level of [25, 50, 100]) {
			for (const peer of peers) effects.route(peer, ctx.destination, undefined, true, level);
		}
		expect(source).toHaveBeenCalledTimes(1);
		const stop = spyOn(source.calls.first().returnValue, 'stop').and.callThrough();
		for (const peer of peers.slice(1)) effects.remove(peer);
		expect(stop).not.toHaveBeenCalled();
		effects.route(peers[0], ctx.destination, ctx.createConvolver(), false, 0);
		expect(stop).toHaveBeenCalledTimes(1);
		expect(peers[0].reverbConnected).toBeTrue();
		expect(peers[0].muffleConnected).toBeFalse();
	});
});
