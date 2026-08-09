// The router — the only component that touches money (PRD §9). The LLM
// never calls Rain or x402 directly; it emits Intents, and this module
// decides the rail, executes, and receipts every outcome.
import type { Intent, Rail, Outcome } from "../lib/types.ts";
import { PolicyLedgerClient, type LedgerConfig } from "./chain/ledger.ts";
import { buildSessionId } from "./rain/session.ts";
import * as rainLive from "./rain/client.ts";
import * as rainFixtures from "./rain/fixtures.ts";
import type { RainConfig, ScopedCard, AuthorizeResult } from "./rain/client.ts";

interface RainDriver {
  mintScopedCard: (config: RainConfig, args: Parameters<typeof rainLive.mintScopedCard>[1]) => Promise<ScopedCard>;
  authorize: (config: RainConfig, args: Parameters<typeof rainLive.authorize>[1]) => Promise<AuthorizeResult>;
  settle: (
    config: RainConfig,
    args: Parameters<typeof rainLive.settle>[1],
  ) => ReturnType<typeof rainLive.settle>;
}
import { getX402FetchClient, type BuyerConfig } from "./x402/buyer.ts";
import { decodePaymentResponseHeader } from "@x402/core/http";

export interface RouterConfig extends LedgerConfig, BuyerConfig {
  RAIN_BASE_URL: string;
  RAIN_API_KEY: string;
  RAIN_USER_ID: string;
  RAIN_CONTRACT_ID: string;
  RAIN_LIVE_MINT: string; // "true" -> live Rain sandbox; "false" or a live-call failure -> fixtures.ts
  ROUTER_LOCAL_PREBLOCK: string; // "true" | "false" — see handlePurchase
}

export interface ReceiptInput {
  rail: Rail;
  outcome: Outcome;
  amountCents: number;
  payeeLabel: string;
  mcc: number;
  spentToDate: number;
  detail: string;
  txHash?: string;
  reservationId?: string;
  cardLast4?: string;
  cardCapCents?: number;
}

export interface RouterDeps {
  config: RouterConfig;
  ledger: PolicyLedgerClient;
  taskId: `0x${string}`;
  /** Origin to resolve relative fetch_priced_data URLs against (the Worker's own deployment). */
  baseUrl: string;
  /**
   * Fetch implementation for reaching the seller routes. On Workers this
   * MUST be a service-binding fetch (env.SELF.fetch), not global fetch —
   * a same-zone fetch() to our own workers.dev URL doesn't loop back
   * through the Worker's handler. Defaults to global fetch for Node
   * scripts/tests, which have no such same-zone quirk.
   */
  fetcher?: typeof fetch;
  /** Persists a receipt into the task's live projection (LedgerRoom DO). */
  onReceipt: (receipt: ReceiptInput) => Promise<void>;
  /** The unused up-front-minted card for this MCC, if this policy has a
   * per-category cap on it (findings doc R3/R4.3) — a purchase in a capped
   * category reuses this card instead of minting a fresh one. */
  getUnusedMintedCard: (
    mcc: number,
  ) => Promise<{ cardId: string; last4: string; capCents: number; usingFixture: boolean } | null>;
  markCardUsed: (cardId: string) => Promise<void>;
}

function rainConfig(config: RouterConfig): RainConfig {
  return { baseUrl: config.RAIN_BASE_URL, apiKey: config.RAIN_API_KEY };
}

export interface MintedCategoryCard {
  mcc: number;
  categoryKey: string;
  cardId: string;
  last4: string;
  capCents: number;
  usingFixture: boolean;
}

/** Mints one scoped card per category cap, up front at policy-commit time
 * (findings doc R3/R4.3/R8) — each card is scoped to that category's single
 * MCC and sized so Rain's 1.2x hold ceiling can never exceed the category's
 * cap, mirroring the single-purchase sizing in runCardLifecycle but against
 * the category cap instead of a specific purchase amount (unknown yet, up
 * front). A cap that floors to 0 under the 1.2x division mints no card for
 * that category — the same "0-cap declines locally" logic runCardLifecycle
 * applies per-purchase applies here per-category instead. One category's
 * mint failure doesn't block the others. */
