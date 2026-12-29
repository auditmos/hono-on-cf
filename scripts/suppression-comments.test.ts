import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

// `lint:ci` fails on a one-line `biome-ignore` that suppresses nothing. Biome never reports an
// unused suppression of a whole file or of a closed range, so one of those can outlive its reason
// and silence a rule for code added later. Both forms are forbidden.

const ROOT = join(import.meta.dirname, "..");

const SCRIPT_KINDS: Record<string, ts.ScriptKind> = {
	".ts": ts.ScriptKind.TS,
	".mts": ts.ScriptKind.TS,
	".cts": ts.ScriptKind.TS,
	".tsx": ts.ScriptKind.TSX,
	".js": ts.ScriptKind.JS,
	".mjs": ts.ScriptKind.JS,
	".cjs": ts.ScriptKind.JS,
	".jsx": ts.ScriptKind.JSX,
	".json": ts.ScriptKind.JSON,
	".jsonc": ts.ScriptKind.JSON,
};

type Comment = { start: number; text: string };

/** Comments as the TypeScript parser sees them, so a string, a template or JSX text is none. */
function scriptComments(source: string, kind: ts.ScriptKind): Comment[] {
	const file = ts.createSourceFile("probe", source, ts.ScriptTarget.Latest, false, kind);
	const comments: Comment[] = [];
	const visit = (node: ts.Node): void => {
		// JSX text has no comments.
		if (node.kind === ts.SyntaxKind.JsxText) return;
		// A JSDoc node repeats a comment that stands before a token, the end of the file included.
		const children = node.getChildren(file).filter((child) => !ts.isJSDoc(child));
		if (children.length > 0) {
			for (const child of children) visit(child);
			return;
		}
		// What stands between two tokens. At offset 0 this call returns every comment of its text.
		const start = node.getFullStart();
		const trivia = source.slice(start, node.getStart(file));
		for (const { pos, end } of ts.getLeadingCommentRanges(trivia, 0) ?? []) {
			comments.push({ start: start + pos, text: trivia.slice(pos, end) });
		}
	};
	visit(file);
	return comments;
}

// Strings, unquoted urls and escapes come first, so that a comment marker inside one is skipped.
// CSS has no `//` comment, but Biome checks a file that holds one, so it counts here too.
const CSS_TOKEN =
	/"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|(?<![\w-])url\(\s*(?!["'\s])(?:\\[\s\S]|[^)\\])*\)?|\\[\s\S]|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|\/\/.*?(?=\/\*|$)/gim;

function cssComments(source: string): Comment[] {
	return [...source.matchAll(CSS_TOKEN)]
		.map((match) => ({ start: match.index, text: match[0] }))
		.filter(({ text }) => text.startsWith("/"));
}

