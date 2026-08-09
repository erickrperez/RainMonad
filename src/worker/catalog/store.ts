import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import type { CatalogItem, CatalogSource, CatalogStatus } from "./types.ts";
import { CATALOG_CATEGORIES, type CategoryKey } from "../../lib/categories.ts";
import { fixtureCatalog } from "./fixture.ts";

/**
 * Single global instance (`getByName("global")`) — catalog data is shared
 * across every run, unlike LedgerRoom which is per-task. Holds the
 * pre-warmed, read-only-at-runtime snapshot: `/api/catalog/*` reads this
 * (milliseconds, no external calls on the hot path), and
 * `scripts/warm-catalog.ts` / `POST /api/catalog/refresh` are the only
 * writers. See findings doc R13/R14/R17.
 */
export class CatalogStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS items (
          category_key TEXT NOT NULL,
          id TEXT NOT NULL,
          mcc INTEGER NOT NULL,
          name TEXT NOT NULL,
          rating REAL NOT NULL,
          review_count INTEGER NOT NULL,
          price_cents INTEGER NOT NULL,
          price_label TEXT NOT NULL,
          source TEXT NOT NULL,
          fetched_at INTEGER NOT NULL,
          address TEXT,
          url TEXT,
          PRIMARY KEY (category_key, id)
        )
      `);

      // Cold-start floor (R14): a brand-new instance has never been warmed,
      // so every category starts from the bundled fixture rather than
      // returning empty until someone runs a refresh.
      const hasAny = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM items").one().n > 0;
      if (!hasAny) {
        for (const cat of CATALOG_CATEGORIES) {
          this.writeCategory(cat.key, fixtureCatalog(cat.key));
        }
      }
    });
  }

  private writeCategory(categoryKey: CategoryKey, items: CatalogItem[]): void {
    this.ctx.storage.sql.exec("DELETE FROM items WHERE category_key = ?", categoryKey);
    for (const item of items) {
      this.ctx.storage.sql.exec(
        `INSERT INTO items (category_key, id, mcc, name, rating, review_count, price_cents, price_label, source, fetched_at, address, url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        item.categoryKey,
        item.id,
        item.mcc,
        item.name,
        item.rating,
        item.reviewCount,
        item.priceCents,
        item.priceLabel,
        item.meta.source,
        item.meta.fetchedAt,
        item.meta.address ?? null,
        item.meta.url ?? null,
      );
    }
  }

  /** Atomic swap of one category's data — a failed refresh (thrown before
   * this is called) never touches what's already stored, so reads never
   * see a partial or empty category mid-refresh (R17: "failed refresh
   * never degrades reads"). */
  async replaceCategory(categoryKey: CategoryKey, items: CatalogItem[]): Promise<void> {
    this.writeCategory(categoryKey, items);
  }

  async getCategory(categoryKey: CategoryKey): Promise<CatalogItem[]> {
    return this.rowsToItems(
      this.ctx.storage.sql
        .exec("SELECT * FROM items WHERE category_key = ? ORDER BY rating DESC", categoryKey)
        .toArray(),
    );
  }

  async getSnapshot(): Promise<Record<CategoryKey, CatalogItem[]>> {
    const snapshot = {} as Record<CategoryKey, CatalogItem[]>;
    for (const cat of CATALOG_CATEGORIES) {
      snapshot[cat.key] = await this.getCategory(cat.key);
    }
    return snapshot;
  }

  async getStatus(): Promise<CatalogStatus> {
    const categories = CATALOG_CATEGORIES.map((cat) => {
      const row = this.ctx.storage.sql
        .exec<{ n: number; fetched_at: number | null; source: string | null }>(
          "SELECT COUNT(*) AS n, MAX(fetched_at) AS fetched_at, MIN(source) AS source FROM items WHERE category_key = ?",
          cat.key,
        )
        .one();
      return {
        categoryKey: cat.key,
        itemCount: row.n,
        fetchedAt: row.fetched_at,
        source: (row.source as CatalogSource | null) ?? null,
      };
    });
    return { categories };
  }

  private rowsToItems(rows: Record<string, SqlStorageValue>[]): CatalogItem[] {
    return rows.map((r) => ({
      id: r.id as string,
      categoryKey: r.category_key as CategoryKey,
      mcc: r.mcc as number,
      name: r.name as string,
      rating: r.rating as number,
      reviewCount: r.review_count as number,
      priceCents: r.price_cents as number,
      priceLabel: r.price_label as string,
      meta: {
        source: r.source as CatalogSource,
        fetchedAt: r.fetched_at as number,
        address: (r.address as string | null) ?? undefined,
        url: (r.url as string | null) ?? undefined,
      },
    }));
  }
}
