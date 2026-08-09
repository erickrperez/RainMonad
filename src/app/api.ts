import type { CategoryCap } from "../lib/types.ts";

export interface StartRunArgs {
  taskDescription: string;
  budgetCents: number;
  categoryCaps: CategoryCap[];
  expiresInSeconds: number;
  demoMode: boolean;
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

export const api = {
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
