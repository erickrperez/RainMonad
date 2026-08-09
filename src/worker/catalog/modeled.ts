// Transport is connective tissue for the night-out plan, not the ratings
// star — findings doc R22 recommends modeled fares over a fragile live
// rideshare-fare scrape (no free/Apify passenger-fare source exists).
// Zero cost, zero latency, real enough to demonstrate per-category
// enforcement on the transport card.
import type { CatalogItem, CatalogSource } from "./types.ts";
import type { CategoryKey } from "../../lib/categories.ts";

interface ModeledProvider {
  name: string;
  fareCents: number;
  label: string;
}

const TRANSPORT_PROVIDERS: ModeledProvider[] = [
  { name: "Rideshare (shared)", fareCents: 1200, label: "$12 est." },
  { name: "Rideshare (standard)", fareCents: 1800, label: "$18 est." },
  { name: "Rideshare (premium)", fareCents: 3200, label: "$32 est." },
  { name: "Taxi", fareCents: 2500, label: "$25 est." },
];

export function modeledTransportItems(args: { categoryKey: CategoryKey; mcc: number }): CatalogItem[] {
  const fetchedAt = Date.now();
  const source: CatalogSource = "modeled";
  return TRANSPORT_PROVIDERS.map((p, i) => ({
    id: `${args.categoryKey}-modeled-${i}`,
    categoryKey: args.categoryKey,
    mcc: args.mcc,
    name: p.name,
    rating: 3.5, // neutral — no ratings signal for a modeled category
    reviewCount: 0,
    priceCents: p.fareCents,
    priceLabel: p.label,
    meta: { source, fetchedAt },
  }));
}
