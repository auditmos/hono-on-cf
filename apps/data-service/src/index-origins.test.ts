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

/** The status of a request to Better Auth, `path` being relative to `/api/auth/`. */
async function authStatus(
	worker: Worker,
	path: string,
	init: RequestInit,
	headers: Record<string, string>,
): Promise<number> {
	caller += 1;
	const response = await worker.fetch(
		new Request(`${BASE_URL}/api/auth/${path}`, {
			...init,
			headers: {
				"content-type": "application/json",
				// An address of its own for each call, so none meets the rate limit.
				"cf-connecting-ip": `10.76.${caller >> 8}.${caller & 255}`,
				...headers,
			},
		}),
	);
	return response.status;
}

const CREDENTIALS = { email: "nobody@example.invalid", password: "not-a-password" };

const post = (path: string, body: object): [string, RequestInit] => [
	path,
	{ method: "POST", body: JSON.stringify(body) },
];

const signIn = (worker: Worker, origin: string): Promise<number> =>
	authStatus(worker, ...post("sign-in/email", CREDENTIALS), { origin, cookie: "a=b" });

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
});

/**
 * Every place Better Auth checks a URL in, besides the `Origin` header above: the request
 * that carries the URL there, and its status once the URL is trusted.
 */
const POSITIONS: Record<string, { past: number; request: (url: string) => [string, RequestInit] }> =
	{
		"callbackURL of POST /sign-in/email": {
			past: 401,
			request: (callbackURL) => post("sign-in/email", { ...CREDENTIALS, callbackURL }),
		},
		"redirectTo of POST /request-password-reset": {
			past: 400,
			request: (redirectTo) =>
				post("request-password-reset", { email: CREDENTIALS.email, redirectTo }),
		},
		"callbackURL of GET /verify-email": {
			past: 302,
			request: (url) => [`verify-email?token=x&callbackURL=${encodeURIComponent(url)}`, {}],
		},
		"callbackURL of GET /reset-password/:token": {
			past: 302,
			request: (url) => [`reset-password/x?callbackURL=${encodeURIComponent(url)}`, {}],
		},
	};

/** The `Origin` header of the request that carries a URL of the given origin. */
const SENDERS: Record<string, (origin: string) => string | undefined> = {
	"from that origin": (origin) => origin,
	"from another host": () => "https://app.localhost",
	"from another port of a host": () => "https://web.localhost:4443",
	"from the base URL": () => BASE_URL,
	"without an Origin": () => undefined,
};

describe.each(["dev", "staging", "production"])(
	"a URL Better Auth checks, on %s",
	(environment) => {
		const forms = [...ACCEPTED, ...REFUSED];
		let worker: Worker;

		beforeAll(async () => {
			worker = await start({ CLOUDFLARE_ENV: environment, ALLOWED_ORIGINS: "https://example.com" });
		});

		/** What each form should answer: past the check in dev when CORS accepts its origin. */
		const expected = (past: number) =>
			forms.map((form) => [form, environment === "dev" && ACCEPTED.includes(form) ? past : 403]);

		const cells = Object.keys(POSITIONS).flatMap((position) =>
			Object.keys(SENDERS).map((sender) => [position, sender] as const),
		);

		it.each(cells)("%s, %s", async (position, sender) => {
			const { past, request } = POSITIONS[position] ?? expect.unreachable();
			const statuses = [];
			for (const form of forms) {
				const [path, init] = request(`${form}/path?a=b`);
				const origin = SENDERS[sender]?.(form);
				statuses.push([form, await authStatus(worker, path, init, origin ? { origin } : {})]);
			}
			expect(statuses).toEqual(expected(past));
		});

		it("Referer of a request with a cookie and no Origin", async () => {
			const statuses = [];
			for (const form of forms) {
				const [path, init] = post("sign-in/email", CREDENTIALS);
				const headers = { cookie: "a=b", referer: `${form}/path?a=b` };
				statuses.push([form, await authStatus(worker, path, init, headers)]);
			}
			expect(statuses).toEqual(expected(401));
		});

		it("nothing but http and https, and no origin wrapped in another scheme", async () => {
			for (const url of [
				"blob:https://web.localhost/x",
				"javascript:alert(1)",
				"//web.localhost",
			]) {
				const [path, init] = post("sign-in/email", { ...CREDENTIALS, callbackURL: url });
				expect(await authStatus(worker, path, init, {}), url).toBe(403);
			}
		});

		it("a path, and a URL of the base URL's origin, stay trusted", async () => {
			for (const url of ["/home", `${BASE_URL}/home`]) {
				const [path, init] = post("sign-in/email", { ...CREDENTIALS, callbackURL: url });
				expect(await authStatus(worker, path, init, {}), url).toBe(401);
			}
		});
	},
);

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
