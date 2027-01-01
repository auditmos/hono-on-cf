import { expect } from "vitest";

// Every rate limit in cloudflare.config.ts counts over this long.
const WINDOW_MS = 60_000;

const currentWindow = (): number => Math.floor(Date.now() / WINDOW_MS);

/**
 * For tests: sends requests until one is throttled and returns that 429.
 *
 * The local runtime counts in windows aligned to the wall clock and starts from zero at each full
 * minute. A burst of exactly `limit + 1` that crosses one is never throttled. A burst is far
 * shorter than a window, so it crosses at most one: the limit is then reached within twice
 * `limit`, and never before `limit`. When none was crossed, it is reached at `limit` exactly.
 */
export async function burstUntilThrottled(
	send: () => Response | Promise<Response>,
	limit: number,
): Promise<Response> {
	const startedIn = currentWindow();
	for (let allowed = 0; allowed <= 2 * limit; allowed++) {
		const response = await send();
		if (response.status !== 429) continue;
		expect(allowed).toBeGreaterThanOrEqual(limit);
		if (currentWindow() === startedIn) expect(allowed).toBe(limit);
		return response;
	}
	return expect.unreachable(`no 429 within ${2 * limit + 1} requests`);
}
