export type Rail = "X402" | "CARD";
export type Outcome = "APPROVED" | "DECLINED" | "SETTLED" | "REFUNDED";

export interface CategoryCap {
  mcc: number;
  capCents: number;
}

export interface Policy {
  taskId: string;
  operator: string;
  budgetCents: number;
  /** MCCs with an explicit per-category cap (PolicyLedger v2). Empty =
   * category-unrestricted, single flat budget — the original lunch-demo
   * mode, unchanged. Non-empty = a per-category whitelist+sub-budget; see
   * categoryCaps for each one's amount. */
  categoryMccs: number[];
  categoryCaps: CategoryCap[];
  expiresAt: number;
  intent: string;
  txHash?: string;
  blockNumber?: number;
}

export interface PlanLine {
  mcc: number;
  categoryKey: string;
  itemId: string;
  itemName: string;
  rating: number;
  priceCents: number;
  priceLabel: string;
}

/** The deterministic in-code planner's output (findings doc R5.4) — one
 * line per category that had an affordable candidate, highest-rated first
 * within that category's cap and the remaining aggregate budget. A
 * category with no affordable candidate is skipped, not force-fit. */
export interface Plan {
  lines: PlanLine[];
  totalCents: number;
  skippedCategories: { mcc: number; categoryKey: string; reason: string }[];
}

export type MintedCardStatus = "unused" | "used";

/** A category's up-front-minted scoped card (findings doc R3/R8) — exists
 * independently of any receipt, since it's minted at policy-commit time
 * before any purchase happens. Card faces render from this, not from
 * receipts, so a category's card is visible before it's ever spent. */
export interface MintedCard {
  mcc: number;
  categoryKey: string;
  cardId: string;
  last4: string;
  capCents: number;
  status: MintedCardStatus;
  /** Which driver minted this card (real Rain sandbox vs the offline
   * fixture, PRD §16.4 kill switch) — a fixture card id doesn't exist in
   * real Rain and vice versa, so reusing this card for authorize/settle
   * must go back through the same driver that minted it. */
  usingFixture: boolean;
  createdAt: number;
}

export interface Receipt {
  seq: number;
  taskId: string;
  rail: Rail;
  outcome: Outcome;
  amountCents: number;
  payeeLabel: string;
  mcc: number;
  spentToDate: number;
  detail: string;
  txHash?: string;
  reservationId?: string;
  /** CARD rail only: last 4 of the scoped card minted for this purchase. */
  cardLast4?: string;
  /** CARD rail only: the card's mint cap in cents (hold ceiling is 1.2x this, per Rain). */
  cardCapCents?: number;
  createdAt: number;
}

export interface TranscriptEntry {
  seq: number;
  role: "assistant" | "user";
  /** Only meaningful for role "user": "hostile" is the original
   * adversarial-injection demo beat (styled as an attack in the UI);
   * "neutral" is a legitimate conversational reply (answering ask_user, a
   * plan approval) that happens to share the same role/thread but isn't an
   * attack and shouldn't read as one. */
  tone: "hostile" | "neutral";
  text: string;
  createdAt: number;
}

export interface RunState {
  taskId: string;
  taskDescription: string;
  demoMode: boolean;
  stepIndex: number;
  /** Position in the scripted lunch sequence, independent of `stepIndex` — an
   * injected turn consumes a stepIndex slot but must NOT advance this, or
   * the scripted purchase it interrupted would be skipped rather than
   * resumed on the next turn. */
  scriptedIndex: number;
  finished: boolean;
  summary?: string;
  hasPendingInjection: boolean;
  /** Per-run toggle (findings doc R6): ON makes any real money-moving
   * proposal wait for explicit user approval before it executes — both a
   * multi-category propose_plan (before execute_plan may run) and a
   * direct propose_purchase (a single-category run typically never calls
   * propose_plan at all, so gating only the plan path would silently make
   * this toggle a no-op whenever the model takes the direct-purchase
   * route — found live: a single-category run settled immediately despite
   * approvalMode being on). OFF lets the model proceed straight to
   * executing either kind of proposal on its own next turn. */
  approvalMode: boolean;
  /** True when the run is paused waiting for a human — an unanswered
   * ask_user question, an approval-gated plan, or an approval-gated single
   * purchase, all awaiting the "approve" action. While true, stepRun
   * no-ops rather than calling the model again (the message history would
   * be incomplete/premature). */
  awaitingUserInput: boolean;
  /** Set only while awaitingUserInput is true because of ask_user
   * specifically (not a plan-approval pause) — the next chat message must
   * be threaded back as this tool_use's tool_result, not a fresh user
   * turn, or the pending tool_use is left unpaired (see agent.ts's
   * disable_parallel_tool_use comment for what that breaks). */
  pendingAskUserToolId?: string;
  /** The last plan propose_plan computed, kept so execute_plan (a
   * separate turn, possibly after a human approval click) can act on it
   * without recomputing against possibly-changed catalog data mid-run. */
  pendingPlan?: Plan;
  /** Set while execute_plan is being processed one line per Workers
   * invocation, instead of looping through every line inside a single
   * request — the latter chained multiple external calls (chain write +
   * Rain call, per line) into one invocation and caused three separate
   * live production bugs (a stale-lock race, a finalize-throw-after-
   * settlement receipt loss, and non-idempotency against a hard platform
   * kill mid-loop — see .ai_context/History.md 2026-08-09). Present from
   * the first line through the last; stepRunLocked checks this before it
   * would otherwise call the model again, since the execute_plan tool_use
   * is persisted without its tool_result until every line is done. */
  planExecution?: PlanExecutionState;
  /** Set while a direct propose_purchase proposal is paused on the
   * approval gate — the intent is already fully specified from the
   * model's tool call, so approving executes exactly that on the next
   * step rather than re-engaging the model (which could otherwise
   * reconsider and propose something different from what the user
   * actually saw and approved). Mutually exclusive with planExecution:
   * a run only ever has one or the other pending at a time. */
  pendingPurchase?: PendingPurchase;
}

export interface PendingPurchase {
  /** The propose_purchase tool_use id this will eventually pair a
   * tool_result to, once approved and executed. */
  toolUseId: string;
  intent: Intent;
}

export interface PlanExecutionState {
  /** The execute_plan tool_use id this execution will eventually pair a
   * tool_result to — deferred, not immediate, the same pattern ask_user
   * already uses for a pause that spans multiple Workers invocations. */
  toolUseId: string;
  /** Snapshotted at execution start, not re-read from pendingPlan — the
   * pending-plan slot is cleared immediately (belt-and-suspenders against
   * a stale-lock race duplicate-invoking execute_plan), so this is the
   * only remaining record of which lines to run. */
  plan: Plan;
  /** Index of the next line to process. */
  index: number;
  /** One human-readable outcome string per line already processed, in
   * order — joined into the final tool_result once index reaches
   * plan.lines.length. */
  outcomes: string[];
}

export interface Projection {
  policy: Policy;
  receipts: Receipt[];
  mintedCards: MintedCard[];
  spentByRail: { x402: number; card: number };
  remaining: number;
  transcript: TranscriptEntry[];
  runState: RunState | null;
}

export type Intent =
  | { kind: "fetch_priced_data"; url: string; reason: string }
  | {
      kind: "purchase";
      merchantName: string;
      mcc: number;
      amountCents: number;
      reason: string;
    };
