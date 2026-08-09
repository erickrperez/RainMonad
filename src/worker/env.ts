import type { LedgerRoom } from "./durable-objects/ledger-room.ts";
import type { CatalogStore } from "./catalog/store.ts";

export interface Env {
  LEDGER_ROOM: DurableObjectNamespace<LedgerRoom>;
  CATALOG_STORE: DurableObjectNamespace<CatalogStore>;
  // Service binding to this same Worker — required for the router's
  // fetch_priced_data calls to its own x402 seller routes. A same-zone
  // fetch() to a workers.dev URL does NOT loop back through the Worker's
  // own handler (it routes toward a nonexistent "origin" instead), so a
  // plain `fetch(selfUrl)` silently returns the wrong response.
  SELF: Fetcher;

  // Non-secret vars (wrangler.jsonc `vars`)
  MONAD_RPC_URL: string;
  MONAD_CHAIN_ID: string;
  EXPLORER_BASE: string;
  X402_FACILITATOR_URL: string;
  USDC_ADDRESS: string;
  RAIN_BASE_URL: string;
  RAIN_LIVE_MINT: string;
  ROUTER_LOCAL_PREBLOCK: string;
  LEDGER_CONTRACT_ADDRESS: string;
  LEDGER_DEPLOY_BLOCK: string;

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
  APIFY_API_KEY: string;
  TICKETMASTER_API_KEY: string;
  // Optional — /api/speak falls back to no-audio (client uses browser
  // speechSynthesis instead) when this isn't set.
  ELEVENLABS_API_KEY?: string;
}
