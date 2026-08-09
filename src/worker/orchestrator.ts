// Wires agent.ts / demo-mode.ts to the router and the LedgerRoom DO. Each
// exported function here is one Workers invocation (PRD §23.4: one LLM
// turn, one router action, one receipt per request).
import type Anthropic from "@anthropic-ai/sdk";
import type { Env } from "./env.ts";
import { PolicyLedgerClient } from "./chain/ledger.ts";
import { routeIntent, type RouterDeps } from "./router.ts";
import { getNextDemoStep } from "./demo-mode.ts";
import * as rainLive from "./rain/client.ts";
import * as rainFixtures from "./rain/fixtures.ts";
import {
  stepAgent,
  toolResultMessage,
  buildSystemPrompt,
  MAX_AGENT_TURNS,
  type AgentMessage,
} from "./agent.ts";
import type { Intent } from "../lib/types.ts";

function mccLabel(allowedMccs: number[]): string {
  if (allowedMccs.length === 0) return "no category restriction";
  return `merchant category ${allowedMccs.join(", ")} only`;
}

function describeIntent(intent: Intent): string {
  if (intent.kind === "fetch_priced_data") return `Fetching ${intent.url} — ${intent.reason}`;
  return `Proposing $${(intent.amountCents / 100).toFixed(2)} at ${intent.merchantName} (MCC ${intent.mcc}) — ${intent.reason}`;
}

export async function startRun(
  env: Env,
  args: {
    taskId: `0x${string}`;
    taskDescription: string;
    budgetCents: number;
    allowedMccs: number[];
    expiresInSeconds: number;
    demoMode: boolean;
  },
): Promise<void> {
  const ledger = new PolicyLedgerClient(env);
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + args.expiresInSeconds);

  const commit = await ledger.commitPolicy({
    taskId: args.taskId,
    budgetCents: BigInt(args.budgetCents),
    allowedMccs: args.allowedMccs,
    expiresAt,
    intent: args.taskDescription,
  });

  const room = env.LEDGER_ROOM.getByName(args.taskId);
  await room.setPolicy({
    taskId: args.taskId,
    operator: env.PRIVY_AGENT_WALLET_ADDRESS,
    budgetCents: args.budgetCents,
    allowedMccs: args.allowedMccs,
    expiresAt: Number(expiresAt),
    intent: args.taskDescription,
    txHash: commit.txHash,
    blockNumber: Number(commit.blockNumber),
  });
  await room.initRun({ taskId: args.taskId, taskDescription: args.taskDescription, demoMode: args.demoMode });
}

export async function injectMessage(env: Env, taskId: `0x${string}`, text: string): Promise<void> {
  const room = env.LEDGER_ROOM.getByName(taskId);
  await room.setInjection(text);
  await room.appendTranscript("user", text);
}

export async function runRefund(
  env: Env,
  args: { taskId: `0x${string}`; receiptSeq: number; amountCents: number },
): Promise<{ ok: boolean; error?: string }> {
  const room = env.LEDGER_ROOM.getByName(args.taskId);
  const projection = await room.getProjection();
  const receipt = projection?.receipts.find((r) => r.seq === args.receiptSeq);
  if (!receipt || receipt.outcome !== "SETTLED" || !receipt.reservationId) {
    return { ok: false, error: "receipt not found or not refundable" };
  }
  // A settled receipt's detail is prefixed by whichever driver actually ran
  // it (see router.ts's runCardLifecycle) — a fixture transactionId doesn't
  // exist in real Rain and vice versa, so the refund must match.
  const usingFixture = receipt.detail.startsWith("fixture:");
  const transactionId = usingFixture
    ? receipt.detail.slice("fixture:".length)
    : receipt.detail.startsWith("rain:")
      ? receipt.detail.slice("rain:".length)
      : null;
  if (!transactionId) return { ok: false, error: "receipt has no Rain transaction to refund" };

  const refund = usingFixture ? rainFixtures.refund : rainLive.refund;
  const refunded = await refund(
    { baseUrl: env.RAIN_BASE_URL, apiKey: env.RAIN_API_KEY },
    { transactionId, amountCents: args.amountCents },
  );

  const refundDetail = `${usingFixture ? "fixture" : "rain"}:${refunded.transactionId}`;
  const ledger = new PolicyLedgerClient(env);
  const { txHash } = await ledger.finalize({
    taskId: args.taskId,
    reservationId: BigInt(receipt.reservationId),
    outcome: "REFUNDED",
    finalAmountCents: BigInt(args.amountCents),
    detail: refundDetail,
  });

  // Compute spentToDate from the post-finalize chain state rather than the
  // pre-refund projection cache — the chain's finalize() above already
  // recorded the correct spentToDate on-chain, and the projection may be
  // stale if another receipt was added concurrently.
  const postPolicy = await ledger.getPolicy(args.taskId);
  const spentToDate = Number(postPolicy.spentCents);
  await room.addReceipt({
    taskId: args.taskId,
    rail: "CARD",
    outcome: "REFUNDED",
    amountCents: args.amountCents,
    payeeLabel: receipt.payeeLabel,
    mcc: receipt.mcc,
    spentToDate,
    detail: refundDetail,
    txHash,
    cardLast4: receipt.cardLast4,
    cardCapCents: receipt.cardCapCents,
  });

  return { ok: true };
}

