import { formatCents } from "../../lib/format.ts";
import { allowedMccsLabel } from "../../lib/mcc.ts";
import type { Receipt } from "../../lib/types.ts";

interface Props {
  receipts: Receipt[];
  allowedMccs: number[];
}

const STATUS_TEXT: Record<Receipt["outcome"], string> = {
  SETTLED: "canceled by Rain after settlement",
  APPROVED: "active",
  DECLINED: "still active — a declined authorization does not cancel a card",
  REFUNDED: "canceled — refunded",
};

/**
 * The most recently minted scoped card. Rain never echoes a PAN back to us
 * (PRD §7.3.9) — only `last4` — so there is no decrypted card data to leak
 * here even in a screen-share.
 */
export function CardPanel({ receipts, allowedMccs }: Props) {
  const latest = [...receipts].reverse().find((r) => r.rail === "CARD" && r.cardLast4);
  if (!latest) return null;

  const holdCeilingCents =
    latest.cardCapCents !== undefined ? Math.round(latest.cardCapCents * 1.2) : undefined;

  return (
    <div className="card-panel">
      <h2 className="panel-title">Scoped card</h2>
      <div className="card-visual">
        <div className="card-visual-row">
          <span className="card-visual-network">VISA · scoped</span>
          <span className="card-visual-status">{STATUS_TEXT[latest.outcome]}</span>
        </div>
        <div className="card-visual-number mono">•••• •••• •••• {latest.cardLast4}</div>
        <div className="card-visual-row card-visual-row--sub">
          <span>cap {latest.cardCapCents !== undefined ? formatCents(latest.cardCapCents) : "—"}</span>
          {holdCeilingCents !== undefined && <span>hold ceiling {formatCents(holdCeilingCents)}</span>}
        </div>
        <div className="card-visual-row card-visual-row--sub">
          <span>{allowedMccsLabel(allowedMccs)}</span>
        </div>
      </div>
    </div>
  );
}
