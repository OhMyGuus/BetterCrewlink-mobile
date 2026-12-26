import PeerConnection, { SignalData } from './PeerConnection';

/**
 * A synthetic MediaStream that doesn't need microphone/camera permissions - safe to create
 * in a headless CI browser. RTCPeerConnection only needs a stream with tracks to negotiate on.
 */
function createSilentStream(): MediaStream {
	const context = new AudioContext();
	return context.createMediaStreamDestination().stream;
}

describe('PeerConnection', () => {
	it('negotiates the requested Opus packet time on both relay descriptions', async () => {
		const context = new AudioContext();
		const stream = context.createMediaStreamDestination().stream;
		const options = { stream, config: { iceTransportPolicy: 'relay' }, relayPacketTimeMs: 40 } as const;
		const caller = new PeerConnection({ initiator: true, ...options });
		const receiver = new PeerConnection({ initiator: false, ...options });
		try {
			const offer = new Promise<SignalData>((resolve) => caller.on('signal', resolve));
			const answer = new Promise<SignalData>((resolve) => receiver.on('signal', resolve));
			const request = await offer;
			expect(request.type === 'offer' && request.sdp.includes('a=ptime:40')).toBeTrue();
			await receiver.signal(request);
			const response = await answer;
			expect(response.type === 'answer' && response.sdp.includes('a=ptime:40')).toBeTrue();
			await caller.signal(response);
			expect(caller['pc'].signalingState).toBe('stable');
		} finally {
			caller.destroy();
			receiver.destroy();
			await context.close();
		}
	});

	it('ignores a repeated answer after the handshake has reached the stable state', async () => {
		const stream = new MediaStream();
		const caller = new PeerConnection({ initiator: true, stream, config: {} });
		const receiver = new PeerConnection({ initiator: false, stream, config: {} });
		const error = jasmine.createSpy('error');
		caller.on('error', error);
		try {
			const offer = new Promise<SignalData>((resolve) => caller.on('signal', resolve));
			const answer = new Promise<SignalData>((resolve) => receiver.on('signal', resolve));
			await receiver.signal(await offer);
			const response = await answer;
			expect(response.type).toBe('answer');
			await caller.signal(response);
			expect(caller['pc'].signalingState).toBe('stable');
			await caller.signal(response);
			expect(error).not.toHaveBeenCalled();
			expect(caller['pc'].signalingState).toBe('stable');
		} finally {
			caller.destroy();
			receiver.destroy();
		}
	});

	it('the initiator creates a data channel and emits an offer', (done) => {
		const initiator = new PeerConnection({ initiator: true, stream: createSilentStream(), config: {} });
		initiator.on('signal', (data) => {
			expect(data.type).toBe('offer');
			expect(data.type === 'offer' && typeof data.sdp).toBe('string');
			initiator.destroy();
			done();
		});
	});

	it('destroy() is idempotent and marks the connection unwritable', () => {
		const peer = new PeerConnection({ initiator: true, stream: createSilentStream(), config: {} });
		expect(() => {
			peer.destroy();
			peer.destroy();
		}).not.toThrow();
		expect(peer.writable).toBeFalse();
	});

	it('two peers exchanging signals directly (loopback, no signaling server) reach connect and exchange data', (done) => {
		const peerA = new PeerConnection({ initiator: true, stream: createSilentStream(), config: {} });
		const peerB = new PeerConnection({ initiator: false, stream: createSilentStream(), config: {} });

		peerA.on('signal', (data) => void peerB.signal(data));
		peerB.on('signal', (data) => void peerA.signal(data));

		let connectedCount = 0;
		const onConnect = () => {
			connectedCount++;
			if (connectedCount === 2) {
				peerA.send('hello from A');
			}
		};
		peerA.on('connect', onConnect);
		peerB.on('connect', onConnect);

		peerB.on('data', (data) => {
			expect(data).toBe('hello from A');
			expect(peerA.writable).toBeTrue();
			expect(peerB.writable).toBeTrue();
			peerA.destroy();
			peerB.destroy();
			done();
		});
	}, 15000);

	it('resolves competing local candidates that arrive before the local description does', (done) => {
		// Regression check for the ordering bug the real class guards against: onicecandidate can
		// fire before setLocalDescription resolves, so candidates must be queued, not dropped.
		const peerA = new PeerConnection({ initiator: true, stream: createSilentStream(), config: {} });
		const peerB = new PeerConnection({ initiator: false, stream: createSilentStream(), config: {} });

		const signalsToB: unknown[] = [];
		peerA.on('signal', (data) => {
			signalsToB.push(data);
			void peerB.signal(data);
		});
		peerB.on('signal', (data) => void peerA.signal(data));

		peerB.on('connect', () => {
			expect(signalsToB.some((signal) => (signal as { type: string }).type === 'offer')).toBeTrue();
			expect(signalsToB.some((signal) => (signal as { type: string }).type === 'candidate')).toBeTrue();
			peerA.destroy();
			peerB.destroy();
			done();
		});
	}, 15000);
});
