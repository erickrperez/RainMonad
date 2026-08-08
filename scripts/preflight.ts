// One-shot "is everything ready to demo" check (PRD: "preflight.ts gates
// every run on balance; refill from faucet during rehearsal"). Run before
// any rehearsal or live demo: node --env-file=.env scripts/preflight.ts
import { getAgentAccount, getPublicClient } from "../src/worker/wallets/privy.ts";
import { PolicyLedgerClient } from "../src/worker/chain/ledger.ts";

const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
] as const;

// Below these, a demo run risks failing on gas or an x402 payment mid-run.
const MIN_MON = 0.05;
const MIN_USDC_ATOMIC = 100_000n; // $0.10 — a handful of x402 fetches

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
const PRIVY_SELLER_WALLET_ADDRESS = requireEnv("PRIVY_SELLER_WALLET_ADDRESS");
const ANTHROPIC_API_KEY = requireEnv("ANTHROPIC_API_KEY");
const RAIN_API_KEY = requireEnv("RAIN_API_KEY");
const RAIN_BASE_URL = requireEnv("RAIN_BASE_URL");
const USDC_ADDRESS = requireEnv("USDC_ADDRESS") as `0x${string}`;

let failed = false;
function fail(msg: string) {
  console.error(`✗ ${msg}`);
  failed = true;
}
function ok(msg: string) {
  console.log(`✓ ${msg}`);
}

async function checkAnthropic() {
  const res = await fetch("https://api.anthropic.com/v1/models", {
    headers: { "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
  });
  if (!res.ok) return fail(`Anthropic key check failed: ${res.status}`);
  ok("ANTHROPIC_API_KEY valid");
}

async function checkRain() {
  const res = await fetch(`${RAIN_BASE_URL}/issuing/transactions?limit=1`, {
    headers: { "Api-Key": RAIN_API_KEY },
    redirect: "manual",
  });
  if (res.status >= 400) return fail(`Rain API key check failed: ${res.status}`);
  ok("RAIN_API_KEY valid, sandbox reachable");
}

async function checkWallets() {
  const account = await getAgentAccount(config);
  if (account.address.toLowerCase() !== config.PRIVY_AGENT_WALLET_ADDRESS.toLowerCase()) {
    return fail("PRIVY_AGENT_WALLET_ID does not resolve to PRIVY_AGENT_WALLET_ADDRESS");
  }
  if (config.PRIVY_AGENT_WALLET_ADDRESS.toLowerCase() === PRIVY_SELLER_WALLET_ADDRESS.toLowerCase()) {
    return fail("agent and seller wallets are the same address — x402 payments would be self-sends");
  }
  ok("Privy agent + seller wallets resolve correctly and are distinct");
}

async function checkContract() {
  const client = getPublicClient(config);
  const code = await client.getCode({ address: config.LEDGER_CONTRACT_ADDRESS as `0x${string}` });
  if (!code || code === "0x") return fail(`no contract code at LEDGER_CONTRACT_ADDRESS ${config.LEDGER_CONTRACT_ADDRESS}`);
  ok(`PolicyLedger contract reachable at ${config.LEDGER_CONTRACT_ADDRESS}`);
  // Cheap sanity check that the RPC + ABI actually agree on shape, not just that code exists.
  const ledger = new PolicyLedgerClient(config);
  await ledger.getPolicy(`0x${"0".repeat(64)}`);
  ok("getPolicy() call succeeds against the deployed contract");
}

async function checkBalances() {
  const client = getPublicClient(config);
  const address = config.PRIVY_AGENT_WALLET_ADDRESS as `0x${string}`;

  const monWei = await client.getBalance({ address });
  const mon = Number(monWei) / 1e18;
  if (mon < MIN_MON) {
    fail(`agent wallet MON balance is ${mon.toFixed(4)} — below ${MIN_MON}. Fund via https://faucet.monad.xyz`);
  } else {
    ok(`agent wallet MON balance: ${mon.toFixed(4)}`);
  }

  const [usdcAtomic, decimals] = await Promise.all([
    client.readContract({ address: USDC_ADDRESS, abi: ERC20_ABI, functionName: "balanceOf", args: [address] }),
    client.readContract({ address: USDC_ADDRESS, abi: ERC20_ABI, functionName: "decimals" }),
  ]);
  if (usdcAtomic < MIN_USDC_ATOMIC) {
    fail(
      `agent wallet USDC balance is ${Number(usdcAtomic) / 10 ** decimals} — below the ${Number(MIN_USDC_ATOMIC) / 10 ** decimals} needed for a few x402 fetches. Fund via https://faucet.circle.com (select Monad Testnet)`,
    );
  } else {
    ok(`agent wallet USDC balance: ${Number(usdcAtomic) / 10 ** decimals}`);
  }
}

async function main() {
  console.log(`Preflight for agent wallet ${config.PRIVY_AGENT_WALLET_ADDRESS}\n`);
  await checkAnthropic();
  await checkRain();
  await checkWallets();
  await checkContract();
  await checkBalances();
  console.log("");
  if (failed) {
    console.error("✗ Preflight failed — fix the above before rehearsing or demoing.");
    process.exit(1);
  }
  console.log("✓ Preflight passed — ready to run.");
}

main().catch((err) => {
  console.error(`✗ ${err.stack ?? err.message}`);
  process.exit(1);
});
