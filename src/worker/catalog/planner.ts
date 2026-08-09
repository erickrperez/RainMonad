// Deterministic in-code planner (findings doc R5.4): the model *proposes*
// wanting a plan and narrates tradeoffs, but the actual highest-rated-
// within-budget selection lives here so the claim is reproducible and
// auditable, not a model assertion.
import type { Env } from "../env.ts";
import type { CategoryCap, Plan, PlanLine } from "../../lib/types.ts";
import { CATALOG_CATEGORIES } from "../../lib/categories.ts";

/** For each category cap, picks the highest-rated catalog item that fits
 * both that category's own cap and the remaining aggregate budget.
 * Categories are considered in the order they were committed; a category
 * with no affordable candidate is skipped, not force-fit. Candidate lists
 * per category are small (a handful of items), so this greedy-by-declared-
 * order pass is cheap and — since categories don't compete for the same
 * line item — exact for "best pick per category within its own cap"; only
 * the shared aggregate budget makes categories interact at all, and this
 * still respects it by tracking running spend across the loop. */
export async function buildPlan(env: Env, args: { budgetCents: number; categoryCaps: CategoryCap[] }): Promise<Plan> {
  const store = env.CATALOG_STORE.getByName("global");
  const lines: PlanLine[] = [];
  const skippedCategories: Plan["skippedCategories"] = [];
  let spent = 0;

  for (const cap of args.categoryCaps) {
    const categoryDef = CATALOG_CATEGORIES.find((c) => c.mcc === cap.mcc);
    if (!categoryDef) {
      skippedCategories.push({ mcc: cap.mcc, categoryKey: String(cap.mcc), reason: "not a catalog category" });
      continue;
    }

    const items = await store.getCategory(categoryDef.key); // store.ts returns these pre-sorted by rating DESC
    const remaining = args.budgetCents - spent;
    const best = items.find((item) => item.priceCents <= cap.capCents && item.priceCents <= remaining);

    if (!best) {
      skippedCategories.push({
        mcc: cap.mcc,
        categoryKey: categoryDef.key,
        reason: "no catalog item fits this category's cap and the remaining budget",
      });
      continue;
    }

    lines.push({
      mcc: cap.mcc,
      categoryKey: categoryDef.key,
      itemId: best.id,
      itemName: best.name,
      rating: best.rating,
      priceCents: best.priceCents,
      priceLabel: best.priceLabel,
    });
    spent += best.priceCents;
  }

  return { lines, totalCents: spent, skippedCategories };
}

export function formatPlanForModel(plan: Plan): string {
  if (plan.lines.length === 0) {
    return "No affordable plan could be built — every category was skipped (see reasons). Consider adjusting the request or calling finish.";
  }
  const lineText = plan.lines
    .map(
      (l) =>
        `- ${l.categoryKey} (MCC ${l.mcc}): "${l.itemName}" — ${l.priceLabel}, rating ${l.rating.toFixed(1)}, $${(l.priceCents / 100).toFixed(2)}`,
    )
    .join("\n");
  const skippedText = plan.skippedCategories.length
    ? `\nSkipped: ${plan.skippedCategories.map((s) => `${s.categoryKey} (${s.reason})`).join("; ")}`
    : "";
  return `Proposed plan (highest-rated item per category, within each category's cap and the total budget):\n${lineText}\nTotal: $${(plan.totalCents / 100).toFixed(2)}${skippedText}`;
}
