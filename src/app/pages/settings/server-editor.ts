import { signal } from '@angular/core';
import {
	defaultVoiceServer,
	newServer,
	serverConflict,
	serverNameLimit,
	serverOrigin,
	sortedServers,
	type ServerBook,
	type ServerChange,
	type VoiceServer,
} from '../../common/serverBook';
import { probeServer, type ProbeResult } from '../../common/serverProbe';

const probeMessages: Record<ProbeResult, string> = {
	online: 'Connected · compatible signaling',
	legacy: 'Connected · protocol not confirmed',
	incompatible: 'Connected · incompatible signaling',
	offline: 'Server unreachable',
};

/** Scope pending checks and edits to one dialog. */
export class ServerEditor {
	readonly maxLength = serverNameLimit;
	readonly defaultUrl = defaultVoiceServer;
	readonly notice = signal('');
	readonly busy = signal(false);
	readonly items: VoiceServer[];
	original: string;
	entry: VoiceServer;
	private probe?: AbortController;

	constructor(readonly book: ServerBook) {
		this.items = sortedServers(book);
		this.select(book.serverURL);
	}

	select(url: string) {
		this.cancel();
		const item = this.items.find((server) => server.url === url);
		this.original = item?.url ?? '';
		this.entry = item ? { ...item } : newServer(url);
	}

	get valid() {
		return !!serverOrigin(this.entry.url);
	}

	get conflict() {
		return serverConflict(this.book, this.original, this.entry.url);
	}

	change(remove: boolean): ServerChange {
		const original = this.original;
		return remove ? { action: 'remove', original } : { action: 'use', original, entry: this.entry };
	}

	cancel() {
		this.probe?.abort();
		this.busy.set(false);
		this.notice.set('');
	}

	async check() {
		this.cancel();
		this.busy.set(true);
		this.notice.set('Checking connection…');
		const check = new AbortController();
		this.probe = check;
		const result = await probeServer(this.entry.url, check.signal);
		if (!check.signal.aborted) {
			this.busy.set(false);
			this.notice.set(probeMessages[result]);
		}
	}
}
