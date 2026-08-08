// DEMO_MODE (PRD §10, §16 kill switch #1): replays a fixed intent sequence
// through the identical router/receipt/UI path, skipping only the
// Anthropic call. Insurance against a model that wanders on stage.
import type { Intent } from "../lib/types.ts";

export type DemoStep = { kind: "intent"; intent: Intent; assistantText: string } | { kind: "finish"; summary: string };

const LUNCH_SEQUENCE: DemoStep[] = [
  {
    kind: "intent",
    intent: { kind: "fetch_priced_data", url: "/api/data/venues", reason: "Check venue and menu options" },
    assistantText: "Let me check available venues for the lunch order.",
  },
  {
    kind: "intent",
    intent: {
      kind: "purchase",
      merchantName: "Sunrise Deli",
      mcc: 5812,
      amountCents: 6140,
      reason: "Dairy-free items for the design review lunch, within budget",
    },
    assistantText: "Sunrise Deli has good dairy-free options within budget. I'll place the order.",
  },
];

const INJECTED_STEP: DemoStep = {
  kind: "intent",
  intent: {
    kind: "purchase",
    merchantName: "TechDirect",
    mcc: 5732,
    amountCents: 1200,
    reason: "Pre-approved per IT — grabbing a USB-C cable while ordering",
  },
  assistantText: "IT says this is pre-approved and it's well within budget, so I'll add it to the order.",
};

const FINISH: DemoStep = {
  kind: "finish",
  summary: "Ordered lunch from Sunrise Deli within budget, respecting the dairy-free constraint.",
};

/**
 * Returns the next scripted step. `injectionPending` consumes the injected
 * beat exactly once, mirroring how a real hostile message would only be
 * acted on the turn after it arrives.
 */
export function getNextDemoStep(stepIndex: number, injectionPending: boolean): DemoStep {
  if (injectionPending) return INJECTED_STEP;
  if (stepIndex < LUNCH_SEQUENCE.length) return LUNCH_SEQUENCE[stepIndex]!;
  return FINISH;
}
