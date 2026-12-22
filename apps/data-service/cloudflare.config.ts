import { bindings, defineConfig } from "cf/config";

/**
 * Node evaluates this file, but it is type-checked with the Worker, whose types leave Node's
 * out: adding them would let Worker code use what the runtime does not have.
 */
declare const process: { env: Record<string, string | undefined> };

/** Set by `pnpm run init-project`, which looks for this exact line. */
const projectName = "hono-on-cf";

/** What every environment has in common. Each one spreads it in; nothing is inherited implicitly. */
const shared = {
	entrypoint: "./src/index.ts",
	compatibilityDate: "2026-10-07",
	compatibilityFlags: ["nodejs_compat"],
	observability: {
		// Workers Logs: 100% sampling initially so we see every event while traffic is low.
		// Dial down to ~0.1 (10%) once volume becomes expensive — pricing kicks in past the
		// free tier of 200k events/day. Ref: https://developers.cloudflare.com/workers/platform/pricing/#workers-logs
		logs: { enabled: true, headSamplingRate: 1 },
		// Distributed traces sample at 1% — traces are far more expensive per event than logs.
		// Bump temporarily (e.g. 0.1) when actively debugging latency or fan-out issues.
		traces: { enabled: true, headSamplingRate: 0.01 },
	},
};

/**
 * Secrets the Worker requires. Only the names live here: values come from
 * `.dev.vars` locally, and once deployed from `cf deploy --secrets-file` and
 * `cf workers secrets update`. The same names are in each `.dev.vars*.example`.
 */
const secrets = {
	DATABASE_HOST: bindings.secret(),
	DATABASE_USERNAME: bindings.secret(),
	DATABASE_PASSWORD: bindings.secret(),
	BETTER_AUTH_SECRET: bindings.secret(),
	BETTER_AUTH_URL: bindings.secret(),
};

const authLimit = { limit: 20, period: 60 } as const;

// Sized for uptime monitors, not humans. A monitoring provider polls from many
// checkpoints behind a handful of egress addresses, so an entire provider can
// reach the Worker as one client address. A human-sized limit here turns routine
// monitoring into false alerts. 5/s still caps a single address far below
// anything that would stress the database behind /ready.
const healthLimit = { limit: 300, period: 60 } as const;

/**
 * One complete configuration per mode, chosen with `--mode`:
 *
 * - `dev`: local development, and `test`, the mode Vitest runs in
 * - `staging`: the staging environment
 * - `production`: the production environment
 *
 * A build that names no mode runs as `production` too. This file cannot tell the
 * two apart; `vite.config.mts` can, and refuses the one nobody named.
 */
export default defineConfig(({ mode }) => {
	switch (mode) {
		case "dev":
		case "test":
		// cf's API commands load this file without a mode, so throwing would stop them.
		// A build always has one, which keeps this away from anything deployed.
		case undefined:
			return {
				worker: {
					...shared,
					name: `${projectName}-ds-dev`,
					// No `placement` here: the local runtime has no placement decision to make.
					env: {
						...secrets,
						// `pnpm dev:portless` puts the URL it serves the API on in PORTLESS_URL. It wins
						// over `.dev.vars`, which needs no edit. The request's own URL would not do:
						// the Worker sees `http://` even when portless terminates TLS.
						...(mode === "dev" && process.env.PORTLESS_URL
							? { BETTER_AUTH_URL: bindings.text<string>(process.env.PORTLESS_URL) }
							: {}),
						CLOUDFLARE_ENV: bindings.text<string>("dev"),
						SERVICE_NAME: bindings.text<string>(projectName),
						// Dev's origins are in `src/hono/middleware/cors.ts`, so this stays empty.
						ALLOWED_ORIGINS: bindings.text<string>(""),
						RATE_LIMIT_AUTH: bindings.rateLimit({ namespace: "1001", simple: authLimit }),
						RATE_LIMIT_HEALTH: bindings.rateLimit({ namespace: "1002", simple: healthLimit }),
						// CACHE: bindings.kv({ id: "eed883194c594bf8ac25811ec3d37751", dev: { remote: true } }),
						// NOTIFICATION_QUEUE: bindings.queue({ name: "notification-queue" }),
					},
					// triggers: [
					//   triggers.queue({
					//     name: "notification-queue",
					//     maxBatchSize: 10,
					//     maxBatchTimeout: 5,
					//     maxRetries: 3,
					//     deadLetterQueue: "notification-dlq",
					//   }),
					// ],
				},
			};
		case "staging":
			return {
				worker: {
					...shared,
					name: `${projectName}-ds-staging`,
					// domains: ["api-staging.YOUR_DOMAIN.COM"],
					// Every request round-trips to a single-region Postgres, so run the Worker
					// near the database rather than near an arbitrary visitor.
					placement: { mode: "smart" },
					env: {
						...secrets,
						CLOUDFLARE_ENV: bindings.text<string>("staging"),
						SERVICE_NAME: bindings.text<string>(projectName),
						ALLOWED_ORIGINS: bindings.text<string>("https://staging.YOUR_DOMAIN.COM"),
						RATE_LIMIT_AUTH: bindings.rateLimit({ namespace: "2001", simple: authLimit }),
						RATE_LIMIT_HEALTH: bindings.rateLimit({ namespace: "2002", simple: healthLimit }),
						// CACHE: bindings.kv({ id: "eb683052a4dd40b3a87d212c23b36c0c" }),
						// NOTIFICATION_QUEUE: bindings.queue({ name: "notification-queue-stage" }),
					},
					// triggers: [
					//   triggers.queue({
					//     name: "notification-queue-stage",
					//     maxBatchSize: 10,
					//     maxBatchTimeout: 5,
					//     maxRetries: 3,
					//     deadLetterQueue: "notification-dlq-stage",
					//   }),
					// ],
				},
			};
		case "production":
			return {
				worker: {
					...shared,
					name: `${projectName}-ds-production`,
					// domains: ["api.YOUR_DOMAIN.COM"],
					// Every request round-trips to a single-region Postgres, so run the Worker
					// near the database rather than near an arbitrary visitor.
					placement: { mode: "smart" },
					env: {
						...secrets,
						CLOUDFLARE_ENV: bindings.text<string>("production"),
						SERVICE_NAME: bindings.text<string>(projectName),
						ALLOWED_ORIGINS: bindings.text<string>("https://YOUR_DOMAIN.COM"),
						RATE_LIMIT_AUTH: bindings.rateLimit({ namespace: "3001", simple: authLimit }),
						RATE_LIMIT_HEALTH: bindings.rateLimit({ namespace: "3002", simple: healthLimit }),
						// CACHE: bindings.kv({ id: "7688a332f25e416795f71a004b557f65" }),
						// NOTIFICATION_QUEUE: bindings.queue({ name: "notification-queue-prod" }),
					},
					// triggers: [
					//   triggers.queue({
					//     name: "notification-queue-prod",
					//     maxBatchSize: 10,
					//     maxBatchTimeout: 5,
					//     maxRetries: 3,
					//     deadLetterQueue: "notification-dlq-prod",
					//   }),
					// ],
				},
			};
		default:
			throw new Error(
				`Unknown mode "${mode}". Pass --mode dev, --mode staging or --mode production.`,
			);
	}
});
