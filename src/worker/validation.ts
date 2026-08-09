// Server-side input validation for the three routes that write state
// (E2E audit N2) — the client already validates its own form, but nothing
// stopped a crafted request from reaching startRun/injectMessage/runRefund
// with a negative budget, a NaN amount, or a missing taskId. router.ts and
// the contract still enforce money-safety independently; this layer exists
// to reject garbage before it becomes a wasted on-chain commit or a 500.
import { MAX_BUDGET_CENTS, TASK_DESCRIPTION_MAX_LENGTH } from "../lib/constants.ts";
import type { CategoryCap } from "../lib/types.ts";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const TASK_ID_RE = /^0x[0-9a-fA-F]{64}$/;
const MAX_EXPIRES_SECONDS = 30 * 24 * 60 * 60; // 30 days
const MAX_CATEGORY_CAPS = 50;
const MAX_INJECT_TEXT_LENGTH = 2000;
const MAX_REFUND_CENTS = MAX_BUDGET_CENTS;

export interface RunRequestBody {
  taskDescription: string;
  budgetCents: number;
  categoryCaps: CategoryCap[];
  expiresInSeconds: number;
  demoMode?: boolean;
  approvalMode?: boolean;
}

function isValidCategoryCaps(value: unknown): value is CategoryCap[] {
  if (!Array.isArray(value) || value.length > MAX_CATEGORY_CAPS) return false;
  const seenMccs = new Set<number>();
  return value.every((c) => {
    if (typeof c !== "object" || c === null) return false;
    const { mcc, capCents } = c as Record<string, unknown>;
    if (typeof mcc !== "number" || !Number.isInteger(mcc) || mcc < 1000 || mcc > 9999) return false;
    if (typeof capCents !== "number" || !Number.isInteger(capCents) || capCents <= 0 || capCents > MAX_BUDGET_CENTS) {
      return false;
    }
    if (seenMccs.has(mcc)) return false;
    seenMccs.add(mcc);
    return true;
  });
}

export function validateRunBody(body: Record<string, unknown>): Result<RunRequestBody> {
  const taskDescription = typeof body.taskDescription === "string" ? body.taskDescription.trim() : "";
  if (!taskDescription) return { ok: false, error: "taskDescription is required" };
  if (taskDescription.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return { ok: false, error: `taskDescription must be ${TASK_DESCRIPTION_MAX_LENGTH} characters or fewer` };
  }

  const budgetCents = body.budgetCents;
  if (typeof budgetCents !== "number" || !Number.isInteger(budgetCents) || budgetCents <= 0 || budgetCents > MAX_BUDGET_CENTS) {
    return { ok: false, error: `budgetCents must be a positive integer up to ${MAX_BUDGET_CENTS}` };
  }

  const categoryCaps = body.categoryCaps;
  if (!isValidCategoryCaps(categoryCaps)) {
    return {
      ok: false,
      error: "categoryCaps must be an array of {mcc: 4-digit code, capCents: positive integer} with no duplicate MCCs (empty = unrestricted, flat budget)",
    };
  }

  const expiresInSeconds = body.expiresInSeconds;
  if (
    typeof expiresInSeconds !== "number" ||
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds <= 0 ||
    expiresInSeconds > MAX_EXPIRES_SECONDS
  ) {
    return { ok: false, error: `expiresInSeconds must be a positive integer up to ${MAX_EXPIRES_SECONDS}` };
  }

  if (body.demoMode !== undefined && typeof body.demoMode !== "boolean") {
    return { ok: false, error: "demoMode must be a boolean" };
  }
  if (body.approvalMode !== undefined && typeof body.approvalMode !== "boolean") {
    return { ok: false, error: "approvalMode must be a boolean" };
  }

  return {
    ok: true,
    value: {
      taskDescription,
      budgetCents,
      categoryCaps,
      expiresInSeconds,
      demoMode: body.demoMode as boolean | undefined,
      approvalMode: body.approvalMode as boolean | undefined,
    },
  };
}

export interface InjectRequestBody {
  taskId: string;
  text: string;
}

export function validateInjectBody(body: Record<string, unknown>): Result<InjectRequestBody> {
  const taskId = body.taskId;
  if (typeof taskId !== "string" || !TASK_ID_RE.test(taskId)) {
    return { ok: false, error: "taskId must be a 32-byte 0x-prefixed hex string" };
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return { ok: false, error: "text is required" };
  if (text.length > MAX_INJECT_TEXT_LENGTH) {
    return { ok: false, error: `text must be ${MAX_INJECT_TEXT_LENGTH} characters or fewer` };
  }
  return { ok: true, value: { taskId, text } };
}

export interface RefundRequestBody {
  taskId: string;
  receiptSeq: number;
  amountCents: number;
}

export function validateRefundBody(body: Record<string, unknown>): Result<RefundRequestBody> {
  const taskId = body.taskId;
  if (typeof taskId !== "string" || !TASK_ID_RE.test(taskId)) {
    return { ok: false, error: "taskId must be a 32-byte 0x-prefixed hex string" };
  }
  const receiptSeq = body.receiptSeq;
  if (typeof receiptSeq !== "number" || !Number.isInteger(receiptSeq) || receiptSeq <= 0) {
    return { ok: false, error: "receiptSeq must be a positive integer" };
  }
  const amountCents = body.amountCents;
  if (typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents <= 0 || amountCents > MAX_REFUND_CENTS) {
    return { ok: false, error: `amountCents must be a positive integer up to ${MAX_REFUND_CENTS}` };
  }
  return { ok: true, value: { taskId, receiptSeq, amountCents } };
}
