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

const VENUES_PRICE_ATOMIC_UNITS = "20000"; // $0.02 in 6-decimal USDC
const DIETARY_PRICE_ATOMIC_UNITS = "10000"; // $0.01 in 6-decimal USDC
const RIDES_PRICE_ATOMIC_UNITS = "20000"; // $0.02 in 6-decimal USDC

// The exact-EVM scheme needs the token's EIP-712 domain to build the
// ERC-3009 transferWithAuthorization signature. x402's built-in registry
// only knows well-known deployments (Base, Base Sepolia, ...), so for
// Monad testnet's USDC this must be supplied explicitly — confirmed live
// via `name()`/`version()` on 0x534b2f3A21130d7a60830c2Df862319e593943A3.
const USDC_EIP712_EXTRA = { name: "USDC", version: "2" };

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
        extra: USDC_EIP712_EXTRA,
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
        extra: USDC_EIP712_EXTRA,
      },
      description: "Dietary tag lookup for a venue",
      mimeType: "application/json",
    },
    "POST /api/data/rides": {
      accepts: {
        scheme: "exact",
        network,
        payTo: config.PRIVY_SELLER_WALLET_ADDRESS,
        price: { asset: config.USDC_ADDRESS, amount: RIDES_PRICE_ATOMIC_UNITS },
        extra: USDC_EIP712_EXTRA,
      },
      description: "Ground transportation fare estimates to the airport",
      mimeType: "application/json",
    },
  };

  return paymentMiddleware(routes, resourceServer);
}
