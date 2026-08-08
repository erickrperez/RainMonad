// Deploys PolicyLedger to Monad testnet via the Privy agent wallet (no raw
// private keys — PRD §3). Run `forge build` in contracts/ first.
// Run with: node --env-file=.env scripts/deploy-contract.ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getAgentWalletClient, getPublicClient } from "../src/worker/wallets/privy.ts";
import { PolicyLedgerAbi } from "../src/worker/chain/abi.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`✗ ${name} missing from .env`);
    process.exit(1);
  }
  return v;
}

const env = {
  MONAD_RPC_URL: requireEnv("MONAD_RPC_URL"),
  MONAD_CHAIN_ID: requireEnv("MONAD_CHAIN_ID"),
  EXPLORER_BASE: requireEnv("EXPLORER_BASE"),
  PRIVY_APP_ID: requireEnv("PRIVY_APP_ID"),
  PRIVY_APP_SECRET: requireEnv("PRIVY_APP_SECRET"),
  PRIVY_AGENT_WALLET_ID: requireEnv("PRIVY_AGENT_WALLET_ID"),
  PRIVY_AGENT_WALLET_ADDRESS: requireEnv("PRIVY_AGENT_WALLET_ADDRESS"),
};

async function main() {
  const publicClient = getPublicClient(env);
  const balance = await publicClient.getBalance({ address: env.PRIVY_AGENT_WALLET_ADDRESS as `0x${string}` });
  console.log(`Agent wallet ${env.PRIVY_AGENT_WALLET_ADDRESS} balance: ${balance} wei`);
  if (balance === 0n) {
    console.error(
      "✗ Agent wallet has 0 MON. Fund it first: https://faucet.monad.xyz -> " + env.PRIVY_AGENT_WALLET_ADDRESS,
    );
    process.exit(1);
  }

  const artifactPath = path.join(
    __dirname,
    "..",
    "contracts",
    "out",
    "PolicyLedger.sol",
    "PolicyLedger.json",
  );
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"));
  const bytecode = artifact.bytecode.object as `0x${string}`;

  const walletClient = await getAgentWalletClient(env);
  console.log("Deploying PolicyLedger...");
  const hash = await walletClient.deployContract({ abi: PolicyLedgerAbi, bytecode, args: [] });
  console.log(`Tx submitted: ${env.EXPLORER_BASE}/tx/${hash}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) throw new Error("No contract address in deployment receipt");

  console.log("\n--- DEPLOYED ---");
  console.log(`LEDGER_CONTRACT_ADDRESS=${receipt.contractAddress}`);
  console.log(`LEDGER_DEPLOY_BLOCK=${receipt.blockNumber}`);
  console.log(`Explorer: ${env.EXPLORER_BASE}/address/${receipt.contractAddress}`);
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
