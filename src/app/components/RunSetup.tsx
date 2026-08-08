import { useState, type FormEvent } from "react";
import { MCC_OPTIONS } from "../../lib/mcc.ts";

export interface RunFormValues {
  taskDescription: string;
  budgetCents: number;
  allowedMccs: number[];
  expiresInSeconds: number;
  demoMode: boolean;
}

interface Props {
  onRun: (values: RunFormValues) => void;
  submitting: boolean;
}

const EXPIRY_OPTIONS = [
  { label: "30 minutes", seconds: 1800 },
  { label: "2 hours", seconds: 7200 },
  { label: "24 hours", seconds: 86400 },
];

const DEFAULT_TASK = "Order lunch for the 6-person design review. Under $80. Nothing with dairy.";

/** Editable policy setup (PRD's own budget/MCC/expiry knobs), committed on-chain before any spend. */
export function RunSetup({ onRun, submitting }: Props) {
  const [taskDescription, setTaskDescription] = useState(DEFAULT_TASK);
  const [budgetDollars, setBudgetDollars] = useState("80");
  const [selectedMccs, setSelectedMccs] = useState<number[]>([5812]);
  const [unrestricted, setUnrestricted] = useState(false);
  const [customMcc, setCustomMcc] = useState("");
  const [expiresInSeconds, setExpiresInSeconds] = useState(7200);
  const [demoMode, setDemoMode] = useState(true);

  const budgetCents = Math.round(Number(budgetDollars) * 100);
  const budgetValid = Number.isFinite(budgetCents) && budgetCents > 0;
  const mccValid = unrestricted || selectedMccs.length > 0;

  const toggleMcc = (mcc: number) => {
    setSelectedMccs((prev) => (prev.includes(mcc) ? prev.filter((m) => m !== mcc) : [...prev, mcc]));
  };

  const addCustomMcc = () => {
    const n = Number(customMcc);
    if (Number.isInteger(n) && n >= 1000 && n <= 9999 && !selectedMccs.includes(n)) {
      setSelectedMccs((prev) => [...prev, n]);
    }
    setCustomMcc("");
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!budgetValid || !mccValid) return;
    onRun({
      taskDescription: taskDescription.trim() || DEFAULT_TASK,
      budgetCents,
      allowedMccs: unrestricted ? [] : selectedMccs,
      expiresInSeconds,
      demoMode,
    });
  };

  return (
    <form className="run-setup" onSubmit={handleSubmit}>
      <h2 className="panel-title">New run</h2>

      <label className="field">
        <span className="field-label">Task</span>
        <textarea
          className="field-input"
          value={taskDescription}
          onChange={(e) => setTaskDescription(e.target.value)}
          rows={2}
        />
      </label>

      <div className="field-row">
        <label className="field">
          <span className="field-label">Budget (USD)</span>
          <input
            className="field-input"
            type="number"
            min="1"
            step="1"
            value={budgetDollars}
            onChange={(e) => setBudgetDollars(e.target.value)}
          />
        </label>

        <label className="field">
          <span className="field-label">Expires in</span>
          <select
            className="field-input"
            value={expiresInSeconds}
            onChange={(e) => setExpiresInSeconds(Number(e.target.value))}
          >
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.seconds} value={o.seconds}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="field">
        <span className="field-label">Allowed merchant categories</span>
        <div className="mcc-options">
          {MCC_OPTIONS.map((o) => (
            <label key={o.mcc} className={`mcc-chip ${selectedMccs.includes(o.mcc) ? "mcc-chip--active" : ""}`}>
              <input
                type="checkbox"
                checked={selectedMccs.includes(o.mcc)}
                disabled={unrestricted}
                onChange={() => toggleMcc(o.mcc)}
              />
              {o.mcc} · {o.label}
            </label>
          ))}
          <span className="mcc-custom">
            <input
              className="field-input field-input--sm"
              type="text"
              inputMode="numeric"
              placeholder="custom MCC"
              value={customMcc}
              disabled={unrestricted}
              onChange={(e) => setCustomMcc(e.target.value)}
            />
            <button
              type="button"
              className="btn btn--sm"
              disabled={unrestricted || !customMcc}
              onClick={addCustomMcc}
            >
              Add
            </button>
          </span>
        </div>
        <label className="checkbox-label">
          <input type="checkbox" checked={unrestricted} onChange={(e) => setUnrestricted(e.target.checked)} />
          Unrestricted (any merchant category)
        </label>
      </div>

      <div className="field">
        <span className="field-label">Agent mode</span>
        <div className="mode-toggle">
          <label className={`mode-option ${demoMode ? "mode-option--active" : ""}`}>
            <input type="radio" name="mode" checked={demoMode} onChange={() => setDemoMode(true)} />
            <span>
              Scripted demo
              <span className="mode-hint">deterministic replay, no API key needed</span>
            </span>
          </label>
          <label className={`mode-option ${!demoMode ? "mode-option--active" : ""}`}>
            <input type="radio" name="mode" checked={!demoMode} onChange={() => setDemoMode(false)} />
            <span>
              Live agent
              <span className="mode-hint">real Claude reasoning, real tool calls</span>
            </span>
          </label>
        </div>
      </div>

      <button type="submit" className="btn btn--primary" disabled={submitting || !budgetValid || !mccValid}>
        {submitting ? "Committing policy on-chain…" : "Commit policy & run"}
      </button>
    </form>
  );
}
