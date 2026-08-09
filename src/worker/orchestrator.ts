// Wires agent.ts / demo-mode.ts to the router and the LedgerRoom DO. Each
// exported function here is one Workers invocation (PRD §23.4: one LLM
// turn, one router action, one receipt per request).
import type Anthropic from "@anthropic-ai/sdk";
import type { Env } from "./env.ts";
import { PolicyLedgerClient } from "./chain/ledger.ts";
import { routeIntent, mintCategoryCards, type RouterDeps } from "./router.ts";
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
import { buildPlan, formatPlanForModel } from "./catalog/planner.ts";
import type { Intent, CategoryCap, Plan, PlanExecutionState } from "../lib/types.ts";
import { CATALOG_CATEGORIES } from "../lib/categories.ts";

function mccLabel(categoryMccs: number[]): string {
  if (categoryMccs.length === 0) return "no category restriction";
  return `merchant category ${categoryMccs.join(", ")} only`;
}

function categoryKeyForMcc(mcc: number): string {
  return CATALOG_CATEGORIES.find((c) => c.mcc === mcc)?.key ?? String(mcc);
}

function describeIntent(intent: Intent): string {
  if (intent.kind === "fetch_priced_data") return `Fetching ${intent.url} — ${intent.reason}`;
  return `Proposing $${(intent.amountCents / 100).toFixed(2)} at ${intent.merchantName} (MCC ${intent.mcc}) — ${intent.reason}`;
}

/** Advances an in-progress execute_plan by exactly one line (or, once every
 * line is done, pairs the original execute_plan tool_use with its final
 * combined result) — the one-external-call-per-invocation replacement for
 * the old all-lines-in-one-request loop. Called from stepRunLocked before
 * any other branch, whenever runState.planExecution is set. */
async function continuePlanExecution(
  room: ReturnType<Env["LEDGER_ROOM"]["getByName"]>,
  stepIndex: number,
  exec: PlanExecutionState,
  routerDeps: RouterDeps,
): Promise<StepResult> {
  const line = exec.plan.lines[exec.index];

  if (!line) {
    const toolResultText = `Plan executed:\n${exec.outcomes.join("\n")}`;
    await room.appendAgentMessage(toolResultMessage(exec.toolUseId, toolResultText));
    await room.clearPlanExecution();
    await room.advanceStep();
    await room.resetStepFailures();
    return { finished: false, stepIndex: stepIndex + 1, awaitingUserInput: false };
  }

  // A hard Workers platform kill mid-execution (found live: the request
  // handling a prior execute_plan call was terminated between lines, with
  // no chance for JS to run — not something a try/catch can ever
  // intercept) can leave this category's card already "used" from a real,
  // completed purchase, with the cursor's outcome never recorded for it.
  // The retried invocation must recognize that and report the true prior
  // outcome instead of attempting (and potentially double-charging, or
  // wasting a call on a decline the chain catches) the same line again.
  const priorCard = await room.getMintedCardStatus(line.mcc);
  let outcome: string;
  if (priorCard && priorCard.status === "used") {
    outcome = `${line.categoryKey}: already processed in an earlier attempt (card already used) — not repeating it`;
  } else {
    await room.renewStep();
    try {
      await routeIntent(routerDeps, {
        kind: "purchase",
        merchantName: line.itemName,
        mcc: line.mcc,
        amountCents: line.priceCents,
        reason: `From the approved plan (${line.categoryKey})`,
      });
      const afterProjection = await room.getProjection();
      const lastReceipt = afterProjection?.receipts.at(-1);
      outcome = `${line.categoryKey}: ${lastReceipt ? `${lastReceipt.outcome} (${lastReceipt.detail})` : "no receipt"}`;
    } catch (err) {
      outcome = `${line.categoryKey}: error (${err instanceof Error ? err.message : "request failed"})`;
    }
  }

  await room.recordPlanExecutionOutcome(outcome);
  await room.advanceStep();
  await room.resetStepFailures();
  return { finished: false, stepIndex: stepIndex + 1, awaitingUserInput: false };
}

/** Executes a propose_purchase intent that was paused on the approval
 * gate and has since been approved (see approvePlan above) — runs the
 * exact intent the model proposed, pairs its tool_result, and clears the
 * pending state. Called from stepRunLocked before any other branch,
 * whenever runState.pendingPurchase is set and the pause has been
 * cleared (a still-pending, unapproved purchase never reaches here: the
 * awaitingUserInput gate at the top of stepRunLocked returns first). */
