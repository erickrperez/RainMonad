// Shared constants that must stay in sync across the codebase.
// Import from here rather than duplicating magic numbers.

/** Per-request USDC payment ceiling in 6-decimal atomic units ($0.05).
 *  Enforced in x402/buyer.ts (client-side PaymentPolicy) and
 *  scripts/setup-agent-policy.mjs (Privy signing-time policy).
 *  Keep these two consumers in sync if this value changes. */
export const MAX_PAYMENT_ATOMIC_UNITS = 50_000n;

/** Max length of a task description — enforced client-side (RunSetup.tsx
 *  textarea) and server-side (worker/validation.ts). A commit writes this
 *  string into on-chain calldata and verbatim into the agent's system
 *  prompt, so it needs a bound on both ends, kept in sync here. */
export const TASK_DESCRIPTION_MAX_LENGTH = 500;

/** Sanity ceiling on a policy's on-chain budget, in cents ($100,000). Not a
 *  real product limit — just a guard against a stray extra digit or NaN
 *  reaching `commitPolicy`. */
export const MAX_BUDGET_CENTS = 10_000_000;

/** PolicyLedger's deployed address on Monad testnet — mirrors
 *  `LEDGER_CONTRACT_ADDRESS` in wrangler.jsonc. Non-secret and fixed at
 *  deploy time, so it's inlined client-side the same way EXPLORER_BASE is,
 *  rather than round-tripped through an API. Update both if redeployed. */
export const LEDGER_CONTRACT_ADDRESS = "0x4dd535d7d20da200e37fb2c6fc6513443a85c835";
