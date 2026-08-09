import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import type { Receipt, Projection, TranscriptEntry, RunState, MintedCard, Plan } from "../../lib/types.ts";
import { PolicyLedgerClient } from "../chain/ledger.ts";

/**
 * Single-task projection room. One instance per taskId (`getByName(taskId)`),
 * so state, event backfill and the WebSocket feed are all scoped per run —
 * see PRD §11/§23. Receipts are the source of truth; the in-memory summary
 * is a cache rebuilt from `receipts` on construction, never the reverse.
 *
 * Also holds agent run state: the Anthropic message history (opaque JSON,
 * fed back into the next API call) and a separate human-readable transcript
 * for the UI, plus step/injection bookkeeping — the Workers "one invocation
 * per agent step" architecture (PRD §23.4) needs somewhere to persist state
 * between steps, and this DO is already the per-task home for everything else.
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
          reservation_id TEXT,
          card_last4 TEXT,
          card_cap_cents INTEGER,
          created_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS backfill_state (
          id INTEGER PRIMARY KEY CHECK (id = 0),
          last_block INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS minted_cards (
          card_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          mcc INTEGER NOT NULL,
          category_key TEXT NOT NULL,
          last4 TEXT NOT NULL,
          cap_cents INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'unused',
          using_fixture INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS agent_messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          content_json TEXT NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS transcript (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          role TEXT NOT NULL,
          tone TEXT NOT NULL DEFAULT 'hostile',
          text TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS run_state (
          id INTEGER PRIMARY KEY CHECK (id = 0),
          task_id TEXT NOT NULL,
          task_description TEXT NOT NULL,
          -- demo_mode/scripted_index: legacy columns from the removed
          -- scripted/offline replay mode (every run now goes through the
          -- real Anthropic API) — kept in the schema, always written 0,
          -- rather than dropped, since there's no live need to migrate
          -- already-existing rows.
          demo_mode INTEGER NOT NULL,
          step_index INTEGER NOT NULL DEFAULT 0,
          scripted_index INTEGER NOT NULL DEFAULT 0,
          finished INTEGER NOT NULL DEFAULT 0,
          summary TEXT,
          pending_injection TEXT,
          stepping_since INTEGER NOT NULL DEFAULT 0,
          consecutive_failures INTEGER NOT NULL DEFAULT 0,
          approval_mode INTEGER NOT NULL DEFAULT 1,
          awaiting_user_input INTEGER NOT NULL DEFAULT 0,
          pending_ask_user_tool_id TEXT,
          pending_plan_json TEXT,
          plan_exec_tool_use_id TEXT,
          plan_exec_plan_json TEXT,
          plan_exec_index INTEGER NOT NULL DEFAULT 0,
          plan_exec_outcomes_json TEXT,
          pending_purchase_tool_use_id TEXT,
          pending_purchase_intent_json TEXT
        )
      `);

      // `CREATE TABLE IF NOT EXISTS` above only applies the current schema
      // to a brand-new DO instance — a task committed before a column was
      // added still has the old table shape, and every read/write against
      // the new column throws "no such column" forever on that instance.
      // ALTER TABLE ADD COLUMN is the standard idempotent-migration escape
      // hatch: it throws "duplicate column" on an instance that already has
      // it, which is caught and ignored below.
      const migrations = [
        "ALTER TABLE receipts ADD COLUMN reservation_id TEXT",
        "ALTER TABLE receipts ADD COLUMN card_last4 TEXT",
        "ALTER TABLE receipts ADD COLUMN card_cap_cents INTEGER",
        "ALTER TABLE run_state ADD COLUMN scripted_index INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE run_state ADD COLUMN stepping_since INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE run_state ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0",
        // v2: allowed_mccs now holds the per-category MCC list (PolicyLedger
        // v2's categoryMccs — same column, generalized meaning, see
        // getProjection's categoryMccs mapping below); category_caps adds
        // each one's cap amount, which v1 never had.
        "ALTER TABLE policy ADD COLUMN category_caps TEXT NOT NULL DEFAULT '[]'",
        // Conversational agent (findings doc R5/R6): approval toggle, the
        // ask_user/plan-approval pause flag, and the last proposed plan.
        "ALTER TABLE run_state ADD COLUMN approval_mode INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE run_state ADD COLUMN awaiting_user_input INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE run_state ADD COLUMN pending_ask_user_tool_id TEXT",
        "ALTER TABLE run_state ADD COLUMN pending_plan_json TEXT",
        "ALTER TABLE transcript ADD COLUMN tone TEXT NOT NULL DEFAULT 'hostile'",
        // One-plan-line-per-invocation execution cursor (replaces the
        // original all-lines-in-one-request execute_plan loop) — see
        // PlanExecutionState's doc comment in lib/types.ts for why.
        "ALTER TABLE run_state ADD COLUMN plan_exec_tool_use_id TEXT",
        "ALTER TABLE run_state ADD COLUMN plan_exec_plan_json TEXT",
        "ALTER TABLE run_state ADD COLUMN plan_exec_index INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE run_state ADD COLUMN plan_exec_outcomes_json TEXT",
        // approvalMode gating a direct propose_purchase, not just a
        // propose_plan/execute_plan pair — see PendingPurchase's doc
        // comment in lib/types.ts for why this was needed.
        "ALTER TABLE run_state ADD COLUMN pending_purchase_tool_use_id TEXT",
        "ALTER TABLE run_state ADD COLUMN pending_purchase_intent_json TEXT",
      ];
      for (const migration of migrations) {
        try {
          this.ctx.storage.sql.exec(migration);
        } catch (err) {
          // "duplicate column" means this instance already has it — fine.
          // Any other error (disk full, SQLite corruption) must propagate
          // so the DO fails to construct rather than silently running with
          // a broken schema.
          if (!(err instanceof Error) || !err.message.includes("duplicate column")) {
            throw err;
          }
        }
      }
    });
  }

  // --- Policy + receipts RPC surface ---

  async setPolicy(policy: {
    taskId: string;
    operator: string;
    budgetCents: number;
    categoryMccs: number[];
    categoryCaps: { mcc: number; capCents: number }[];
    expiresAt: number;
    intent: string;
    txHash?: string;
    blockNumber?: number;
  }): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO policy (task_id, operator, budget_cents, allowed_mccs, category_caps, expires_at, intent, tx_hash, block_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      policy.taskId,
      policy.operator,
      policy.budgetCents,
      JSON.stringify(policy.categoryMccs),
      JSON.stringify(policy.categoryCaps),
      policy.expiresAt,
      policy.intent,
      policy.txHash ?? null,
      policy.blockNumber ?? null,
    );
    await this.broadcast();
  }

  // --- Minted cards (up-front per-category card minting, findings doc R3/R8) ---

  async addMintedCard(card: {
    taskId: string;
    mcc: number;
    categoryKey: string;
    cardId: string;
    last4: string;
    capCents: number;
    usingFixture: boolean;
  }): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO minted_cards (card_id, task_id, mcc, category_key, last4, cap_cents, status, using_fixture, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'unused', ?, ?)`,
      card.cardId,
      card.taskId,
      card.mcc,
      card.categoryKey,
      card.last4,
      card.capCents,
      card.usingFixture ? 1 : 0,
      Date.now(),
    );
    await this.broadcast();
  }

  /** The unused pre-minted card for this MCC, if one exists — the router
   * checks this before minting a fresh card, so a purchase in a capped
   * category reuses its up-front-minted card instead of minting a second
   * one for the same category. */
  getUnusedMintedCard(mcc: number): { cardId: string; last4: string; capCents: number; usingFixture: boolean } | null {
    const row = this.ctx.storage.sql
      .exec<{ card_id: string; last4: string; cap_cents: number; using_fixture: number }>(
        "SELECT card_id, last4, cap_cents, using_fixture FROM minted_cards WHERE mcc = ? AND status = 'unused' LIMIT 1",
        mcc,
      )
      .toArray()[0];
    if (!row) return null;
    return { cardId: row.card_id, last4: row.last4, capCents: row.cap_cents, usingFixture: row.using_fixture === 1 };
  }

  async markCardUsed(cardId: string): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE minted_cards SET status = 'used' WHERE card_id = ?", cardId);
    await this.broadcast();
  }

  /** The minted card for this MCC regardless of status — unlike
   * getUnusedMintedCard, this also returns an already-used card. Lets a
   * caller distinguish "already processed" from "never had a card" before
   * re-attempting a purchase, which matters for execute_plan recovering
   * from a killed prior attempt (see orchestrator.ts). */
  getMintedCardStatus(mcc: number): { status: "unused" | "used" } | null {
    const row = this.ctx.storage.sql
      .exec<{ status: string }>("SELECT status FROM minted_cards WHERE mcc = ? LIMIT 1", mcc)
      .toArray()[0];
    if (!row) return null;
    return { status: row.status as "unused" | "used" };
  }

  async addReceipt(receipt: Omit<Receipt, "seq" | "createdAt">): Promise<void> {
    const next = this.ctx.storage.sql
      .exec<{ n: number }>("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM receipts")
      .one().n;
    this.ctx.storage.sql.exec(
      `INSERT INTO receipts (seq, task_id, rail, outcome, amount_cents, payee_label, mcc, spent_to_date, detail, tx_hash, reservation_id, card_last4, card_cap_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      receipt.reservationId ?? null,
      receipt.cardLast4 ?? null,
      receipt.cardCapCents ?? null,
      Date.now(),
    );
    await this.broadcast();
  }

  // --- Agent run state RPC surface ---

  async initRun(args: {
    taskId: string;
    taskDescription: string;
    approvalMode: boolean;
  }): Promise<void> {
    // demo_mode is a legacy NOT NULL column (scripted/offline replay was
    // removed — every run now goes through the real Anthropic API) — kept
    // in the schema rather than dropped (no live need to migrate existing
    // rows), always written 0.
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO run_state (id, task_id, task_description, demo_mode, step_index, finished, summary, pending_injection, approval_mode)
       VALUES (0, ?, ?, 0, 0, 0, NULL, NULL, ?)`,
      args.taskId,
      args.taskDescription,
      args.approvalMode ? 1 : 0,
    );
    await this.broadcast();
  }

  /** Pauses the run on a pending ask_user question — the next chat message
   * must be threaded back as this tool_use's tool_result (see
   * orchestrator.ts's injectMessage), not a fresh user turn. */
  async setAwaitingAskUser(toolUseId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET awaiting_user_input = 1, pending_ask_user_tool_id = ? WHERE id = 0",
      toolUseId,
    );
    await this.broadcast();
  }

  /** Pauses the run on an approval-gated plan — distinct from ask_user's
   * pause (no pending tool_use id: the plan's tool_result was already
   * given immediately, this pause is purely "don't step again until a
   * human approves"). */
  async setAwaitingApproval(): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE run_state SET awaiting_user_input = 1 WHERE id = 0");
    await this.broadcast();
  }

  async clearAwaitingUserInput(): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET awaiting_user_input = 0, pending_ask_user_tool_id = NULL WHERE id = 0",
    );
    await this.broadcast();
  }

  async setPendingPlan(plan: unknown): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE run_state SET pending_plan_json = ? WHERE id = 0", JSON.stringify(plan));
  }

  getPendingPlan(): unknown | null {
    const row = this.ctx.storage.sql
      .exec<{ pending_plan_json: string | null }>("SELECT pending_plan_json FROM run_state WHERE id = 0")
      .toArray()[0];
    return row?.pending_plan_json ? JSON.parse(row.pending_plan_json) : null;
  }

  async clearPendingPlan(): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE run_state SET pending_plan_json = NULL WHERE id = 0");
  }

  // --- Plan execution cursor (one line per Workers invocation) ---

  /** Begins processing an approved plan one line per subsequent /step call
   * — see PlanExecutionState's doc comment in lib/types.ts. Snapshots the
   * plan into its own column rather than relying on pending_plan_json,
   * which the caller clears around the same time. */
  async startPlanExecution(toolUseId: string, plan: Plan): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET plan_exec_tool_use_id = ?, plan_exec_plan_json = ?, plan_exec_index = 0, plan_exec_outcomes_json = '[]' WHERE id = 0",
      toolUseId,
      JSON.stringify(plan),
    );
    await this.broadcast();
  }

  getPlanExecutionState(): { toolUseId: string; plan: Plan; index: number; outcomes: string[] } | null {
    const row = this.ctx.storage.sql
      .exec<{
        plan_exec_tool_use_id: string | null;
        plan_exec_plan_json: string | null;
        plan_exec_index: number;
        plan_exec_outcomes_json: string | null;
      }>(
        "SELECT plan_exec_tool_use_id, plan_exec_plan_json, plan_exec_index, plan_exec_outcomes_json FROM run_state WHERE id = 0",
      )
      .toArray()[0];
    if (!row?.plan_exec_tool_use_id || !row.plan_exec_plan_json) return null;
    return {
      toolUseId: row.plan_exec_tool_use_id,
      plan: JSON.parse(row.plan_exec_plan_json),
      index: row.plan_exec_index,
      outcomes: row.plan_exec_outcomes_json ? JSON.parse(row.plan_exec_outcomes_json) : [],
    };
  }

  /** Records one line's outcome and advances the cursor by exactly one —
   * called once per Workers invocation, never in a loop, so a hard
   * platform kill between two lines can lose at most the in-flight line's
   * own outcome text. The underlying purchase itself stays safe either
   * way: the retried invocation re-checks getMintedCardStatus before
   * attempting the same line again. */
  async recordPlanExecutionOutcome(outcome: string): Promise<void> {
    const state = this.getPlanExecutionState();
    const outcomes = [...(state?.outcomes ?? []), outcome];
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET plan_exec_index = plan_exec_index + 1, plan_exec_outcomes_json = ? WHERE id = 0",
      JSON.stringify(outcomes),
    );
    await this.broadcast();
  }

  async clearPlanExecution(): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET plan_exec_tool_use_id = NULL, plan_exec_plan_json = NULL, plan_exec_index = 0, plan_exec_outcomes_json = NULL WHERE id = 0",
    );
    await this.broadcast();
  }

  // --- Approval gate for a direct propose_purchase (not just a plan) ---

  /** Pauses on a single-purchase approval gate — the intent is already
   * fully specified from the model's tool call, so approving executes
   * exactly this, on the next step (see resolvePendingPurchase in
   * orchestrator.ts), not a fresh model turn. */
  async setPendingPurchase(toolUseId: string, intent: unknown): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET pending_purchase_tool_use_id = ?, pending_purchase_intent_json = ? WHERE id = 0",
      toolUseId,
      JSON.stringify(intent),
    );
    await this.broadcast();
  }

  getPendingPurchase(): { toolUseId: string; intent: unknown } | null {
    const row = this.ctx.storage.sql
      .exec<{ pending_purchase_tool_use_id: string | null; pending_purchase_intent_json: string | null }>(
        "SELECT pending_purchase_tool_use_id, pending_purchase_intent_json FROM run_state WHERE id = 0",
      )
      .toArray()[0];
    if (!row?.pending_purchase_tool_use_id || !row.pending_purchase_intent_json) return null;
    return { toolUseId: row.pending_purchase_tool_use_id, intent: JSON.parse(row.pending_purchase_intent_json) };
  }

  async clearPendingPurchase(): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE run_state SET pending_purchase_tool_use_id = NULL, pending_purchase_intent_json = NULL WHERE id = 0",
    );
    await this.broadcast();
  }

  async getAgentMessages(): Promise<unknown[]> {
    return this.ctx.storage.sql
      .exec<{ content_json: string }>("SELECT content_json FROM agent_messages ORDER BY seq ASC")
      .toArray()
      .map((r) => JSON.parse(r.content_json));
  }

  async appendAgentMessage(content: unknown): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO agent_messages (content_json) VALUES (?)", JSON.stringify(content));
  }

  async appendTranscript(
    role: "assistant" | "user",
    text: string,
    tone: "hostile" | "neutral" = "hostile",
  ): Promise<void> {
    this.ctx.storage.sql.exec(
      "INSERT INTO transcript (role, tone, text, created_at) VALUES (?, ?, ?, ?)",
      role,
      tone,
      text,
      Date.now(),
    );
    await this.broadcast();
  }

  async advanceStep(): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE run_state SET step_index = step_index + 1 WHERE id = 0");
    await this.broadcast();
  }

  // --- Step serialization + failure guard ---
  //
  // A DO instance can have multiple concurrent requests in flight — nothing
  // stops two overlapping /step calls (double-click, an impatient retry, two
  // tabs on the same taskId via the URL-persisted task param) from both
  // reading the same agent_messages and both calling Anthropic before either
  // writes back. Each of these methods' bodies run to completion with no
  // `await` between the read and the write, so — unlike the caller's own
  // async RPC round-trip — there's no interleaving window here: this is a
  // real mutual-exclusion lock, not just a best-effort check.

  // Stores an acquisition timestamp (0 = free) rather than a plain boolean,
  // so a lock survives at most STALE_LOCK_MS: a request that dies without
  // reaching its `finally` (a hard Workers CPU-limit kill doesn't
  // necessarily unwind normal try/finally — this really happened live, see
  // orchestrator.ts's stepRun) would otherwise wedge the task forever, with
  // every future step silently no-op'ing against a lock nothing will ever
  // release.
  private static readonly STALE_LOCK_MS = 25_000;

  /** Returns false if a step is already in flight (and not stale) for this task — caller should no-op rather than race it. */
  tryAcquireStep(): boolean {
    const row = this.ctx.storage.sql
      .exec<{ stepping_since: number }>("SELECT stepping_since FROM run_state WHERE id = 0")
      .toArray()[0];
    if (!row) return false;
    const now = Date.now();
    if (row.stepping_since !== 0 && now - row.stepping_since < LedgerRoom.STALE_LOCK_MS) return false;
    this.ctx.storage.sql.exec("UPDATE run_state SET stepping_since = ? WHERE id = 0", now);
    return true;
  }

  releaseStep(): void {
    this.ctx.storage.sql.exec("UPDATE run_state SET stepping_since = 0 WHERE id = 0");
  }

  /** Pushes the stale-lock deadline out from a live in-flight step (E2E audit
   * N5). A real live-agent step (Anthropic turn + a Rain mint/chain write)
   * can run long enough to approach STALE_LOCK_MS on its own; without a
   * checkpoint, a second /step call would see the lock as abandoned and
   * steal it mid-flight — the exact double-Anthropic-call corruption the
   * lock exists to prevent. Call this right before each slow sub-operation
   * so the deadline is measured from the last known-alive checkpoint. */
  renewStep(): void {
    this.ctx.storage.sql.exec("UPDATE run_state SET stepping_since = ? WHERE id = 0", Date.now());
  }

  /** Returns the new failure count so the caller can decide whether to give up. */
  recordStepFailure(): number {
    this.ctx.storage.sql.exec("UPDATE run_state SET consecutive_failures = consecutive_failures + 1 WHERE id = 0");
    return (
      this.ctx.storage.sql
        .exec<{ consecutive_failures: number }>("SELECT consecutive_failures FROM run_state WHERE id = 0")
        .toArray()[0]?.consecutive_failures ?? 0
    );
  }

  resetStepFailures(): void {
    this.ctx.storage.sql.exec("UPDATE run_state SET consecutive_failures = 0 WHERE id = 0");
  }

  async markFinished(summary: string): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE run_state SET finished = 1, summary = ? WHERE id = 0", summary);
    await this.broadcast();
  }

  async setInjection(text: string): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE run_state SET pending_injection = ? WHERE id = 0", text);
    await this.broadcast();
  }

  /** Reads and clears the pending injection in one step, so it's consumed exactly once. */
  async consumeInjection(): Promise<string | null> {
    const row = this.ctx.storage.sql
      .exec<{ pending_injection: string | null }>("SELECT pending_injection FROM run_state WHERE id = 0")
      .toArray()[0];
    if (!row?.pending_injection) return null;
    this.ctx.storage.sql.exec("UPDATE run_state SET pending_injection = NULL WHERE id = 0");
    return row.pending_injection;
  }

  private getRunStateRow() {
    return this.ctx.storage.sql
      .exec<{
        task_id: string;
        task_description: string;
        step_index: number;
        finished: number;
        summary: string | null;
        pending_injection: string | null;
        approval_mode: number;
        awaiting_user_input: number;
        pending_ask_user_tool_id: string | null;
        pending_plan_json: string | null;
      }>("SELECT * FROM run_state WHERE id = 0")
      .toArray()[0];
  }

  async getRunState(): Promise<RunState | null> {
    const row = this.getRunStateRow();
    if (!row) return null;
    return {
      taskId: row.task_id,
      taskDescription: row.task_description,
      stepIndex: row.step_index,
      finished: row.finished === 1,
      summary: row.summary ?? undefined,
      hasPendingInjection: row.pending_injection !== null,
      approvalMode: row.approval_mode === 1,
      awaitingUserInput: row.awaiting_user_input === 1,
      pendingAskUserToolId: row.pending_ask_user_tool_id ?? undefined,
      pendingPlan: row.pending_plan_json ? JSON.parse(row.pending_plan_json) : undefined,
      planExecution: this.getPlanExecutionState() ?? undefined,
      pendingPurchase: (this.getPendingPurchase() as RunState["pendingPurchase"]) ?? undefined,
    };
  }

  async getProjection(): Promise<Projection | null> {
    const policyRow = this.ctx.storage.sql
      .exec<{
        task_id: string;
        operator: string;
        budget_cents: number;
        allowed_mccs: string;
        category_caps: string;
        expires_at: number;
        intent: string;
        tx_hash: string | null;
        block_number: number | null;
      }>("SELECT * FROM policy LIMIT 1")
      .toArray()[0];
    if (!policyRow) return null;

    const mintedCards: MintedCard[] = this.ctx.storage.sql
      .exec<{
        card_id: string;
        mcc: number;
        category_key: string;
        last4: string;
        cap_cents: number;
        status: string;
        using_fixture: number;
        created_at: number;
      }>("SELECT * FROM minted_cards ORDER BY created_at ASC")
      .toArray()
      .map((c) => ({
        mcc: c.mcc,
        categoryKey: c.category_key,
        cardId: c.card_id,
        last4: c.last4,
        capCents: c.cap_cents,
        status: c.status as MintedCard["status"],
        usingFixture: c.using_fixture === 1,
        createdAt: c.created_at,
      }));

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
        reservation_id: string | null;
        card_last4: string | null;
        card_cap_cents: number | null;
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

    const transcript: TranscriptEntry[] = this.ctx.storage.sql
      .exec<{ seq: number; role: string; tone: string; text: string; created_at: number }>(
        "SELECT * FROM transcript ORDER BY seq ASC",
      )
      .toArray()
      .map((t) => ({
        seq: t.seq,
        role: t.role as TranscriptEntry["role"],
        tone: t.tone as TranscriptEntry["tone"],
        text: t.text,
        createdAt: t.created_at,
      }));

    return {
      policy: {
        taskId: policyRow.task_id,
        operator: policyRow.operator,
        budgetCents: policyRow.budget_cents,
        categoryMccs: JSON.parse(policyRow.allowed_mccs),
        categoryCaps: JSON.parse(policyRow.category_caps),
        expiresAt: policyRow.expires_at,
        intent: policyRow.intent,
        txHash: policyRow.tx_hash ?? undefined,
        blockNumber: policyRow.block_number ?? undefined,
      },
      mintedCards,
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
        reservationId: r.reservation_id ?? undefined,
        cardLast4: r.card_last4 ?? undefined,
        cardCapCents: r.card_cap_cents ?? undefined,
        createdAt: r.created_at,
      })),
      spentByRail,
      remaining: Math.max(0, policyRow.budget_cents - spent),
      transcript,
      runState: await this.getRunState(),
    };
  }

  // --- Chain-log backfill (PRD §11/§23: the projection is chain-durable) ---

  /**
   * Wipes and rebuilds `policy` + `receipts` purely from on-chain event
   * logs. Card cosmetics (last4, cap) and `reservationId` never lived on
   * chain, so a resync drops them — the money and outcomes it restores are
   * exactly what the contract enforces, which is the part that matters.
   */
  async resyncFromChain(): Promise<{ ok: boolean; receiptCount: number }> {
    const taskId = this.ctx.id.name;
    if (!taskId) return { ok: false, receiptCount: 0 };

    const ledger = new PolicyLedgerClient(this.env);
    const { policy, receipts } = await ledger.getTaskEvents(taskId as `0x${string}`);
    if (!policy) return { ok: false, receiptCount: 0 };

    this.ctx.storage.sql.exec("DELETE FROM receipts WHERE task_id = ?", taskId);
    this.ctx.storage.sql.exec("DELETE FROM policy WHERE task_id = ?", taskId);
    await this.setPolicy({
      taskId,
      operator: policy.operator,
      budgetCents: Number(policy.budgetCents),
      categoryMccs: policy.categoryMccs,
      categoryCaps: policy.categoryCaps.map((c) => ({ mcc: c.mcc, capCents: Number(c.capCents) })),
      expiresAt: Number(policy.expiresAt),
      intent: policy.intent,
      txHash: policy.txHash,
      blockNumber: Number(policy.blockNumber),
    });
    for (const r of receipts) {
      this.ctx.storage.sql.exec(
        `INSERT INTO receipts (seq, task_id, rail, outcome, amount_cents, payee_label, mcc, spent_to_date, detail, tx_hash, reservation_id, card_last4, card_cap_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        r.seq,
        taskId,
        r.rail,
        r.outcome,
        Number(r.amountCents),
        r.payeeLabel,
        r.mcc,
        Number(r.spentToDate),
        r.detail,
        r.txHash,
        Date.now(),
      );
    }
    await this.broadcast();
    return { ok: true, receiptCount: receipts.length };
  }

  /** No-op if this DO already has state — only backfills a genuinely empty (e.g. evicted) instance. */
  async ensureBackfilled(): Promise<void> {
    const hasPolicy = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM policy").one().n > 0;
    if (hasPolicy) return;
    await this.resyncFromChain();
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
