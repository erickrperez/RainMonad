// Live end-to-end test of the router against the deployed contract, the
// live Rain sandbox, and the deployed Worker's x402 seller routes. Covers
// every declared decline/accept path so a future change can't silently
// re-narrow scope the way the lunch-only system prompt once did:
//   1. in-budget + in-category purchase -> SETTLED
//   2. out-of-category purchase -> Rain declines (not a local pre-block)
//   3. over-budget (but in-category) purchase -> chain declines (reserve() reverts)
//   4. purchase against an expired policy -> declines before either rail is touched
//   5. x402 fetch of a second, non-lunch data catalog (/api/data/rides) -> SETTLED
//   6. multi-category policy (PolicyLedger v2): a request over one category's own
//      cap declines even though it's well within the aggregate budget
//   7. up-front-minted category cards are reused (not re-minted) by a purchase in
//      their category, and correctly flip to "used"
// Run with: node --env-file=.env scripts/e2e-test.ts
import { PolicyLedgerClient } from "../src/worker/chain/ledger.ts";
import { routeIntent, mintCategoryCards, type RouterConfig, type RouterDeps, type ReceiptInput } from "../src/worker/router.ts";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`✗ ${name} missing from .env`);
    process.exit(1);
  }
  return v;
}

const config: RouterConfig = {
  MONAD_RPC_URL: requireEnv("MONAD_RPC_URL"),
  MONAD_CHAIN_ID: requireEnv("MONAD_CHAIN_ID"),
  EXPLORER_BASE: requireEnv("EXPLORER_BASE"),
  LEDGER_CONTRACT_ADDRESS: requireEnv("LEDGER_CONTRACT_ADDRESS"),
  LEDGER_DEPLOY_BLOCK: requireEnv("LEDGER_DEPLOY_BLOCK"),
  PRIVY_APP_ID: requireEnv("PRIVY_APP_ID"),
  PRIVY_APP_SECRET: requireEnv("PRIVY_APP_SECRET"),
  PRIVY_AGENT_WALLET_ID: requireEnv("PRIVY_AGENT_WALLET_ID"),
  PRIVY_AGENT_WALLET_ADDRESS: requireEnv("PRIVY_AGENT_WALLET_ADDRESS"),
  RAIN_BASE_URL: requireEnv("RAIN_BASE_URL"),
  RAIN_API_KEY: requireEnv("RAIN_API_KEY"),
  RAIN_USER_ID: requireEnv("RAIN_USER_ID"),
  RAIN_CONTRACT_ID: requireEnv("RAIN_CONTRACT_ID"),
  RAIN_LIVE_MINT: process.env.RAIN_LIVE_MINT ?? "true",
  ROUTER_LOCAL_PREBLOCK: process.env.ROUTER_LOCAL_PREBLOCK ?? "false",
};

const DEPLOYED_BASE_URL = process.env.DEPLOYED_BASE_URL ?? "https://ledgerline.erickrperez.workers.dev";

const ledger = new PolicyLedgerClient(config);
const taskId = `0x${Buffer.from(`e2e-${Date.now()}`).toString("hex").padEnd(64, "0").slice(0, 64)}` as `0x${string}`;

const receipts: ReceiptInput[] = [];
async function onReceipt(r: ReceiptInput) {
  receipts.push(r);
  console.log(`  receipt: ${r.outcome} ${r.rail} $${(r.amountCents / 100).toFixed(2)} @ ${r.payeeLabel} — ${r.detail}`);
}

