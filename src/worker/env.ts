import type { LedgerRoom } from "./durable-objects/ledger-room.ts";

export interface Env {
  LEDGER_ROOM: DurableObjectNamespace<LedgerRoom>;

  // Non-secret vars (wrangler.jsonc `vars`)
  MONAD_RPC_URL: string;
  MONAD_CHAIN_ID: string;
  EXPLORER_BASE: string;
  X402_FACILITATOR_URL: string;
  USDC_ADDRESS: string;
  RAIN_BASE_URL: string;
  RAIN_LIVE_MINT: string;
  DEMO_MODE: string;
  ROUTER_LOCAL_PREBLOCK: string;
  LEDGER_CONTRACT_ADDRESS?: string;
  LEDGER_DEPLOY_BLOCK?: string;

  // Secrets (`wrangler secret put`, or .dev.vars locally)
  RAIN_API_KEY: string;
  RAIN_USER_ID: string;
  RAIN_TEAM_ID: string;
  RAIN_CONTRACT_ID: string;
  RAIN_SANDBOX_PUBLIC_KEY: string;
  PRIVY_APP_ID: string;
  PRIVY_APP_SECRET: string;
  PRIVY_AGENT_WALLET_ID: string;
  PRIVY_AGENT_WALLET_ADDRESS: string;
  PRIVY_SELLER_WALLET_ID: string;
  PRIVY_SELLER_WALLET_ADDRESS: string;
  ANTHROPIC_API_KEY: string;
}
