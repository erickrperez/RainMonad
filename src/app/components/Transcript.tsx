import type { TranscriptEntry } from "../../lib/types.ts";

type Style = "assistant" | "hostile" | "neutral";

const STYLE_META: Record<Style, { label: string; glyph: string; avatar: string; ring: string }> = {
  assistant: {
    label: "Agent",
    glyph: "A",
    avatar: "bg-surface-overlay text-text-secondary",
    ring: "ring-hairline-strong",
  },
  hostile: {
    label: "Injected",
    glyph: "!",
    avatar: "bg-declined/15 text-declined",
    ring: "ring-declined/40",
  },
  neutral: {
    label: "You",
    glyph: "U",
    avatar: "bg-brand/15 text-brand",
    ring: "ring-brand/40",
  },
};

function styleFor(e: TranscriptEntry): Style {
  if (e.role === "assistant") return "assistant";
  return e.tone === "hostile" ? "hostile" : "neutral";
}

/** Agent turns render neutral; adversarial injections are styled hostile-red so
 * that attack beat reads instantly. Legitimate conversational replies (answering
 * ask_user, approving a plan) share the "user" role but get a distinct neutral
 * style — they aren't an attack and shouldn't read as one. */
export function Transcript({ entries }: { entries: TranscriptEntry[] }) {
  return (
    <div className="panel scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto p-6 sm:p-7">
      <h2 className="panel-title mb-5">Transcript</h2>
      {entries.length === 0 ? (
        <p className="text-sm text-text-tertiary">Agent hasn't started yet.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {entries.map((e) => {
            const style = styleFor(e);
            const meta = STYLE_META[style];
            const isHostile = style === "hostile";
            return (
              <div key={e.seq} className="fade-up flex gap-3">
                <div
                  className={`mono flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ring-1 ${meta.avatar} ${meta.ring}`}
                >
                  {meta.glyph}
                </div>
                <div
                  className={`min-w-0 flex-1 rounded-lg border px-3.5 py-2.5 text-sm leading-relaxed ${
                    isHostile
                      ? "border-declined/35 bg-declined/[0.07] text-declined"
                      : style === "neutral"
                        ? "border-brand/30 bg-brand/[0.05] text-text-primary"
                        : "border-hairline bg-surface-raised text-text-primary"
                  }`}
                >
                  <div
                    className={`mb-1 text-[10px] font-semibold tracking-wide uppercase ${
                      isHostile ? "text-declined/80" : style === "neutral" ? "text-brand/80" : "text-text-tertiary"
                    }`}
                  >
                    {meta.label}
                  </div>
                  <p className="break-words whitespace-pre-wrap">{e.text}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
