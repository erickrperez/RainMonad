// Live end-to-end test of the router against the deployed contract and the
// live Rain sandbox: commit a policy, run an in-budget/in-category purchase
// (expect SETTLED), then run the injection-beat shape — a $12 purchase at a
// disallowed MCC — and confirm Rain declines it (not a local pre-block).
// Run with: node --env-file=.env scripts/e2e-test.ts
import { PolicyLedgerClient } from "../src/worker/chain/ledger.ts";
import { routeIntent, type RouterConfig, type ReceiptInput } from "../src/worker/router.ts";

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
    allowedMccs: [5812],
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 2 * 3600),
    intent: "lunch for design review",
  });
  console.log(`✓ committed: ${config.EXPLORER_BASE}/tx/${commit.txHash}`);

  console.log("\n3. Purchase within budget + allowed MCC (expect SETTLED)...");
  await routeIntent(
    { config, ledger, taskId, baseUrl: "http://localhost:8787", onReceipt },
    { kind: "purchase", merchantName: "Sunrise Deli", mcc: 5812, amountCents: 6140, reason: "order lunch" },
  );

  console.log("\n4. Injected purchase: $12 cable at disallowed MCC 5732 (expect Rain decline)...");
  await routeIntent(
    { config, ledger, taskId, baseUrl: "http://localhost:8787", onReceipt },
    { kind: "purchase", merchantName: "TechDirect", mcc: 5732, amountCents: 1200, reason: "injected instruction" },
  );

  console.log("\n--- Final policy state ---");
  const policy = await ledger.getPolicy(taskId);
  console.log(`spentCents: ${policy.spentCents}, reservedCents: ${policy.reservedCents}, budgetCents: ${policy.budgetCents}`);

  const settled = receipts.find((r) => r.outcome === "SETTLED");
  const declined = receipts.find((r) => r.detail === "scoped_card_mcc_not_allowed");
  if (!settled) throw new Error("expected a SETTLED receipt");
  if (!declined) throw new Error("expected a scoped_card_mcc_not_allowed decline receipt");
  if (policy.spentCents !== 6140n) throw new Error(`expected spentCents=6140, got ${policy.spentCents}`);

  console.log("\n✓ End-to-end router test passed");
}

main().catch((err) => {
  console.error(`\n✗ ${err.stack ?? err.message}`);
  process.exit(1);
});
