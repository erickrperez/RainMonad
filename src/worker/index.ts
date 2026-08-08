import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { keccak256, stringToBytes } from "viem";
import type { Env } from "./env.ts";
import { createX402PaymentMiddleware } from "./x402/seller.ts";
import { VENUES, findItem } from "./x402/venues-data.ts";
import { startRun, stepRun, injectMessage, runRefund } from "./orchestrator.ts";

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

// POST /api/run — commits the policy on-chain and starts a new run.
app.post("/api/run", async (c) => {
  const body = await c.req.json<{
    taskDescription: string;
    budgetCents: number;
    allowedMccs: number[];
    expiresInSeconds: number;
    demoMode?: boolean;
  }>();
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
  const body = await c.req.json<{ taskId: string; text: string }>();
  await injectMessage(c.env, body.taskId as `0x${string}`, body.text);
  return c.json({ ok: true });
});

// POST /api/refund — refunds part or all of a settled card receipt.
app.post("/api/refund", async (c) => {
  const body = await c.req.json<{ taskId: string; receiptSeq: number; amountCents: number }>();
  const result = await runRefund(c.env, {
    taskId: body.taskId as `0x${string}`,
    receiptSeq: body.receiptSeq,
    amountCents: body.amountCents,
  });
  return c.json(result, result.ok ? 200 : 400);
});

export default app;
