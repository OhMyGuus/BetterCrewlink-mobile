/** Accept a single HTTPS origin with no user info, path or URL parameters. */
export function linkedServer(query: string): string | undefined {
	const values = new URLSearchParams(query).getAll('server');
	if (values.length !== 1 || !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(values[0])) return;
	try {
		const url = new URL(values[0]);
		if (url.hostname === 'discord.gg' || url.hostname.endsWith('.') || url.port === '0') return;
		return url.origin;
	} catch {
		return;
	}
}
