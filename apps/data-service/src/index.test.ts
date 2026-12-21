import { createExecutionContext } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { InvariantError, SECRET_ENV_KEYS } from "@repo/data-ops/errors";
import DataService from "./index";

/** The Worker as `environment` starts it, with a value for every secret except `overrides`. */
const start = (environment: string, overrides: Record<string, string | undefined> = {}) => {
	const secrets = Object.fromEntries(SECRET_ENV_KEYS.map((key) => [key, `value-of-${key}`]));
	const env = {
		...bindings,
		CLOUDFLARE_ENV: environment,
		ALLOWED_ORIGINS: "https://example.com",
		...secrets,
		BETTER_AUTH_URL: "https://api.example.com",
		...overrides,
	};
	return new DataService(createExecutionContext(), env);
};

describe("starting a deployed Worker without a secret", () => {
	// An empty secret uploads without an error, and Better Auth then signs with the
	// default published in its source code.
	it.each(SECRET_ENV_KEYS)("fails when %s is empty, blank or missing, and names it", (key) => {
		for (const value of ["", "  ", undefined]) {
			expect(() => start("production", { [key]: value })).toThrow(InvariantError);
			expect(() => start("staging", { [key]: value })).toThrow(
				`Secrets without a value on "staging": ${key}`,
			);
		}
	});

	it("names every one at once, and never a value", () => {
		const overrides = { DATABASE_PASSWORD: "", BETTER_AUTH_SECRET: "" };
		expect(() => start("staging", overrides)).toThrow(
			/^Secrets without a value on "staging": DATABASE_PASSWORD, BETTER_AUTH_SECRET$/,
		);
	});

	it("starts once each has a value", () => {
		expect(() => start("production")).not.toThrow();
	});

	it("leaves local development to the dev server's warning, so a fresh clone starts", () => {
		expect(() => start("dev", { DATABASE_HOST: "", BETTER_AUTH_SECRET: "" })).not.toThrow();
	});
});
