export interface StartRunArgs {
  taskDescription: string;
  budgetCents: number;
  allowedMccs: number[];
  expiresInSeconds: number;
  demoMode: boolean;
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
  stepRun: (taskId: string) => post<{ finished: boolean; stepIndex: number }>(`/api/run/${taskId}/step`, {}),
  inject: (taskId: string, text: string) => post<{ ok: boolean }>("/api/inject", { taskId, text }),
  refund: (taskId: string, receiptSeq: number, amountCents: number) =>
    post<{ ok: boolean; error?: string }>("/api/refund", { taskId, receiptSeq, amountCents }),
  resync: (taskId: string) => post<{ ok: boolean; receiptCount: number }>(`/api/run/${taskId}/resync`, {}),
};
