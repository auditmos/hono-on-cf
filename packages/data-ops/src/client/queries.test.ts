import { drizzle } from "drizzle-orm/pg-proxy";
import { getDb } from "../database/setup";
import { InvariantError } from "../errors";

vi.mock("../database/setup", () => ({
	getDb: vi.fn(),
}));

function stubInsertReturning(rows: unknown[]) {
	const returning = vi.fn().mockResolvedValue(rows);
	const values = vi.fn(() => ({ returning }));
	vi.mocked(getDb).mockReturnValue({
		insert: vi.fn(() => ({ values })),
	} as unknown as ReturnType<typeof getDb>);
}

// Postgres promises no order without ORDER BY: an updated row moves, and a page
// can repeat or skip one. The unique id settles two clients of the same name.
describe("getClients", () => {
	it("reads each page in one fixed order", async () => {
		const statements: string[] = [];
		const db = drizzle(async (sql) => {
			statements.push(sql);
			return { rows: [] };
		});
		vi.mocked(getDb).mockReturnValue(db as unknown as ReturnType<typeof getDb>);
		const { getClients } = await import("./queries");

		await getClients({ limit: 10, offset: 10 });

		const page = statements.find((sql) => sql.includes("limit"));
		expect(page).toMatch(
			/order by "clients"\."surname", "clients"\."name", "clients"\."id" limit \$1 offset \$2$/,
		);
	});
});

describe("createClient", () => {
	beforeEach(() => {
		vi.mocked(getDb).mockReset();
	});

	it("returns the inserted row", async () => {
		const row = { id: "c1", name: "Ada", surname: "Lovelace", email: "ada@example.com" };
		stubInsertReturning([row]);
		const { createClient } = await import("./queries");

		await expect(
			createClient({ name: "Ada", surname: "Lovelace", email: "ada@example.com" }),
		).resolves.toEqual(row);
	});

	it("rejects with an InvariantError when the insert returns no row", async () => {
		stubInsertReturning([]);
		const { createClient } = await import("./queries");

		const creating = createClient({ name: "Ada", surname: "Lovelace", email: "ada@example.com" });

		await expect(creating).rejects.toBeInstanceOf(InvariantError);
		await expect(creating).rejects.toMatchObject({
			name: "InvariantError",
			message: "Failed to create client",
		});
	});
});
