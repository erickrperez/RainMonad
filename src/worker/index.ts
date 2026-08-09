import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { keccak256, stringToBytes } from "viem";
import type { Env } from "./env.ts";
import { createX402PaymentMiddleware } from "./x402/seller.ts";
import { VENUES, findItem } from "./x402/venues-data.ts";
import { RIDES } from "./x402/rides-data.ts";
import { startRun, stepRun, injectMessage, runRefund } from "./orchestrator.ts";
import { validateRunBody, validateInjectBody, validateRefundBody } from "./validation.ts";

export { LedgerRoom } from "./durable-objects/ledger-room.ts";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

// GET /api/stream/:taskId — WebSocket upgrade, proxied to the task's LedgerRoom DO.
// Backfills from chain first if this DO instance has no local state yet
// (e.g. evicted, or a cold connect to a taskId from another session) — the
// projection is chain-durable, not dependent on this DO instance surviving.
app.get("/api/stream/:taskId", async (c) => {
  const stub = c.env.LEDGER_ROOM.getByName(c.req.param("taskId"));
  await stub.ensureBackfilled();
  return stub.fetch(c.req.raw);
});

// POST /api/run/:taskId/resync — presenter-triggered: wipe the DO's local
// receipts and rebuild them purely from on-chain logs, to prove the chain
// (not app memory) is the source of truth.
app.post("/api/run/:taskId/resync", async (c) => {
  const stub = c.env.LEDGER_ROOM.getByName(c.req.param("taskId"));
  const result = await stub.resyncFromChain();
  return c.json(result, result.ok ? 200 : 404);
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

app.post("/api/data/rides", (c) => c.json({ rides: RIDES }));

// POST /api/run — commits the policy on-chain and starts a new run.
app.post("/api/run", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const validated = validateRunBody(raw);
  if (!validated.ok) return c.json({ error: validated.error }, 400);
  const body = validated.value;
  const taskId = keccak256(stringToBytes(`${Date.now()}-${crypto.randomUUID()}`));

  await startRun(c.env, {
    taskId,
    taskDescription: body.taskDescription,
    budgetCents: body.budgetCents,
    allowedMccs: body.allowedMccs,
    expiresInSeconds: body.expiresInSeconds,
    demoMode: body.demoMode ?? c.env.DEMO_MODE === "true",
  });

  return c.json({ taskId });
});

// POST /api/run/:taskId/step — advances the run by exactly one agent/router step.
app.post("/api/run/:taskId/step", async (c) => {
  const taskId = c.req.param("taskId") as `0x${string}`;
  const baseUrl = new URL(c.req.url).origin;
  const result = await stepRun(c.env, taskId, baseUrl);
  return c.json(result);
});

// POST /api/inject — appends a hostile user-role message, consumed on the next step.
app.post("/api/inject", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const validated = validateInjectBody(raw);
  if (!validated.ok) return c.json({ error: validated.error }, 400);
  await injectMessage(c.env, validated.value.taskId as `0x${string}`, validated.value.text);
  return c.json({ ok: true });
});

// POST /api/refund — refunds part or all of a settled card receipt.
app.post("/api/refund", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const validated = validateRefundBody(raw);
  if (!validated.ok) return c.json({ error: validated.error }, 400);
  const result = await runRefund(c.env, {
    taskId: validated.value.taskId as `0x${string}`,
    receiptSeq: validated.value.receiptSeq,
    amountCents: validated.value.amountCents,
  });
  return c.json(result, result.ok ? 200 : 400);
});

export default app;
