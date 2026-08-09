import { useState } from "react";
import { formatCents } from "../../lib/format.ts";
import { mccLabel } from "../../lib/mcc.ts";
import type { Receipt, MintedCard, CategoryCap } from "../../lib/types.ts";

interface Props {
  receipts: Receipt[];
  mintedCards: MintedCard[];
  categoryMccs: number[];
  categoryCaps: CategoryCap[];
}

type CardStatus = "unused" | "active" | "settled" | "refunded";

// Card-face colors are fixed (cf-*), not the theme-flippable rail tokens —
// the card art stays rich dark regardless of the app's light/dark mode, the
// way a real bank app renders card art independent of its own chrome theme.
const STATUS_META: Record<CardStatus, { label: string; hint: string; dot: string; ring: string; text: string; glow: string }> = {
  unused: {
    label: "Active",
    hint: "Minted up front, not yet spent",
    dot: "bg-cf-success",
    ring: "border-cf-success/40",
    text: "text-cf-success",
    glow: "bg-cf-success",
  },
  active: {
    label: "Active",
    hint: "A declined authorization does not cancel a card",
    dot: "bg-cf-success",
    ring: "border-cf-success/40",
    text: "text-cf-success",
    glow: "bg-cf-success",
  },
  settled: {
    label: "Canceled",
    hint: "Rain cancels the scoped card after settlement",
    dot: "bg-cf-declined",
    ring: "border-cf-declined/40",
    text: "text-cf-declined",
    glow: "bg-cf-declined",
  },
  refunded: {
    label: "Canceled · Refunded",
    hint: "Settlement amount returned on-chain",
    dot: "bg-cf-refunded",
    ring: "border-cf-refunded/40",
    text: "text-cf-refunded",
    glow: "bg-cf-refunded",
  },
};

/**
 * Card faces for the run: one per up-front-minted category card if this
 * policy has per-category caps (findings doc R3/R8 — all minted at
 * policy-commit time, before any purchase, so they're visible immediately),
 * or the single most-recently-minted per-purchase card for the original
 * flat-budget flow, which never pre-mints. Rain never echoes a PAN back to
 * us (PRD §7.3.9) — only `last4` — so masking here hides nothing we
 * actually have; reveal shows the non-secret operational detail instead.
 */
