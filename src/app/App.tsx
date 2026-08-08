import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import { useProjection } from "./hooks/useProjection.ts";
import { PolicyHeader } from "./components/PolicyHeader.tsx";
import { BudgetMeter } from "./components/BudgetMeter.tsx";
import { ReceiptFeed } from "./components/ReceiptFeed.tsx";
import { Transcript } from "./components/Transcript.tsx";
import { Controls } from "./components/Controls.tsx";
import { RunSetup, type RunFormValues } from "./components/RunSetup.tsx";
import { CardPanel } from "./components/CardPanel.tsx";
import type { Receipt } from "../lib/types.ts";

const EXPLORER_BASE = "https://monadvision.com";
// Pacing between auto-play steps — a courtesy delay so a live audience can
// read each beat, not a race the UI has to win. The user can pause or
// single-step at any point; auto-play never forces the run to completion.
const STEP_PACING_MS = 1100;

function taskIdFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("task");
}

export function App() {
  // Seeded from ?task=<id> so a page reload mid-run reconnects to the same
  // run instead of losing it — and, if the DO instance was ever evicted,
  // exercises the exact chain-backfill path `ensureBackfilled()` provides.
  const [taskId, setTaskId] = useState<string | null>(taskIdFromUrl);
  const [submitting, setSubmitting] = useState(false);
  const [stepping, setStepping] = useState(false);
  const [autoPlaying, setAutoPlaying] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const projection = useProjection(taskId);

  const finished = projection?.runState?.finished ?? false;
  const stepIndex = projection?.runState?.stepIndex ?? 0;

  const doStep = useCallback(async () => {
    if (!taskId) return;
    setStepping(true);
    try {
      await api.stepRun(taskId);
      setStepError(null);
    } catch (err) {
      // The server caps its own retries (recordStepFailure in the DO), but
      // auto-play must never blindly hammer a failing step forever on the
      // client side either — surface it and stop, rather than retrying
      // silently until the server-side cap eventually kicks in.
      setStepError(err instanceof Error ? err.message : "Step failed");
      setAutoPlaying(false);
    } finally {
      setStepping(false);
    }
  }, [taskId]);

  // Auto-play is just "keep clicking Step for me" — every step still goes
  // through the identical single-step API call the manual button uses, so
  // pausing mid-run leaves the state exactly where a manual run would.
  useEffect(() => {
    if (!autoPlaying || finished || !taskId || stepping) return;
    const id = setTimeout(() => {
      void doStep();
    }, STEP_PACING_MS);
    return () => clearTimeout(id);
  }, [autoPlaying, finished, taskId, stepping, stepIndex, doStep]);

  const handleRun = useCallback(async (values: RunFormValues) => {
    setSubmitting(true);
    try {
      const { taskId: newTaskId } = await api.startRun(values);
      setStepError(null);
      setTaskId(newTaskId);
      setAutoPlaying(true);
      window.history.replaceState(null, "", `?task=${newTaskId}`);
    } finally {
      setSubmitting(false);
    }
  }, []);

  const handleInject = useCallback(
    async (text: string) => {
      if (!taskId) return;
      await api.inject(taskId, text);
    },
    [taskId],
  );

  const handleReset = useCallback(() => {
    setAutoPlaying(false);
    setStepError(null);
    setTaskId(null);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const handleRefund = useCallback(
    async (receipt: Receipt) => {
      if (!taskId) return;
      const amount = window.prompt(`Refund how many cents from ${receipt.payeeLabel}?`, "500");
      if (!amount) return;
      await api.refund(taskId, receipt.seq, Number(amount));
    },
    [taskId],
  );

  return (
    <main className="app">
      {projection ? (
        <PolicyHeader policy={projection.policy} explorerBase={EXPLORER_BASE} />
      ) : (
        <header className="policy-header">
          <div className="brand">LEDGERLINE</div>
          <div className="policy-meta">
            <span>Give an agent a budget on-chain, and it can spend it anywhere.</span>
          </div>
        </header>
      )}

      <div className="app-body">
        <section className="app-left">
          {!taskId ? (
            <RunSetup onRun={handleRun} submitting={submitting} />
          ) : projection ? (
            <BudgetMeter
              budgetCents={projection.policy.budgetCents}
              spentByRail={projection.spentByRail}
              remaining={projection.remaining}
              declined={projection.receipts.filter((r) => r.outcome === "DECLINED")}
            />
          ) : (
            <div className="budget-meter budget-meter--empty">
              <div className="budget-meter-track" />
              <p className="empty-hint">Committing policy on-chain…</p>
            </div>
          )}
          <Transcript entries={projection?.transcript ?? []} />
        </section>

        <section className="app-right">
          <CardPanel receipts={projection?.receipts ?? []} allowedMccs={projection?.policy.allowedMccs ?? []} />
          <ReceiptFeed
            receipts={projection?.receipts ?? []}
            explorerBase={EXPLORER_BASE}
            onRefund={handleRefund}
          />
        </section>
      </div>

      {stepError && (
        <div className="step-error">
          <span>Step failed: {stepError}</span>
          <button className="btn btn--sm" onClick={doStep} disabled={stepping}>
            Retry
          </button>
        </div>
      )}

      <Controls
        hasActiveRun={taskId !== null}
        finished={finished}
        autoPlaying={autoPlaying}
        stepping={stepping}
        demoMode={projection?.runState?.demoMode ?? true}
        onStep={doStep}
        onToggleAutoPlay={() => setAutoPlaying((p) => !p)}
        onInject={handleInject}
        onReset={handleReset}
        onResync={() => api.resync(taskId!)}
      />
    </main>
  );
}
