import { signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import type { ClientEvents, ServerEvents } from '../../common/protocol/events';
import { GameState } from '../../common/AmongUsState';

const responseTimeoutMs = 8000;

interface Listing {
	id: number;
	title: string;
	host: string;
	language: string;
	current_players: number;
	max_players: number;
	gameState: GameState;
	isPublic: boolean;
	mobileHost?: boolean;
}

function isAvailable(lobby: Listing): boolean {
	return (
		Number.isSafeInteger(lobby?.id) &&
		lobby.isPublic === true &&
		lobby.mobileHost === true &&
		lobby.gameState === GameState.LOBBY &&
		Number.isSafeInteger(lobby.current_players) &&
		lobby.current_players >= 0 &&
		Number.isSafeInteger(lobby.max_players) &&
		(lobby.max_players === 0 || lobby.current_players < lobby.max_players)
	);
}

function openSocket(server: string): Socket<ServerEvents, ClientEvents> {
	return io(server, { transports: ['websocket'], forceNew: true, reconnection: false });
}

function isVoiceServer(server: string) {
	try {
		const url = new URL(server);
		return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && !url.username && !url.password;
	} catch {
		return false;
	}
}

/** Owns a directory-only connection for as long as the settings page displays the list. */
export class LobbyBrowser {
	readonly state = signal<'closed' | 'loading' | 'ready' | 'unavailable'>('closed');
	readonly lobbies = signal<Listing[]>([]);
	readonly pending = signal<number | undefined>(undefined);
	readonly selectionFailed = signal(false);
	private socket?: Socket<ServerEvents, ClientEvents>;
	private timer?: ReturnType<typeof setTimeout>;
	private server?: string;

	constructor(
		private getVoiceServer: () => string,
		private acceptCode: (code: string) => void,
		private connect = openSocket
	) {}

	open() {
		this.close();
		this.server = this.getVoiceServer();
		if (!isVoiceServer(this.server)) {
			this.state.set('unavailable');
			return;
		}
		this.state.set('loading');
		const socket = this.connect(this.server);
		this.socket = socket;
		const unavailable = () => {
			this.close();
			this.state.set('unavailable');
		};
		this.timer = setTimeout(unavailable, responseTimeoutMs);
		socket.on('connect_error', unavailable);
		socket.on('disconnect', unavailable);
		socket.on('connect', () => socket.emit('lobbybrowser', true));
		socket.on('new_lobbies', (list: Listing[]) => {
			if (!Array.isArray(list)) return unavailable();
			clearTimeout(this.timer);
			this.lobbies.set(list.filter(isAvailable));
			this.state.set('ready');
		});
		socket.on('update_lobby', (listing: Listing) => {
			const list = this.lobbies();
			if (!isAvailable(listing)) {
				this.lobbies.set(list.filter((lobby) => lobby.id !== listing?.id));
			} else if (this.hasLobby(listing.id)) {
				this.lobbies.set(list.map((lobby) => (lobby.id === listing.id ? listing : lobby)));
			} else {
				this.lobbies.set([...list, listing]);
			}
		});
		socket.on('remove_lobby', (id: number) => this.lobbies.update((list) => list.filter((lobby) => lobby.id !== id)));
	}

	select(id: number) {
		const socket = this.socket;
		if (!socket?.connected || this.pending() !== undefined || !this.hasLobby(id)) return;
		this.pending.set(id);
		this.selectionFailed.set(false);
		socket
			.timeout(responseTimeoutMs)
			.emit('join_mobile_lobby', id, (error: Error | null, status: number, code: string) => {
				if (socket !== this.socket) return;
				this.pending.set(undefined);
				if (this.server !== this.getVoiceServer()) return this.close();
				if (
					error ||
					status !== 0 ||
					!this.hasLobby(id) ||
					typeof code !== 'string' ||
					!/^[a-z]{4}([a-z]{2})?$/i.test(code)
				) {
					this.selectionFailed.set(true);
					return;
				}
				this.acceptCode(code.toUpperCase());
				this.close();
			});
	}

	private hasLobby(id: number) {
		return this.state() === 'ready' && this.lobbies().some((lobby) => lobby.id === id);
	}

	close() {
		clearTimeout(this.timer);
		const socket = this.socket;
		this.socket = undefined;
		socket?.removeAllListeners();
		socket?.disconnect();
		this.lobbies.set([]);
		this.pending.set(undefined);
		this.selectionFailed.set(false);
		this.state.set('closed');
	}
}
