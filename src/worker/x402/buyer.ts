// x402 buyer: the agent wallet pays priced HTTP endpoints (PRD §8.2). Built
// manually with `registerExactEvmScheme` rather than Privy's `createX402Client`
// convenience wrapper so we can pass `schemeOptions` (an RPC URL for Monad
// testnet, which isn't in x402's built-in network registry) and a `policies`
// filter — the hard per-request ceiling PRD §8.2 calls for, implemented as a
// PaymentPolicy since this package version has no `maxValue` param on
// `wrapFetchWithPayment`.
import { x402Client } from "@x402/core/client";
import type { PaymentPolicy } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { getAgentAccount, type AgentWalletConfig, type PrivyAppConfig } from "../wallets/privy.ts";

export interface BuyerConfig extends PrivyAppConfig, AgentWalletConfig {
  MONAD_RPC_URL: string;
  MONAD_CHAIN_ID: string;
}

/** Rejects any payment requirement above this — a per-request ceiling below the on-chain policy budget. */
const MAX_PAYMENT_ATOMIC_UNITS = 50_000n; // $0.05 in 6-decimal USDC

const rejectAbovePerRequestCeiling: PaymentPolicy = (_version, requirements) =>
  requirements.filter((r) => BigInt(r.amount) <= MAX_PAYMENT_ATOMIC_UNITS);

export async function getX402FetchClient(
  config: BuyerConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>> {
  const account = await getAgentAccount(config);
  const client = new x402Client();
  registerExactEvmScheme(client, {
    signer: account,
    schemeOptions: { [Number(config.MONAD_CHAIN_ID)]: { rpcUrl: config.MONAD_RPC_URL } },
    policies: [rejectAbovePerRequestCeiling],
  });
  return wrapFetchWithPayment(fetchImpl, client);
}
