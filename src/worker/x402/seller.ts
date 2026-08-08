// x402 seller: the self-hosted priced endpoint the agent pays over x402
// (PRD §8.1). Uses the official `@x402/hono` middleware rather than hand-
// rolling the 402 challenge/verify flow — PRD §23.8 assumed only `@x402/next`
// existed, but `@x402/hono` is a real, current package for exactly this.
//
// Price is passed as an explicit AssetAmount ({ asset, amount }), not a
// Money string like "$0.01": the scheme's dollar-string parser resolves
// against a built-in per-network default-stablecoin table that has no entry
// for Monad testnet, so an explicit asset address is the safe path.
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { HTTPFacilitatorClient, type RoutesConfig } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import type { MiddlewareHandler } from "hono";

export interface SellerConfig {
  X402_FACILITATOR_URL: string;
  MONAD_CHAIN_ID: string;
  USDC_ADDRESS: string;
  PRIVY_SELLER_WALLET_ADDRESS: string;
}

const VENUES_PRICE_ATOMIC_UNITS = "10000"; // $0.01 in 6-decimal USDC
const DIETARY_PRICE_ATOMIC_UNITS = "5000"; // $0.005 in 6-decimal USDC

export function createX402PaymentMiddleware(config: SellerConfig): MiddlewareHandler {
  const network = `eip155:${config.MONAD_CHAIN_ID}` as const;
  const facilitatorClient = new HTTPFacilitatorClient({ url: config.X402_FACILITATOR_URL });
  const resourceServer = new x402ResourceServer(facilitatorClient).register(network, new ExactEvmScheme());

  const routes: RoutesConfig = {
    "POST /api/data/venues": {
      accepts: {
        scheme: "exact",
        network,
        payTo: config.PRIVY_SELLER_WALLET_ADDRESS,
        price: { asset: config.USDC_ADDRESS, amount: VENUES_PRICE_ATOMIC_UNITS },
      },
      description: "Venue and menu candidates for the lunch task",
      mimeType: "application/json",
    },
    "POST /api/data/dietary": {
      accepts: {
        scheme: "exact",
        network,
        payTo: config.PRIVY_SELLER_WALLET_ADDRESS,
        price: { asset: config.USDC_ADDRESS, amount: DIETARY_PRICE_ATOMIC_UNITS },
      },
      description: "Dietary tag lookup for a venue",
      mimeType: "application/json",
    },
  };

  return paymentMiddleware(routes, resourceServer);
}
