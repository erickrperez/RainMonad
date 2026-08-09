// Pre-demo warm-catalog run: hits the running Worker's POST
// /api/catalog/refresh, the same route the "Refresh data" UI button calls.
// Never runs automatically (no Cron — findings doc R24: pre-demo warm only)
// — this is the CLI half of that manual trigger, for warming the catalog
// before a rehearsal/demo without opening the UI.
//
// Usage: BASE_URL=http://localhost:5173 node --env-file=.env scripts/warm-catalog.ts

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";

interface RefreshResult {
  categoryKey: string;
  ok: boolean;
  itemCount: number;
  error?: string;
}

async function main() {
  console.log(`Warming catalog against ${BASE_URL} ...`);
  const start = Date.now();
  const res = await fetch(`${BASE_URL}/api/catalog/refresh`, { method: "POST" });
  const body = (await res.json()) as { ok: boolean; results: RefreshResult[] };
  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);

  for (const r of body.results) {
    const status = r.ok ? `✓ ${r.itemCount} items` : `✗ ${r.error}`;
    console.log(`  ${r.categoryKey.padEnd(10)} ${status}`);
  }
  console.log(`\nDone in ${elapsedSec}s — ${body.ok ? "all categories warmed" : "some categories failed (see above; failed categories keep their prior data)"}`);
  if (!body.ok) process.exit(1);
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
