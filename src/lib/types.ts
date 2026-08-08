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
  createdAt: number;
}

export interface Projection {
  policy: Policy;
  receipts: Receipt[];
  spentByRail: { x402: number; card: number };
  remaining: number;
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