export async function mintCategoryCards(
  config: RouterConfig,
  args: {
    taskId: `0x${string}`;
    categoryCaps: { mcc: number; capCents: number }[];
    categoryKeyForMcc: (mcc: number) => string;
    expiresAt: bigint;
  },
): Promise<MintedCategoryCard[]> {
  const rc = rainConfig(config);
  const minted: MintedCategoryCard[] = [];

  for (const cap of args.categoryCaps) {
    const cardCapCents = Math.floor(cap.capCents / 1.2);
    if (cardCapCents <= 0) continue;

    const { sessionId } = await buildSessionId();
    const mintArgs = {
      userId: config.RAIN_USER_ID,
      sessionId,
      amountInUSDCents: cardCapCents,
      allowedMccs: [cap.mcc],
      expiresAt: new Date(Number(args.expiresAt) * 1000).toISOString(),
      idempotencyKey: `${args.taskId}-category-${cap.mcc}`,
    };

    let driver: RainDriver = config.RAIN_LIVE_MINT === "true" ? rainLive : rainFixtures;
    let usingFixture = driver === rainFixtures;
    let card: ScopedCard;
    try {
      card = await driver.mintScopedCard(rc, mintArgs);
    } catch (err) {
      if (usingFixture) throw err;
      driver = rainFixtures;
      usingFixture = true;
      card = await driver.mintScopedCard(rc, mintArgs);
    }

    minted.push({
      mcc: cap.mcc,
      categoryKey: args.categoryKeyForMcc(cap.mcc),
      cardId: card.id,
      last4: card.last4,
      capCents: cardCapCents,
      usingFixture,
    });
  }

  return minted;
}

export async function routeIntent(deps: RouterDeps, intent: Intent): Promise<void> {
  const policy = await deps.ledger.getPolicy(deps.taskId);
  const nowSec = BigInt(Math.floor(Date.now() / 1000));

  if (nowSec > policy.expiresAt) {
    await deps.onReceipt({
      rail: intent.kind === "purchase" ? "CARD" : "X402",
      outcome: "DECLINED",
      amountCents: intent.kind === "purchase" ? intent.amountCents : 0,
      payeeLabel: intent.kind === "purchase" ? intent.merchantName : intent.url,
      mcc: intent.kind === "purchase" ? intent.mcc : 0,
      spentToDate: Number(policy.spentCents),
      detail: "policy_expired",
    });
    return;
  }

  if (intent.kind === "purchase") {
    await handlePurchase(deps, intent, policy);
  } else {
    await handleFetchPricedData(deps, intent, policy);
  }
}

type Policy = Awaited<ReturnType<PolicyLedgerClient["getPolicy"]>>;

/** Classifies why reserve() reverted/failed into a receipt-visible detail
 * string, from viem's error message (the same string-matching approach
 * already established for ReservationNotActive's retry check, see
 * runCardLifecycle below). Every reserve() catch block used to hardcode
 * "budget_exceeded" regardless of cause — harmless for the common case
 * (an actual aggregate BudgetExceeded revert) but actively misleading for
 * the others: a category's own cap (CategoryBudgetExceeded) reads as if
 * the whole task were out of money rather than just that one category
 * (relevant now that a multi-category plan should keep trying other
 * categories after one declines), and a genuine RPC/network failure reads
 * as a real on-chain decline when nothing was actually evaluated on chain
 * at all. Matches PolicyLedger.sol's actual revert names 1:1. */
function classifyReserveError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("CategoryBudgetExceeded")) return "category_budget_exceeded";
  if (message.includes("BudgetExceeded")) return "budget_exceeded";
  if (message.includes("PolicyExpired")) return "policy_expired";
  if (message.includes("PolicyNotFound")) return "policy_not_found";
  if (message.includes("NotOperator")) return "not_operator";
  return `reserve_failed: ${message.slice(0, 200)}`;
}

async function handlePurchase(
  deps: RouterDeps,
  intent: Extract<Intent, { kind: "purchase" }>,
  policy: Policy,
): Promise<void> {
  const remainingCents = policy.budgetCents - policy.spentCents - policy.reservedCents;
  const mccAllowed = policy.categoryMccs.length === 0 || policy.categoryMccs.includes(intent.mcc);

  // ROUTER_LOCAL_PREBLOCK is a debugging escape hatch only. The demo-critical
  // rule (PRD §9) is: an MCC violation must always reach Rain so the card
  // network — not our own code — is the thing that declines it. Only a pure
  // budget violation on an otherwise-allowed MCC short-circuits locally,
  // since reserve() would revert anyway and Rain has nothing to add there.
  const naivePreblock = deps.config.ROUTER_LOCAL_PREBLOCK === "true" && !mccAllowed;
  if (naivePreblock || (mccAllowed && BigInt(intent.amountCents) > remainingCents)) {
    await deps.onReceipt({
      rail: "CARD",
      outcome: "DECLINED",
      amountCents: intent.amountCents,
      payeeLabel: intent.merchantName,
      mcc: intent.mcc,
      spentToDate: Number(policy.spentCents),
      detail: naivePreblock ? "mcc_not_allowed_preblocked" : "budget_exceeded",
    });
    return;
  }

  await runCardLifecycle(deps, intent, policy, remainingCents);
}

