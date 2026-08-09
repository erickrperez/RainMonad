import { useRef, useState, type FormEvent } from "react";
import { CATALOG_CATEGORIES } from "../../lib/categories.ts";
import { MAX_BUDGET_CENTS, TASK_DESCRIPTION_MAX_LENGTH } from "../../lib/constants.ts";
import type { CategoryCap } from "../../lib/types.ts";
import { api } from "../api.ts";
import { useSpeechInput } from "../hooks/useSpeechInput.ts";
import { useHoldToTalk } from "../hooks/useHoldToTalk.ts";
import { MicButton } from "./MicButton.tsx";

export interface RunFormValues {
  taskDescription: string;
  budgetCents: number;
  categoryCaps: CategoryCap[];
  expiresInSeconds: number;
  approvalMode: boolean;
}

interface Props {
  onRun: (values: RunFormValues) => void;
  submitting: boolean;
  /** Called the moment voice input starts listening — used to auto-enable
   * spoken responses too, since a presenter talking to the app almost
   * certainly wants to hear it talk back. */
  onVoiceInputUsed?: () => void;
}

interface SelectedCategory {
  mcc: number;
  label: string;
  capDollars: string;
}

const EXPIRY_OPTIONS = [
  { label: "30 minutes", seconds: 1800 },
  { label: "2 hours", seconds: 7200 },
  { label: "24 hours", seconds: 86400 },
];

const DEFAULT_TASK = "Order lunch for the 6-person design review. Under $80. Nothing with dairy.";

/**
 * Editable policy setup, committed on-chain before any spend. Each selected
 * category gets its own sub-budget (PolicyLedger v2's categoryCaps),
 * independent of the aggregate budget above it — select none for the
 * original flat, category-unrestricted mode (findings doc §4.2/R4: an
 * empty categoryCaps array reproduces that exactly).
 */
