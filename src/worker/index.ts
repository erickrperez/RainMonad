import { Hono } from "hono";
import type { Env } from "./env";

export { LedgerRoom } from "./durable-objects/ledger-room";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

// GET /api/stream/:taskId — WebSocket upgrade, proxied to the task's LedgerRoom DO.
app.get("/api/stream/:taskId", async (c) => {
  const stub = c.env.LEDGER_ROOM.getByName(c.req.param("taskId"));
  return stub.fetch(c.req.raw);
});

// Remaining routes (run, inject, refund, data/venues) land with the router
// and agent-loop milestones — see PRD §9, §10, §13.

export default app;
