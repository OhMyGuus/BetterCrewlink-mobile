import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { GameHelperService } from '../../services/game-helper.service';
import { ConnectionState } from '../../services/ConnectionController.service';
import { IDeviceInfo } from '../../services/smallInterfaces';
import { SettingsService } from '../../services/settings.service';
import { LobbyBrowser } from './lobby-browser';
import { ServerEditor } from './server-editor';

@Component({
	selector: 'app-settings',
	templateUrl: './settings.component.html',
	styleUrls: ['./settings.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false,
})
export class SettingsComponent implements OnInit, OnDestroy {
	private onChangeListener = () => this.changeDetectorRef.detectChanges();
	editor?: ServerEditor;
	readonly browser = new LobbyBrowser(
		() => this.settings.getVoiceServer(),
		(code) => {
			this.getSettings().gamecode = code;
			this.onSettingsChange();
		}
	);

	constructor(
		public gameHelper: GameHelperService,
		private changeDetectorRef: ChangeDetectorRef,
		readonly settings: SettingsService
	) {}

	getSettings() {
		return this.settings.get();
	}

	onSettingsChange() {
		void this.settings.save();
	}

	openServers() {
		this.browser.close();
		this.editor = new ServerEditor(this.settings.serverBook());
	}

	closeServers() {
		this.editor?.cancel();
		this.editor = undefined;
	}

	saveServer(remove = false) {
		const editor = this.editor;
		if (!editor) return;
		const current = editor.book.serverURL;
		if (!this.settings.changeServer(current, editor.change(remove))) {
			editor.notice.set('Cannot save this address. Check the URL or reopen the server list.');
			return;
		}
		if (current !== this.settings.getVoiceServer() && this.gameHelper.cManager.connectionState !== ConnectionState.disconnected) {
			this.gameHelper.disconnect();
		}
		this.closeServers();
	}

	compareFn(e1: IDeviceInfo | undefined, e2: IDeviceInfo | undefined): boolean {
		if (!e1 || !e2) return e1 === e2;
		return e1.id === e2.id;
	}

	async ngOnInit() {
		this.gameHelper.events.on('onChange', this.onChangeListener);
		await this.settings.load();
		this.changeDetectorRef.markForCheck();
	}

	ionViewWillLeave() {
		this.closeServers();
		this.browser.close();
	}

	ngOnDestroy() {
		this.closeServers();
		this.browser.close();
		this.gameHelper.events.off('onChange', this.onChangeListener);
	}
}
