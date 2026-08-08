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

  const spentToDate = Math.max(0, (projection?.policy.budgetCents ?? 0) - (projection?.remaining ?? 0) - args.amountCents);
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

/** Advances a run by exactly one step. Safe to call repeatedly — no-ops once finished. */
export async function stepRun(
  env: Env,
  taskId: `0x${string}`,
  baseUrl: string,
): Promise<{ finished: boolean; stepIndex: number }> {
  const room = env.LEDGER_ROOM.getByName(taskId);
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

  const result = await stepAgent(env, systemPrompt, messages);
  await room.appendAgentMessage(result.assistantMessage);

  if (result.kind === "finish") {
    await room.appendTranscript("assistant", result.summary);
    await room.markFinished(result.summary);
    return { finished: true, stepIndex: runState.stepIndex };
  }

  if (result.kind === "no_tool_call") {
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

  await room.appendTranscript("assistant", describeIntent(result.intent));
  await routeIntent(routerDeps, result.intent);

  const afterProjection = await room.getProjection();
  const lastReceipt = afterProjection?.receipts.at(-1);
  const toolResultText = lastReceipt
    ? `${lastReceipt.outcome}: ${lastReceipt.detail}. Remaining budget: $${(afterProjection!.remaining / 100).toFixed(2)}.`
    : "No receipt recorded.";
  const toolResult = toolResultMessage(result.toolUseId, toolResultText);
  await room.appendAgentMessage(toolResult);

  await room.advanceStep();
  return { finished: false, stepIndex: runState.stepIndex + 1 };
}