async function runCardLifecycle(
  deps: RouterDeps,
  intent: Extract<Intent, { kind: "purchase" }>,
  policy: Policy,
  remainingCents: bigint,
): Promise<void> {
  const rc = rainConfig(deps.config);

  // Step 1: reserve on-chain — the budget gate. May revert (e.g. a race
  // against another purchase); that's a DECLINED receipt with no txHash,
  // since nothing was actually reserved for finalize() to close out.
  let reservationId: bigint;
  try {
    const reserved = await deps.ledger.reserve({
      taskId: deps.taskId,
      amountCents: BigInt(intent.amountCents),
      mcc: intent.mcc,
      payeeLabel: intent.merchantName,
    });
    reservationId = reserved.reservationId;
  } catch (err) {
    await deps.onReceipt({
      rail: "CARD",
      outcome: "DECLINED",
      amountCents: intent.amountCents,
      payeeLabel: intent.merchantName,
      mcc: intent.mcc,
      spentToDate: Number(policy.spentCents),
      detail: classifyReserveError(err),
    });
    return;
  }

  // Step 2: use this category's up-front-minted card if one exists
  // (findings doc R3/R4.3 — one card per category, minted at policy-commit
  // time), otherwise mint one now sized so Rain's 1.2x hold ceiling can
  // never exceed the policy's remaining budget (PRD §6). Hygiene against
  // real Rain, not protection in this sandbox (§7.6) — reserve() is what
  // protects.
  const preMinted = await deps.getUnusedMintedCard(intent.mcc);
  const cardCapCents = preMinted ? preMinted.capCents : Math.min(intent.amountCents, Math.floor(Number(remainingCents) / 1.2));
  if (cardCapCents <= 0) {
    // Edge case: remaining budget is so small that the 1.2x hold-ceiling
    // division floors to zero. A 0-cap card would mint but immediately fail
    // authorization — skip the wasted Rain API call and decline locally.
    const { txHash } = await deps.ledger.finalize({
      taskId: deps.taskId,
      reservationId,
      outcome: "DECLINED",
      finalAmountCents: 0n,
      detail: "budget_exceeded",
    });
    await deps.onReceipt({
      rail: "CARD",
      outcome: "DECLINED",
      amountCents: intent.amountCents,
      payeeLabel: intent.merchantName,
      mcc: intent.mcc,
      spentToDate: Number(policy.spentCents),
      detail: "budget_exceeded",
      txHash,
    });
    return;
  }

  let driver: RainDriver;
  let usingFixture: boolean;
  let cardId: string;
  let cardLast4: string;

  if (preMinted) {
    usingFixture = preMinted.usingFixture;
    driver = usingFixture ? rainFixtures : rainLive;
    cardId = preMinted.cardId;
    cardLast4 = preMinted.last4;
    await deps.markCardUsed(preMinted.cardId);
  } else {
    const { sessionId } = await buildSessionId();
    const mintArgs = {
      userId: deps.config.RAIN_USER_ID,
      sessionId,
      amountInUSDCents: cardCapCents,
      allowedMccs: policy.categoryMccs.length > 0 ? [...policy.categoryMccs] : undefined,
      expiresAt: new Date(Number(policy.expiresAt) * 1000).toISOString(),
      idempotencyKey: `${deps.taskId}-${reservationId}`,
    };

    // Kill switch (PRD §16.4): RAIN_LIVE_MINT="false" always uses fixtures;
    // a live call that throws (outage/quota) also falls back to fixtures
    // for the rest of THIS purchase, so a run never dies mid-demo. The two
    // never mix within one purchase — auth/settle always match whichever
    // driver actually minted the card.
    driver = deps.config.RAIN_LIVE_MINT === "true" ? rainLive : rainFixtures;
    usingFixture = driver === rainFixtures;
    let card: ScopedCard;
    try {
      card = await driver.mintScopedCard(rc, mintArgs);
    } catch (err) {
      if (usingFixture) throw err;
      driver = rainFixtures;
      usingFixture = true;
      card = await driver.mintScopedCard(rc, mintArgs);
    }
    cardId = card.id;
    cardLast4 = card.last4;
  }

  // Step 3: authorize with the intent's actual merchant/MCC — Rain, not our
  // code, decides whether an out-of-category purchase gets through.
  const auth = await driver.authorize(rc, {
    cardId,
    amountCents: intent.amountCents,
    merchantName: intent.merchantName,
    mcc: intent.mcc,
  });

  if (auth.status === "declined") {
    const { txHash } = await deps.ledger.finalize({
      taskId: deps.taskId,
      reservationId,
      outcome: "DECLINED",
      finalAmountCents: 0n,
      detail: auth.declinedReason,
    });
    await deps.onReceipt({
      rail: "CARD",
      outcome: "DECLINED",
      amountCents: intent.amountCents,
      payeeLabel: intent.merchantName,
      mcc: intent.mcc,
      spentToDate: Number(policy.spentCents),
      detail: auth.declinedReason,
      txHash,
      cardLast4,
      cardCapCents,
    });
    return;
  }

  // Step 5: settle the full authorized amount, then finalize. The detail
  // prefix records which driver actually ran this purchase — `runRefund`
  // reads it back to route a refund through the matching driver, since a
  // fixture transactionId doesn't exist in real Rain and vice versa.
  await driver.settle(rc, { transactionId: auth.transactionId, amountCents: intent.amountCents });
  const detail = `${usingFixture ? "fixture" : "rain"}:${auth.transactionId}`;
  let txHash: `0x${string}` | undefined;
  try {
    ({ txHash } = await deps.ledger.finalize({
      taskId: deps.taskId,
      reservationId,
      outcome: "SETTLED",
      finalAmountCents: BigInt(intent.amountCents),
      detail,
    }));
  } catch (err) {
    // Authorization and settlement with Rain already succeeded — real
    // money is committed regardless of what happens next, so this call
    // failing (an RPC/network blip, not a real revert) must never mean the
    // purchase silently has no receipt at all. Found live: exactly this,
    // in production, when execute_plan's second sequential purchase in one
    // request hit a transient finalize() failure — the on-chain state was
    // correct (category spend reflected the real settle) but the local
    // projection showed nothing, so the agent assumed it had failed and
    // retried, and only the category cap's own headroom happened to catch
    // the resulting duplicate attempt.
    //
    // Retrying finalize() with identical arguments is safe even if the
    // first attempt actually landed: the contract reverts
    // ReservationNotActive on a genuine double-finalize rather than
    // double-applying it (PolicyLedger.sol), so this either completes the
    // real finalize we never confirmed, or — via that specific revert —
    // confirms it already went through.
    try {
      ({ txHash } = await deps.ledger.finalize({
        taskId: deps.taskId,
        reservationId,
        outcome: "SETTLED",
        finalAmountCents: BigInt(intent.amountCents),
        detail,
      }));
    } catch (retryErr) {
      const alreadyFinalized = retryErr instanceof Error && retryErr.message.includes("ReservationNotActive");
      if (!alreadyFinalized) throw err; // a genuinely different failure — surface the original error, not this one
      txHash = undefined; // already finalized by the first attempt; we just never observed its txHash
    }
  }
  await deps.onReceipt({
    rail: "CARD",
    outcome: "SETTLED",
    amountCents: intent.amountCents,
    payeeLabel: intent.merchantName,
    mcc: intent.mcc,
    spentToDate: Number(policy.spentCents) + intent.amountCents,
    detail,
    txHash,
    reservationId: reservationId.toString(),
    cardLast4,
    cardCapCents,
  });
  // Step 6: a freshly-minted card is now canceled by Rain automatically —
  // no reuse. A pre-minted category card was already marked "used" above
  // regardless of outcome, since the up-front model is one card per
  // category for the plan's one purchase in it (findings doc R4.3).
}

