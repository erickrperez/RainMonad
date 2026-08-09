// Ties the per-source clients (apify.ts, ticketmaster.ts, modeled.ts)
// together into one warm-refresh pass per category, writing atomically into
// CatalogStore. Shared by POST /api/catalog/refresh (manual UI button) and
// scripts/warm-catalog.ts (pre-demo CLI run) — see findings doc R17: "manual
// refresh + pre-demo script trigger", never on a request's hot path.
import type { Env } from "../env.ts";
import { CATALOG_CATEGORIES, DEFAULT_CITY, type CategoryKey } from "../../lib/categories.ts";
import { scrapeGoogleMaps } from "./apify.ts";
import { fetchTicketmasterEvents, applyPopularityProxy } from "./ticketmaster.ts";
import { modeledTransportItems } from "./modeled.ts";
import type { CatalogItem } from "./types.ts";

const MAX_RESULTS_PER_CATEGORY = 10;

export interface RefreshResult {
  categoryKey: CategoryKey;
  ok: boolean;
  itemCount: number;
  error?: string;
}

async function refreshCategory(env: Env, categoryKey: CategoryKey, city: string): Promise<CatalogItem[]> {
  const cat = CATALOG_CATEGORIES.find((c) => c.key === categoryKey)!;

  if (cat.source === "modeled") {
    return modeledTransportItems({ categoryKey: cat.key, mcc: cat.mcc });
  }

  if (cat.source === "apify_google_maps") {
    return scrapeGoogleMaps(
      { apiKey: env.APIFY_API_KEY },
      { categoryKey: cat.key, mcc: cat.mcc, searchTerm: `${cat.searchTerm} in ${city}`, locationQuery: city, maxResults: MAX_RESULTS_PER_CATEGORY },
    );
  }

  // ticketmaster
  const events = await fetchTicketmasterEvents(
    { apiKey: env.TICKETMASTER_API_KEY },
    {
      categoryKey: cat.key,
      mcc: cat.mcc,
      city,
      keyword: cat.searchTerm || undefined,
      maxResults: MAX_RESULTS_PER_CATEGORY,
    },
  );
  return applyPopularityProxy(events, { apiKey: env.APIFY_API_KEY }, `${cat.label} ${city}`);
}

/** Refreshes every category independently — one category's failure (a
 * quota, an outage) never blocks the others, and never touches what's
 * already stored for it (CatalogStore.replaceCategory only writes on
 * success). This is the one place real money gets spent (Apify) and the
 * one function that should never run on a request's hot path. */
export async function refreshAllCategories(env: Env, city: string = DEFAULT_CITY): Promise<RefreshResult[]> {
  const store = env.CATALOG_STORE.getByName("global");
  const results: RefreshResult[] = [];

  for (const cat of CATALOG_CATEGORIES) {
    try {
      const items = await refreshCategory(env, cat.key, city);
      await store.replaceCategory(cat.key, items);
      results.push({ categoryKey: cat.key, ok: true, itemCount: items.length });
    } catch (err) {
      results.push({
        categoryKey: cat.key,
        ok: false,
        itemCount: 0,
        error: err instanceof Error ? err.message : "refresh failed",
      });
    }
  }

  return results;
}
