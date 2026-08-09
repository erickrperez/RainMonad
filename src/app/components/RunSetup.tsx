import { useState, type FormEvent } from "react";
import { MCC_OPTIONS } from "../../lib/mcc.ts";
import { MAX_BUDGET_CENTS, TASK_DESCRIPTION_MAX_LENGTH } from "../../lib/constants.ts";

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
  const budgetValid = Number.isFinite(budgetCents) && budgetCents > 0 && budgetCents <= MAX_BUDGET_CENTS;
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
    <form className="panel flex flex-col gap-6 p-6 sm:p-7" onSubmit={handleSubmit}>
      <h2 className="panel-title">New run</h2>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Task</span>
        <textarea
          className="field-input resize-none"
          value={taskDescription}
          onChange={(e) => setTaskDescription(e.target.value)}
          rows={2}
          maxLength={TASK_DESCRIPTION_MAX_LENGTH}
        />
      </label>

      <div className="flex gap-4">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Budget (USD)</span>
          <input
            className="field-input"
            type="number"
            min="1"
            max={MAX_BUDGET_CENTS / 100}
            step="1"
            value={budgetDollars}
            onChange={(e) => setBudgetDollars(e.target.value)}
          />
        </label>

        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Expires in</span>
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

      <div className="flex flex-col gap-2.5">
        <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">
          Allowed merchant categories
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {MCC_OPTIONS.map((o) => {
            const active = selectedMccs.includes(o.mcc);
            return (
              <label
                key={o.mcc}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  unrestricted
                    ? "cursor-not-allowed border-hairline text-text-tertiary opacity-50"
                    : active
                      ? "border-brand/60 bg-brand/[0.08] text-text-primary"
                      : "border-hairline text-text-secondary hover:border-hairline-strong"
                }`}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={active}
                  disabled={unrestricted}
                  onChange={() => toggleMcc(o.mcc)}
                />
                {o.mcc} · {o.label}
              </label>
            );
          })}
          <span className="inline-flex items-center gap-1.5">
            <input
              className="field-input w-[112px] py-1.5 text-xs"
              type="text"
              inputMode="numeric"
              placeholder="custom MCC"
              aria-label="Custom merchant category code"
              value={customMcc}
              disabled={unrestricted}
              onChange={(e) => setCustomMcc(e.target.value)}
            />
            <button
              type="button"
              className="btn px-2.5 py-1.5 text-xs"
              disabled={unrestricted || !customMcc}
              onClick={addCustomMcc}
            >
              Add
            </button>
          </span>
        </div>
        <label className="flex items-center gap-2 text-xs text-text-secondary">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-brand"
            checked={unrestricted}
            onChange={(e) => setUnrestricted(e.target.checked)}
          />
          Unrestricted (any merchant category)
        </label>
      </div>

      <div className="flex flex-col gap-2.5">
        <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Agent mode</span>
        <div className="flex gap-3">
          <label
            className={`flex flex-1 cursor-pointer flex-col gap-1 rounded-lg border p-3.5 transition-colors ${
              demoMode ? "border-brand/60 bg-brand/[0.06]" : "border-hairline hover:border-hairline-strong"
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <input
                type="radio"
                name="mode"
                className="h-3.5 w-3.5 accent-brand"
                checked={demoMode}
                onChange={() => setDemoMode(true)}
              />
              Scripted demo
            </span>
            <span className="pl-5.5 text-xs text-text-tertiary">deterministic replay, no API key needed</span>
          </label>
          <label
            className={`flex flex-1 cursor-pointer flex-col gap-1 rounded-lg border p-3.5 transition-colors ${
              !demoMode ? "border-brand/60 bg-brand/[0.06]" : "border-hairline hover:border-hairline-strong"
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <input
                type="radio"
                name="mode"
                className="h-3.5 w-3.5 accent-brand"
                checked={!demoMode}
                onChange={() => setDemoMode(false)}
              />
              Live agent
            </span>
            <span className="pl-5.5 text-xs text-text-tertiary">real Claude reasoning, real tool calls</span>
          </label>
        </div>
      </div>

      <button type="submit" className="btn btn--primary py-3.5 text-[15px]" disabled={submitting || !budgetValid || !mccValid}>
        {submitting ? "Committing policy on-chain…" : "Commit policy & run"}
      </button>
    </form>
  );
}
