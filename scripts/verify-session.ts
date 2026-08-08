// PRD §7.1 acceptance gate: prints a real decrypted PAN, CVC, and last4.
// Run with: node --env-file=.env scripts/verify-session.ts
import { buildSessionId, decryptCardField } from "../src/worker/rain/session.ts";

const RAIN_BASE_URL = process.env.RAIN_BASE_URL ?? "https://api-dev.raincards.xyz/v1";
const RAIN_API_KEY = process.env.RAIN_API_KEY;
const RAIN_USER_ID = process.env.RAIN_USER_ID;
const RAIN_CONTRACT_ID = process.env.RAIN_CONTRACT_ID;

if (!RAIN_API_KEY || !RAIN_USER_ID || !RAIN_CONTRACT_ID) {
  console.error("✗ RAIN_API_KEY, RAIN_USER_ID, RAIN_CONTRACT_ID must be set in .env");
  process.exit(1);
}

async function rain(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const res = await fetch(`${RAIN_BASE_URL}${path}`, {
    ...init,
    redirect: "manual", // Rain proxies through redirects that would downgrade POST -> GET
    headers: {
      "Api-Key": RAIN_API_KEY!,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("Location");
    if (!location) throw new Error(`Redirect from ${path} with no Location header`);
    return rain(location.replace(RAIN_BASE_URL, ""), init);
  }

  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status}: ${text}`);
  return json;
}

async function main() {
  console.log("1. Funding collateral...");
  await rain("/simulate/collateral/fund", {
    method: "POST",
    body: JSON.stringify({ contractId: RAIN_CONTRACT_ID, currency: "rusd", amount: 100_000 }),
  });
  console.log("✓ collateral funded");

  console.log("2. Building sessionid...");
  const { secret, sessionId } = await buildSessionId();
  console.log("✓ sessionid built");

  console.log("3. Minting scoped card...");
  const card = await rain(`/issuing/users/${RAIN_USER_ID}/cards/scoped`, {
    method: "POST",
    headers: { sessionid: sessionId },
    body: JSON.stringify({ amountInUSDCents: 4299, allowedMccs: ["5812"] }),
  });
  console.log(`✓ card minted: ${card.id}`);

  console.log("4. Decrypting PAN + CVC...");
  const pan = await decryptCardField(secret, card.encryptedPan.iv, card.encryptedPan.data);
  const cvc = await decryptCardField(secret, card.encryptedCvc.iv, card.encryptedCvc.data);

  console.log("\n--- RESULT ---");
  console.log(`last4: ${card.last4}`);
  console.log(`PAN:   ${pan}`);
  console.log(`CVC:   ${cvc}`);

  if (!pan.endsWith(String(card.last4)) || pan.length < 15 || !/^\d+$/.test(pan)) {
    console.error("\n✗ PAN does not look valid (expected all-digit, ending in last4)");
    process.exit(1);
  }
  if (!/^\d{3,4}$/.test(cvc)) {
    console.error("\n✗ CVC does not look valid (expected 3-4 digits)");
    process.exit(1);
  }
  console.log("\n✓ sessionid crypto verified — PRD §7.1 acceptance gate passed");
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
