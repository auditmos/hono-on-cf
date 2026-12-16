describe("better-auth CLI config", () => {
	beforeEach(() => {
		vi.resetModules();
		vi.stubEnv("DATABASE_HOST", "h");
		vi.stubEnv("DATABASE_USERNAME", "u");
		vi.stubEnv("DATABASE_PASSWORD", "p");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each(["DATABASE_HOST", "DATABASE_USERNAME", "DATABASE_PASSWORD"])(
		"rejects with an InvariantError when %s is unset",
		async (name) => {
			vi.stubEnv(name, "");
			// Imported after resetModules, so it is the class config/auth.ts is loaded with.
			const { InvariantError } = await import("../src/errors");

			const loading = import("./auth");

			await expect(loading).rejects.toBeInstanceOf(InvariantError);
			await expect(loading).rejects.toMatchObject({
				name: "InvariantError",
				message: "Missing required DATABASE_* environment variables",
			});
		},
	);
});
