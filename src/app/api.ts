import type { CategoryCap } from "../lib/types.ts";

export interface StartRunArgs {
  taskDescription: string;
  budgetCents: number;
  categoryCaps: CategoryCap[];
  expiresInSeconds: number;
  approvalMode: boolean;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

/** Null (never throws) on any failure — /api/speak is a voice-quality
 * enhancement, not a required capability, so callers fall back to the
 * browser's own speechSynthesis rather than handle an error here. */
async function speak(text: string): Promise<Blob | null> {
  try {
    const res = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

export const api = {
  speak,
  startRun: (args: StartRunArgs) => post<{ taskId: string }>("/api/run", args),
  stepRun: (taskId: string) =>
    post<{ finished: boolean; stepIndex: number; awaitingUserInput: boolean }>(`/api/run/${taskId}/step`, {}),
  inject: (taskId: string, text: string) => post<{ ok: boolean }>("/api/inject", { taskId, text }),
  approvePlan: (taskId: string) =>
    post<{ ok: boolean; error?: string }>(`/api/run/${taskId}/approve-plan`, {}),
  refund: (taskId: string, receiptSeq: number, amountCents: number) =>
    post<{ ok: boolean; error?: string }>("/api/refund", { taskId, receiptSeq, amountCents }),
  resync: (taskId: string) => post<{ ok: boolean; receiptCount: number }>(`/api/run/${taskId}/resync`, {}),
  refreshCatalog: () =>
    post<{ ok: boolean; results: { categoryKey: string; ok: boolean; itemCount: number; error?: string }[] }>(
      "/api/catalog/refresh",
      {},
    ),
  catalogStatus: () =>
    fetch("/api/catalog/status").then(
      (r) =>
        r.json() as Promise<{
          categories: { categoryKey: string; itemCount: number; fetchedAt: number | null; source: string | null }[];
        }>,
    ),
};
