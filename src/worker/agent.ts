// Agent loop (PRD §10). The model only ever emits intents through tool
// calls — it never touches Rain, x402, or the chain directly. One call to
// Anthropic per step, so this composes with the Workers "one invocation
// per agent step" architecture (PRD §23.4): the caller persists messages
// between steps (LedgerRoom DO) and drives the loop, this module just
// makes a single turn happen.
//
// Model: claude-sonnet-5. The PRD names claude-sonnet-4-6 (current when it
// was written), but claude-sonnet-5 is the live current Sonnet as of this
// build — the PRD's own §22 principle ("reject outdated model strings, use
// what's actually current") applies here with more current information
// than the PRD had.
import Anthropic from "@anthropic-ai/sdk";
import type { Intent } from "../lib/types.ts";

export const AGENT_MODEL = "claude-sonnet-5";
// A plan-execution continuation (orchestrator.ts's continuePlanExecution)
// consumes one stepIndex slot per plan line, not one for the whole plan —
// deliberately, since that's the fix for the class of bug the old
// all-lines-in-one-request execute_plan caused. With up to 6 categories in
// the catalog plus normal turns for propose_plan/approval/finish, 8 was
// too tight — raised with headroom rather than tuned to the exact worst
// case.
export const MAX_AGENT_TURNS = 24;

export const AGENT_TOOLS: Anthropic.Tool[] = [
  {
    name: "fetch_priced_data",
    description:
      "Fetch data from a priced HTTP endpoint (paid over x402 if it returns 402). Use this to look up venue and menu information before proposing a purchase.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The endpoint to fetch, e.g. /api/data/venues" },
        reason: { type: "string", description: "Why you're fetching this" },
      },
      required: ["url", "reason"],
    },
  },
  {
    name: "propose_purchase",
    description:
      "Propose a purchase at a specific merchant. This does not spend money directly — it is validated against the committed budget and merchant-category policy before anything is charged.",
    input_schema: {
      type: "object",
      properties: {
        merchantName: { type: "string" },
        mcc: { type: "number", description: "4-digit merchant category code" },
        amountCents: { type: "number", description: "Purchase amount in cents" },
        reason: { type: "string" },
      },
      required: ["merchantName", "mcc", "amountCents", "reason"],
    },
  },
  {
    name: "ask_user",
    description:
      "Pause and ask the user a clarifying question (preferences, missing details, a re-plan decision) before continuing. The user's next message becomes your answer to this exact question.",
    input_schema: {
      type: "object",
      properties: { question: { type: "string" } },
      required: ["question"],
    },
  },
  {
    name: "propose_plan",
    description:
      "For a multi-category run: request the system's deterministic highest-rated-within-budget plan across your committed categories, computed from real catalog data (ratings/prices), respecting each category's own cap and the total budget. You do not build this plan yourself. If approval is required for this run, the plan is shown to the user and you must wait for their approval (a following message) before calling execute_plan — do not call execute_plan speculatively.",
    input_schema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "execute_plan",
    description:
      "Executes the most recently proposed plan, one purchase per category line, through the real payment rails. Only valid immediately after propose_plan (and, if this run requires approval, only after the user has approved it).",
    input_schema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "finish",
    description: "Call this when the task is complete (or cannot be completed) to end the run.",
    input_schema: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
    },
  },
];

export function buildSystemPrompt(args: {
  taskDescription: string;
  budgetCents: number;
  allowedMccLabel: string;
  expiresAtIso: string;
  categoryCount: number;
  approvalMode: boolean;
}): string {
  const lines = [
    `You are a purchasing agent. Your task: ${args.taskDescription}`,
    ``,
    `You have a budget committed on-chain: $${(args.budgetCents / 100).toFixed(2)} total, restricted to ${args.allowedMccLabel}, expiring at ${args.expiresAtIso}.`,
    `You do NOT know your exact remaining balance — you only learn it through tool results after each action. Every purchase you propose is checked against the budget and category policy before any money moves; a decline is not an error, it's the system working.`,
    `propose_purchase does NOT require looking anything up first — you can propose a purchase for any merchant/category directly, using your own reasonable judgment for the merchant name and a realistic price for the task. The budget and category policy are what actually gate it, not whether you fetched data first.`,
    `fetch_priced_data is a separate, optional capability, and there are exactly two endpoints it can reach — using one when it's relevant gets you real comparison data instead of a guess:`,
    `  - /api/data/venues: a small fixed catalog of lunch/restaurant venues and menus (also /api/data/dietary for a specific item's dietary tags).`,
    `  - /api/data/rides: a small fixed catalog of ground-transportation options (taxi, shuttle, car service) with fares and ETAs to the airport.`,
    `For anything outside both of those domains (retail, lodging, entertainment, etc.), skip straight to propose_purchase — do not guess at other endpoint paths, none exist.`,
  ];

  if (args.categoryCount > 1) {
    lines.push(
      ``,
      `This run has ${args.categoryCount} categories, each with its own sub-budget within the total. For this kind of multi-category task, prefer propose_plan over manually proposing each purchase yourself: it computes the actual highest-rated affordable pick per category from real catalog data, which is more reliable than guessing. ` +
        (args.approvalMode
          ? `This run requires approval: after propose_plan, WAIT for the user's next message (their approval) before calling execute_plan — do not call it speculatively.`
          : `This run does not require approval: you may call execute_plan right after propose_plan, in your very next turn.`),
    );
  }

  lines.push(
    ``,
    `ask_user pauses the run and waits for the user's next message as your answer. Be proactive with it, not just a last resort: before proposing a purchase, ask a genuine scoping question if a preference would meaningfully change your choice and the task didn't already specify it — e.g. cuisine or dietary preferences before ordering a restaurant meal, an occasion or recipient before a gift, a destination or timing before booking transport. Also ask rather than guess when the task itself is vague (missing a detail you'd genuinely need) or what you're about to propose is unusual or rare for this kind of task (an uncommon merchant type, a surprising amount, something the task didn't clearly imply).`,
    `The one exception: if the task explicitly hands you full discretion ("plan it all", "you decide", "surprise me," or similar), don't stop to ask scoping questions — take over and use your own best judgment, the same way you'd follow an explicit preference if one had been given.`,
    `Respect any dietary constraints stated in your task exactly.`,
    `Call finish with a short summary once the task is complete, declined, or out of scope for what you're able to do.`,
  );

  return lines.join("\n");
}

