// Exercises the Rain client end to end against the live sandbox:
// fund -> mint -> authorize -> settle -> refund -> list.
// Run with: node --env-file=.env scripts/rain-happy-path.ts
import { buildSessionId } from "../src/worker/rain/session.ts";
import {
  fundCollateral,
  mintScopedCard,
  authorize,
  settle,
  refund,
  getTransaction,
  listTransactions,
  type RainConfig,
} from "../src/worker/rain/client.ts";

const config: RainConfig = {
  baseUrl: process.env.RAIN_BASE_URL ?? "https://api-dev.raincards.xyz/v1",
  apiKey: requireEnv("RAIN_API_KEY"),
};
const userId = requireEnv("RAIN_USER_ID");
const contractId = requireEnv("RAIN_CONTRACT_ID");

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`✗ ${name} missing from .env`);
    process.exit(1);
  }
  return v;
}

async function main() {
  console.log("1. Fund collateral...");
  await fundCollateral(config, { contractId, amountCents: 100_000 });
  console.log("✓ funded");

  console.log("2. Mint scoped card ($42.99, MCC 5812)...");
  const { sessionId } = await buildSessionId();
  const card = await mintScopedCard(config, {
    userId,
    sessionId,
    amountInUSDCents: 4299,
    allowedMccs: [5812],
  });
  console.log(`✓ card ${card.id}, last4 ${card.last4}`);

  console.log("3. Authorize $42.99 at MCC 5812...");
  const auth = await authorize(config, {
    cardId: card.id,
    amountCents: 4299,
    merchantName: "Sunrise Deli",
    mcc: 5812,
  });
  console.log(`✓ ${JSON.stringify(auth)}`);
  if (auth.status !== "authorized") throw new Error("expected authorized");

  console.log("4. Settle full amount...");
  const settled = await settle(config, { transactionId: auth.transactionId, amountCents: 4299 });
  console.log(`✓ ${JSON.stringify(settled)}`);
  if (settled.completionReason !== "settlement") throw new Error("unexpected completionReason");

  console.log("5. Partial refund $5.00...");
  const refunded = await refund(config, { transactionId: auth.transactionId, amountCents: 500 });
  console.log(`✓ ${JSON.stringify(refunded)}`);
  if (refunded.completionReason !== "refund") throw new Error("unexpected completionReason");

  console.log("6. Read back original transaction...");
  const txn = await getTransaction(config, auth.transactionId);
  console.log(`✓ status=${txn.spend?.status} merchant="${txn.spend?.merchantName}"`);

  console.log("7. List recent transactions...");
  const recent = await listTransactions(config, 5);
  console.log(`✓ ${recent.length} transactions returned`);

  console.log("\n✓ Rain happy path passed end to end");
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
