// Typed Rain sandbox client. Every shape and gotcha here is sourced from
// RAIN_API_GUIDE.md (live-probed, not docs-inferred) and PRD §7.

export interface RainConfig {
  baseUrl: string;
  apiKey: string;
}

export class RainApiError extends Error {
  readonly path: string;
  readonly status: number;
  readonly body: string;

  constructor(path: string, status: number, body: string) {
    super(`Rain ${path} -> ${status}: ${body}`);
    this.path = path;
    this.status = status;
    this.body = body;
  }
}

async function rainFetch<T>(
  config: RainConfig,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const res = await fetch(`${config.baseUrl}${path}`, {
    method: init.method ?? "GET",
    // Rain is proxied and returns redirects; the Fetch spec downgrades
    // POST->GET on 301/302/303 and drops the body, so follow manually
    // and re-issue the original method + body (PRD §7.3.4).
    redirect: "manual",
    headers: {
      "Api-Key": config.apiKey,
      "Content-Type": "application/json",
      ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("Location");
    if (!location) throw new RainApiError(path, res.status, "redirect with no Location header");
    const nextPath = location.startsWith("http") ? location.replace(config.baseUrl, "") : location;
    return rainFetch<T>(config, nextPath, init);
  }

  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new RainApiError(path, res.status, text);
  return json as T;
}

// --- Collateral ---

export async function fundCollateral(
  config: RainConfig,
  args: { contractId: string; amountCents: number; idempotencyKey?: string },
): Promise<{ success: boolean }> {
  return rainFetch(config, "/simulate/collateral/fund", {
    method: "POST",
    body: { contractId: args.contractId, currency: "rusd", amount: args.amountCents },
    headers: idempotencyHeader(args.idempotencyKey),
  });
}

// --- Scoped cards ---

export interface ScopedCard {
  id: string;
  last4: string;
  encryptedPan: { iv: string; data: string };
  encryptedCvc: { iv: string; data: string };
}

export async function mintScopedCard(
  config: RainConfig,
  args: {
    userId: string;
    sessionId: string;
    amountInUSDCents: number;
    allowedMccs?: number[];
    expiresAt?: string; // ISO-8601 with UTC offset; NOT echoed back — track locally
    idempotencyKey?: string;
  },
): Promise<ScopedCard> {
  return rainFetch(config, `/issuing/users/${args.userId}/cards/scoped`, {
    method: "POST",
    headers: { sessionid: args.sessionId, ...idempotencyHeader(args.idempotencyKey) },
    body: {
      amountInUSDCents: args.amountInUSDCents,
      // Omit entirely for unrestricted — an empty array is invalid (PRD §7.5).
      ...(args.allowedMccs && args.allowedMccs.length > 0
        ? { allowedMccs: args.allowedMccs.map((m) => String(m).padStart(4, "0")) }
        : {}),
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
    },
  });
}

export async function getCard(
  config: RainConfig,
  cardId: string,
): Promise<{ id: string; status: string; last4: string; limit: { amount: number } }> {
  return rainFetch(config, `/issuing/cards/${cardId}`);
}

// --- Transaction lifecycle ---

export type AuthorizeResult =
  | { transactionId: string; status: "authorized" }
  | { transactionId: string; status: "declined"; declinedReason: string };

export async function authorize(
  config: RainConfig,
  args: {
    cardId: string;
    amountCents: number;
    merchantName: string;
    mcc: number;
    declineReason?: string; // testing only — never for the live injection beat, PRD §7.7
  },
): Promise<AuthorizeResult> {
  // NB: response field is `transactionId`, not `id` (PRD §7.3.2).
  return rainFetch(config, "/simulate/transactions/authorize", {
    method: "POST",
    body: {
      cardId: args.cardId,
      amount: args.amountCents,
      currency: "USD",
      merchantName: args.merchantName,
      merchantCategoryCode: String(args.mcc).padStart(4, "0"),
      ...(args.declineReason ? { declineReason: args.declineReason } : {}),
    },
  });
}

export async function settle(
  config: RainConfig,
  args: { transactionId: string; amountCents: number },
): Promise<{ transactionId: string; status: string; completionReason: string }> {
  // Amount is required by the sandbox despite docs claiming it's optional.
  // Partial settle leaves status "authorized" — settle the full amount.
  return rainFetch(config, `/simulate/transactions/${args.transactionId}/settle`, {
    method: "POST",
    body: { amount: args.amountCents },
  });
}

export async function refund(
  config: RainConfig,
  args: { transactionId: string; amountCents: number },
): Promise<{ transactionId: string; status: string; completionReason: string }> {
  // Requires a settled transaction; creates a NEW transaction record with a
  // negative amount and closedAuthorizationTransactionId -> original.
  return rainFetch(config, `/simulate/transactions/${args.transactionId}/refund`, {
    method: "POST",
    body: { amount: args.amountCents },
  });
}

export async function reverse(
  config: RainConfig,
  args: { transactionId: string; newAmountCents?: number },
): Promise<{ transactionId: string; status: string; completionReason: string }> {
  return rainFetch(config, `/simulate/transactions/${args.transactionId}/reverse`, {
    method: "POST",
    body: args.newAmountCents !== undefined ? { newAmount: args.newAmountCents } : {},
  });
}

export interface RainTransaction {
  id: string;
  type: string;
  spend?: {
    amount: number;
    merchantName: string;
    merchantCategoryCode: string;
    cardId: string;
    status: string;
    authorizedAt: string;
    postedAt?: string;
  };
}

export async function getTransaction(config: RainConfig, transactionId: string): Promise<RainTransaction> {
  const txn = await rainFetch<RainTransaction>(config, `/issuing/transactions/${transactionId}`);
  return trimTransaction(txn);
}

export async function listTransactions(config: RainConfig, limit = 20): Promise<RainTransaction[]> {
  // ?status= is not a reliable filter server-side — filter client-side if needed.
  // Response is a bare array, not an envelope.
  const res = await rainFetch<RainTransaction[]>(config, `/issuing/transactions?limit=${limit}`);
  return res.map(trimTransaction);
}

function trimTransaction(txn: RainTransaction): RainTransaction {
  if (!txn.spend) return txn;
  return { ...txn, spend: { ...txn.spend, merchantName: txn.spend.merchantName.trim() } };
}

function idempotencyHeader(key?: string): Record<string, string> {
  return key ? { "Idempotency-Key": key } : {};
}