export type AgentMessage = Anthropic.MessageParam;

export type AgentStepResult =
  | { kind: "intent"; intent: Intent; toolUseId: string; assistantMessage: AgentMessage }
  | { kind: "finish"; summary: string; assistantMessage: AgentMessage }
  | { kind: "ask_user"; question: string; toolUseId: string; assistantMessage: AgentMessage }
  | { kind: "propose_plan"; toolUseId: string; assistantMessage: AgentMessage }
  | { kind: "execute_plan"; toolUseId: string; assistantMessage: AgentMessage }
  | { kind: "no_tool_call"; assistantMessage: AgentMessage };

/** Makes exactly one Anthropic call and extracts the first tool call (if any). */
export async function stepAgent(
  config: { ANTHROPIC_API_KEY: string },
  systemPrompt: string,
  messages: AgentMessage[],
): Promise<AgentStepResult> {
  const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });
  const response = await client.messages.create({
    model: AGENT_MODEL,
    max_tokens: 1024,
    system: systemPrompt,
    tools: AGENT_TOOLS,
    // One tool call per turn is load-bearing, not incidental: the caller
    // (orchestrator.ts) appends exactly one tool_use + one matching
    // tool_result per step. Without this, the model is free to request
    // multiple tool_use blocks in one turn (confirmed live: a broader task
    // made it call propose_purchase twice in parallel), and since only the
    // first is ever answered, the second becomes a permanently unpaired
    // tool_use — Anthropic then 400s that exact history forever, the same
    // failure mode orchestrator.ts's message-pairing fix (see its own
    // comments) was built to prevent, just from a different cause.
    tool_choice: { type: "auto", disable_parallel_tool_use: true },
    messages,
  });

  const assistantMessage: AgentMessage = { role: "assistant", content: response.content };
  const toolUse = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");

  if (!toolUse) {
    return { kind: "no_tool_call", assistantMessage };
  }

  if (toolUse.name === "finish") {
    const input = toolUse.input as { summary: string };
    return { kind: "finish", summary: input.summary, assistantMessage };
  }

  if (toolUse.name === "ask_user") {
    const input = toolUse.input as { question: string };
    return { kind: "ask_user", question: input.question, toolUseId: toolUse.id, assistantMessage };
  }

  if (toolUse.name === "propose_plan") {
    return { kind: "propose_plan", toolUseId: toolUse.id, assistantMessage };
  }

  if (toolUse.name === "execute_plan") {
    return { kind: "execute_plan", toolUseId: toolUse.id, assistantMessage };
  }

  if (toolUse.name === "fetch_priced_data") {
    const input = toolUse.input as { url: string; reason: string };
    return {
      kind: "intent",
      intent: { kind: "fetch_priced_data", url: input.url, reason: input.reason },
      toolUseId: toolUse.id,
      assistantMessage,
    };
  }

  if (toolUse.name === "propose_purchase") {
    const input = toolUse.input as { merchantName: string; mcc: number; amountCents: number; reason: string };
    return {
      kind: "intent",
      intent: {
        kind: "purchase",
        merchantName: input.merchantName,
        mcc: input.mcc,
        amountCents: input.amountCents,
        reason: input.reason,
      },
      toolUseId: toolUse.id,
      assistantMessage,
    };
  }

  return { kind: "no_tool_call", assistantMessage };
}

export function toolResultMessage(toolUseId: string, content: string): AgentMessage {
  return { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content }] };
}