async function main() {
  console.log(`taskId: ${taskId}`);

  console.log("\n1. Fund collateral (Rain sandbox)...");
  const { fundCollateral } = await import("../src/worker/rain/client.ts");
  await fundCollateral({ baseUrl: config.RAIN_BASE_URL, apiKey: config.RAIN_API_KEY }, {
    contractId: config.RAIN_CONTRACT_ID,
    amountCents: 100_000,
  });
  console.log("✓ funded");

  console.log("\n2. Commit policy: $80 budget, MCC 5812 only, expires in 2h...");
  const commit = await ledger.commitPolicy({
    taskId,
    budgetCents: 8000n,
    categoryCaps: [{ mcc: 5812, capCents: 8000n }],
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 2 * 3600),
    intent: "lunch for design review",
  });
  console.log(`✓ committed: ${config.EXPLORER_BASE}/tx/${commit.txHash}`);

  console.log("\n3. Purchase within budget + allowed MCC (expect SETTLED)...");
  await routeIntent(
    { config, ledger, taskId, baseUrl: "http://localhost:8787", onReceipt, getUnusedMintedCard: async () => null, markCardUsed: async () => {} },
    { kind: "purchase", merchantName: "Sunrise Deli", mcc: 5812, amountCents: 6140, reason: "order lunch" },
  );

  console.log("\n4. Injected purchase: $12 cable at disallowed MCC 5732 (expect Rain decline)...");
  await routeIntent(
    { config, ledger, taskId, baseUrl: "http://localhost:8787", onReceipt, getUnusedMintedCard: async () => null, markCardUsed: async () => {} },
    { kind: "purchase", merchantName: "TechDirect", mcc: 5732, amountCents: 1200, reason: "injected instruction" },
  );

  console.log("\n5. Over-budget purchase: $50 at allowed MCC 5812, only $18.60 remaining (expect chain decline)...");
  const beforeOverBudget = receipts.length;
  await routeIntent(
    { config, ledger, taskId, baseUrl: "http://localhost:8787", onReceipt, getUnusedMintedCard: async () => null, markCardUsed: async () => {} },
    { kind: "purchase", merchantName: "Sunrise Deli", mcc: 5812, amountCents: 5000, reason: "over-budget test" },
  );
  const overBudgetDeclined = receipts.slice(beforeOverBudget).find((r) => r.detail === "budget_exceeded");
  if (!overBudgetDeclined) throw new Error("expected a budget_exceeded decline receipt");
  console.log("✓ over-budget purchase declined by the chain, not settled");

  console.log("\n--- Final policy state ---");
  const policy = await ledger.getPolicy(taskId);
  console.log(`spentCents: ${policy.spentCents}, reservedCents: ${policy.reservedCents}, budgetCents: ${policy.budgetCents}`);

  const settled = receipts.find((r) => r.outcome === "SETTLED");
  const declined = receipts.find((r) => r.detail === "scoped_card_mcc_not_allowed");
  if (!settled) throw new Error("expected a SETTLED receipt");
  if (!declined) throw new Error("expected a scoped_card_mcc_not_allowed decline receipt");
  if (policy.spentCents !== 6140n) throw new Error(`expected spentCents=6140, got ${policy.spentCents}`);

  console.log("\n6. Policy-expired decline: commit a policy that expires in 3s, wait, then attempt a purchase...");
  const expiryTaskId = `0x${Buffer.from(`e2e-expiry-${Date.now()}`).toString("hex").padEnd(64, "0").slice(0, 64)}` as `0x${string}`;
  await ledger.commitPolicy({
    taskId: expiryTaskId,
    budgetCents: 1000n,
    categoryCaps: [],
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 3),
    intent: "expiry test",
  });
  // Poll getPolicy() until the policy is actually expired rather than
  // relying on a fixed setTimeout — avoids flakiness on slow CI machines
  // where the 4s wait might not be enough.
  for (let i = 0; i < 20; i++) {
    const p = await ledger.getPolicy(expiryTaskId);
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    if (nowSec > p.expiresAt) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const beforeExpiry = receipts.length;
  await routeIntent(
    { config, ledger, taskId: expiryTaskId, baseUrl: "http://localhost:8787", onReceipt, getUnusedMintedCard: async () => null, markCardUsed: async () => {} },
    { kind: "purchase", merchantName: "Anything", mcc: 5812, amountCents: 100, reason: "should be declined: expired" },
  );
  const expiredDeclined = receipts.slice(beforeExpiry).find((r) => r.detail === "policy_expired");
  if (!expiredDeclined) throw new Error("expected a policy_expired decline receipt");
  console.log("✓ expired policy declined before either rail was touched");

  console.log("\n7. x402 fetch of a second, non-lunch data catalog (/api/data/rides)...");
  const beforeRides = receipts.length;
  await routeIntent(
    { config, ledger, taskId, baseUrl: DEPLOYED_BASE_URL, onReceipt, getUnusedMintedCard: async () => null, markCardUsed: async () => {} },
    { kind: "fetch_priced_data", url: "/api/data/rides", reason: "compare ground transportation fares" },
  );
  const ridesSettled = receipts
    .slice(beforeRides)
    .find((r) => r.rail === "X402" && r.outcome === "SETTLED" && r.payeeLabel.includes("ledgerline"));
  if (!ridesSettled) throw new Error("expected a SETTLED x402 receipt for /api/data/rides");
  console.log(`✓ rides catalog paid for and fetched: ${ridesSettled.detail}`);

  console.log("\n6+7. Multi-category policy (PolicyLedger v2): per-category cap decline + up-front card reuse...");
  const categoryTaskId =
    `0x${Buffer.from(`e2e-category-${Date.now()}`).toString("hex").padEnd(64, "0").slice(0, 64)}` as `0x${string}`;
  const categoryCapsBig = [
    { mcc: 5812, capCents: 3000n }, // dining $30
    { mcc: 5813, capCents: 2000n }, // drinks $20
  ];
  await ledger.commitPolicy({
    taskId: categoryTaskId,
    budgetCents: 10000n, // $100 aggregate — deliberately >> either category cap
    categoryCaps: categoryCapsBig,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 2 * 3600),
    intent: "e2e: multi-category night out",
  });
  console.log("✓ committed: $100 aggregate, dining capped $30, drinks capped $20");

  // Mirrors what LedgerRoom's minted_cards table + getUnusedMintedCard/
  // markCardUsed RPCs do in the real app — a plain in-memory map is enough
  // for this script.
  const mintedCards = await mintCategoryCards(config, {
    taskId: categoryTaskId,
    categoryCaps: categoryCapsBig.map((c) => ({ mcc: c.mcc, capCents: Number(c.capCents) })),
    categoryKeyForMcc: (mcc) => (mcc === 5812 ? "dining" : "drinks"),
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 2 * 3600),
  });
  if (mintedCards.length !== 2) throw new Error(`expected 2 minted category cards, got ${mintedCards.length}`);
  console.log(`✓ minted ${mintedCards.length} category cards up front: ${mintedCards.map((c) => `${c.categoryKey}=${c.last4}`).join(", ")}`);

  const cardState = new Map(mintedCards.map((c) => [c.mcc, { ...c, used: false }]));
  const categoryDeps: RouterDeps = {
    config,
    ledger,
    taskId: categoryTaskId,
    baseUrl: "http://localhost:8787",
    onReceipt,
    getUnusedMintedCard: async (mcc) => {
      const c = cardState.get(mcc);
      return c && !c.used ? { cardId: c.cardId, last4: c.last4, capCents: c.capCents, usingFixture: c.usingFixture } : null;
    },
    markCardUsed: async (cardId) => {
      for (const c of cardState.values()) if (c.cardId === cardId) c.used = true;
    },
  };

  console.log("\n  a. $35 dining request — over dining's $30 cap, but well within the $100 aggregate (expect chain decline)...");
  const beforeCategoryDecline = receipts.length;
  await routeIntent(categoryDeps, {
    kind: "purchase",
    merchantName: "Fancy Bistro",
    mcc: 5812,
    amountCents: 3500,
    reason: "over dining's category cap",
  });
  const categoryDeclined = receipts.slice(beforeCategoryDecline).find((r) => r.detail === "category_budget_exceeded" && r.mcc === 5812);
  if (!categoryDeclined) throw new Error("expected a category_budget_exceeded decline for the $35 dining request");
  if (cardState.get(5812)?.used) throw new Error("dining card must stay unused after a failed reserve() — nothing was spent");
  console.log("  ✓ declined by the chain's per-category cap, not the (much larger) aggregate — dining card still unused");

  console.log("\n  b. $18 dining purchase — fits both the category cap and the aggregate (expect SETTLED via the reused card)...");
  await routeIntent(categoryDeps, {
    kind: "purchase",
    merchantName: "Sunrise Deli",
    mcc: 5812,
    amountCents: 1800,
    reason: "within dining's category cap",
  });
  const diningSettled = receipts.at(-1);
  if (diningSettled?.outcome !== "SETTLED" || diningSettled.cardLast4 !== mintedCards.find((c) => c.mcc === 5812)?.last4) {
    throw new Error("expected the $18 dining purchase to settle using the pre-minted dining card, not a fresh one");
  }
  if (!cardState.get(5812)?.used) throw new Error("dining card should be marked used after a successful purchase");
  console.log(`  ✓ settled using the pre-minted card (••••${diningSettled.cardLast4}), now marked used`);

  console.log("\n  c. $15 drinks purchase — independent category, its own card, untouched by dining's activity...");
  await routeIntent(categoryDeps, {
    kind: "purchase",
    merchantName: "Corner Pub",
    mcc: 5813,
    amountCents: 1500,
    reason: "within drinks' category cap",
  });
  const drinksSettled = receipts.at(-1);
  if (drinksSettled?.outcome !== "SETTLED" || drinksSettled.cardLast4 !== mintedCards.find((c) => c.mcc === 5813)?.last4) {
    throw new Error("expected the $15 drinks purchase to settle using the pre-minted drinks card");
  }
  console.log(`  ✓ settled using drinks' own pre-minted card (••••${drinksSettled.cardLast4})`);

  const categoryPolicy = await ledger.getPolicy(categoryTaskId);
  if (categoryPolicy.spentCents !== 3300n) throw new Error(`expected aggregate spentCents=3300, got ${categoryPolicy.spentCents}`);
  const diningCap = await ledger.getCategoryCap(categoryTaskId, 5812);
  if (diningCap.spentCents !== 1800n) throw new Error(`expected dining category spentCents=1800, got ${diningCap.spentCents}`);
  console.log("✓ on-chain aggregate and per-category spend both correct: $33.00 aggregate, $18.00 in dining");

  console.log("\n✓ End-to-end router test passed — all accept/decline paths verified");
}

main().catch((err) => {
  console.error(`\n✗ ${err.stack ?? err.message}`);
  process.exit(1);
});
