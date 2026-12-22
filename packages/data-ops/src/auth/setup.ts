import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins";
import { logAuthEvent } from "../errors";

type TrustsOrigin = (origin: string) => boolean;

/** The origin of an absolute URL; none for one that wraps another, as `blob:https://…` does. */
const originOf = (url: string): string | undefined => {
	if (!URL.canParse(url)) return undefined;
	const { origin, protocol, host } = new URL(url);
	return origin === `${protocol}//${host}` ? origin : undefined;
};

/**
 * Better Auth takes trusted origins as strings and wildcards, never as a function of the
 * origin. It checks a request's `Origin`, or else its `Referer`, against `trustedOrigins`,
 * and every URL it may redirect to with `context.isTrustedOrigin`. So the one predicate
 * goes into both: here for the header, in `trustRedirects` for the URLs.
 */
const trustSender =
	(trustsOrigin: TrustsOrigin) =>
	(request?: Request): string[] => {
		const sender =
			request?.headers.get("origin") || originOf(request?.headers.get("referer") ?? "");
		const origin = sender && trustsOrigin(sender) ? originOf(sender) : undefined;
		return origin ? [origin] : [];
	};

const trustRedirects = (trustsOrigin: TrustsOrigin) =>
	({
		id: "trust-redirects",
		init: ({ isTrustedOrigin }) => ({
			context: {
				// Better Auth copies the context for each request and reads that copy's origins from `this`.
				isTrustedOrigin(url, settings) {
					const origin = originOf(url);
					return (
						isTrustedOrigin.call(this, url, settings) ||
						(origin !== undefined && trustsOrigin(origin))
					);
				},
			},
		}),
	}) satisfies BetterAuthPlugin;

export const createBetterAuth = (config: {
	database: BetterAuthOptions["database"];
	secret?: BetterAuthOptions["secret"];
	baseURL?: BetterAuthOptions["baseURL"];
	/** Which origins to trust besides `baseURL`'s, which always is. None by default. */
	trustsOrigin?: TrustsOrigin;
}) => {
	const trustsOrigin = config.trustsOrigin ?? (() => false);
	return betterAuth({
		database: config.database,
		secret: config.secret,
		baseURL: config.baseURL,
		trustedOrigins: trustSender(trustsOrigin),
		// A failed query's message holds its parameters (a session token, an email).
		logger: { log: logAuthEvent },
		// Without it, the router prints an error that is not an `APIError` whole
		// (`console.error("# SERVER_ERROR: ", error)`); `handler()` throws it instead,
		// and data-service's `onErrorHandler` logs it through `logUnhandledError`.
		onAPIError: { throw: true },
		plugins: [bearer(), trustRedirects(trustsOrigin)],
		emailAndPassword: {
			enabled: true,
		},
		user: {
			modelName: "auth_user",
			additionalFields: {
				approved: {
					type: "boolean",
					required: true,
					defaultValue: false,
					input: false,
				},
			},
		},
		session: {
			modelName: "auth_session",
			expiresIn: 60 * 60 * 24 * 400,
			updateAge: 60 * 60 * 24,
		},
		verification: {
			modelName: "auth_verification",
		},
		account: {
			modelName: "auth_account",
		},
	});
};
