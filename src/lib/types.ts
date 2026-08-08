export type Rail = "X402" | "CARD";
export type Outcome = "APPROVED" | "DECLINED" | "SETTLED" | "REFUNDED";

export interface Policy {
  taskId: string;
  operator: string;
  budgetCents: number;
  allowedMccs: number[];
  expiresAt: number;
  intent: string;
  txHash?: string;
  blockNumber?: number;
}

export interface Receipt {
  seq: number;
  taskId: string;
  rail: Rail;
  outcome: Outcome;
  amountCents: number;
  payeeLabel: string;
  mcc: number;
  spentToDate: number;
  detail: string;
  txHash?: string;
  reservationId?: string;
  /** CARD rail only: last 4 of the scoped card minted for this purchase. */
  cardLast4?: string;
  /** CARD rail only: the card's mint cap in cents (hold ceiling is 1.2x this, per Rain). */
  cardCapCents?: number;
  createdAt: number;
}

export interface TranscriptEntry {
  seq: number;
  role: "assistant" | "user";
  text: string;
  createdAt: number;
}

export interface RunState {
  taskId: string;
  taskDescription: string;
  demoMode: boolean;
  stepIndex: number;
  /** Position in the scripted lunch sequence, independent of `stepIndex` — an
   * injected turn consumes a stepIndex slot but must NOT advance this, or
   * the scripted purchase it interrupted would be skipped rather than
   * resumed on the next turn. */
  scriptedIndex: number;
  finished: boolean;
  summary?: string;
  hasPendingInjection: boolean;
}

export interface Projection {
  policy: Policy;
  receipts: Receipt[];
  spentByRail: { x402: number; card: number };
  remaining: number;
  transcript: TranscriptEntry[];
  runState: RunState | null;
}

export type Intent =
  | { kind: "fetch_priced_data"; url: string; reason: string }
  | {
      kind: "purchase";
      merchantName: string;
      mcc: number;
      amountCents: number;
      reason: string;
    };
