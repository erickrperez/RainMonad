import { formatCents, truncateHash } from "../../lib/format.ts";
import { mccLabel } from "../../lib/mcc.ts";
import type { Receipt } from "../../lib/types.ts";

const OUTCOME_META: Record<Receipt["outcome"], { dot: string; stripe: string; text: string; tag: string }> = {
  SETTLED: { dot: "●", stripe: "bg-card", text: "text-card", tag: "SETTLED" },
  APPROVED: { dot: "●", stripe: "bg-card", text: "text-card", tag: "APPROVED" },
  DECLINED: { dot: "✕", stripe: "bg-declined", text: "text-declined", tag: "DECLINED" },
  REFUNDED: { dot: "↺", stripe: "bg-refunded", text: "text-refunded", tag: "REFUNDED" },
};

interface Props {
  receipts: Receipt[];
  explorerBase: string;
  onRefund?: (receipt: Receipt) => void;
}

export function ReceiptFeed({ receipts, explorerBase, onRefund }: Props) {
  return (
    <div className="panel scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto p-6 sm:p-7">
      <h2 className="panel-title mb-5">Receipts</h2>
      {receipts.length === 0 ? (
        <p className="text-sm text-text-tertiary">No receipts yet.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {[...receipts].reverse().map((r) => {
            const meta = OUTCOME_META[r.outcome];
            return (
              <div key={r.seq} className="fade-up relative overflow-hidden rounded-lg border border-hairline bg-surface-raised pl-4">
                <span className={`absolute top-0 bottom-0 left-0 w-[3px] ${meta.stripe}`} />
                <div className="px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${
                        r.rail === "X402" ? "bg-x402/15 text-x402" : "bg-card/15 text-card"
                      }`}
                    >
                      {r.rail}
                    </span>
                    <span className={`flex-1 text-xs font-semibold ${meta.text}`}>
                      {meta.dot} {meta.tag}
                    </span>
                    <span className="mono text-sm font-semibold text-text-primary">{formatCents(r.amountCents)}</span>
                  </div>

                  <div className="mt-1.5 text-xs text-text-secondary">
                    {r.payeeLabel}
                    {r.mcc > 0 ? ` · ${r.mcc} (${mccLabel(r.mcc)})` : ""}
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="mono truncate text-xs text-text-tertiary">{r.detail}</span>
                    {r.txHash && (
                      <a
                        className="mono shrink-0 text-xs text-text-tertiary transition-colors hover:text-text-primary"
                        href={`${explorerBase}/tx/${r.txHash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {truncateHash(r.txHash)} ↗
                      </a>
                    )}
                  </div>

                  {r.outcome === "SETTLED" && r.rail === "CARD" && r.reservationId && onRefund && (
                    <button
                      className="mt-2.5 rounded-md border border-hairline px-2.5 py-1 text-xs font-medium text-text-secondary transition-colors hover:border-refunded/50 hover:text-refunded"
                      onClick={() => onRefund(r)}
                    >
                      Refund
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
