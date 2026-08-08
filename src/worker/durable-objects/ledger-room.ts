import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import type { Receipt, Projection } from "../../lib/types.ts";

/**
 * Single-task projection room. One instance per taskId (`getByName(taskId)`),
 * so state, event backfill and the WebSocket feed are all scoped per run —
 * see PRD §11/§23. Receipts are the source of truth; the in-memory summary
 * is a cache rebuilt from `receipts` on construction, never the reverse.
 */
export class LedgerRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS policy (
          task_id TEXT PRIMARY KEY,
          operator TEXT NOT NULL,
          budget_cents INTEGER NOT NULL,
          allowed_mccs TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          intent TEXT NOT NULL,
          tx_hash TEXT,
          block_number INTEGER
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS receipts (
          seq INTEGER PRIMARY KEY,
          task_id TEXT NOT NULL,
          rail TEXT NOT NULL,
          outcome TEXT NOT NULL,
          amount_cents INTEGER NOT NULL,
          payee_label TEXT NOT NULL,
          mcc INTEGER NOT NULL,
          spent_to_date INTEGER NOT NULL,
          detail TEXT NOT NULL,
          tx_hash TEXT,
          created_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS backfill_state (
          id INTEGER PRIMARY KEY CHECK (id = 0),
          last_block INTEGER NOT NULL
        )
      `);
    });
  }

  // --- RPC surface, called from Hono routes in ../index.ts ---

  async setPolicy(policy: {
    taskId: string;
    operator: string;
    budgetCents: number;
    allowedMccs: number[];
    expiresAt: number;
    intent: string;
    txHash?: string;
    blockNumber?: number;
  }): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO policy (task_id, operator, budget_cents, allowed_mccs, expires_at, intent, tx_hash, block_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      policy.taskId,
      policy.operator,
      policy.budgetCents,
      JSON.stringify(policy.allowedMccs),
      policy.expiresAt,
      policy.intent,
      policy.txHash ?? null,
      policy.blockNumber ?? null,
    );
    await this.broadcast();
  }

  async addReceipt(receipt: Omit<Receipt, "seq" | "createdAt">): Promise<void> {
    const next = this.ctx.storage.sql
      .exec<{ n: number }>("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM receipts")
      .one().n;
    this.ctx.storage.sql.exec(
      `INSERT INTO receipts (seq, task_id, rail, outcome, amount_cents, payee_label, mcc, spent_to_date, detail, tx_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      next,
      receipt.taskId,
      receipt.rail,
      receipt.outcome,
      receipt.amountCents,
      receipt.payeeLabel,
      receipt.mcc,
      receipt.spentToDate,
      receipt.detail,
      receipt.txHash ?? null,
      Date.now(),
    );
    await this.broadcast();
  }

  async getProjection(): Promise<Projection | null> {
    const policyRow = this.ctx.storage.sql
      .exec<{
        task_id: string;
        operator: string;
        budget_cents: number;
        allowed_mccs: string;
        expires_at: number;
        intent: string;
        tx_hash: string | null;
        block_number: number | null;
      }>("SELECT * FROM policy LIMIT 1")
      .toArray()[0];
    if (!policyRow) return null;

    const receipts = this.ctx.storage.sql
      .exec<{
        seq: number;
        task_id: string;
        rail: string;
        outcome: string;
        amount_cents: number;
        payee_label: string;
        mcc: number;
        spent_to_date: number;
        detail: string;
        tx_hash: string | null;
        created_at: number;
      }>("SELECT * FROM receipts ORDER BY seq ASC")
      .toArray();

    const spentByRail = { x402: 0, card: 0 };
    let spent = 0;
    for (const r of receipts) {
      if (r.outcome === "SETTLED") {
        spent += r.amount_cents;
        if (r.rail === "X402") spentByRail.x402 += r.amount_cents;
        if (r.rail === "CARD") spentByRail.card += r.amount_cents;
      } else if (r.outcome === "REFUNDED") {
        spent = Math.max(0, spent - r.amount_cents);
        if (r.rail === "CARD") spentByRail.card = Math.max(0, spentByRail.card - r.amount_cents);
        if (r.rail === "X402") spentByRail.x402 = Math.max(0, spentByRail.x402 - r.amount_cents);
      }
    }

    return {
      policy: {
        taskId: policyRow.task_id,
        operator: policyRow.operator,
        budgetCents: policyRow.budget_cents,
        allowedMccs: JSON.parse(policyRow.allowed_mccs),
        expiresAt: policyRow.expires_at,
        intent: policyRow.intent,
        txHash: policyRow.tx_hash ?? undefined,
        blockNumber: policyRow.block_number ?? undefined,
      },
      receipts: receipts.map((r) => ({
        seq: r.seq,
        taskId: r.task_id,
        rail: r.rail as Receipt["rail"],
        outcome: r.outcome as Receipt["outcome"],
        amountCents: r.amount_cents,
        payeeLabel: r.payee_label,
        mcc: r.mcc,
        spentToDate: r.spent_to_date,
        detail: r.detail,
        txHash: r.tx_hash ?? undefined,
        createdAt: r.created_at,
      })),
      spentByRail,
      remaining: Math.max(0, policyRow.budget_cents - spent),
    };
  }

  // --- WebSocket hibernation (live feed for the dashboard) ---

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    const projection = await this.getProjection();
    pair[1].send(JSON.stringify({ type: "projection", data: projection }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    ws.close(code, reason);
  }

  private async broadcast(): Promise<void> {
    const projection = await this.getProjection();
    const payload = JSON.stringify({ type: "projection", data: projection });
    for (const ws of this.ctx.getWebSockets()) {
      ws.send(payload);
    }
  }
}
