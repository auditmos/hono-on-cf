/**
 * Which origins the Worker answers, per environment: CORS by its
 * `Access-Control-Allow-Origin` header, Better Auth by its origin check on a sign-in.
 *
 * The whole Worker runs, with the real Better Auth; `fetch`, which the Neon HTTP driver
 * calls, stands in for a database with no rows. So a sign-in that passes the origin check
 * answers 401, and one that fails it 403.
 */

import { createExecutionContext } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";

const BASE_URL = "http://localhost:8788";

type Settings = { CLOUDFLARE_ENV: string; ALLOWED_ORIGINS?: string; BETTER_AUTH_URL?: string };

/** The Worker as a fresh isolate starts it: Better Auth is created once and then kept. */
async function start(settings: Settings) {
	vi.resetModules();
	// Better Auth skips its origin check when NODE_ENV is `test`, and reads it on import.
	vi.stubEnv("NODE_ENV", "development");
	vi.stubEnv("TEST", "");
	const { default: DataService } = await import("./index");
	const env = {
		...bindings,
		DATABASE_HOST: "db.index-origins.invalid/neondb",
		DATABASE_USERNAME: "index-origins-user",
		DATABASE_PASSWORD: "index-origins-password",
		BETTER_AUTH_SECRET: "index-origins-test-secret-0123456789",
		BETTER_AUTH_URL: BASE_URL,
		...settings,
	};
	return new DataService(createExecutionContext(), env);
}

type Worker = Awaited<ReturnType<typeof start>>;

async function cors(worker: Worker, origin: string): Promise<string | null> {
	const response = await worker.fetch(
		new Request(`${BASE_URL}/health/live`, { headers: { origin } }),
	);
	return response.headers.get("access-control-allow-origin");
}

let caller = 0;

async function signIn(worker: Worker, origin: string, body: object = {}): Promise<number> {
	caller += 1;
	const response = await worker.fetch(
		new Request(`${BASE_URL}/api/auth/sign-in/email`, {
			method: "POST",
			headers: {
				origin,
				cookie: "a=b",
				"content-type": "application/json",
				// An address of its own for each call, so none meets the rate limit.
				"cf-connecting-ip": `10.76.${caller >> 8}.${caller & 255}`,
			},
			body: JSON.stringify({
				email: "nobody@example.invalid",
				password: "not-a-password",
				...body,
			}),
		}),
	);
	return response.status;
}

const TRUSTED = 401;
const NOT_TRUSTED = 403;

beforeEach(() => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json({ command: "SELECT", fields: [], rows: [], rowCount: 0 }),
	);
	for (const method of ["log", "warn", "error"] as const) {
		vi.spyOn(console, method).mockImplementation(() => {});
	}
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

const ACCEPTED = [
	"https://web.localhost",
	"https://api.web.localhost",
	"https://wt.hono-on-cf.localhost",
	"https://web.localhost:1355",
	"https://web.localhost:443",
	"https://WEB.localhost",
];

const REFUSED = [
	"http://web.localhost",
	"http://web.localhost:1355",
	"https://web.localhost.example.com",
	"https://evillocalhost",
	"https://localhost",
	"https://example.com/.localhost",
	"https://example.com?.localhost",
	"https://example.com#.localhost",
	"https://example.com\\.localhost",
	"https://web.localhost@example.com",
	"https://web.localhost:99999",
	// Not hostnames a browser sends, but patterns to Better Auth.
	"https://*",
	"https://*.localhost",
	"ftp://web.localhost",
	"null",
];

describe("in dev", () => {
	it.each(ACCEPTED)("%s is accepted by CORS and trusted by Better Auth", async (origin) => {
		const worker = await start({ CLOUDFLARE_ENV: "dev" });
		expect(await cors(worker, origin)).toBe(origin);
		expect(await signIn(worker, origin)).toBe(TRUSTED);
	});

	it.each(REFUSED)("%s is refused by CORS and not trusted by Better Auth", async (origin) => {
		const worker = await start({ CLOUDFLARE_ENV: "dev" });
		expect(await cors(worker, origin)).toBeNull();
		expect(await signIn(worker, origin)).toBe(NOT_TRUSTED);
	});

	it.each(["http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:5173"])(
		"%s stays accepted by CORS alone",
		async (origin) => {
			const worker = await start({ CLOUDFLARE_ENV: "dev" });
			expect(await cors(worker, origin)).toBe(origin);
			expect(await signIn(worker, origin)).toBe(NOT_TRUSTED);
		},
	);

	it.each([BASE_URL, "http://hono-on-cf.localhost:18355", "https://hono-on-cf.localhost"])(
		"Better Auth trusts its own base URL, %s",
		async (url) => {
			const worker = await start({ CLOUDFLARE_ENV: "dev", BETTER_AUTH_URL: url });
			expect(await signIn(worker, url)).toBe(TRUSTED);
		},
	);

	it("a trusted origin can have its user sent back to itself, and nowhere else", async () => {
		const worker = await start({ CLOUDFLARE_ENV: "dev" });
		const origin = "https://web.localhost";
		expect(await signIn(worker, origin, { callbackURL: `${origin}/home` })).toBe(TRUSTED);
		expect(await signIn(worker, origin, { callbackURL: "https://example.com/home" })).toBe(
			NOT_TRUSTED,
		);
	});
});

describe.each(["staging", "production"])("on %s", (CLOUDFLARE_ENV) => {
	const origin = "https://web.localhost";

	it("a .localhost origin is neither accepted nor trusted", async () => {
		const worker = await start({ CLOUDFLARE_ENV, ALLOWED_ORIGINS: "https://example.com" });
		expect(await cors(worker, origin)).toBeNull();
		expect(await signIn(worker, origin)).toBe(NOT_TRUSTED);
	});

	it("ALLOWED_ORIGINS still opens CORS, and only CORS", async () => {
		const worker = await start({ CLOUDFLARE_ENV, ALLOWED_ORIGINS: origin });
		expect(await cors(worker, origin)).toBe(origin);
		expect(await signIn(worker, origin)).toBe(NOT_TRUSTED);
	});

	it("BETTER_AUTH_URL is still trusted by Better Auth, and only there", async () => {
		const settings = { ALLOWED_ORIGINS: "https://example.com", BETTER_AUTH_URL: origin };
		const worker = await start({ CLOUDFLARE_ENV, ...settings });
		expect(await cors(worker, origin)).toBeNull();
		expect(await signIn(worker, origin)).toBe(TRUSTED);
	});
});
