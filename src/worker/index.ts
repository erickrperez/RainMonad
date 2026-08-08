import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { Env } from "./env.ts";
import { createX402PaymentMiddleware } from "./x402/seller.ts";
import { VENUES, findItem } from "./x402/venues-data.ts";

export { LedgerRoom } from "./durable-objects/ledger-room.ts";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

// GET /api/stream/:taskId — WebSocket upgrade, proxied to the task's LedgerRoom DO.
app.get("/api/stream/:taskId", async (c) => {
  const stub = c.env.LEDGER_ROOM.getByName(c.req.param("taskId"));
  return stub.fetch(c.req.raw);
});

// The x402 resource server is expensive to construct (facilitator sync) and
// stable per deployment, so build it once per isolate and reuse it — Workers
// isolates persist across requests until recycled.
let x402Middleware: MiddlewareHandler<{ Bindings: Env }> | null = null;
app.use("/api/data/*", async (c, next) => {
  x402Middleware ??= createX402PaymentMiddleware(c.env);
  return x402Middleware(c, next);
});

app.post("/api/data/venues", (c) => c.json({ venues: VENUES }));

app.post("/api/data/dietary", async (c) => {
  const body = await c.req
    .json<{ venueId?: string; itemName?: string }>()
    .catch(() => ({}) as { venueId?: string; itemName?: string });
  if (!body.venueId || !body.itemName) {
    return c.json({ error: "venueId and itemName are required" }, 400);
  }
  const found = findItem(body.venueId, body.itemName);
  if (!found) return c.json({ error: "item not found" }, 404);
  return c.json({ dietary: found.item.dietary });
});

// Remaining routes (run, inject, refund) land with the router and agent-loop
// milestones — see PRD §9, §10, §13.

export default app;
