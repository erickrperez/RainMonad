// Records the night-out multi-category demo video — the flagship capability
// added on top of the original lunch demo (record-demo.mjs): per-category
// on-chain budget caps, cards minted up front per category, a deterministic
// catalog-driven plan proposal, a human approval gate, and execution across
// multiple categories in one run. Drives the real app with Playwright, real
// Claude reasoning (Live agent mode), real Rain sandbox settlements, real
// on-chain writes — no staged UI, no mocking, same bar as record-demo.mjs.
//
// Usage: BASE_URL=http://localhost:5173 node scripts/record-nightout-demo.mjs
// (defaults to http://localhost:5173 — run `npm run dev` in another
// terminal first, with ANTHROPIC_API_KEY set for Live agent mode.)
import { chromium } from "playwright";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const OUT_DIR = path.join(__dirname, "..", "demo");
const OUT_FILE = path.join(OUT_DIR, "ledgerline-nightout-demo.webm");
const TMP_DIR = path.join(OUT_DIR, ".recording-nightout-tmp");

async function waitForText(page, text, timeout = 60_000) {
  await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout });
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(TMP_DIR, { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    recordVideo: { dir: TMP_DIR, size: { width: 1440, height: 1000 } },
  });
  const page = await context.newPage();

  console.log(`Recording against ${BASE_URL} ...`);
  await page.goto(BASE_URL);

  // 1. Configure a multi-category run: dining (default) + drinks + dessert,
  // each with its own cap, in Live agent mode with approval required — the
  // most demo-legible combination (real reasoning, human-in-the-loop gate).
  await page.getByLabel("Task").fill(
    "Plan a fun night out: dinner, drinks, and dessert. Use the plan tool and wait for my approval before spending.",
  );
  await page.getByLabel("Total budget (USD)").fill("90");

  await page.getByText("5813 · Drinks", { exact: true }).click();
  await page.getByText("5814 · Dessert & Cafes", { exact: true }).click();

  const capInputs = page.locator('input[placeholder="cap"]');
  await capInputs.nth(0).fill("40"); // dining
  await capInputs.nth(1).fill("30"); // drinks
  await capInputs.nth(2).fill("20"); // dessert

  await page.getByText("Live agent", { exact: true }).click();
  // Approval is on by default (RunSetup's initial state) — leave it checked
  // to show the human-in-the-loop beat.

  await page.getByRole("button", { name: /Commit policy & run/i }).click();
  await waitForText(page, "expires", 30_000); // PolicyHeader replaces the form once committed
  console.log("✓ policy committed on-chain: $90 total, dining/drinks/dessert each capped");

  // 2. Up-front card minting (findings doc R3/R8) — all three category cards
  // appear before any purchase happens.
  await waitForText(page, "Category cards", 30_000);
  await page.waitForTimeout(1500);
  console.log("✓ three category cards minted up front, visible before any spend");

  // 3. The real agent reasons its way to propose_plan (catalog-driven, not
  // model-invented) and the run pauses for approval.
  await waitForText(page, "Proposed plan", 60_000);
  console.log("✓ deterministic plan proposed from real catalog data");
  await page.waitForTimeout(1500);

  await page.getByRole("button", { name: /Approve plan/i }).waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: /Approve plan/i }).click();
  console.log("✓ plan approved by a human before any money moved");

  // 4. execute_plan fires each category line through the real payment
  // rails, reusing the pre-minted cards.
  await page.getByRole("button", { name: /New run/i }).waitFor({ state: "visible", timeout: 60_000 });
  console.log("✓ plan executed — all category purchases settled");
  await page.waitForTimeout(2500);

  await context.close();
  await browser.close();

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
