#!/usr/bin/env tsx
/**
 * One-shot project bootstrap. Idempotent — safe to re-run.
 *
 * 1. Prompt once for kebab-case project name.
 * 2. Set the name in root package.json, apps/data-service/cloudflare.config.ts and portless.json
 *    (skip if already set).
 * 3. Warn if cloudflare.config.ts declares no Worker for staging / production.
 * 4. Create each environment's secrets file, and cf's .env, from its *.example (skip if exists).
 * 5. Print a next-steps checklist.
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
	ENVIRONMENTS,
	type Environment,
	loadWorker,
	secretsFile,
	WORKER_CONFIG,
} from "./worker-config";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type RenameTarget = {
	file: string;
	mode: "package-name" | "project-name-constant" | "portless-app";
};
type RenameResult = "renamed" | "skipped" | "missing";
type CopyResult = "copied" | "skipped" | "no-template";

const RENAME_TARGETS: RenameTarget[] = [
	{ file: "package.json", mode: "package-name" },
	{ file: WORKER_CONFIG, mode: "project-name-constant" },
	{ file: "portless.json", mode: "portless-app" },
];

const REQUIRED_ENVIRONMENTS: Environment[] = ["staging", "production"];

/** `cf` reads the .env of the folder it runs in, so its credentials sit beside its config. */
const CREATED_FILES = [
	...ENVIRONMENTS.map(secretsFile),
	path.join(path.dirname(WORKER_CONFIG), ".env"),
];

const NEXT_STEPS = [
	"Fill DB credentials in apps/data-service/.dev.vars{,.staging,.production}",
	"  The Worker, the migrations and the seeds all read them there.",
	"  Get from https://console.neon.tech (DATABASE_HOST/USERNAME/PASSWORD).",
	"Set BETTER_AUTH_SECRET in apps/data-service/.dev.vars{,.staging,.production}",
	"  Generate with: openssl rand -base64 32",
	"Set BETTER_AUTH_URL to the deployed data-service URL per env.",
	"(optional) Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN in apps/data-service/.env",
	"  Only needed instead of: pnpm exec cf auth login",
	"(optional) Delete the example `client` domain when ready — see README Step 7.",
	"Run migrations: pnpm run setup && pnpm run db:generate:dev && pnpm run db:migrate:dev",
	"Start dev: pnpm run dev:data-service",
];

// ── helpers ──────────────────────────────────────────────────────────

function abs(...segments: string[]): string {
	return path.join(ROOT, ...segments);
}

/**
 * One interface for the whole run, read as a stream of lines: a line that arrives
 * before its question is asked waits its turn, where `rl.question` would drop it.
 */
let input: { rl: readline.Interface; lines: AsyncIterator<string>; ended: boolean } | undefined;

function openInput(): NonNullable<typeof input> {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	const opened = { rl, lines: rl[Symbol.asyncIterator](), ended: false };
	rl.on("close", () => {
		opened.ended = true;
	});
	rl.on("SIGINT", () => process.exit(130));
	return opened;
}

/** The next line of input, or a blank answer once the input has ended. */
async function prompt(question: string): Promise<string> {
	input ??= openInput();
	if (input.ended) {
		process.stdout.write(question);
	} else {
		input.rl.setPrompt(question);
		input.rl.prompt();
	}
	const { value, done } = await input.lines.next();
	return done ? "" : value.trim();
}

function closePrompt(): void {
	input?.rl.close();
	input = undefined;
}