export function CardPanel({ receipts, mintedCards, categoryMccs, categoryCaps }: Props) {
  if (mintedCards.length > 0) {
    return <MultiCardGrid mintedCards={mintedCards} receipts={receipts} categoryCaps={categoryCaps} />;
  }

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
        <SingleCardFace receipt={latest} />
      )}

      <div className="mt-5 flex flex-wrap gap-1.5">
        {categoryMccs.length === 0 ? (
          <span className="rounded-full border border-hairline px-2.5 py-1 text-xs font-medium text-text-secondary">
            Unrestricted
          </span>
        ) : (
          categoryMccs.map((mcc) => (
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

function matchReceipt(card: MintedCard, receipts: Receipt[]): Receipt | undefined {
  return [...receipts].reverse().find((r) => r.mcc === card.mcc && r.cardLast4 === card.last4);
}

function cardStatus(card: MintedCard, receipt: Receipt | undefined): CardStatus {
  if (!receipt) return "unused";
  if (receipt.outcome === "SETTLED") return "settled";
  if (receipt.outcome === "REFUNDED") return "refunded";
  return "active"; // DECLINED / APPROVED — card stays usable
}

function MultiCardGrid({
  mintedCards,
  receipts,
  categoryCaps,
}: {
  mintedCards: MintedCard[];
  receipts: Receipt[];
  categoryCaps: CategoryCap[];
}) {
  const [revealedId, setRevealedId] = useState<string | null>(null);

  return (
    <div className="panel p-6 sm:p-7">
      <h2 className="panel-title mb-6">Category cards</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {mintedCards.map((card) => {
          const receipt = matchReceipt(card, receipts);
          const status = cardStatus(card, receipt);
          // The category's actual on-chain-enforced budget — distinct from
          // (and larger than) card.capCents, which is the Rain card's own
          // authorized amount, deliberately minted at capCents/1.2 so Rain's
          // 1.2x hold ceiling can never exceed this real cap (see
          // mintCategoryCards in router.ts). The card face should show the
          // budget the user actually set, not that internal safety margin.
          const categoryCapCents = categoryCaps.find((c) => c.mcc === card.mcc)?.capCents ?? card.capCents;
          return (
            <button
              key={card.cardId}
              type="button"
              onClick={() => setRevealedId((cur) => (cur === card.cardId ? null : card.cardId))}
              className="cursor-pointer text-left"
              aria-pressed={revealedId === card.cardId}
              aria-label={`${card.categoryKey} card, ending in ${card.last4}, ${STATUS_META[status].label}. Click to ${revealedId === card.cardId ? "hide" : "reveal"} details.`}
            >
              <CategoryCardFace
                card={card}
                categoryCapCents={categoryCapCents}
                status={status}
                receipt={receipt}
                revealed={revealedId === card.cardId}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CategoryCardFace({
  card,
  categoryCapCents,
  status,
  receipt,
  revealed,
}: {
  card: MintedCard;
  categoryCapCents: number;
  status: CardStatus;
  receipt: Receipt | undefined;
  revealed: boolean;
}) {
  const meta = STATUS_META[status];

  return (
    <div>
      <div
        className={`card-face-texture relative isolate min-h-[170px] overflow-hidden rounded-xl border ${meta.ring} p-5 transition-colors duration-500`}
      >
        <div className={`pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full opacity-20 blur-3xl ${meta.glow}`} />

        <div className="relative flex items-start justify-between">
          <span className="rounded-full border border-cf-hairline bg-cf-bg-3/50 px-2.5 py-1 text-[11px] font-medium capitalize text-cf-text-dim">
            {card.categoryKey}
          </span>
          <span
            className={`flex items-center gap-1.5 rounded-full border ${meta.ring} bg-cf-bg-3/50 px-2.5 py-1 text-[11px] font-medium ${meta.text}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
            {meta.label}
          </span>
        </div>

        <div className="mono relative mt-6 text-xl font-semibold tracking-[0.16em] text-cf-text/95">
          •••• •••• •••• {card.last4}
        </div>

        {!revealed ? (
          <div className="relative mt-6 flex items-end justify-between">
            <div>
              <div className="text-[10px] text-cf-text-dim/80 uppercase tracking-wide">Cap</div>
              <div className="mono text-sm font-medium text-cf-text">{formatCents(categoryCapCents)}</div>
            </div>
            <div className="text-right text-[10px] text-cf-text-dim/80">Click to reveal</div>
          </div>
        ) : (
          <div className="relative mt-6 space-y-1.5 text-xs">
            <div className="flex justify-between text-cf-text-dim">
              <span>MCC</span>
              <span className="mono text-cf-text">{card.mcc}</span>
            </div>
            <div className="flex justify-between text-cf-text-dim">
              <span>Card limit</span>
              <span className="mono text-cf-text">{formatCents(categoryCapCents)}</span>
            </div>
            {receipt && (
              <div className="flex justify-between text-cf-text-dim">
                <span>{receipt.outcome === "SETTLED" ? "Settled" : receipt.outcome === "REFUNDED" ? "Refunded" : "Last attempt"}</span>
                <span className="mono text-cf-text">{formatCents(receipt.amountCents)}</span>
              </div>
            )}
            {receipt && (
              <div className="flex justify-between text-cf-text-dim">
                <span>Merchant</span>
                <span className="max-w-[60%] truncate text-cf-text">{receipt.payeeLabel}</span>
              </div>
            )}
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-text-tertiary">{meta.hint}</p>
    </div>
  );
}

function SingleCardFace({ receipt }: { receipt: Receipt }) {
  const meta: (typeof STATUS_META)[CardStatus] =
    receipt.outcome === "SETTLED"
      ? STATUS_META.settled
      : receipt.outcome === "REFUNDED"
        ? STATUS_META.refunded
        : STATUS_META.active;
  const holdCeilingCents =
    receipt.cardCapCents !== undefined ? Math.round(receipt.cardCapCents * 1.2) : undefined;

  return (
    <div>
      <div
        className={`card-face-texture relative isolate min-h-[190px] overflow-hidden rounded-xl border ${meta.ring} p-5 transition-colors duration-500 sm:p-6`}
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
