import { zValidator } from "@hono/zod-validator";
import {
	ClientCreateRequestSchema,
	ClientUpdateRequestSchema,
	IdParamSchema,
	PaginationRequestSchema,
} from "@repo/data-ops/client";
import { unwrap } from "@repo/data-ops/errors";
import { Hono } from "hono";
import { requireAuth } from "../middleware/require-auth";
import * as clientService from "../services/client-service";

const clients = new Hono<{ Bindings: Env }>();

clients.get("/", zValidator("query", PaginationRequestSchema), async (c) => {
	const query = c.req.valid("query");
	return c.json(unwrap(await clientService.getClients(query)), 200);
});

clients.get("/:id", requireAuth(), zValidator("param", IdParamSchema), async (c) => {
	const { id } = c.req.valid("param");
	return c.json(unwrap(await clientService.getClientById(id)), 200);
});

clients.post("/", requireAuth(), zValidator("json", ClientCreateRequestSchema), async (c) => {
	const data = c.req.valid("json");
	return c.json(unwrap(await clientService.createClient(data)), 201);
});

clients.put(
	"/:id",
	requireAuth(),
	zValidator("param", IdParamSchema),
	zValidator("json", ClientUpdateRequestSchema),
	async (c) => {
		const { id } = c.req.valid("param");
		const data = c.req.valid("json");
		return c.json(unwrap(await clientService.updateClient(id, data)), 200);
	},
);

clients.delete("/:id", requireAuth(), zValidator("param", IdParamSchema), async (c) => {
	const { id } = c.req.valid("param");
	unwrap(await clientService.deleteClient(id));
	return c.body(null, 204);
});

export default clients;
