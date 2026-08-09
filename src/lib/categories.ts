// Expandable category registry — the single place that maps a selectable
// night-out category to its MCC (the same axis PolicyLedger v2's per-category
// caps and Rain's card MCC scoping both key on) and its data source. Adding a
// category is meant to be "add one entry here", not a scattered multi-file
// change. See findings doc §2.1/R1.

export type CategoryKey = "dining" | "drinks" | "dessert" | "events" | "movies" | "transport";

export interface CategoryDef {
  key: CategoryKey;
  mcc: number;
  label: string;
  /** How this category's catalog gets populated on a warm refresh. */
  source: "apify_google_maps" | "ticketmaster" | "modeled";
  /** Search term used against the source (Apify search query / Ticketmaster keyword). */
  searchTerm: string;
}

export const CATALOG_CATEGORIES: readonly CategoryDef[] = [
  { key: "dining", mcc: 5812, label: "Dining", source: "apify_google_maps", searchTerm: "restaurants" },
  { key: "drinks", mcc: 5813, label: "Drinks", source: "apify_google_maps", searchTerm: "bars" },
  { key: "dessert", mcc: 5814, label: "Dessert & Cafes", source: "apify_google_maps", searchTerm: "dessert shops" },
  { key: "events", mcc: 7922, label: "Events", source: "ticketmaster", searchTerm: "" },
  { key: "movies", mcc: 7832, label: "Movies", source: "ticketmaster", searchTerm: "film" },
  { key: "transport", mcc: 4121, label: "Transport", source: "modeled", searchTerm: "" },
] as const;

export function getCategory(key: CategoryKey): CategoryDef {
  const found = CATALOG_CATEGORIES.find((c) => c.key === key);
  if (!found) throw new Error(`Unknown catalog category: ${key}`);
  return found;
}

export function isCategoryKey(value: string): value is CategoryKey {
  return CATALOG_CATEGORIES.some((c) => c.key === value);
}

export const DEFAULT_CITY = "Austin, TX";
