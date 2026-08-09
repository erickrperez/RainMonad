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
 * absorbed without ever touching the fill ("the model was fooled, the
 * system wasn't").
 */
export function BudgetMeter({ budgetCents, spentByRail, remaining, declined }: Props) {
  const pct = (cents: number) => (budgetCents > 0 ? Math.min(100, (cents / budgetCents) * 100) : 0);
  const x402Pct = pct(spentByRail.x402);
  const cardPct = pct(spentByRail.card);

  return (
    <div className="panel p-6 sm:p-7">
      <div className="mb-6 flex items-center justify-between">
        <h2 className="panel-title">Budget meter</h2>
        {declined.length > 0 && (
          <span className="mono flex items-center gap-1.5 text-xs font-medium text-declined">
            <span className="inline-block h-2 w-2 rounded-full border-2 border-declined" />
            {declined.length} declined
          </span>
        )}
      </div>

      <div
        className="relative h-9 rounded-full border border-hairline bg-ink"
        role="img"
        aria-label={`Remaining ${formatCents(remaining)} of ${formatCents(budgetCents)}. ${formatCents(
          spentByRail.x402,
        )} spent over x402, ${formatCents(spentByRail.card)} spent by card${
          declined.length ? `, ${declined.length} declined attempts` : ""
        }.`}
      >
        <div className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_2px_6px_rgb(0,0,0,0.12)]" />

        <div
          className="absolute inset-y-0 left-0 rounded-l-full bg-gradient-to-r from-x402-deep to-x402 transition-[width] duration-700 ease-premium"
          style={{ width: `${x402Pct}%` }}
        >
          {x402Pct > 0 && <div className="absolute inset-y-0 right-0 w-2.5 bg-x402 opacity-50 blur-sm" />}
        </div>

        <div
          className="absolute inset-y-0 right-0 rounded-r-full bg-gradient-to-l from-card-deep to-card transition-[width] duration-700 ease-premium"
          style={{ width: `${cardPct}%` }}
        >
          {cardPct > 0 && <div className="absolute inset-y-0 left-0 w-2.5 bg-card opacity-50 blur-sm" />}
        </div>

        {declined.map((r) => (
          <div
            key={r.seq}
            className="tick-arrive absolute top-1/2 z-10 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-declined bg-ink shadow-glow-declined"
            style={{ left: `${pct(r.amountCents)}%` }}
            title={`Declined: ${formatCents(r.amountCents)} at ${r.payeeLabel}`}
          />
        ))}
      </div>

      <div className="mt-5 grid grid-cols-3 items-baseline gap-2">
        <span className="mono text-sm font-medium text-x402">◀ x402 {formatCents(spentByRail.x402)}</span>
        <span className="mono flex flex-col items-center text-center leading-none">
          <span className="text-xl font-bold text-text-primary sm:text-2xl">{formatCents(remaining)}</span>
          <span className="mt-1 font-body text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
            remaining
          </span>
        </span>
        <span className="mono text-right text-sm font-medium text-card">card {formatCents(spentByRail.card)} ▶</span>
      </div>
    </div>
  );
}