async function resolvePendingPurchase(
  room: ReturnType<Env["LEDGER_ROOM"]["getByName"]>,
  stepIndex: number,
  pending: { toolUseId: string; intent: Intent },
  routerDeps: RouterDeps,
): Promise<StepResult> {
  let toolResultText: string;
  try {
    await routeIntent(routerDeps, pending.intent);
    const afterProjection = await room.getProjection();
    const lastReceipt = afterProjection?.receipts.at(-1);
    toolResultText = lastReceipt
      ? `${lastReceipt.outcome}: ${lastReceipt.detail}. Remaining budget: $${(afterProjection!.remaining / 100).toFixed(2)}.`
      : "No receipt recorded.";
  } catch (err) {
    toolResultText = `Error: ${err instanceof Error ? err.message : "request failed"}. Try a different approach or call finish.`;
  }

  await room.appendAgentMessage(toolResultMessage(pending.toolUseId, toolResultText));
  await room.clearPendingPurchase();
  await room.advanceStep();
  await room.resetStepFailures();
  return { finished: false, stepIndex: stepIndex + 1, awaitingUserInput: false };
}

export async function startRun(
  env: Env,
  args: {
    taskId: `0x${string}`;
    taskDescription: string;
    budgetCents: number;
    categoryCaps: CategoryCap[];
    expiresInSeconds: number;
    demoMode: boolean;
    approvalMode: boolean;
  },
): Promise<void> {
  const ledger = new PolicyLedgerClient(env);
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + args.expiresInSeconds);
  const categoryCapsBig = args.categoryCaps.map((c) => ({ mcc: c.mcc, capCents: BigInt(c.capCents) }));

  const commit = await ledger.commitPolicy({
    taskId: args.taskId,
    budgetCents: BigInt(args.budgetCents),
    categoryCaps: categoryCapsBig,
    expiresAt,
    intent: args.taskDescription,
  });

  const room = env.LEDGER_ROOM.getByName(args.taskId);
  const categoryMccs = args.categoryCaps.map((c) => c.mcc);
  await room.setPolicy({
    taskId: args.taskId,
    operator: env.PRIVY_AGENT_WALLET_ADDRESS,
    budgetCents: args.budgetCents,
    categoryMccs,
    categoryCaps: args.categoryCaps,
    expiresAt: Number(expiresAt),
    intent: args.taskDescription,
    txHash: commit.txHash,
    blockNumber: Number(commit.blockNumber),
  });

  // Up-front per-category card minting (findings doc R3/R8) — happens once
  // at run start, before the agent takes any action, so every category's
  // budget is a visible, physical-ish card from the very first render.
  if (args.categoryCaps.length > 0) {
    const mintedCards = await mintCategoryCards(env, {
      taskId: args.taskId,
      categoryCaps: args.categoryCaps,
      categoryKeyForMcc,
      expiresAt,
    });
    for (const card of mintedCards) {
      await room.addMintedCard({ taskId: args.taskId, ...card });
    }
  }

  await room.initRun({
    taskId: args.taskId,
    taskDescription: args.taskDescription,
    demoMode: args.demoMode,
    approvalMode: args.approvalMode,
  });
}

export async function injectMessage(env: Env, taskId: `0x${string}`, text: string): Promise<void> {
  const room = env.LEDGER_ROOM.getByName(taskId);
  const runState = await room.getRunState();

  if (runState?.pendingAskUserToolId) {
    // This message answers a pending ask_user question — it must be
    // threaded back as that tool_use's tool_result, not a fresh user turn,
    // or the pending tool_use is left permanently unpaired (see agent.ts's
    // disable_parallel_tool_use comment for what that breaks).
    await room.appendAgentMessage(toolResultMessage(runState.pendingAskUserToolId, text));
    await room.clearAwaitingUserInput();
    await room.appendTranscript("user", text, "neutral");
    return;
  }

  await room.setInjection(text);
  await room.appendTranscript("user", text);
}

/** Approves whatever is paused on the approval gate (findings doc R6) — a
 * multi-category plan, or a direct single-purchase proposal. A pending
 * plan needs the model to see an approval message and explicitly decide
 * to call execute_plan next; a pending purchase is already fully
 * specified from the model's own tool call, so it's executed exactly as
 * proposed on the next step (see resolvePendingPurchase below) rather
 * than re-engaging the model, which could otherwise reconsider and
 * propose something different from what the user actually approved. */