/** One `path:line: form` for each comment that opens or closes a file or range suppression. */
function forbiddenSuppressions(path: string, source: string): string[] {
	const kind = SCRIPT_KINDS[extname(path)];
	const comments = kind === undefined ? cssComments(source) : scriptComments(source, kind);
	return comments.flatMap(({ start, text }) => {
		const match = /^([/*\s]*)(biome-ignore-(?:all|start|end))/.exec(text);
		if (!match) return [];
		const [, markers = "", form] = match;
		const line = source.slice(0, start + markers.length).split("\n").length;
		return [`${path}:${line}: ${form}`];
	});
}

/** The variables that tie git to one repository, as git itself lists them. */
const REPOSITORY_VARIABLES = execFileSync("git", ["rev-parse", "--local-env-vars"], {
	encoding: "utf8",
})
	.trim()
	.split("\n");

/**
 * Runs git on the repository in `cwd`. In a commit hook git exports GIT_INDEX_FILE, and GIT_DIR in
 * a linked worktree: inherited, they would point every call here at the commit being made.
 */
function git(cwd: string, ...args: string[]): string {
	const env = { ...process.env };
	for (const name of REPOSITORY_VARIABLES) delete env[name];
	return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

/** The check: every file of a type Biome checks that git tracks or would add. */
function checkRepository(root: string): string[] {
	const paths = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
		.split("\0")
		.filter((path) => extname(path) in SCRIPT_KINDS || extname(path) === ".css");
	return paths.flatMap((path) => {
		const source = readIfPresent(join(root, path));
		return source === undefined ? [] : forbiddenSuppressions(path, source);
	});
}

/**
 * What a read answers for an entry that is no file. Git lists a file whose deletion is not staged
 * (ENOENT, or ENOTDIR when its folder is gone too), and another test's probe can vanish meanwhile.
 * It lists a submodule, a nested repository and a link to a folder (EISDIR), and a link to itself
 * (ELOOP).
 */
const NOT_A_FILE = new Set(["ENOENT", "ENOTDIR", "EISDIR", "ELOOP"]);

function readIfPresent(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if (NOT_A_FILE.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
		throw error;
	}
}

const repositories: string[] = [];

// Probes live in a repository of their own: one in this tree would fail the check of this tree.
function repository(files: Record<string, string>): string {
	const dir = mkdtempSync(join(realpathSync(tmpdir()), "suppression-comments-"));
	repositories.push(dir);
	git(dir, "init", "--quiet");
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), content);
	}
	return dir;
}

afterEach(() => {
	for (const dir of repositories.splice(0)) rmSync(dir, { recursive: true });
});

const PROBE = "// biome-ignore-all lint: probe\n";
const RULE = "lint/suspicious/noExplicitAny: probe";
const SCRIPTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const JSONS = [".json", ".jsonc"];
const ALL_TYPES = [...SCRIPTS, ...JSONS, ".css"];

/** Valid content of each type, to put a comment above. */
function body(type: string): string {
	if (type === ".css") return "a {\n\tcolor: red;\n}\n";
	return JSONS.includes(type) ? '{ "a": 1 }\n' : "export const a = 1;\n";
}

describe("a suppression of a whole file or a range", () => {
	describe.each(ALL_TYPES)("in a %s file", (type) => {
		const path = `src/probe${type}`;
		const check = (source: string): string[] => checkRepository(repository({ [path]: source }));

		it.each([
			`// biome-ignore-all ${RULE}`,
			"/* biome-ignore-all lint: probe */",
			"// biome-ignore-all format: probe",
			"/** biome-ignore-all lint: probe */",
			"//biome-ignore-all lint: probe",
			"/// biome-ignore-all lint: probe",
			"// * biome-ignore-all lint: probe",
		])("fails on `%s`, with the file and line", (comment) => {
			expect(check(`\n${comment}\n${body(type)}`)).toEqual([`${path}:2: biome-ignore-all`]);
		});

		it.each([
			["//", ""],
			["/*", " */"],
			["/**", " */"],
		])("fails on both ends of a range written with `%s`", (open, close) => {
			const start = `${open} biome-ignore-start ${RULE}${close}\n`;
			const end = `${open} biome-ignore-end ${RULE}${close}\n`;
			expect(check(start + body(type) + end)).toEqual([
				`${path}:1: biome-ignore-start`,
				`${path}:${start.concat(body(type)).split("\n").length}: biome-ignore-end`,
			]);
		});

		it("names the line of the form when the comment opens on an earlier one", () => {
			expect(check(`/**\n * biome-ignore-all lint: probe\n */\n${body(type)}`)).toEqual([
				`${path}:2: biome-ignore-all`,
			]);
		});

		it("fails on a comment that ends the file or follows code on its line", () => {
			const lines = body(type).trimEnd();
			const count = lines.split("\n").length;
			expect(check(`${lines} /* biome-ignore-all lint: a */\n// biome-ignore-all lint: b`)).toEqual(
				[`${path}:${count}: biome-ignore-all`, `${path}:${count + 1}: biome-ignore-all`],
			);
		});

		it.each([
			`// biome-ignore ${RULE}`,
			`/* biome-ignore ${RULE} */`,
			"// never write biome-ignore-all here",
			"/* why\n * biome-ignore-all lint: not at the beginning of the comment\n */",
		])("passes on `%s`", (comment) => {
			expect(check(`${comment}\n${body(type)}`)).toEqual([]);
		});
	});

	it.each([".tsx", ".jsx", ".js"])("fails on a range in JSX comments in a %s file", (type) => {
		const source = [
			"export const a = (",
			"\t<p>",
			"\t\t{/* biome-ignore-start lint: probe */}",
			"\t\ttext",
			"\t\t{/** biome-ignore-end lint: probe */}",
			"\t</p>",
			");",
			"",
		].join("\n");
		expect(checkRepository(repository({ [`probe${type}`]: source }))).toEqual([
			`probe${type}:3: biome-ignore-start`,
			`probe${type}:5: biome-ignore-end`,
		]);
	});

	it.each([
		["a double-quoted string", "a.ts", 'export const a = "// biome-ignore-all lint: probe";\n'],
		["a single-quoted string", "a.ts", "export const a = '/* biome-ignore-all lint: p */';\n"],
		["a template", "a.ts", `export const a = \`\${1}\n// biome-ignore-all lint: probe\n\`;\n`],
		["a regular expression", "a.ts", "export const a = /[/* biome-ignore-all lint: p */]/;\n"],
		["JSX text", "a.tsx", "export const a = <p>// biome-ignore-all lint: probe</p>;\n"],
		["a JSX attribute", "a.tsx", 'export const a = <p title="// biome-ignore-all lint: p" />;\n'],
		["a JSON string", "a.json", '{ "a": "// biome-ignore-all lint: probe" }\n'],
		["a JSONC string", "a.jsonc", '{ "a": "/* biome-ignore-all lint: probe */" }\n'],
		["a CSS string", "a.css", 'a::before { content: "/* biome-ignore-all lint: probe */"; }\n'],
		["a single-quoted CSS string", "a.css", "a::before { content: '// biome-ignore-all'; }\n"],
		["a CSS url", "a.css", "a { background: url(//biome-ignore-all/a.png); }\n"],
	])("passes on the text inside %s", (_case, path, source) => {
		expect(checkRepository(repository({ [path]: source }))).toEqual([]);
	});

	it("is looked for in tracked and untracked files, not in ignored or deleted ones", () => {
		const source = "// biome-ignore-all lint: probe\n";
		const dir = repository({
			".gitignore": "ignored.ts\n",
			"ignored.ts": source,
			"tracked.ts": source,
			"deleted.ts": source,
			"notes.md": source,
		});
		git(dir, "add", ".");
		rmSync(join(dir, "deleted.ts"));
		writeFileSync(join(dir, "untracked żółw.ts"), source);
		expect(checkRepository(dir).sort()).toEqual([
			"tracked.ts:1: biome-ignore-all",
			"untracked żółw.ts:1: biome-ignore-all",
		]);
	});

	it.each<[string, string, (dir: string) => void]>([
		[
			"an untracked nested repository",
			"lib.js",
			(dir) => {
				mkdirSync(join(dir, "lib.js"));
				git(join(dir, "lib.js"), "init", "--quiet");
				writeFileSync(join(dir, "lib.js", "inner.ts"), PROBE);
			},
		],
		[
			"a submodule",
			"vendor.js",
			(dir) => {
				mkdirSync(join(dir, "vendor.js"));
				writeFileSync(join(dir, "vendor.js", "inner.ts"), PROBE);
				git(dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},vendor.js`);
			},
		],
		[
			"a symbolic link to a directory",
			"link.ts",
			(dir) => {
				mkdirSync(join(dir, "folder"));
				symlinkSync("folder", join(dir, "link.ts"));
			},
		],
		["a dangling symbolic link", "link.ts", (dir) => symlinkSync("gone", join(dir, "link.ts"))],
		["a symbolic link to itself", "link.ts", (dir) => symlinkSync("link.ts", join(dir, "link.ts"))],
		[
			"a tracked file whose folder is now a file",
			"folder/a.ts",
			(dir) => {
				mkdirSync(join(dir, "folder"));
				writeFileSync(join(dir, "folder/a.ts"), PROBE);
				git(dir, "add", ".");
				rmSync(join(dir, "folder"), { recursive: true });
				writeFileSync(join(dir, "folder"), "");
			},
		],
	])("skips %s, and still reports the file beside it", (_case, entry, create) => {
		const dir = repository({ "ok.ts": PROBE });
		create(dir);
		// Git lists the entry, so the check does meet it.
		expect(git(dir, "ls-files", "--cached", "--others")).toMatch(new RegExp(`^${entry}/?$`, "m"));
		expect(checkRepository(dir)).toEqual(["ok.ts:1: biome-ignore-all"]);
	});

	it("stands in no file of this repository: use a one-line `biome-ignore` instead", () => {
		expect(checkRepository(ROOT)).toEqual([]);
	});
});

// A commit hook runs with git's own variables set, and they outrank the working directory: a probe
// staged under them lands in the commit being made.
describe("git, with the variables of another repository inherited", () => {
	const inherited: Array<[string, (other: string) => Record<string, string>]> = [
		["GIT_DIR", (other) => ({ GIT_DIR: join(other, ".git") })],
		["GIT_WORK_TREE", (other) => ({ GIT_WORK_TREE: other })],
		["GIT_INDEX_FILE", (other) => ({ GIT_INDEX_FILE: join(other, ".git/index") })],
		["GIT_OBJECT_DIRECTORY", (other) => ({ GIT_OBJECT_DIRECTORY: join(other, ".git/objects") })],
		[
			"GIT_ALTERNATE_OBJECT_DIRECTORIES",
			(other) => ({ GIT_ALTERNATE_OBJECT_DIRECTORIES: join(other, ".git/objects") }),
		],
		["GIT_COMMON_DIR", (other) => ({ GIT_COMMON_DIR: join(other, ".git") })],
		["GIT_CONFIG", (other) => ({ GIT_CONFIG: join(other, ".git/config") })],
		["GIT_GRAFT_FILE", (other) => ({ GIT_GRAFT_FILE: join(other, ".git/info/grafts") })],
		["GIT_SHALLOW_FILE", (other) => ({ GIT_SHALLOW_FILE: join(other, ".git/shallow") })],
		["GIT_PREFIX", () => ({ GIT_PREFIX: "src/" })],
		[
			"core.worktree in GIT_CONFIG_COUNT",
			(other) => ({
				GIT_CONFIG_COUNT: "1",
				GIT_CONFIG_KEY_0: "core.worktree",
				GIT_CONFIG_VALUE_0: other,
			}),
		],
		[
			"GIT_DIR and GIT_INDEX_FILE, as in the hook of a linked worktree",
			(other) => ({ GIT_DIR: join(other, ".git"), GIT_INDEX_FILE: join(other, ".git/index") }),
		],
	];
	const sites = ["repository()", "git add", "checkRepository()"] as const;

	const state = (dir: string): string[] => [
		git(dir, "ls-files", "--stage"),
		git(dir, "status", "--porcelain"),
	];

	/** What the three call sites give, with the variables set for one of them alone. */
	const run = (site?: (typeof sites)[number], variables: Record<string, string> = {}) => {
		const at = <T>(name: (typeof sites)[number], call: () => T): T => {
			if (name !== site) return call();
			for (const [key, value] of Object.entries(variables)) vi.stubEnv(key, value);
			try {
				return call();
			} finally {
				vi.unstubAllEnvs();
			}
		};
		const dir = at("repository()", () => repository({ "tracked.ts": PROBE }));
		at("git add", () => git(dir, "add", "."));
		writeFileSync(join(dir, "untracked.ts"), PROBE);
		const found = at("checkRepository()", () => checkRepository(dir));
		return { found: found.sort(), state: state(dir) };
	};

	describe.each(inherited)("%s", (_name, variables) => {
		it.each(sites)("changes nothing for %s", (site) => {
			const other = repository({ "other.ts": "export const other = 1;\n" });
			git(other, "add", ".");
			const before = state(other);
			const expected = run();
			expect(expected.found).toEqual([
				"tracked.ts:1: biome-ignore-all",
				"untracked.ts:1: biome-ignore-all",
			]);
			expect(run(site, variables(other))).toEqual(expected);
			expect(state(other)).toEqual(before);
		});
	});
});
