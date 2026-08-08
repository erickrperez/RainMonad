// Deterministic stand-ins for the Rain sandbox — PRD kill switch #4:
// "Rain quota exhausted -> fixtures. RAIN_LIVE_MINT=false must produce a
// visually identical run." Selected either by RAIN_LIVE_MINT="false", or
// automatically by the router if a live Rain call throws (outage/quota).
//
// MCC scoping — the one piece of Rain business logic the demo actually
// depends on (the injection beat) — is reproduced faithfully: a card
// minted with an `allowedMccs` list declines any other MCC with the exact
// string `scoped_card_mcc_not_allowed`, matching the live sandbox (PRD
// §7.5, confirmed against the real API).
import type { ScopedCard, AuthorizeResult } from "./client.ts";

interface FixtureCardState {
  allowedMccs?: number[];
  capCents: number;
}

// Isolate-lifetime cache so mint and authorize agree on what a card is
// scoped to. A demo run mints a handful of cards at most; unbounded growth
// isn't a real concern within one Worker isolate's lifetime.
const cardState = new Map<string, FixtureCardState>();

let fixtureCounter = 0;
function nextId(prefix: string): string {
  fixtureCounter += 1;
  return `fixture-${prefix}-${Date.now().toString(36)}-${fixtureCounter}`;
}

/** Stable per-card, cosmetic only — Rain never echoes a real PAN back to us either (PRD §7.3.9). */
function fixtureLast4(cardId: string): string {
  let hash = 0;
  for (const ch of cardId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return String(hash % 10000).padStart(4, "0");
}

export async function mintScopedCard(
  _config: unknown,
  args: { amountInUSDCents: number; allowedMccs?: number[] },
): Promise<ScopedCard> {
  const id = nextId("card");
  cardState.set(id, { allowedMccs: args.allowedMccs, capCents: args.amountInUSDCents });
  return {
    id,
    last4: fixtureLast4(id),
    encryptedPan: { iv: "fixture", data: "fixture" },
    encryptedCvc: { iv: "fixture", data: "fixture" },
  };
}

export async function authorize(
  _config: unknown,
  args: { cardId: string; amountCents: number; merchantName: string; mcc: number },
): Promise<AuthorizeResult> {
  const state = cardState.get(args.cardId);
  const allowed = !state?.allowedMccs || state.allowedMccs.length === 0 || state.allowedMccs.includes(args.mcc);
  const transactionId = nextId("txn");
  if (!allowed) {
    return { transactionId, status: "declined", declinedReason: "scoped_card_mcc_not_allowed" };
  }
  return { transactionId, status: "authorized" };
}

export async function settle(
  _config: unknown,
  args: { transactionId: string; amountCents: number },
): Promise<{ transactionId: string; status: string; completionReason: string }> {
  return { transactionId: args.transactionId, status: "completed", completionReason: "settlement" };
}

export async function refund(
  _config: unknown,
  _args: { transactionId: string; amountCents: number },
): Promise<{ transactionId: string; status: string; completionReason: string }> {
  return { transactionId: nextId("refund"), status: "completed", completionReason: "refund" };
}