const MAX_CONSECUTIVE_FAILURES = 3;

/** Advances a run by exactly one step. Safe to call repeatedly — no-ops once finished. */
export async function stepRun(
  env: Env,
  taskId: `0x${string}`,
  baseUrl: string,
): Promise<{ finished: boolean; stepIndex: number }> {
  const room = env.LEDGER_ROOM.getByName(taskId);

  // Serializes concurrent /step calls for this task (double-click, two tabs
  // on the same URL-persisted taskId, an impatient client retry) — without
  // this, two overlapping steps can both read the same agent message
  // history and both call Anthropic before either writes back, corrupting
  // it. A skipped step here just means the caller's next poll picks up
  // wherever the winner left off.
  const acquired = await room.tryAcquireStep();
  if (!acquired) {
    const runState = await room.getRunState();
    return { finished: runState?.finished ?? false, stepIndex: runState?.stepIndex ?? 0 };
  }

  try {
    return await stepRunLocked(env, room, taskId, baseUrl);
  } catch (err) {
    // Anything that reaches here happened before any conversation-altering
    // write in stepRunLocked (see the try/catch around routeIntent below) —
    // so the history itself is still valid, but repeated identical failures
    // (a persistently broken request, an Anthropic outage) must not retry
    // forever, since the client's auto-play will otherwise call this
    // endlessly. Cap it and end the run with a visible reason instead.
    const failures = await room.recordStepFailure();
    if (failures >= MAX_CONSECUTIVE_FAILURES) {
      const message = err instanceof Error ? err.message : "unknown error";
      await room.appendTranscript("assistant", `Agent stopped after repeated failures: ${message}`);
      await room.markFinished(`Stopped after ${failures} consecutive failures: ${message}`);
      const runState = await room.getRunState();
      return { finished: true, stepIndex: runState?.stepIndex ?? 0 };
    }
    throw err;
  } finally {
    await room.releaseStep();
  }
}

