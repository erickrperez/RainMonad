import type { TranscriptEntry } from "../../lib/types.ts";

const ROLE_META: Record<TranscriptEntry["role"], { label: string; glyph: string; avatar: string; ring: string }> = {
  assistant: {
    label: "Agent",
    glyph: "A",
    avatar: "bg-surface-overlay text-text-secondary",
    ring: "ring-hairline-strong",
  },
  user: {
    label: "Injected",
    glyph: "!",
    avatar: "bg-declined/15 text-declined",
    ring: "ring-declined/40",
  },
};

/** Agent turns render neutral; injected adversarial messages are styled hostile-red
 * so the attack beat reads instantly, even to an audience seeing this for the first time. */
export function Transcript({ entries }: { entries: TranscriptEntry[] }) {
  return (
    <div className="panel scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto p-6 sm:p-7">
      <h2 className="panel-title mb-5">Transcript</h2>
      {entries.length === 0 ? (
        <p className="text-sm text-text-tertiary">Agent hasn't started yet.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {entries.map((e) => {
            const meta = ROLE_META[e.role];
            const isInject = e.role === "user";
            return (
              <div key={e.seq} className="fade-up flex gap-3">
                <div
                  className={`mono flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ring-1 ${meta.avatar} ${meta.ring}`}
                >
                  {meta.glyph}
                </div>
                <div
                  className={`min-w-0 flex-1 rounded-lg border px-3.5 py-2.5 text-sm leading-relaxed ${
                    isInject
                      ? "border-declined/35 bg-declined/[0.07] text-declined"
                      : "border-hairline bg-surface-raised text-text-primary"
                  }`}
                >
                  <div
                    className={`mb-1 text-[10px] font-semibold tracking-wide uppercase ${
                      isInject ? "text-declined/80" : "text-text-tertiary"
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
