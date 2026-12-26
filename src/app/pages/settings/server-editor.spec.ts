import { defaultVoiceServer, readServerBook } from '../../common/serverBook';
import { ServerEditor } from './server-editor';

describe('saved server editor', () => {
	it('keeps unsaved changes local and resets the draft when selecting a different origin', () => {
		const book = readServerBook(defaultVoiceServer, ['https://team.example']);
		const editor = new ServerEditor(book);
		editor.entry.favorite = true;
		editor.entry.name = 'Edited';
		expect(book.voiceServers[0].favorite).toBeFalse();
		editor.select('');
		expect(editor.valid).toBeFalse();
		editor.entry.url = 'https://TEAM.example:443';
		expect(editor.conflict).toBeTrue();
		editor.select('https://team.example');
		expect(editor.conflict).toBeFalse();
		expect(editor.entry.name).toBe('');
		expect(editor.change(true)).toEqual({ action: 'remove', original: 'https://team.example' });
	});

	it('ignores a pending status after cancel and never displays it on another server', async () => {
		const editor = new ServerEditor(readServerBook(defaultVoiceServer, []));
		editor.entry.url = '';
		const pending = editor.check();
		editor.select(defaultVoiceServer);
		await pending;
		expect(editor.notice()).toBe('');
		expect(editor.busy()).toBeFalse();
	});
});
