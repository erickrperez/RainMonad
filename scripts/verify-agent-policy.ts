// Verifies the Privy signing-time policy (scripts/setup-agent-policy.mjs)
// actually enforces, against the live wallet: a legitimate contract call
// succeeds, and both a disallowed transaction target and a disallowed
// typed-data payment are rejected BY PRIVY before any network call happens.
// Run with: node --env-file=.env scripts/verify-agent-policy.ts
import { getAgentAccount, getAgentWalletClient, monadTestnet } from "../src/worker/wallets/privy.ts";
import { PolicyLedgerClient } from "../src/worker/chain/ledger.ts";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`✗ ${name} missing from .env`);
    process.exit(1);
  }
  return v;
}

const config = {
  MONAD_RPC_URL: requireEnv("MONAD_RPC_URL"),
  MONAD_CHAIN_ID: requireEnv("MONAD_CHAIN_ID"),
  EXPLORER_BASE: requireEnv("EXPLORER_BASE"),
  LEDGER_CONTRACT_ADDRESS: requireEnv("LEDGER_CONTRACT_ADDRESS"),
  LEDGER_DEPLOY_BLOCK: requireEnv("LEDGER_DEPLOY_BLOCK"),
  PRIVY_APP_ID: requireEnv("PRIVY_APP_ID"),
  PRIVY_APP_SECRET: requireEnv("PRIVY_APP_SECRET"),
  PRIVY_AGENT_WALLET_ID: requireEnv("PRIVY_AGENT_WALLET_ID"),
  PRIVY_AGENT_WALLET_ADDRESS: requireEnv("PRIVY_AGENT_WALLET_ADDRESS"),
};

let failed = false;

async function testAllowedContractCall() {
  console.log("→ testing ALLOWED: commitPolicy() on the ledger contract...");
  const ledger = new PolicyLedgerClient(config);
  const taskId = `0x${Buffer.from(`policy-check-${Date.now()}`)
    .toString("hex")
    .padEnd(64, "0")
    .slice(0, 64)}` as `0x${string}`;
  const { txHash } = await ledger.commitPolicy({
    taskId,
    budgetCents: 100n,
    categoryCaps: [],
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 60),
    intent: "privy policy verification — harmless throwaway policy",
  });
  console.log(`  ✓ ALLOWED as expected — tx ${txHash}`);
}

async function testDeniedTransaction() {
  console.log("→ testing DENIED: transaction to a non-ledger address...");
  const walletClient = await getAgentWalletClient(config);
  try {
    const hash = await walletClient.sendTransaction({
      to: "0x000000000000000000000000000000000000dEaD",
      value: 0n,
    });
    console.error(`  ✗ NOT DENIED — Privy signed it anyway (tx ${hash}). Policy is not enforcing.`);
    failed = true;
  } catch (err) {
    console.log(`  ✓ DENIED as expected — ${err instanceof Error ? err.message : err}`);
  }
}

async function testDeniedTypedData() {
  console.log("→ testing DENIED: signTypedData against a non-USDC verifyingContract...");
  const account = await getAgentAccount(config);
  const chain = monadTestnet(config);
  try {
    const sig = await account.signTypedData({
      domain: {
        name: "FakeToken",
        version: "2",
        chainId: chain.id,
        verifyingContract: "0x000000000000000000000000000000000000dEaD",
      },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: {
        from: config.PRIVY_AGENT_WALLET_ADDRESS as `0x${string}`,
        to: "0x000000000000000000000000000000000000dEaD",
        value: 1n,
        validAfter: 0n,
        validBefore: BigInt(Math.floor(Date.now() / 1000) + 60),
        nonce: `0x${"00".repeat(32)}` as `0x${string}`,
      },
    });
    console.error(`  ✗ NOT DENIED — Privy signed it anyway (${sig.slice(0, 20)}...). Policy is not enforcing.`);
    failed = true;
  } catch (err) {
    console.log(`  ✓ DENIED as expected — ${err instanceof Error ? err.message : err}`);
  }
}

async function main() {
  await testAllowedContractCall();
  await testDeniedTransaction();
  await testDeniedTypedData();
  if (failed) {
    console.log("\n✗ Policy is NOT correctly enforcing — see failures above.");
    process.exit(1);
  }
  console.log("\n✓ All three checks passed — Privy is enforcing the signing-time policy.");
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
