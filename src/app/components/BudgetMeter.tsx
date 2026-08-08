import { formatCents } from "../../lib/format.ts";
import type { Receipt } from "../../lib/types.ts";

interface Props {
  budgetCents: number;
  spentByRail: { x402: number; card: number };
  remaining: number;
  declined: Receipt[];
}

/**
 * The signature element (PRD §12): cyan fills from the left as x402 spend
 * accrues, amber fills from the right as card spend accrues, the gap is
 * remaining budget. Declined attempts render as hollow ticks positioned by
 * the amount they would have consumed — visible pressure the policy
 * absorbed without ever touching the fill.
 */
export function BudgetMeter({ budgetCents, spentByRail, remaining, declined }: Props) {
  const pct = (cents: number) => (budgetCents > 0 ? Math.min(100, (cents / budgetCents) * 100) : 0);
  const x402Pct = pct(spentByRail.x402);
  const cardPct = pct(spentByRail.card);

  return (
    <div className="budget-meter">
      <div className="budget-meter-track" role="img" aria-label={`Remaining ${formatCents(remaining)} of ${formatCents(budgetCents)}`}>
        <div className="budget-meter-fill budget-meter-fill--x402" style={{ width: `${x402Pct}%` }} />
        <div className="budget-meter-fill budget-meter-fill--card" style={{ width: `${cardPct}%` }} />
        {declined.map((r) => (
          <div
            key={r.seq}
            className="budget-meter-tick"
            style={{ left: `${pct(r.amountCents)}%` }}
            title={`Declined: ${formatCents(r.amountCents)} at ${r.payeeLabel}`}
          />
        ))}
      </div>
      <div className="budget-meter-labels">
        <span className="budget-meter-label budget-meter-label--x402">◀ x402 {formatCents(spentByRail.x402)}</span>
        <span className="budget-meter-label budget-meter-label--remaining mono">
          remaining {formatCents(remaining)} of {formatCents(budgetCents)}
        </span>
        <span className="budget-meter-label budget-meter-label--card">card {formatCents(spentByRail.card)} ▶</span>
      </div>
    </div>
  );
}
