// One-shot: create a Privy wallet policy (PRD §"Three independent
// enforcement layers") that restricts the agent wallet, AT SIGNING TIME, to
// only what this app legitimately does — contract calls to
// LEDGER_CONTRACT_ADDRESS, and USDC ERC-3009 payment authorizations capped
// at the same per-request ceiling already enforced client-side in
// x402/buyer.ts. Everything else is denied by default (Privy: "if the
// request does not satisfy any of the rules for the policy, the policy
// engine defaults to DENY").
//
// Run with: node --env-file=.env scripts/setup-agent-policy.mjs
// Idempotent: if PRIVY_POLICY_ID is already set in .env, skips creation and
// only re-attaches (attaching is itself idempotent).

const PRIVY_APP_ID = process.env.PRIVY_APP_ID;
const PRIVY_APP_SECRET = process.env.PRIVY_APP_SECRET;
const PRIVY_AGENT_WALLET_ID = process.env.PRIVY_AGENT_WALLET_ID;
const LEDGER_CONTRACT_ADDRESS = process.env.LEDGER_CONTRACT_ADDRESS;
const USDC_ADDRESS = process.env.USDC_ADDRESS;
const MONAD_CHAIN_ID = process.env.MONAD_CHAIN_ID;
// $0.05 in 6-decimal USDC atomic units — matches MAX_PAYMENT_ATOMIC_UNITS in
// src/worker/x402/buyer.ts. Keep these two in sync if either changes.
const MAX_PAYMENT_ATOMIC_UNITS = "50000";

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

for (const [name, val] of Object.entries({
  PRIVY_APP_ID,
  PRIVY_APP_SECRET,
  PRIVY_AGENT_WALLET_ID,
  LEDGER_CONTRACT_ADDRESS,
  USDC_ADDRESS,
  MONAD_CHAIN_ID,
})) {
  if (!val) fail(`${name} missing from .env`);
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

async function createPolicy() {
  const policy = await privyRequest("/v1/policies", {
    method: "POST",
    body: JSON.stringify({
      version: "1.0",
      name: "ledgerline-agent-wallet",
      chain_type: "ethereum",
      rules: [
        {
          name: "allow-contract-calls-to-ledger",
          method: "eth_signTransaction",
          conditions: [
            { field_source: "ethereum_transaction", field: "to", operator: "eq", value: LEDGER_CONTRACT_ADDRESS },
          ],
          action: "ALLOW",
        },
        {
          name: "allow-send-to-ledger",
          // Duplicate of the rule above under the sibling RPC method name —
          // whichever one @privy-io/node's createViemAccount actually
          // invokes for a local-signed + self-broadcast transaction is
          // covered either way.
          method: "eth_sendTransaction",
          conditions: [
            { field_source: "ethereum_transaction", field: "to", operator: "eq", value: LEDGER_CONTRACT_ADDRESS },
          ],
          action: "ALLOW",
        },
        {
          name: "allow-capped-usdc-payment-authorization",
          method: "eth_signTypedData_v4",
          conditions: [
            {
              field_source: "ethereum_typed_data_domain",
              field: "verifyingContract",
              operator: "eq",
              value: USDC_ADDRESS,
            },
            {
              // Types/primaryType must match @x402/evm's authorizationTypes
              // exactly (src/exact/client/index.js, ERC-3009) or the policy
              // engine won't recognize the message shape at all.
              field_source: "ethereum_typed_data_message",
              typed_data: {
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
                primary_type: "TransferWithAuthorization",
              },
              field: "value",
              operator: "lte",
              value: MAX_PAYMENT_ATOMIC_UNITS,
            },
          ],
          action: "ALLOW",
        },
      ],
    }),
  });
  console.log(`✓ policy created — id ${policy.id}`);
  return policy;
}

async function attachPolicy(policyId) {
  await privyRequest(`/v1/wallets/${PRIVY_AGENT_WALLET_ID}`, {
    method: "PATCH",
    body: JSON.stringify({ policy_ids: [policyId] }),
  });
  console.log(`✓ attached policy ${policyId} to agent wallet ${PRIVY_AGENT_WALLET_ID}`);
}

async function main() {
  let policyId = process.env.PRIVY_POLICY_ID;
  if (policyId) {
    console.log(`✓ PRIVY_POLICY_ID already set (${policyId}) — skipping creation, re-attaching only`);
  } else {
    const policy = await createPolicy();
    policyId = policy.id;
    console.log("\n--- Add this to .env ---");
    console.log(`PRIVY_POLICY_ID=${policyId}`);
    console.log("---\n");
  }
  await attachPolicy(policyId);
  console.log("\nRun `node --env-file=.env scripts/verify-agent-policy.ts` to confirm it actually enforces.");
}

main().catch((err) => fail(err.message));
