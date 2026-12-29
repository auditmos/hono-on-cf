import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * What `deploy:staging` and `deploy:production` run: `cf deploy` with the arguments given.
 * `cf` ignores everything after a `--`, and pnpm passes one on, so `-- --dry-run` would
 * deploy for real. Hence any `--` is refused (docs/decisions/deploy-scripts.md).
 */
if (process.argv.slice(2).includes("--")) {
	process.stderr.write(
		"Nothing was deployed: `cf` ignores every option after `--`. Run the command again without `--`.\n",
	);
	process.exitCode = 1;
} else {
	const require = createRequire(import.meta.url);
	const cf = join(
		dirname(require.resolve("cf/package.json")),
		require("cf/package.json").bin.cf as string,
	);
	// In this process, so `cf` keeps the terminal, the signals and the exit code. It reads
	// its arguments from `process.argv`.
	process.argv.splice(1, 1, cf, "deploy");
	await import(pathToFileURL(cf).href);
}
