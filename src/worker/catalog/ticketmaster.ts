// Ticketmaster Discovery API client — real event/ticket pricing (findings
// doc R0.2/R1: key+secret already held, free tier, 5,000 calls/day, no
// signup step). No ratings field exists on this API; popularity comes from
// apify.ts's Google Trends proxy layered on top in store.ts, not from here.
import type { CatalogItem, CatalogSource } from "./types.ts";
import type { CategoryKey } from "../../lib/categories.ts";
import { scrapeGoogleTrendsPopularity, type ApifyConfig } from "./apify.ts";

export interface TicketmasterConfig {
  apiKey: string;
}

interface TmPriceRange {
  min?: number;
  max?: number;
}
interface TmEvent {
  id: string;
  name: string;
  url?: string;
  priceRanges?: TmPriceRange[];
  classifications?: { segment?: { name?: string } }[];
  _embedded?: { venues?: { name?: string; city?: { name?: string } }[] };
}
interface TmEventsResponse {
  _embedded?: { events?: TmEvent[] };
}

const DEFAULT_TICKET_CENTS = 4000; // fallback when Ticketmaster has no priceRanges for an event — common for free/TBD-price listings

export async function fetchTicketmasterEvents(
  config: TicketmasterConfig,
  args: {
    categoryKey: CategoryKey;
    mcc: number;
    city: string;
    keyword?: string;
    classificationName?: string;
    maxResults: number;
  },
): Promise<CatalogItem[]> {
  const url = new URL("https://app.ticketmaster.com/discovery/v2/events.json");
  url.searchParams.set("apikey", config.apiKey);
  url.searchParams.set("city", args.city);
  url.searchParams.set("size", String(args.maxResults));
  if (args.keyword) url.searchParams.set("keyword", args.keyword);
  if (args.classificationName) url.searchParams.set("classificationName", args.classificationName);

  const res = await fetch(url.toString());
  const text = await res.text();
  if (!res.ok) throw new Error(`Ticketmaster events -> ${res.status}: ${text}`);
  const body = text ? (JSON.parse(text) as TmEventsResponse) : {};
  const events = body._embedded?.events ?? [];

  const fetchedAt = Date.now();
  const source: CatalogSource = "ticketmaster";
  return events.map((e) => {
    const range = e.priceRanges?.[0];
    const cents =
      range?.min !== undefined && range?.max !== undefined
        ? Math.round(((range.min + range.max) / 2) * 100)
        : DEFAULT_TICKET_CENTS;
    const label =
      range?.min !== undefined && range?.max !== undefined
        ? `$${range.min}-${range.max}`
        : "price unavailable, estimated";
    const venueName = e._embedded?.venues?.[0]?.name;
    return {
      id: `${args.categoryKey}-tm-${e.id}`,
      categoryKey: args.categoryKey,
      mcc: args.mcc,
      name: e.name,
      rating: 3.5, // neutral placeholder — Ticketmaster has no ratings; see meta.source
      reviewCount: 0,
      priceCents: cents,
      priceLabel: label,
      meta: { source, fetchedAt, address: venueName, url: e.url },
    } satisfies CatalogItem;
  });
}

/** Layers the Google Trends popularity proxy (apify.ts) onto a Ticketmaster
 * batch's ratings, uniformly across the batch — see apify.ts's
 * scrapeGoogleTrendsPopularity doc comment for why this is category-level,
 * not per-item. No-ops (keeps the neutral 3.5) if Trends is unavailable. */
export async function applyPopularityProxy(
  items: CatalogItem[],
  apifyConfig: ApifyConfig,
  searchTerm: string,
): Promise<CatalogItem[]> {
  const popularity = await scrapeGoogleTrendsPopularity(apifyConfig, { searchTerm });
  if (popularity === null) return items;
  return items.map((item) => ({ ...item, rating: popularity }));
}
