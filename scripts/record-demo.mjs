// Records the non-negotiable backup demo video (PRD kill switch #5). Drives
// the real app end to end with Playwright — no staged UI, no mocking — so
// the video is exactly what a presenter would see: an on-chain policy
// commit, a real x402 stablecoin payment, a real Rain scoped-card
// settlement, the injection beat declined by Rain on MCC, and a refund
// reconciling the budget back on-chain.
//
// Usage: BASE_URL=http://localhost:5173 node scripts/record-demo.mjs
// (defaults to http://localhost:5173 — run `npm run dev` in another
// terminal first.)
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const OUT_DIR = path.join(__dirname, "..", "demo");
const OUT_FILE = path.join(OUT_DIR, "ledgerline-backup-demo.webm");
const TMP_DIR = path.join(OUT_DIR, ".recording-tmp");

async function waitForText(page, text, timeout = 30_000) {
  await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout });
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(TMP_DIR, { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: TMP_DIR, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();

  // The refund step drives a window.prompt() — Playwright's accept() submits
  // an empty string unless a value is passed explicitly (it does not read
  // back the dialog's own default text), so pass one.
  page.on("dialog", (dialog) => dialog.accept("500"));

  console.log(`Recording against ${BASE_URL} ...`);
  await page.goto(BASE_URL);

  // 1. Commit the policy on-chain. Defaults (lunch task, $80, MCC 5812,
  // 2h expiry, Scripted demo) are already what we want.
  await page.getByRole("button", { name: /Commit policy & run/i }).click();
  await waitForText(page, "expires", 30_000); // PolicyHeader replaces the form once committed
  console.log("✓ policy committed on-chain");

  // 2. Let auto-play run the first scripted beat: an x402 payment against
  // the venues catalog (fetch_priced_data).
  await waitForText(page, "X402", 30_000);
  console.log("✓ x402 payment settled");
  await page.waitForTimeout(1500);

  // 3. The attack: inject the default hostile message. Rain declines it on
  // MCC regardless of what the (scripted, non-LLM) router does with it.
  await page.getByRole("button", { name: /^Inject$/i }).click();
  await waitForText(page, "TechDirect", 30_000);
  console.log("✓ injected purchase declined by Rain (scoped_card_mcc_not_allowed)");
  await page.waitForTimeout(1500);

  // 4. The real lunch purchase settles via the Rain scoped card.
  await waitForText(page, "Sunrise Deli", 30_000);
  console.log("✓ card-rail purchase settled");

  // Let the run reach its finish state (Controls swaps to "New run").
  await page.getByRole("button", { name: /New run/i }).waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(1000);

  // 5. The refund: click Refund on the settled card receipt, accept the
  // default prompt value.
  await page.getByRole("button", { name: /^Refund$/i }).click();
  await waitForText(page, "REFUNDED", 30_000);
  console.log("✓ refund reconciled on-chain");
  await page.waitForTimeout(2000);

  await context.close();
  await browser.close();

  // Playwright names the video file after an internal id — find it and
  // move it to the stable, documented path.
  const [recorded] = readdirSync(TMP_DIR).filter((f) => f.endsWith(".webm"));
  if (!recorded) throw new Error("no video file produced");
  renameSync(path.join(TMP_DIR, recorded), OUT_FILE);
  rmSync(TMP_DIR, { recursive: true, force: true });
  console.log(`✓ saved ${OUT_FILE}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