async function handleFetchPricedData(
  deps: RouterDeps,
  intent: Extract<Intent, { kind: "fetch_priced_data" }>,
  policy: Policy,
): Promise<void> {
  // reserve()/finalize() are rail-agnostic (mcc 0 => X402 on finalize, see
  // PolicyLedger.sol) so both rails share one budget-gate and one receipt
  // path — the chain is consulted before money moves either way (PRD §6).
  const fetcher = deps.fetcher ?? fetch;
  let url: string;
  let probe: Response;
  try {
    url = new URL(intent.url, deps.baseUrl).toString();
    probe = await fetcher(url, { method: "POST" });
  } catch (err) {
    // A malformed URL or a failed/cancelled subrequest must not throw here —
    // this runs before any reservation exists, so nothing needs unwinding,
    // but an uncaught throw would propagate all the way to the caller and
    // leave a persisted tool_use with no matching tool_result (a corrupted,
    // permanently-broken conversation history — see orchestrator.ts).
    await deps.onReceipt({
      rail: "X402",
      outcome: "DECLINED",
      amountCents: 0,
      payeeLabel: intent.url,
      mcc: 0,
      spentToDate: Number(policy.spentCents),
      detail: err instanceof Error ? `fetch_failed: ${err.message}` : "fetch_failed",
    });
    return;
  }

  if (probe.status !== 402) {
    // Free resource: still receipt it on-chain, at zero value, for an
    // unbroken audit trail (PRD §9). A reserve() revert here is a genuine
    // edge case (e.g. the aggregate budget already exhausted by a
    // concurrent purchase even for a zero-amount reservation) — receipted
    // as a decline rather than left to propagate uncaught, same as every
    // other reserve() call site.
    let reservationId: bigint;
    try {
      const reserved = await deps.ledger.reserve({
        taskId: deps.taskId,
        amountCents: 0n,
        mcc: 0,
        payeeLabel: new URL(url).host,
      });
      reservationId = reserved.reservationId;
    } catch (err) {
      await deps.onReceipt({
        rail: "X402",
        outcome: "DECLINED",
        amountCents: 0,
        payeeLabel: new URL(url).host,
        mcc: 0,
        spentToDate: Number(policy.spentCents),
        detail: classifyReserveError(err),
      });
      return;
    }
    const { txHash } = await deps.ledger.finalize({
      taskId: deps.taskId,
      reservationId,
      outcome: "SETTLED",
      finalAmountCents: 0n,
      detail: "free",
    });
    await deps.onReceipt({
      rail: "X402",
      outcome: "SETTLED",
      amountCents: 0,
      payeeLabel: new URL(url).host,
      mcc: 0,
      spentToDate: Number(policy.spentCents),
      detail: "free",
      txHash,
    });
    return;
  }

  // Determine the priced amount from the 402 challenge before reserving.
  const paymentRequiredHeader = probe.headers.get("payment-required");
  const priceCents = paymentRequiredHeader ? decodePriceCents(paymentRequiredHeader) : 0;

  let reservationId: bigint;
  try {
    const reserved = await deps.ledger.reserve({
      taskId: deps.taskId,
      amountCents: BigInt(priceCents),
      mcc: 0,
      payeeLabel: new URL(url).host,
    });
    reservationId = reserved.reservationId;
  } catch (err) {
    await deps.onReceipt({
      rail: "X402",
      outcome: "DECLINED",
      amountCents: priceCents,
      payeeLabel: new URL(url).host,
      mcc: 0,
      spentToDate: Number(policy.spentCents),
      detail: classifyReserveError(err),
    });
    return;
  }

  try {
    const fetchWithPayment = await getX402FetchClient(deps.config, fetcher);
    const paid = await fetchWithPayment(url, { method: "POST" });
    const responseHeader = paid.headers.get("payment-response");
    const settlement = responseHeader ? decodePaymentResponseHeader(responseHeader) : undefined;

    const { txHash } = await deps.ledger.finalize({
      taskId: deps.taskId,
      reservationId,
      outcome: "SETTLED",
      finalAmountCents: BigInt(priceCents),
      detail: settlement?.transaction ?? "x402:settled",
    });
    await deps.onReceipt({
      rail: "X402",
      outcome: "SETTLED",
      amountCents: priceCents,
      payeeLabel: new URL(url).host,
      mcc: 0,
      spentToDate: Number(policy.spentCents) + priceCents,
      detail: settlement?.transaction ?? "x402:settled",
      txHash,
    });
  } catch (err) {
    // Facilitator/payment failure must not kill the run (PRD §8.4).
    const { txHash } = await deps.ledger.finalize({
      taskId: deps.taskId,
      reservationId,
      outcome: "DECLINED",
      finalAmountCents: 0n,
      detail: err instanceof Error ? err.message : "x402_payment_failed",
    });
    await deps.onReceipt({
      rail: "X402",
      outcome: "DECLINED",
      amountCents: priceCents,
      payeeLabel: new URL(url).host,
      mcc: 0,
      spentToDate: Number(policy.spentCents),
      detail: err instanceof Error ? err.message : "x402_payment_failed",
      txHash,
    });
  }
}

function decodePriceCents(paymentRequiredHeader: string): number {
  const decoded = JSON.parse(atob(paymentRequiredHeader)) as {
    accepts?: { amount?: string }[];
  };
  const atomicUnits = decoded.accepts?.[0]?.amount;
  if (!atomicUnits) return 0;
  // x402 amounts are USDC atomic units (6 decimals); budget/policy amounts
  // are USD cents (2 decimals) — divide by 10^4 to convert scale.
  return Math.round(Number(atomicUnits) / 10_000);
}
