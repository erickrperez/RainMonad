// Apify client for the two actors validated live against the free-credit
// account during the night-out research (findings doc R7): the Google Maps
// Scraper for real venue ratings/prices, and the Google Trends Scraper as a
// best-effort popularity proxy for categories with no free ratings API
// (R21). Both run synchronously via Apify's run-sync-get-dataset-items
// endpoint — no polling needed, results come back in the same request.
import type { CatalogItem, CatalogSource } from "./types.ts";
import type { CategoryKey } from "../../lib/categories.ts";

export interface ApifyConfig {
  apiKey: string;
}

class ApifyError extends Error {
  constructor(actorId: string, status: number, body: string) {
    super(`Apify actor ${actorId} -> ${status}: ${body}`);
  }
}

async function runActorSync<T>(config: ApifyConfig, actorId: string, input: Record<string, unknown>): Promise<T[]> {
  const encodedActorId = actorId.replace("/", "~");
  const res = await fetch(
    `https://api.apify.com/v2/actors/${encodedActorId}/run-sync-get-dataset-items?token=${encodeURIComponent(config.apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  const text = await res.text();
  if (!res.ok) throw new ApifyError(actorId, res.status, text);
  return text ? (JSON.parse(text) as T[]) : [];
}

// --- Google Maps Scraper (compass/crawler-google-places) — venue ratings ---

interface GoogleMapsPlace {
  title?: string;
  totalScore?: number;
  reviewsCount?: number;
  price?: string; // bracket like "$10–20", or a single-$ tier, or absent
  categoryName?: string;
  address?: string;
  url?: string;
}

/** Bracket-midpoint mapping (findings doc R23) — keeps the plan grounded in
 * the venue's real scraped range rather than a single guessed number.
 * `fallbackCents` covers venues with no price field at all (some listings
 * omit it) so planning math never silently drops an item. */
function priceBracketToCents(price: string | undefined, fallbackCents: number): { cents: number; label: string } {
  if (!price) return { cents: fallbackCents, label: "price unknown" };
  // "$10–20" / "$10-20" style bracket.
  const rangeMatch = price.match(/\$?(\d+)\s*[–-]\s*\$?(\d+)/);
  if (rangeMatch) {
    const lo = Number(rangeMatch[1]);
    const hi = Number(rangeMatch[2]);
    return { cents: Math.round(((lo + hi) / 2) * 100), label: price };
  }
  // "$", "$$", "$$$", "$$$$" tier shorthand — map to representative per-person cost.
  const tierMatch = price.match(/^\${1,4}$/);
  if (tierMatch) {
    const tierCents = [1500, 3000, 6000, 10000];
    return { cents: tierCents[price.length - 1] ?? fallbackCents, label: price };
  }
  const singleMatch = price.match(/\$?(\d+)/);
  if (singleMatch) return { cents: Number(singleMatch[1]) * 100, label: price };
  return { cents: fallbackCents, label: price };
}

export async function scrapeGoogleMaps(
  config: ApifyConfig,
  args: { categoryKey: CategoryKey; mcc: number; searchTerm: string; locationQuery: string; maxResults: number },
): Promise<CatalogItem[]> {
  const places = await runActorSync<GoogleMapsPlace>(config, "compass/crawler-google-places", {
    searchStringsArray: [args.searchTerm],
    locationQuery: args.locationQuery,
    maxCrawledPlacesPerSearch: args.maxResults,
    scrapePlaceDetailPage: false, // R7: base search already has totalScore/reviewsCount/price; detail pages only add null-unless-requested fields we don't need
    maxReviews: 0,
    maxImages: 0,
    language: "en",
  });

  const fetchedAt = Date.now();
  return places
    .filter((p) => p.title && typeof p.totalScore === "number")
    .map((p, i) => {
      const { cents, label } = priceBracketToCents(p.price, 2000);
      const source: CatalogSource = "apify_google_maps";
      return {
        id: `${args.categoryKey}-gmaps-${i}-${p.title!.replace(/\W+/g, "").slice(0, 24)}`,
        categoryKey: args.categoryKey,
        mcc: args.mcc,
        name: p.title!,
        rating: p.totalScore!,
        reviewCount: p.reviewsCount ?? 0,
        priceCents: cents,
        priceLabel: label,
        meta: { source, fetchedAt, address: p.address, url: p.url },
      } satisfies CatalogItem;
    });
}

// --- Google Trends Scraper (apify/google-trends-scraper) — popularity proxy ---

interface TrendsTimelinePoint {
  value?: number[];
}
interface TrendsResult {
  interestOverTime_timelineData?: TrendsTimelinePoint[];
}

/** Category-level popularity, 0-5, from a single search term's average
 * interest-over-time score. Best-effort: entertainment categories (events,
 * movies) have no free per-item ratings API, so this is a uniform nudge
 * applied across a category's items, not a per-item score — honestly
 * labeled as a popularity proxy, not a rating (findings doc R21). */
export async function scrapeGoogleTrendsPopularity(
  config: ApifyConfig,
  args: { searchTerm: string; geo?: string },
): Promise<number | null> {
  try {
    const [result] = await runActorSync<TrendsResult>(config, "apify/google-trends-scraper", {
      searchTerms: [args.searchTerm],
      timeRange: "Past 12 months",
      geo: args.geo ?? "US",
      isMultiple: false,
    });
    const points = result?.interestOverTime_timelineData ?? [];
    const values = points.map((p) => p.value?.[0]).filter((v): v is number => typeof v === "number");
    if (values.length === 0) return null;
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.max(0, Math.min(5, avg / 20)); // Trends is 0-100 -> 0-5
  } catch {
    // Best-effort signal — a Trends failure must never block the category's
    // real data (Ticketmaster price/availability) from warming.
    return null;
  }
}