function readJson<T = unknown>(file: string): T {
	return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function writeJson(file: string, value: unknown): void {
	fs.writeFileSync(file, `${JSON.stringify(value, null, "\t")}\n`, "utf-8");
}

function renamePackageJson(file: string, name: string): "renamed" | "skipped" {
	const pkg = readJson<{ name?: string }>(file);
	if (pkg.name === name) return "skipped";
	pkg.name = name;
	writeJson(file, pkg);
	return "renamed";
}

/**
 * Sets the one constant every Worker name is built from. Replacing the old name wherever it
 * occurs would also hit a new name or a domain that contains it, again on every run.
 */
function renameConstant(file: string, name: string): RenameResult {
	const content = fs.readFileSync(file, "utf-8");
	const declaration = /^const projectName = ".*";$/m;
	if (!declaration.test(content)) return "missing";
	const replaced = content.replace(declaration, `const projectName = "${name}";`);
	if (replaced === content) return "skipped";
	fs.writeFileSync(file, replaced, "utf-8");
	return "renamed";
}

/** Sets the name the API's local URL is built from: `https://<name>.localhost`. */
function renamePortlessApp(file: string, name: string): RenameResult {
	const config = readJson<{ apps?: Record<string, { name?: string }> }>(file);
	const app = config.apps?.[path.dirname(WORKER_CONFIG)];
	if (!app) return "missing";
	if (app.name === name) return "skipped";
	app.name = name;
	writeJson(file, config);
	return "renamed";
}

const RENAME: Record<RenameTarget["mode"], (file: string, name: string) => RenameResult> = {
	"package-name": renamePackageJson,
	"project-name-constant": renameConstant,
	"portless-app": renamePortlessApp,
};

function applyRename(target: RenameTarget, name: string): RenameResult {
	const file = abs(target.file);
	return fs.existsSync(file) ? RENAME[target.mode](file, name) : "missing";
}

// ── custom domain ────────────────────────────────────────────────────

/** The token every placeholder host in cloudflare.config.ts is built from. */
const DOMAIN_PLACEHOLDER = "YOUR_DOMAIN.COM";

/** A hostname, at least two labels, no scheme and no path. */
const DOMAIN_PATTERN =
	/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function isValidDomain(domain: string): boolean {
	return DOMAIN_PATTERN.test(domain);
}

/**
 * True while the Worker config still carries placeholder hosts. Once a real
 * domain is in place this is false, which is what stops a re-run from
 * overwriting a value someone has already filled in.
 */
export function needsCustomDomain(content: string): boolean {
	return content.includes(DOMAIN_PLACEHOLDER);
}

/**
 * Uncomments the `domains` lines the template ships commented out and puts the
 * given domain in them, along with the matching allowed origins.
 *
 * The lines are shipped commented rather than absent so that this only has to
 * substitute, never invent code — the shape, position and formatting are already
 * correct in the file.
 */
export function wireCustomDomain(content: string, domain: string): string {
	if (!needsCustomDomain(content)) return content;
	return content
		.replace(/^(\s*)\/\/ (domains: \[.*\],)$/gm, "$1$2")
		.replaceAll(DOMAIN_PLACEHOLDER, domain);
}

/** One warning per environment the config file declares no Worker for, or fails to load for. */
export async function checkEnvironments(file: string, required: Environment[]): Promise<string[]> {
	if (!fs.existsSync(file)) return [`${file}: file not found`];
	const warnings: string[] = [];
	for (const environment of required) {
		try {
			const { name } = await loadWorker(file, environment);
			if (!name) warnings.push(`${file}: declares no Worker for ${environment}`);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			warnings.push(`${file}: ${environment} failed to load (${reason})`);
		}
	}
	return warnings;
}

function createFromExample(file: string): CopyResult {
	const target = abs(file);
	if (fs.existsSync(target)) return "skipped";
	if (!fs.existsSync(`${target}.example`)) return "no-template";
	fs.copyFileSync(`${target}.example`, target);
	return "copied";
}

function symbolFor(result: RenameResult | CopyResult): string {
	if (result === "renamed" || result === "copied") return "✓";
	if (result === "skipped") return "·";
	return "✗";
}

// ── steps ────────────────────────────────────────────────────────────

function stepRename(name: string): void {
	console.log("[1/5] Rename project references");
	for (const target of RENAME_TARGETS) {
		const result = applyRename(target, name);
		console.log(`      ${symbolFor(result)} ${target.file} (${result})`);
	}
}

/**
 * Prompts for the domain the deployed API answers on, and binds it. Left
 * unanswered, the Worker keeps its placeholders — and the deploy pipeline
 * refuses to promote an environment it cannot probe, rather than silently
 * serving production from a platform subdomain.
 */
async function stepCustomDomain(): Promise<void> {
	console.log("\n[2/5] Bind a custom domain");
	const file = abs(WORKER_CONFIG);
	if (!fs.existsSync(file)) {
		console.log(`      ✗ ${WORKER_CONFIG} (missing)`);
		return;
	}

	const content = fs.readFileSync(file, "utf-8");
	if (!needsCustomDomain(content)) {
		console.log("      · already configured (re-run leaves it alone)");
		return;
	}

	const domain = await prompt("      Custom domain (e.g. example.com), blank to skip: ");
	if (domain === "") {
		console.log("      · skipped — staging and production keep their placeholder hosts");
		console.log("        Deploys stay blocked until a domain is bound; re-run to set one.");
		return;
	}
	if (!isValidDomain(domain)) {
		console.log(`      ✗ "${domain}" is not a bare hostname — no scheme, no path. Skipped.`);
		return;
	}

	fs.writeFileSync(file, wireCustomDomain(content, domain), "utf-8");
	console.log(`      ✓ api-staging.${domain} and api.${domain} bound as custom domains`);
	console.log(`      ✓ allowed origins set to https://staging.${domain} and https://${domain}`);
}

async function stepVerifyConfig(): Promise<void> {
	console.log("\n[3/5] Verify the Worker's environments");
	const warnings = await checkEnvironments(abs(WORKER_CONFIG), REQUIRED_ENVIRONMENTS);
	if (warnings.length === 0) {
		console.log(`      ✓ ${WORKER_CONFIG} declares ${REQUIRED_ENVIRONMENTS.join(", ")}`);
		return;
	}
	for (const w of warnings) console.log(`      ⚠ ${w}`);
	console.log("      (warn-only — script does not modify the config's structure)");
}

function stepSecretFiles(): void {
	console.log("\n[4/5] Create the local secrets files");
	for (const file of CREATED_FILES) {
		const result = createFromExample(file);
		const detail = result === "copied" ? `from ${file}.example` : result;
		console.log(`      ${symbolFor(result)} ${file} (${detail})`);
	}
}

function stepNextSteps(name: string): void {
	console.log("\n[5/5] Next steps:\n");
	for (const step of NEXT_STEPS) console.log(`  ${step}`);
	console.log(
		`\n✓ Project "${name}" initialized. Re-run anytime — already-applied steps are skipped.`,
	);
}

// ── main ─────────────────────────────────────────────────────────────

async function main(): Promise<void> {
	const name = await prompt("Project name (kebab-case): ");
	if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) {
		console.error("✗ Invalid name. Must be kebab-case (e.g. my-app).");
		process.exit(1);
	}

	console.log(`\n→ Initializing project: ${name}\n`);
	stepRename(name);
	await stepCustomDomain();
	await stepVerifyConfig();
	stepSecretFiles();
	stepNextSteps(name);
	closePrompt();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((err) => {
		console.error(err);
		process.exit(1);
	});
}
