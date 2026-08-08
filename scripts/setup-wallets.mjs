// One-shot: verify ANTHROPIC_API_KEY + Privy app credentials, then create the
// two Privy server wallets (agent, seller) this build needs. Run with:
//   node --env-file=.env scripts/setup-wallets.mjs
// Idempotent via external_id — safe to re-run if it fails partway.

const PRIVY_APP_ID = process.env.PRIVY_APP_ID;
const PRIVY_APP_SECRET = process.env.PRIVY_APP_SECRET;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!PRIVY_APP_ID) fail("PRIVY_APP_ID missing from .env");
if (!PRIVY_APP_SECRET) fail("PRIVY_APP_SECRET missing from .env");
if (!ANTHROPIC_API_KEY) fail("ANTHROPIC_API_KEY missing from .env");

async function verifyAnthropic() {
  const res = await fetch("https://api.anthropic.com/v1/models", {
    headers: {
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
  });
  if (!res.ok) {
    fail(`Anthropic key check failed: ${res.status} ${await res.text()}`);
  }
  const body = await res.json();
  console.log(`✓ ANTHROPIC_API_KEY valid — ${body.data?.length ?? 0} models visible`);
}

async function privyRequest(path, init = {}) {
  const basic = Buffer.from(`${PRIVY_APP_ID}:${PRIVY_APP_SECRET}`).toString("base64");
  const res = await fetch(`https://api.privy.io${path}`, {
    ...init,
    headers: {
      "privy-app-id": PRIVY_APP_ID,
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) {
    throw new Error(`Privy ${init.method ?? "GET"} ${path} → ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function createOrGetWallet(externalId, displayName) {
  // Creation is idempotent on external_id server-side is NOT guaranteed by Privy,
  // so check the wallet list first to make re-runs safe.
  const list = await privyRequest(`/v1/wallets?external_id=${encodeURIComponent(externalId)}`);
  const existing = (list.data ?? list)?.find?.((w) => w.external_id === externalId);
  if (existing) {
    console.log(`✓ ${displayName} wallet already exists — reusing`);
    return existing;
  }
  const created = await privyRequest("/v1/wallets", {
    method: "POST",
    body: JSON.stringify({
      chain_type: "ethereum",
      display_name: displayName,
      external_id: externalId,
    }),
  });
  console.log(`✓ ${displayName} wallet created`);
  return created;
}

async function main() {
  await verifyAnthropic();

  const agent = await createOrGetWallet("ledgerline-agent", "Ledgerline Agent");
  const seller = await createOrGetWallet("ledgerline-seller", "Ledgerline Seller");

  if (agent.address.toLowerCase() === seller.address.toLowerCase()) {
    fail("Agent and seller resolved to the same address — PRD §3 requires two distinct wallets");
  }

  console.log("\n--- Add these to .env ---");
  console.log(`PRIVY_AGENT_WALLET_ID=${agent.id}`);
  console.log(`PRIVY_AGENT_WALLET_ADDRESS=${agent.address}`);
  console.log(`PRIVY_SELLER_WALLET_ID=${seller.id}`);
  console.log(`PRIVY_SELLER_WALLET_ADDRESS=${seller.address}`);
  console.log("\nFund the AGENT address (not seller) via:");
  console.log("  MON:  https://faucet.monad.xyz");
  console.log("  USDC: https://faucet.circle.com  (select 'Monad Testnet')");
}

main().catch((err) => fail(err.message));
