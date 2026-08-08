import { formatCents, truncateHash } from "../../lib/format.ts";
import { mccLabel } from "../../lib/mcc.ts";
import type { Receipt } from "../../lib/types.ts";

const OUTCOME_DOT: Record<Receipt["outcome"], string> = {
  SETTLED: "●",
  APPROVED: "●",
  DECLINED: "✕",
  REFUNDED: "↺",
};

const OUTCOME_CLASS: Record<Receipt["outcome"], string> = {
  SETTLED: "receipt--settled",
  APPROVED: "receipt--settled",
  DECLINED: "receipt--declined",
  REFUNDED: "receipt--refunded",
};

interface Props {
  receipts: Receipt[];
  explorerBase: string;
  onRefund?: (receipt: Receipt) => void;
}

export function ReceiptFeed({ receipts, explorerBase, onRefund }: Props) {
  return (
    <div className="receipt-feed">
      <h2 className="panel-title">Receipts</h2>
      <div className="receipt-list">
        {receipts.length === 0 && <p className="empty-hint">No receipts yet.</p>}
        {[...receipts].reverse().map((r) => (
          <div key={r.seq} className={`receipt ${OUTCOME_CLASS[r.outcome]}`}>
            <div className="receipt-row">
              <span className={`receipt-rail-tag receipt-rail-tag--${r.rail.toLowerCase()}`}>{r.rail}</span>
              <span className="receipt-outcome">
                {OUTCOME_DOT[r.outcome]} {r.outcome}
              </span>
              <span className="receipt-amount mono">{formatCents(r.amountCents)}</span>
            </div>
            <div className="receipt-row receipt-row--sub">
              <span>
                {r.payeeLabel}
                {r.mcc > 0 ? ` · ${r.mcc} (${mccLabel(r.mcc)})` : ""}
              </span>
            </div>
            <div className="receipt-row receipt-row--sub">
              <span className="mono receipt-detail">{r.detail}</span>
              {r.txHash && (
                <a
                  className="mono receipt-link"
                  href={`${explorerBase}/tx/${r.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {truncateHash(r.txHash)} ↗
                </a>
              )}
            </div>
            {r.outcome === "SETTLED" && r.rail === "CARD" && r.reservationId && onRefund && (
              <button className="receipt-refund-btn" onClick={() => onRefund(r)}>
                Refund
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
