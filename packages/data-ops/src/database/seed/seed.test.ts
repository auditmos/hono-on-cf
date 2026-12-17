import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SEED_SCRIPT = fileURLToPath(new URL("./seed.ts", import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL("../../..", import.meta.url));

/** The seed as `db:seed:*` runs it (`tsx`), with no `DATABASE_*` variable but `extra`. */
function runSeedWithoutDatabaseEnv(extra: Record<string, string> = {}) {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !key.startsWith("DATABASE_")),
	);
	return spawnSync(process.execPath, ["--import", "tsx", SEED_SCRIPT], {
		cwd: PACKAGE_DIR,
		env: { ...env, ...extra },
		encoding: "utf8",
	});
}

/** stderr as the one line it must be, parsed. */
function onlySeedFailedLine(stderr: string): unknown {
	const lines = stderr.split("\n").filter((line) => line !== "");
	expect(lines, "one line on stderr").toHaveLength(1);
	return JSON.parse(lines[0] ?? "");
}

/**
 * Contract point 6 (2026-12-17, A8): a failed seed writes one line to stderr,
 * `{ message: "seed_failed", error }`, `error` described and redacted as the
 * `unhandled_error` record's, with the process's env, and exits 1.
 */
describe("seed script", () => {
	it("exits 1 and writes one seed_failed line when DATABASE_* variables are missing", () => {
		const result = runSeedWithoutDatabaseEnv();

		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(onlySeedFailedLine(result.stderr)).toEqual({
			message: "seed_failed",
			error: {
				name: "InvariantError",
				message: "Missing required DATABASE_* environment variables",
				stack: expect.stringContaining("Missing required DATABASE_* environment variables"),
			},
		});
	});

	// The error carries no secret of its own, so one is set to text the error holds.
	it("redacts the process's secret values from the line", () => {
		const result = runSeedWithoutDatabaseEnv({ DATABASE_USERNAME: "Missing required" });

		expect(result.status).toBe(1);
		expect(result.stderr).not.toContain("Missing required");
		expect(onlySeedFailedLine(result.stderr)).toMatchObject({
			message: "seed_failed",
			error: { message: "[redacted] DATABASE_* environment variables" },
		});
	});
});
