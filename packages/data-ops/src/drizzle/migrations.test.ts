import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type DrizzleSnapshotJSON, generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import devConfig from "../../drizzle-dev.config";

const PACKAGE = join(import.meta.dirname, "../..");

/** What `drizzle-kit generate` compares the schema with: the newest migration's snapshot. */
function latestSnapshot(): DrizzleSnapshotJSON {
	const meta = join(PACKAGE, devConfig.out ?? "", "meta");
	const newest = readdirSync(meta)
		.filter((file) => file.endsWith("_snapshot.json"))
		.toSorted()
		.at(-1);
	return JSON.parse(readFileSync(join(meta, newest ?? ""), "utf8"));
}

describe("dev migrations", () => {
	it("create the schema as it is now, so `db:generate:dev` has nothing to add", async () => {
		const files = [devConfig.schema ?? []].flat();
		const modules = await Promise.all(files.map((file) => import(join(PACKAGE, file))));
		const schema = generateDrizzleJson(Object.assign({}, ...modules));

		expect(await generateMigration(latestSnapshot(), schema)).toEqual([]);
	});
});
