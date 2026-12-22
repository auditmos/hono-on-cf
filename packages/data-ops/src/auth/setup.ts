import { type BetterAuthOptions, betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins";
import { logAuthEvent } from "../errors";

export const createBetterAuth = (config: {
	database: BetterAuthOptions["database"];
	secret?: BetterAuthOptions["secret"];
	baseURL?: BetterAuthOptions["baseURL"];
	trustedOrigins?: BetterAuthOptions["trustedOrigins"];
}) => {
	return betterAuth({
		database: config.database,
		secret: config.secret,
		baseURL: config.baseURL,
		// Added to the origin of `baseURL`, which is always trusted.
		trustedOrigins: config.trustedOrigins,
		// A failed query's message holds its parameters (a session token, an email).
		logger: { log: logAuthEvent },
		// Without it, the router prints an error that is not an `APIError` whole
		// (`console.error("# SERVER_ERROR: ", error)`); `handler()` throws it instead,
		// and data-service's `onErrorHandler` logs it through `logUnhandledError`.
		onAPIError: { throw: true },
		plugins: [bearer()],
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
