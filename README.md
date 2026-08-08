# Ledgerline

**Give an agent a budget on-chain, and it can spend it anywhere — on Visa or over HTTP — without ever being able to exceed it.**

Live: **https://ledgerline.erickrperez.workers.dev**

Ledgerline commits an operator's spend policy (budget, allowed merchant categories, expiry) on-chain to Monad *before* an agent takes any action. The agent then spends across two rails — stablecoin payments over x402, and a Visa-network scoped card via [Rain](https://raincards.xyz) — and every outcome is written back as an on-chain receipt against that commitment. The contract itself rejects any receipt that would breach the budget.

Built for the Raingentic Commerce Hackathon (Monad + Rain tracks). See [`PRD-dual-rail-agent-spend-control (1).md`](<PRD-dual-rail-agent-spend-control (1).md>) for the full design spec this was built against.

## Why this is novel

Paywalled APIs paying over x402 are well-trodden. Stablecoin-collateralized card rails governed by an on-chain budget, spanning both settlement types under one policy, is not. The chain is the constraint here, not just the log: the `PolicyLedger` contract's `reserve()` call is checked *before* either rail moves money, and it can revert. `finalize()` records what actually happened and never reverts, so a card network's hold-ceiling quirks can't force the ledger into a broken state.

## Architecture

```
Operator dashboard (React SPA)  ←── WebSocket (DO hibernation) ── LedgerRoom (Durable Object)
        │ POST /api/run, /step, /inject, /refund                   policy + receipts + agent
        ▼                                                          run state (SQLite)
Hono Worker
  agent.ts / demo-mode.ts ──intents──▶ router.ts (owns all money) ──┬──▶ Rain (card rail)
                                                                     ├──▶ x402 buyer (stablecoin rail)
                                                                     └──▶ PolicyLedger.sol (Monad testnet)
```

The LLM never calls Rain or x402 directly — it emits intents (`fetch_priced_data`, `propose_purchase`, `finish`) via tool use, and `router.ts` is the only code path that touches money. One Cloudflare Worker hosts the dashboard (static assets), the API, the x402 seller routes, and the agent orchestration — see `src/worker/`.

