// Bundled, committed fallback catalog — the cold-start floor for a brand-new
// deployment or an evicted CatalogStore before the first warm refresh has
// ever run. Small, plausible, static; never itself considered "live" data
// (meta.source is always "fixture"). See findings doc R13/R14.
import type { CatalogItem, CatalogSource } from "./types.ts";
import { CATALOG_CATEGORIES, type CategoryKey } from "../../lib/categories.ts";
import { modeledTransportItems } from "./modeled.ts";

const FIXTURE_VENUES: Record<Exclude<CategoryKey, "transport">, { name: string; rating: number; reviews: number; cents: number; label: string }[]> = {
  dining: [
    { name: "Sunrise Deli", rating: 4.5, reviews: 210, cents: 1800, label: "$15-20" },
    { name: "Fancy Bistro", rating: 4.7, reviews: 340, cents: 4200, label: "$35-50" },
  ],
  drinks: [
    { name: "Rooftop Bar", rating: 4.3, reviews: 180, cents: 2200, label: "$18-25" },
    { name: "Corner Pub", rating: 4.1, reviews: 95, cents: 1500, label: "$12-18" },
  ],
  dessert: [
    { name: "Sweet Spot", rating: 4.6, reviews: 150, cents: 900, label: "$7-11" },
    { name: "Gelato House", rating: 4.4, reviews: 120, cents: 700, label: "$5-9" },
  ],
  events: [
    { name: "Local Live Music Night", rating: 3.5, reviews: 0, cents: 3000, label: "$25-35" },
    { name: "Comedy Showcase", rating: 3.5, reviews: 0, cents: 2000, label: "$15-25" },
  ],
  movies: [
    { name: "New Release Screening", rating: 3.5, reviews: 0, cents: 1500, label: "$12-18" },
  ],
};

export function fixtureCatalog(categoryKey: CategoryKey): CatalogItem[] {
  if (categoryKey === "transport") return modeledTransportItems({ categoryKey, mcc: mccFor(categoryKey) });

  const fetchedAt = Date.now();
  const source: CatalogSource = "fixture";
  const mcc = mccFor(categoryKey);
  return FIXTURE_VENUES[categoryKey].map((v, i) => ({
    id: `${categoryKey}-fixture-${i}`,
    categoryKey,
    mcc,
    name: v.name,
    rating: v.rating,
    reviewCount: v.reviews,
    priceCents: v.cents,
    priceLabel: v.label,
    meta: { source, fetchedAt },
  }));
}

function mccFor(categoryKey: CategoryKey): number {
  return CATALOG_CATEGORIES.find((c) => c.key === categoryKey)!.mcc;
}
