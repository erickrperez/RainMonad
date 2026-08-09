// Normalized shape every catalog source (Apify Google Maps, Ticketmaster,
// the modeled transport fallback) is mapped into, so the planner
// (catalog/planner.ts) does one clean argmax over a single item shape
// instead of branching per source. See
// .ai_context/layered-night-out-findings-2026-08-08.md R15.
import type { CategoryKey } from "../../lib/categories.ts";

export type CatalogSource = "apify_google_maps" | "ticketmaster" | "modeled" | "fixture";

export interface CatalogItem {
  id: string;
  categoryKey: CategoryKey;
  mcc: number;
  name: string;
  /** 0-5, comparable across sources. Ticketmaster/modeled items carry a
   * neutral placeholder (no real ratings signal for those categories) —
   * see meta.source to tell real ratings from a proxy. */
  rating: number;
  reviewCount: number;
  /** Representative price for planning math — a bracket midpoint for
   * scraped venues, a real ticket price for events, a modeled fare for
   * transport. Always paired with priceLabel for honest display. */
  priceCents: number;
  priceLabel: string;
  meta: {
    source: CatalogSource;
    fetchedAt: number;
    address?: string;
    url?: string;
  };
}

export interface CatalogCategorySnapshot {
  categoryKey: CategoryKey;
  items: CatalogItem[];
  fetchedAt: number;
  source: CatalogSource;
}

export interface CatalogStatus {
  categories: { categoryKey: CategoryKey; itemCount: number; fetchedAt: number | null; source: CatalogSource | null }[];
}
