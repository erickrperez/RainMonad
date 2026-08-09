import { formatCents } from "../../lib/format.ts";
import { mccLabel } from "../../lib/mcc.ts";
import type { Receipt } from "../../lib/types.ts";

interface Props {
  receipts: Receipt[];
  allowedMccs: number[];
}

// Card-face colors are fixed (cf-*), not the theme-flippable rail tokens —
// the card art stays rich dark regardless of the app's light/dark mode, the
// way a real bank app renders card art independent of its own chrome theme.
const STATUS_META: Record<Receipt["outcome"], { label: string; hint: string; dot: string; ring: string; text: string; glow: string }> = {
  APPROVED: {
    label: "Active",
    hint: "Authorized, awaiting settlement",
    dot: "bg-cf-success",
    ring: "border-cf-success/40",
    text: "text-cf-success",
    glow: "bg-cf-success",
  },
  DECLINED: {
    label: "Active",
    hint: "A declined authorization does not cancel a card",
    dot: "bg-cf-success",
    ring: "border-cf-success/40",
    text: "text-cf-success",
    glow: "bg-cf-success",
  },
  SETTLED: {
    label: "Canceled",
    hint: "Rain cancels the scoped card after settlement",
    dot: "bg-cf-neutral",
    ring: "border-cf-hairline",
    text: "text-cf-neutral",
    glow: "bg-cf-neutral",
  },
  REFUNDED: {
    label: "Canceled · Refunded",
    hint: "Settlement amount returned on-chain",
    dot: "bg-cf-refunded",
    ring: "border-cf-refunded/40",
    text: "text-cf-refunded",
    glow: "bg-cf-refunded",
  },
};

/**
 * The most recently minted scoped card. Rain never echoes a PAN back to us
 * (PRD §7.3.9) — only `last4` — so there is no decrypted card data to leak
 * here even in a screen-share.
 */
export function CardPanel({ receipts, allowedMccs }: Props) {
  const latest = [...receipts].reverse().find((r) => r.rail === "CARD" && r.cardLast4);

  return (
    <div className="panel p-6 sm:p-7">
      <h2 className="panel-title mb-6">Scoped card</h2>

      {!latest ? (
        <div className="flex aspect-[1.586/1] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-hairline-strong text-center">
          <span className="text-sm font-medium text-text-secondary">No card minted yet</span>
          <span className="max-w-[220px] text-xs text-text-tertiary">
            A scoped Visa card mints the moment the agent proposes a card-rail purchase.
          </span>
        </div>
      ) : (
        <CardFace receipt={latest} />
      )}

      <div className="mt-5 flex flex-wrap gap-1.5">
        {allowedMccs.length === 0 ? (
          <span className="rounded-full border border-hairline px-2.5 py-1 text-xs font-medium text-text-secondary">
            Unrestricted
          </span>
        ) : (
          allowedMccs.map((mcc) => (
            <span
              key={mcc}
              className="mono rounded-full border border-hairline bg-surface-raised px-2.5 py-1 text-xs text-text-secondary"
            >
              {mcc} · {mccLabel(mcc)}
            </span>
          ))
        )}
      </div>
    </div>
  );
}

function CardFace({ receipt }: { receipt: Receipt }) {
  const meta = STATUS_META[receipt.outcome];
  const holdCeilingCents =
    receipt.cardCapCents !== undefined ? Math.round(receipt.cardCapCents * 1.2) : undefined;

  return (
    <div>
      <div
        className={`card-face-texture relative isolate min-h-[190px] overflow-hidden rounded-xl border ${meta.ring} bg-gradient-to-br from-cf-bg-1 via-cf-bg-2 to-cf-bg-3 p-5 transition-colors duration-500 sm:p-6`}
      >
        <div className={`pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full opacity-20 blur-3xl ${meta.glow}`} />

        <div className="relative flex items-start justify-between">
          <div className="grid h-8 w-11 grid-cols-3 grid-rows-2 gap-px rounded-md bg-gradient-to-br from-[#f3e3ab] to-[#b4903f] p-[3px]">
            {Array.from({ length: 6 }).map((_, i) => (
              <span key={i} className="rounded-[1px] bg-black/20" />
            ))}
          </div>
          <span
            className={`flex items-center gap-1.5 rounded-full border ${meta.ring} bg-cf-bg-3/50 px-2.5 py-1 text-[11px] font-medium ${meta.text}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
            {meta.label}
          </span>
        </div>

        <div className="mono relative mt-7 text-2xl font-semibold tracking-[0.18em] text-cf-text/95 sm:text-[26px]">
          •••• •••• •••• {receipt.cardLast4}
        </div>

        <div className="relative mt-7 flex items-end justify-between">
          <div className="flex gap-5">
            <div>
              <div className="text-[10px] text-cf-text-dim/80 uppercase tracking-wide">Cap</div>
              <div className="mono text-sm font-medium text-cf-text">
                {receipt.cardCapCents !== undefined ? formatCents(receipt.cardCapCents) : "—"}
              </div>
            </div>
            {holdCeilingCents !== undefined && (
              <div>
                <div className="text-[10px] text-cf-text-dim/80 uppercase tracking-wide">Hold ceiling</div>
                <div className="mono text-sm font-medium text-cf-text">{formatCents(holdCeilingCents)}</div>
              </div>
            )}
          </div>
          <div className="text-right font-display text-lg leading-none font-bold tracking-tight text-cf-text/90 italic">
            VISA
            <span className="mt-1 block font-body text-[9px] font-medium tracking-[0.2em] text-cf-text-dim not-italic">
              SCOPED
            </span>
          </div>
        </div>
      </div>
      <p className="mt-3 text-xs text-text-tertiary">{meta.hint}</p>
    </div>
  );
}
