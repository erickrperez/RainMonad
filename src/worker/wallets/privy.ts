// Shared Privy <-> viem wiring. Both the agent wallet (contract calls, x402
// payments) and the seller wallet (x402 payTo) are Privy server wallets —
// no raw private keys anywhere (PRD §3). `createViemAccount` turns a wallet
// ID into a standard viem `Account` that signs by calling back into Privy;
// it carries no chain assumption, so it works against Monad testnet, which
// Privy's dashboard doesn't natively list, via a manually defined `Chain`.
//
// Deliberately typed against small param objects rather than the Workers
// `Env` interface: this file also runs from plain Node scripts (deploy,
// preflight), which must not transitively pull in Workers-only types
// (DurableObjectState, etc.) from ../env.
import { PrivyClient } from "@privy-io/node";
import { createViemAccount, type PrivyViemAccount } from "@privy-io/node/viem";
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import type { Chain, WalletClient, PublicClient, Transport } from "viem";

export interface ChainConfig {
  MONAD_RPC_URL: string;
  MONAD_CHAIN_ID: string;
  EXPLORER_BASE: string;
}

export interface PrivyAppConfig {
  PRIVY_APP_ID: string;
  PRIVY_APP_SECRET: string;
}

export interface AgentWalletConfig {
  PRIVY_AGENT_WALLET_ID: string;
  PRIVY_AGENT_WALLET_ADDRESS: string;
}

export function monadTestnet(config: ChainConfig): Chain {
  return defineChain({
    id: Number(config.MONAD_CHAIN_ID),
    name: "Monad Testnet",
    nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
    rpcUrls: { default: { http: [config.MONAD_RPC_URL] } },
    blockExplorers: { default: { name: "Monad Vision", url: config.EXPLORER_BASE } },
    testnet: true,
  });
}

export function getPrivyClient(config: PrivyAppConfig): PrivyClient {
  return new PrivyClient({ appId: config.PRIVY_APP_ID, appSecret: config.PRIVY_APP_SECRET });
}

export async function getAgentAccount(config: PrivyAppConfig & AgentWalletConfig): Promise<PrivyViemAccount> {
  const privy = getPrivyClient(config);
  return createViemAccount(privy, {
    walletId: config.PRIVY_AGENT_WALLET_ID,
    address: config.PRIVY_AGENT_WALLET_ADDRESS as `0x${string}`,
  });
}

export async function getAgentWalletClient(
  config: ChainConfig & PrivyAppConfig & AgentWalletConfig,
): Promise<WalletClient<Transport, Chain, PrivyViemAccount>> {
  const account = await getAgentAccount(config);
  return createWalletClient({ account, chain: monadTestnet(config), transport: http(config.MONAD_RPC_URL) });
}

export function getPublicClient(config: ChainConfig): PublicClient<Transport, Chain> {
  return createPublicClient({ chain: monadTestnet(config), transport: http(config.MONAD_RPC_URL) });
}