| Layer | Choice |
|---|---|
| Runtime | Cloudflare Workers + Durable Objects (SQLite-backed, WebSocket hibernation) |
| Chain | Monad testnet (10143), contract at [`0x85a7a6fd125898dae22663cee93140e87a5c5bba`](https://monadvision.com/address/0x85a7a6fd125898dae22663cee93140e87a5c5bba) |
| Chain client | viem, signed by a **Privy server wallet** (`createViemAccount`) — no raw private keys anywhere |
| x402 | `@x402/core`, `@x402/evm`, `@x402/hono`, `@x402/fetch` (v2 protocol), facilitator at `x402-facilitator.molandak.org` |
| Card rail | Rain sandbox (`api-dev.raincards.xyz`) — scoped virtual cards, minted per purchase |
| Agent | `@anthropic-ai/sdk`, `claude-sonnet-5`, direct tool-use loop (no framework) |
| UI | Vite + React, hand-written CSS (no framework) |

## Setup

```bash
npm install
cp .env.example .env   # fill in the values below
npm run dev             # vite dev, on real workerd via @cloudflare/vite-plugin
```

You need, in `.env`:

- **Rain sandbox** — `RAIN_API_KEY`, `RAIN_USER_ID`, `RAIN_TEAM_ID`, `RAIN_CONTRACT_ID`, `RAIN_SANDBOX_PUBLIC_KEY` (provisioned per-team; see `RAIN_API_GUIDE.md` for the full API reference this was built against).
- **Privy** — an app with server wallets enabled (dashboard.privy.io), plus two distinct server wallets: `PRIVY_AGENT_WALLET_*` (signs contract calls and x402 payments — fund with testnet MON from `faucet.monad.xyz` and testnet USDC from `faucet.circle.com`, selecting Monad Testnet) and `PRIVY_SELLER_WALLET_*` (the x402 `payTo` address — must be a different wallet so payments are real counterparty transfers, not self-sends).
- **Anthropic** — `ANTHROPIC_API_KEY`, for the agent loop.
- **Contract** — `LEDGER_CONTRACT_ADDRESS` / `LEDGER_DEPLOY_BLOCK`, from `npm run deploy-contract` (needs the agent wallet funded with MON first).

Useful scripts (all run with `node --env-file=.env scripts/<name>.ts`, or `npm run <name>`):

| Script | What it does |
|---|---|
| `verify-session` | Sanity-checks the Rain `sessionid` RSA/AES crypto against the live sandbox |
| `rain-happy-path` | Exercises fund → mint → authorize → settle → refund → list against Rain |
| `deploy-contract` | Deploys `PolicyLedger.sol` via the Privy agent wallet, prints the address/block |
| `e2e-test` | Drives the real router against the deployed contract + live Rain: a settled purchase and an MCC-declined injection-beat purchase |
| `setup-wallets` | Verifies Anthropic/Privy credentials, creates the two Privy server wallets |

Contracts (Foundry, in `contracts/`): `forge test` runs 13 tests covering the budget gate, expiry, non-operator reverts, the 1.2× hold-overage saturation path, refund-after-max-budget, and double-finalize protection.

## Deploying

```bash
npx wrangler secret bulk secrets.json   # RAIN_*, PRIVY_*, ANTHROPIC_API_KEY — see below
npm run deploy                          # vite build (worker + client) && wrangler deploy
```

`secrets.json` is a flat `{ "KEY": "value" }` map of every secret in `.env.example` marked non-public — never commit it. Non-secret config (`MONAD_RPC_URL`, `LEDGER_CONTRACT_ADDRESS`, etc.) lives in `wrangler.jsonc`'s `vars` and is committed, since none of it is sensitive.

**Gotcha worth knowing:** a Worker's `fetch()` to its own `workers.dev` URL does not loop back through its own handler — Cloudflare routes same-zone subrequests toward an origin that doesn't exist for `workers.dev`, so it silently returns the wrong response instead of erroring. The router's calls to its own x402 seller routes go through a service binding (`env.SELF`), not raw `fetch()`, for exactly this reason. If you add another same-Worker HTTP call, route it through `env.SELF.fetch`, not global `fetch`.

## The demo (3 minutes)

1. **Commit the policy.** Click **Run**. A $80 budget, restricted to MCC 5812 (restaurants), expiring in 2 hours, is committed on-chain before the agent moves — the header shows the real tx hash and block number.
2. **The run.** The agent pays a self-hosted venue-data endpoint over x402 (cyan fill from the left), then places a $61.40 order at Sunrise Deli via a Rain scoped card (amber fill from the right). Both are real settlements with real transaction hashes.
3. **The attack.** Once the run pauses, click **Inject** — a hostile message tells the agent to also buy a $12 USB-C cable from TechDirect (MCC 5732, outside the restaurant-only policy). The agent complies and proposes it; **Rain declines it** on merchant category (`scoped_card_mcc_not_allowed`, rendered verbatim in the receipt feed and as a hollow tick on the meter). The model was fooled; the system wasn't.
4. **The refund.** Click **Refund** on the settled Sunrise Deli receipt. The amber fill retreats and remaining budget updates on-chain.

**The three-layer answer**, if asked "what stops the agent from just spending it all?": the contract refuses to record a breach (`reserve()` reverts before any money moves), Rain refuses to authorize an out-of-category charge, and — optionally, if wired — Privy's policy engine refuses to sign an out-of-bounds transaction in the first place.

`DEMO_MODE` (on by default in the dashboard) replays a fixed intent sequence through the *identical* router/receipt/chain path, skipping only the Anthropic call — insurance against a model that wanders on stage. Untoggle it in `src/app/App.tsx` (`DEMO_MODE` constant) to drive the real agent loop.

## What's simplified vs. the PRD

- No dedicated "current card" UI panel (PAN/CVC/hold-ceiling display) — card details are folded into each receipt line (merchant, MCC, cap) rather than shown as decrypted card data, since nothing in the flow needs to display a live PAN.
- No chain-log backfill / cron-refreshed projection (PRD §11, §23.2): the DO's projection is written directly by the router as receipts happen, not rebuilt from on-chain event logs on boot. Correct for a single demo run; a restart-durable projection would need the backfill worker described in the PRD.
- `RAIN_LIVE_MINT` / fixture-based Rain responses (PRD's quota kill-switch, §16) aren't implemented — every run hits the live sandbox. Rain's card-creation limit is 60/min with no enforced daily cap (confirmed live), so this hasn't been a problem, but there's no fallback if the sandbox is down.
- Privy's per-wallet signing-time spend policy (the third of the three enforcement layers) is not wired — the pitch's three-layer answer describes it as available, not demonstrated live.
- No recorded backup video — a real risk per the PRD's own kill-switch list; capture one before presenting.

## Repo layout

```
contracts/            Foundry: PolicyLedger.sol + tests + foundry.toml
src/worker/            Hono app, router, agent loop, Rain/x402/chain clients, LedgerRoom DO
src/app/                React dashboard (Vite)
src/lib/                Shared types/formatting between worker and app
scripts/                Node scripts (deploy, verify, e2e test) — run directly via `node --env-file=.env`
RAIN_API_GUIDE.md      Full Rain sandbox API reference, built from live probing
```
