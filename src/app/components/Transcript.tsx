import type { TranscriptEntry } from "../../lib/types.ts";

export function Transcript({ entries }: { entries: TranscriptEntry[] }) {
  return (
    <div className="transcript">
      <h2 className="panel-title">Transcript</h2>
      <div className="transcript-list">
        {entries.length === 0 && <p className="empty-hint">Agent hasn't started yet.</p>}
        {entries.map((e) => (
          <div key={e.seq} className={`transcript-entry transcript-entry--${e.role}`}>
            <span className="transcript-role">{e.role === "assistant" ? "agent" : "inject"}</span>
            <span className="transcript-text">{e.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