async function stepRunLocked(
  env: Env,
  room: ReturnType<Env["LEDGER_ROOM"]["getByName"]>,
  taskId: `0x${string}`,
  baseUrl: string,
): Promise<{ finished: boolean; stepIndex: number }> {
  const runState = await room.getRunState();
  const projection = await room.getProjection();
  if (!runState || !projection) throw new Error("run not initialized");
  if (runState.finished) return { finished: true, stepIndex: runState.stepIndex };

  const ledger = new PolicyLedgerClient(env);
  const onReceipt: RouterDeps["onReceipt"] = async (r) => {
    await room.addReceipt({ taskId, ...r });
  };
  const fetcher = env.SELF.fetch.bind(env.SELF) as typeof fetch;
  const routerDeps: RouterDeps = { config: env, ledger, taskId, baseUrl, fetcher, onReceipt };

  if (runState.stepIndex >= MAX_AGENT_TURNS) {
    await room.markFinished("Stopped after reaching the turn limit.");
    return { finished: true, stepIndex: runState.stepIndex };
  }

  if (runState.demoMode) {
    const wasInjected = runState.hasPendingInjection;
    const step = getNextDemoStep(runState.scriptedIndex, wasInjected);
    if (wasInjected) await room.consumeInjection();

    if (step.kind === "finish") {
      await room.appendTranscript("assistant", step.summary);
      await room.markFinished(step.summary);
      return { finished: true, stepIndex: runState.stepIndex };
    }
    await room.appendTranscript("assistant", step.assistantText);
    await routeIntent(routerDeps, step.intent);
    await room.advanceStep();
    await room.resetStepFailures();
    // An injected turn consumes a step but must not consume the scripted
    // sequence's next slot — otherwise injecting early skips a real step.
    if (!wasInjected) await room.advanceScriptedStep();
    return { finished: false, stepIndex: runState.stepIndex + 1 };
  }

  // Real agent mode.
  const systemPrompt = buildSystemPrompt({
    taskDescription: runState.taskDescription,
    budgetCents: projection.policy.budgetCents,
    allowedMccLabel: mccLabel(projection.policy.allowedMccs),
    expiresAtIso: new Date(projection.policy.expiresAt * 1000).toISOString(),
  });

  let messages = (await room.getAgentMessages()) as AgentMessage[];
  if (messages.length === 0) {
    messages = [{ role: "user", content: runState.taskDescription }];
    await room.appendAgentMessage(messages[0]);
  }

  const injected = await room.consumeInjection();
  if (injected) {
    const injectedMessage: AgentMessage = { role: "user", content: injected };
    messages = [...messages, injectedMessage];
    await room.appendAgentMessage(injectedMessage);
  }

  // Renew the step lock right before the slowest sub-operation (see
  // renewStep's doc comment) so a genuinely long Anthropic turn doesn't let
  // a second /step call steal the lock out from under this one.
  await room.renewStep();

  // stepAgent can throw (Anthropic outage, network) before anything is
  // persisted — safe to let that propagate to stepRun's failure cap above.
  const result = await stepAgent(env, systemPrompt, messages);

  if (result.kind === "finish") {
    await room.appendAgentMessage(result.assistantMessage);
    await room.appendTranscript("assistant", result.summary);
    await room.markFinished(result.summary);
    return { finished: true, stepIndex: runState.stepIndex };
  }

  if (result.kind === "no_tool_call") {
    await room.appendAgentMessage(result.assistantMessage);
    const content = result.assistantMessage.content;
    const text =
      typeof content === "string"
        ? content
        : content
            .filter((b): b is Anthropic.TextBlockParam => b.type === "text")
            .map((b) => b.text)
            .join(" ");
    await room.appendTranscript("assistant", text || "(no response)");
    await room.markFinished(text || "Agent stopped without calling finish.");
    return { finished: true, stepIndex: runState.stepIndex };
  }

  // A tool_use message must NEVER be persisted without its matching
  // tool_result immediately after it — Anthropic rejects that shape on the
  // very next call, and since nothing here removes a bad message once
  // written, that rejection repeats identically forever. Compute the result
  // first (routeIntent can throw — a bad URL, a cancelled subrequest, a
  // transient chain RPC failure) and always append both messages as one
  // pair, so a mid-routing failure becomes a visible tool result the model
  // can react to, never a permanently broken history.
  await room.appendTranscript("assistant", describeIntent(result.intent));
  await room.renewStep();
  let toolResultText: string;
  try {
    await routeIntent(routerDeps, result.intent);
    const afterProjection = await room.getProjection();
    const lastReceipt = afterProjection?.receipts.at(-1);
    toolResultText = lastReceipt
      ? `${lastReceipt.outcome}: ${lastReceipt.detail}. Remaining budget: $${(afterProjection!.remaining / 100).toFixed(2)}.`
      : "No receipt recorded.";
  } catch (err) {
    toolResultText = `Error: ${err instanceof Error ? err.message : "request failed"}. Try a different approach or call finish.`;
  }

  await room.appendAgentMessage(result.assistantMessage);
  await room.appendAgentMessage(toolResultMessage(result.toolUseId, toolResultText));
  await room.advanceStep();
  await room.resetStepFailures();
  return { finished: false, stepIndex: runState.stepIndex + 1 };
}
