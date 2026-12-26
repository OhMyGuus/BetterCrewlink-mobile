import { Injectable } from '@angular/core';
import { ConnectingStage, ConnectionController, ConnectionState } from './ConnectionController.service';

const HOST_EXPIRY_MS = 15000;
const SELECTED_HOST_STALE_MS = 2000;
const FAILOVER_CHECK_INTERVAL_MS = 500;

interface HostRecord {
	isGameHost: boolean;
	lastSeen: number;
	retryAfter: number;
}

/** Selects a desktop broadcaster, preferring a responsive game host. */
@Injectable({ providedIn: 'root' })
export class MobileHostService {
	private readonly hosts = new Map<string, HostRecord>();
	private lastSelectedIndex = -1;
	private checkTimer?: ReturnType<typeof setTimeout>;

	constructor(private connectionController: ConnectionController) {
		this.connectionController.events.on('connecting', () => this.reset());
		this.connectionController.events.on(
			'mobileHostBeacon',
			(id: string, info: { isHostingMobile: boolean; isGameHost: boolean }) => {
				if (info.isHostingMobile) this.onBeacon(id, info.isGameHost);
			}
		);
	}

	public isKnownDesktopHost(socketId: string): boolean {
		return this.hosts.has(socketId);
	}

	private reset(): void {
		this.hosts.clear();
		this.lastSelectedIndex = -1;
		clearTimeout(this.checkTimer);
		this.checkTimer = undefined;
	}

	private onBeacon(id: string, isGameHost: boolean): void {
		const controller = this.connectionController;
		if (
			controller.connectionState === ConnectionState.disconnected ||
			controller.connectionState === ConnectionState.error
		)
			return;
		const now = Date.now();
		const retryAfter = this.hosts.get(id)?.retryAfter ?? 0;
		this.hosts.set(id, { isGameHost, lastSeen: now, retryAfter });
		if (!controller.currentHost || (isGameHost && retryAfter <= now && controller.currentHost !== id)) {
			this.selectHost(now);
		}
		if (this.checkTimer === undefined) this.scheduleCheck();
	}

	private scheduleCheck(): void {
		this.checkTimer = setTimeout(() => {
			this.checkTimer = undefined;
			this.checkFailover();
			if (this.hosts.size) this.scheduleCheck();
		}, FAILOVER_CHECK_INTERVAL_MS);
	}

	private checkFailover(): void {
		const controller = this.connectionController;
		if (
			controller.connectionState === ConnectionState.disconnected ||
			controller.connectionState === ConnectionState.error
		) {
			this.reset();
			return;
		}
		const now = Date.now();
		for (const [id, record] of this.hosts) {
			if (now - record.lastSeen > HOST_EXPIRY_MS) this.hosts.delete(id);
		}
		const selected = controller.currentHost;
		if (selected) {
			const record = this.hosts.get(selected);
			if (record && now - controller.lastPing < SELECTED_HOST_STALE_MS) return;
			if (record) record.retryAfter = now + HOST_EXPIRY_MS;
			controller.events.emit('hostStale');
			controller.currentHost = undefined;
		}
		this.selectHost(now);
	}

	private selectHost(now: number): void {
		const candidates = Array.from(this.hosts.keys());
		if (!candidates.length) return;
		const preferred = candidates.find((id) => {
			const host = this.hosts.get(id);
			return host.isGameHost && host.retryAfter <= now;
		});
		// If all hosts missed frames, retry in turn, including a sole broadcaster.
		const ready = candidates.some((id) => this.hosts.get(id).retryAfter <= now);
		do {
			this.lastSelectedIndex = (this.lastSelectedIndex + 1) % candidates.length;
		} while (ready && this.hosts.get(candidates[this.lastSelectedIndex]).retryAfter > now);
		const socketId = preferred ?? candidates[this.lastSelectedIndex];
		const controller = this.connectionController;
		if (controller.currentHost === socketId) return;
		controller.currentHost = socketId;
		controller.lastPing = now;
		controller.socketIOClient?.emit('signal', {
			to: socketId,
			data: { mobilePlayerInfo: { code: controller.gamecode, askingForHost: true } },
		});
		controller.updateConnectingStage(ConnectingStage.waitingForHostToEnable);
	}
}
