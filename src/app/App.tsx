import { useCallback, useState } from "react";
import { api } from "./api.ts";
import { useProjection } from "./hooks/useProjection.ts";
import { PolicyHeader } from "./components/PolicyHeader.tsx";
import { BudgetMeter } from "./components/BudgetMeter.tsx";
import { ReceiptFeed } from "./components/ReceiptFeed.tsx";
import { Transcript } from "./components/Transcript.tsx";
import { Controls } from "./components/Controls.tsx";
import type { Receipt } from "../lib/types.ts";

const TASK_DESCRIPTION = "Order lunch for the 6-person design review. Under $80. Nothing with dairy.";
const EXPLORER_BASE = "https://monadvision.com";
// Demo mode by default: no ANTHROPIC_API_KEY dependency for a stage run, and
// it's the PRD's own kill switch #1 (§16) if the model wanders.
const DEMO_MODE = true;
const STEP_PACING_MS = 900;
// Pause after the core lunch steps (fetch venues, order) so there's a real
// window to click Inject before the run auto-completes — without this the
// loop races straight to finish and the injection beat never has a chance.
const PAUSE_BEFORE_FINISH_AT_STEP = 2;

export function App() {
  const [taskId, setTaskId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const projection = useProjection(taskId);

  const finished = projection?.runState?.finished ?? false;

  const runSteps = useCallback(async (id: string) => {
    setRunning(true);
    setPaused(false);
    try {
      let finishedNow = false;
      let guard = 0;
      while (!finishedNow && guard < 10) {
        const { finished: f, stepIndex } = await api.stepRun(id);
        finishedNow = f;
        guard += 1;
        if (finishedNow) break;
        if (stepIndex >= PAUSE_BEFORE_FINISH_AT_STEP) {
          setPaused(true);
          break;
        }
        await new Promise((r) => setTimeout(r, STEP_PACING_MS));
      }
    } finally {
      setRunning(false);
    }
  }, []);

  const handleRun = useCallback(async () => {
    const { taskId: newTaskId } = await api.startRun({
      taskDescription: TASK_DESCRIPTION,
      budgetCents: 8000,
      allowedMccs: [5812],
      expiresInSeconds: 7200,
      demoMode: DEMO_MODE,
    });
    setTaskId(newTaskId);
    await runSteps(newTaskId);
  }, [runSteps]);

  const handleInject = useCallback(
    async (text: string) => {
      if (!taskId) return;
      await api.inject(taskId, text);
      await runSteps(taskId);
    },
    [taskId, runSteps],
  );

  const handleFinish = useCallback(async () => {
    if (!taskId) return;
    await runSteps(taskId);
  }, [taskId, runSteps]);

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
          {projection ? (
            <BudgetMeter
              budgetCents={projection.policy.budgetCents}
              spentByRail={projection.spentByRail}
              remaining={projection.remaining}
              declined={projection.receipts.filter((r) => r.outcome === "DECLINED")}
            />
          ) : (
            <div className="budget-meter budget-meter--empty">
              <div className="budget-meter-track" />
              <p className="empty-hint">Click Run to commit a policy on-chain and start.</p>
            </div>
          )}
          <Transcript entries={projection?.transcript ?? []} />
        </section>

        <section className="app-right">
          <ReceiptFeed
            receipts={projection?.receipts ?? []}
            explorerBase={EXPLORER_BASE}
            onRefund={handleRefund}
          />
        </section>
      </div>

      <Controls
        running={running}
        finished={finished}
        paused={paused}
        hasActiveRun={taskId !== null}
        onRun={handleRun}
        onInject={handleInject}
        onFinish={handleFinish}
      />
    </main>
  );
}