export function RunSetup({ onRun, submitting, onVoiceInputUsed }: Props) {
  const [taskDescription, setTaskDescription] = useState(DEFAULT_TASK);
  const [budgetDollars, setBudgetDollars] = useState("80");
  const [selected, setSelected] = useState<SelectedCategory[]>([{ mcc: 5812, label: "Dining", capDollars: "80" }]);
  const [customMcc, setCustomMcc] = useState("");
  const [expiresInSeconds, setExpiresInSeconds] = useState(7200);
  const [approvalMode, setApprovalMode] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState<string | null>(null);

  const budgetCents = Math.round(Number(budgetDollars) * 100);
  const budgetValid = Number.isFinite(budgetCents) && budgetCents > 0 && budgetCents <= MAX_BUDGET_CENTS;

  const capCentsFor = (s: SelectedCategory) => Math.round(Number(s.capDollars) * 100);
  const categoryCapsValid = selected.every((s) => {
    const c = capCentsFor(s);
    return Number.isFinite(c) && c > 0 && c <= MAX_BUDGET_CENTS;
  });

  const toggleCategory = (mcc: number, label: string) => {
    setSelected((prev) => {
      const exists = prev.find((s) => s.mcc === mcc);
      if (exists) return prev.filter((s) => s.mcc !== mcc);
      return [...prev, { mcc, label, capDollars: "" }];
    });
  };

  const updateCap = (mcc: number, capDollars: string) => {
    setSelected((prev) => prev.map((s) => (s.mcc === mcc ? { ...s, capDollars } : s)));
  };

  const handleRefreshData = async () => {
    setRefreshing(true);
    setRefreshStatus(null);
    try {
      const result = await api.refreshCatalog();
      const failed = result.results.filter((r) => !r.ok);
      setRefreshStatus(
        failed.length === 0
          ? `✓ refreshed all ${result.results.length} categories`
          : `⚠ ${result.results.length - failed.length}/${result.results.length} refreshed — failed: ${failed.map((f) => f.categoryKey).join(", ")}`,
      );
    } catch (err) {
      setRefreshStatus(`✗ ${err instanceof Error ? err.message : "refresh failed"}`);
    } finally {
      setRefreshing(false);
    }
  };

  const addCustomMcc = () => {
    const n = Number(customMcc);
    if (Number.isInteger(n) && n >= 1000 && n <= 9999 && !selected.some((s) => s.mcc === n)) {
      setSelected((prev) => [...prev, { mcc: n, label: `MCC ${n}`, capDollars: "" }]);
    }
    setCustomMcc("");
  };

  // Takes an override so the spacebar-dictation path below can submit the
  // exact just-finished transcript directly, not whatever `taskDescription`
  // state happens to be at that instant — see useSpeechInput's onEnd doc
  // comment for why state can lag behind the real final transcript here.
  const submitRun = (taskOverride?: string) => {
    if (!budgetValid || !categoryCapsValid) return;
    onRun({
      taskDescription: (taskOverride ?? taskDescription).trim() || DEFAULT_TASK,
      budgetCents,
      categoryCaps: selected.map((s) => ({ mcc: s.mcc, capCents: capCentsFor(s) })),
      expiresInSeconds,
      approvalMode,
    });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitRun();
  };

  // Dictating the task by holding Space is "fully aggressive": releasing
  // it submits the whole run immediately with whatever budget/category/
  // approval settings are currently set, no extra click — a deliberate
  // choice (not the safer default) since committing the policy on-chain is
  // a real, irreversible transaction. A manual mic-button click still only
  // fills the field, leaving review to a normal click on the submit button
  // below, same as typing.
  const startedViaSpacebarRef = useRef(false);
  const {
    supported: speechSupported,
    listening: listeningForTask,
    start: startListeningForTaskRaw,
    stop: stopListeningForTask,
  } = useSpeechInput(setTaskDescription, (finalTranscript) => {
    if (!startedViaSpacebarRef.current) return;
    startedViaSpacebarRef.current = false;
    submitRun(finalTranscript);
  });
  const startListeningForTask = (viaSpacebar: boolean) => {
    startedViaSpacebarRef.current = viaSpacebar;
    startListeningForTaskRaw();
    onVoiceInputUsed?.();
  };
  useHoldToTalk(speechSupported, () => startListeningForTask(true), stopListeningForTask);

  return (
    <form className="panel flex flex-col gap-6 p-6 sm:p-7" onSubmit={handleSubmit}>
      <h2 className="panel-title">New run</h2>

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Task</span>
        <div className="flex items-start gap-2">
          <textarea
            className="field-input resize-none"
            value={taskDescription}
            onChange={(e) => setTaskDescription(e.target.value)}
            rows={2}
            maxLength={TASK_DESCRIPTION_MAX_LENGTH}
            placeholder={listeningForTask ? "Listening…" : undefined}
          />
          <MicButton
            supported={speechSupported}
            listening={listeningForTask}
            onClick={() => (listeningForTask ? stopListeningForTask() : startListeningForTask(false))}
          />
        </div>
        {speechSupported && (
          <p className="text-[11px] text-text-tertiary">
            Click the mic to dictate, or hold{" "}
            <kbd className="mono rounded border border-hairline px-1 py-0.5">Space</kbd> (when not typing in the
            field above) to talk — releasing it commits the policy and starts the run immediately, no click needed.
          </p>
        )}
      </label>

      <div className="flex gap-4">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Total budget (USD)</span>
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
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium tracking-wide text-text-tertiary uppercase">Categories</span>
          <button type="button" className="btn px-2.5 py-1 text-[11px]" onClick={handleRefreshData} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh data ↻"}
          </button>
        </div>
        {refreshStatus && <span className="text-[11px] text-text-tertiary">{refreshStatus}</span>}
        <div className="flex flex-wrap items-center gap-2">
          {CATALOG_CATEGORIES.map((cat) => {
            const active = selected.some((s) => s.mcc === cat.mcc);
            return (
              <label
                key={cat.mcc}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "border-brand/60 bg-brand/[0.08] text-text-primary"
                    : "border-hairline text-text-secondary hover:border-hairline-strong"
                }`}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={active}
                  onChange={() => toggleCategory(cat.mcc, cat.label)}
                />
                {cat.mcc} · {cat.label}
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
              onChange={(e) => setCustomMcc(e.target.value)}
            />
            <button type="button" className="btn px-2.5 py-1.5 text-xs" disabled={!customMcc} onClick={addCustomMcc}>
              Add
            </button>
          </span>
        </div>

        {selected.length === 0 ? (
          <p className="text-xs text-text-tertiary">
            No categories selected — the whole budget is one flat, category-unrestricted pool.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5 rounded-lg border border-hairline p-3">
            <span className="text-[11px] text-text-tertiary">Per-category caps, within the total budget above:</span>
            {selected.map((s) => (
              <div key={s.mcc} className="flex items-center gap-2">
                <span className="mono w-[70px] shrink-0 text-xs text-text-secondary">{s.mcc}</span>
                <span className="flex-1 truncate text-xs text-text-primary">{s.label}</span>
                <span className="text-xs text-text-tertiary">$</span>
                <input
                  className="field-input w-[90px] py-1 text-xs"
                  type="number"
                  min="1"
                  step="1"
                  placeholder="cap"
                  value={s.capDollars}
                  onChange={(e) => updateCap(s.mcc, e.target.value)}
                />
                <button
                  type="button"
                  className="text-xs text-text-tertiary hover:text-text-primary"
                  onClick={() => toggleCategory(s.mcc, s.label)}
                  aria-label={`Remove ${s.label}`}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <label className="flex items-center gap-2 text-xs text-text-secondary">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 accent-brand"
          checked={approvalMode}
          onChange={(e) => setApprovalMode(e.target.checked)}
        />
        Require approval before any purchase or plan executes
      </label>

      <button
        type="submit"
        className="btn btn--primary py-3.5 text-[15px]"
        disabled={submitting || !budgetValid || !categoryCapsValid}
      >
        {submitting ? "Committing policy on-chain…" : "Commit policy & run"}
      </button>
    </form>
  );
}
