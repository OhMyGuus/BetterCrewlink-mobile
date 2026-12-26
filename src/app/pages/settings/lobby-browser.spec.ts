import { EventEmitter } from 'events';
import { GameState } from '../../common/AmongUsState';
import { LobbyBrowser } from './lobby-browser';

const listing = {
	id: 0,
	title: 'Open lobby',
	host: 'Red',
	language: 'EN',
	current_players: 3,
	max_players: 15,
	gameState: GameState.LOBBY,
	isPublic: true,
	mobileHost: true,
};

class DirectorySocket extends EventEmitter {
	connected = true;
	disconnect = jasmine.createSpy('disconnect');
	timeout = jasmine.createSpy('timeout').and.returnValue(this);
}

describe('LobbyBrowser', () => {
	const server = 'https://voice.example:8443';
	let socket: DirectorySocket;
	let browser: LobbyBrowser;
	let connect: jasmine.Spy;
	let save: jasmine.Spy;
	let getVoiceServer: jasmine.Spy;
	let reply: jasmine.Spy;

	beforeEach(() => {
		socket = new DirectorySocket();
		save = jasmine.createSpy('save');
		getVoiceServer = jasmine.createSpy('getVoiceServer').and.returnValue(server);
		connect = jasmine.createSpy('connect').and.returnValue(socket);
		browser = new LobbyBrowser(getVoiceServer, save, connect);
		reply = jasmine.createSpy('reply');
		socket.on('join_mobile_lobby', reply);
	});

	afterEach(() => browser.close());

	function startSelection() {
		browser.open();
		socket.emit('connect');
		socket.emit('new_lobbies', [listing]);
		browser.select(0);
		return reply.calls.mostRecent().args[1];
	}

	it('subscribes on demand and shows only available public mobile hosts', () => {
		expect(connect).not.toHaveBeenCalled();
		const subscribe = jasmine.createSpy('subscribe');
		socket.on('lobbybrowser', subscribe);
		browser.open();
		expect(connect).toHaveBeenCalledWith(server);
		socket.emit('connect');
		expect(subscribe).toHaveBeenCalledWith(true);
		socket.emit('new_lobbies', [
			listing,
			{ ...listing, id: 1, mobileHost: undefined },
			{ ...listing, id: 2, mobileHost: 'true' },
			{ ...listing, id: 3, gameState: GameState.TASKS },
			{ ...listing, id: 4, current_players: 15 },
			{ ...listing, id: 5, isPublic: false },
			null,
		]);
		expect(browser.lobbies()).toEqual([listing]);
		browser.select(1);
		expect(reply).not.toHaveBeenCalled();
		socket.emit('update_lobby', { ...listing, mobileHost: false });
		expect(browser.lobbies()).toEqual([]);
		socket.emit('update_lobby', listing);
		expect(browser.lobbies()).toEqual([listing]);
		socket.emit('remove_lobby', 0);
		expect(browser.lobbies()).toEqual([]);
	});

	it('requests a code once and only fills it after the server approves', () => {
		const acknowledge = startSelection();
		browser.select(0);
		expect(reply).toHaveBeenCalledOnceWith(0, jasmine.any(Function));
		expect(save).not.toHaveBeenCalled();
		acknowledge(null, 0, 'abcdef');
		expect(save).toHaveBeenCalledOnceWith('ABCDEF');
		expect(socket.disconnect).toHaveBeenCalled();
		expect(browser.state()).toBe('closed');
	});

	for (const reason of ['close', 'server change', 'permission revoked', 'disconnect']) {
		it('ignores a late acknowledgement after ' + reason, () => {
			const acknowledge = startSelection();
			if (reason === 'close') browser.close();
			if (reason === 'server change') getVoiceServer.and.returnValue('https://other.example');
			if (reason === 'permission revoked') socket.emit('update_lobby', { ...listing, mobileHost: false });
			if (reason === 'disconnect') socket.emit('disconnect');
			acknowledge(null, 0, 'TEST');
			expect(save).not.toHaveBeenCalled();
			expect(browser.pending()).toBeUndefined();
		});
	}

	it('lets the user retry after a refusal, invalid code or timeout', () => {
		const acknowledge = startSelection();
		acknowledge(null, 1, 'TEST');
		expect(browser.selectionFailed()).toBeTrue();
		browser.select(0);
		reply.calls.mostRecent().args[1](null, 0, 'BAD');
		browser.select(0);
		reply.calls.mostRecent().args[1](new Error('timeout'));
		expect(reply).toHaveBeenCalledTimes(3);
		expect(save).not.toHaveBeenCalled();
		expect(browser.pending()).toBeUndefined();
	});
});