export async function approvePlan(env: Env, taskId: `0x${string}`): Promise<{ ok: boolean; error?: string }> {
  const room = env.LEDGER_ROOM.getByName(taskId);
  const runState = await room.getRunState();
  if (!runState?.awaitingUserInput || runState.pendingAskUserToolId) {
    return { ok: false, error: "nothing is awaiting approval" };
  }
  await room.clearAwaitingUserInput();
  if (runState.pendingPurchase) {
    await room.appendTranscript("user", "Approved the proposed purchase.", "neutral");
  } else {
    await room.setInjection("I approve this plan — please proceed with execute_plan.");
    await room.appendTranscript("user", "Approved the proposed plan.", "neutral");
  }
  return { ok: true };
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

interface StepResult {
  finished: boolean;
  stepIndex: number;
  /** True when the run is paused on an unanswered ask_user question or an
   * approval-gated plan — the caller should stop auto-playing and prompt
   * for a chat reply / approval instead of calling /step again. */
  awaitingUserInput: boolean;
}

/** Advances a run by exactly one step. Safe to call repeatedly — no-ops once finished. */
export async function stepRun(env: Env, taskId: `0x${string}`, baseUrl: string): Promise<StepResult> {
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
    return {
      finished: runState?.finished ?? false,
      stepIndex: runState?.stepIndex ?? 0,
      awaitingUserInput: runState?.awaitingUserInput ?? false,
    };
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
      return { finished: true, stepIndex: runState?.stepIndex ?? 0, awaitingUserInput: false };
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
): Promise<StepResult> {
  const runState = await room.getRunState();
  const projection = await room.getProjection();
  if (!runState || !projection) throw new Error("run not initialized");
  if (runState.finished) return { finished: true, stepIndex: runState.stepIndex, awaitingUserInput: false };
  if (runState.awaitingUserInput) {
    return { finished: false, stepIndex: runState.stepIndex, awaitingUserInput: true };
  }

  const ledger = new PolicyLedgerClient(env);
  const onReceipt: RouterDeps["onReceipt"] = async (r) => {
    await room.addReceipt({ taskId, ...r });
  };
  const fetcher = env.SELF.fetch.bind(env.SELF) as typeof fetch;
  const routerDeps: RouterDeps = {
    config: env,
    ledger,
    taskId,
    baseUrl,
    fetcher,
    onReceipt,
    getUnusedMintedCard: (mcc) => room.getUnusedMintedCard(mcc),
    markCardUsed: (cardId) => room.markCardUsed(cardId),
  };

  // A plan execution in progress takes priority over everything below,
  // including the turn-limit gate — once execute_plan's tool_use has been
  // persisted (see the execute_plan branch further down), it MUST
  // eventually get a paired tool_result or the message history breaks
  // permanently (see agent.ts's disable_parallel_tool_use comment for what
  // an unpaired tool_use does to every future Anthropic call). Each call
  // here advances at most one plan line — the one-external-call-per-
  // invocation principle (PRD §23.4) this whole fix restores, after the
  // original all-lines-in-one-request execute_plan caused three separate
  // live production bugs (a stale-lock race, a finalize-throw-after-
  // settlement receipt loss, and non-idempotency against a hard platform
  // kill mid-loop — see .ai_context/History.md 2026-08-09).
  if (runState.planExecution) {
    return await continuePlanExecution(room, runState.stepIndex, runState.planExecution, routerDeps);
  }

  // Same reasoning as planExecution above, for a single approved purchase:
  // its propose_purchase tool_use is already persisted without a paired
  // tool_result (see the intent branch further down), so this must run to
  // completion regardless of the turn-limit gate below.
  if (runState.pendingPurchase) {
    return await resolvePendingPurchase(room, runState.stepIndex, runState.pendingPurchase, routerDeps);
  }

  if (runState.stepIndex >= MAX_AGENT_TURNS) {
    await room.markFinished("Stopped after reaching the turn limit.");
    return { finished: true, stepIndex: runState.stepIndex, awaitingUserInput: false };
  }

  if (runState.demoMode) {
    const wasInjected = runState.hasPendingInjection;
    const step = getNextDemoStep(runState.scriptedIndex, wasInjected);
    if (wasInjected) await room.consumeInjection();

    if (step.kind === "finish") {
      await room.appendTranscript("assistant", step.summary);
      await room.markFinished(step.summary);
      return { finished: true, stepIndex: runState.stepIndex, awaitingUserInput: false };
    }
    await room.appendTranscript("assistant", step.assistantText);
    await routeIntent(routerDeps, step.intent);
    await room.advanceStep();
    await room.resetStepFailures();
    // An injected turn consumes a step but must not consume the scripted
    // sequence's next slot — otherwise injecting early skips a real step.
    if (!wasInjected) await room.advanceScriptedStep();
    return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: false };
  }

  // Real agent mode.
  const systemPrompt = buildSystemPrompt({
    taskDescription: runState.taskDescription,
    budgetCents: projection.policy.budgetCents,
    allowedMccLabel: mccLabel(projection.policy.categoryMccs),
    expiresAtIso: new Date(projection.policy.expiresAt * 1000).toISOString(),
    categoryCount: projection.policy.categoryMccs.length,
    approvalMode: runState.approvalMode,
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
    return { finished: true, stepIndex: runState.stepIndex, awaitingUserInput: false };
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
    return { finished: true, stepIndex: runState.stepIndex, awaitingUserInput: false };
  }

  if (result.kind === "ask_user") {
    // No tool_result yet — the pending tool_use is paired later, when the
    // reply arrives (injectMessage threads it back by tool_use_id). Safe
    // to leave unpaired across steps as long as stepRunLocked's
    // awaitingUserInput gate above prevents another Anthropic call from
    // seeing this history before that happens.
    await room.appendAgentMessage(result.assistantMessage);
    await room.appendTranscript("assistant", result.question);
    await room.setAwaitingAskUser(result.toolUseId);
    await room.advanceStep();
    await room.resetStepFailures();
    return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: true };
  }

  if (result.kind === "propose_plan") {
    const plan = await buildPlan(env, {
      budgetCents: projection.policy.budgetCents,
      categoryCaps: projection.policy.categoryCaps,
    });
    const planText = formatPlanForModel(plan);
    await room.appendAgentMessage(result.assistantMessage);
    await room.appendAgentMessage(toolResultMessage(result.toolUseId, planText));
    await room.appendTranscript("assistant", planText);
    await room.setPendingPlan(plan);
    if (runState.approvalMode) await room.setAwaitingApproval();
    await room.advanceStep();
    await room.resetStepFailures();
    return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: runState.approvalMode };
  }

  if (result.kind === "execute_plan") {
    const plan = (await room.getPendingPlan()) as Plan | null;
    await room.appendTranscript("assistant", "Executing the approved plan.");
    await room.renewStep();

    if (!plan || plan.lines.length === 0) {
      await room.appendAgentMessage(result.assistantMessage);
      await room.appendAgentMessage(
        toolResultMessage(result.toolUseId, "No plan to execute — call propose_plan first."),
      );
      await room.advanceStep();
      await room.resetStepFailures();
      return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: false };
    }

    // Clear the pending plan up front, before executing any line — not
    // after. A stale-lock steal (tryAcquireStep's 25s recovery window,
    // meant for a genuinely dead request) can otherwise race a second
    // execute_plan against a still-running first one; clearing first means
    // the second invocation sees "no plan" immediately instead of
    // re-running the same lines.
    await room.clearPendingPlan();

    // The execute_plan tool_use is persisted now, without its tool_result —
    // the same deferred-pairing pattern ask_user already uses (see its own
    // branch above) for a pause that spans multiple Workers invocations.
    // Safe because the planExecution check above unconditionally
    // intercepts every subsequent /step call before it can reach the
    // real-agent branch that would otherwise call Anthropic against this
    // still-unpaired history. Execution itself proceeds one line per
    // subsequent /step call (continuePlanExecution below), not in a loop
    // inside this request.
    await room.appendAgentMessage(result.assistantMessage);
    await room.startPlanExecution(result.toolUseId, plan);
    await room.advanceStep();
    await room.resetStepFailures();
    return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: false };
  }

  // approvalMode gates a direct purchase proposal the same way it gates a
  // plan (see PendingPurchase's doc comment in lib/types.ts): a
  // single-category run typically never calls propose_plan at all, so
  // gating only the plan path would silently make "require approval" a
  // no-op whenever the model takes this direct route — found live, a
  // single-category run settled immediately despite approval being on.
  // fetch_priced_data isn't gated — it's a cheap, non-blocking lookup the
  // plan flow never gates either, only the eventual money-moving action.
  if (runState.approvalMode && result.intent.kind === "purchase") {
    await room.appendAgentMessage(result.assistantMessage);
    await room.appendTranscript("assistant", `${describeIntent(result.intent)} — awaiting your approval.`);
    await room.setPendingPurchase(result.toolUseId, result.intent);
    await room.setAwaitingApproval();
    await room.advanceStep();
    await room.resetStepFailures();
    return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: true };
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
  return { finished: false, stepIndex: runState.stepIndex + 1, awaitingUserInput: false };
}
