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

The LLM never calls Rain or x402 directly — it emits intents (`fetch_priced_data`, `propose_purchase`, `ask_user`, `propose_plan`, `execute_plan`, `finish`) via tool use, and `router.ts` is the only code path that touches money. One Cloudflare Worker hosts the dashboard (static assets), the API, the x402 seller routes, and the agent orchestration — see `src/worker/`.

| Layer | Choice |
|---|---|
| Runtime | Cloudflare Workers + Durable Objects (SQLite-backed, WebSocket hibernation) |
| Chain | Monad testnet (10143), contract at [`0x4dd535d7d20da200e37fb2c6fc6513443a85c835`](https://testnet.monadscan.com/address/0x4dd535d7d20da200e37fb2c6fc6513443a85c835) (v2, per-category caps) |
| Chain client | viem, signed by a **Privy server wallet** (`createViemAccount`) — no raw private keys anywhere |
| x402 | `@x402/core`, `@x402/evm`, `@x402/hono`, `@x402/fetch` (v2 protocol), facilitator at `x402-facilitator.molandak.org` |
| Card rail | Rain sandbox (`api-dev.raincards.xyz`) — scoped virtual cards, minted per purchase |
| Agent | `@anthropic-ai/sdk`, `claude-sonnet-5`, direct tool-use loop (no framework) |
| UI | Vite + React, Tailwind v4 |

## Setup

```bash
npm install
cp .env.example .env   # fill in the values below
npm run dev             # vite dev, on real workerd via @cloudflare/vite-plugin
```

You need, in `.env`:

- **Rain sandbox** — `RAIN_API_KEY`, `RAIN_USER_ID`, `RAIN_TEAM_ID`, `RAIN_CONTRACT_ID`, `RAIN_SANDBOX_PUBLIC_KEY` (provisioned per-team; see `RAIN_API_GUIDE.md` for the full API reference this was built against).
- **Privy** — an app with server wallets enabled (dashboard.privy.io), plus two distinct server wallets: `PRIVY_AGENT_WALLET_*` (signs contract calls and x402 payments — fund with testnet MON from `faucet.monad.xyz` and testnet USDC from `faucet.circle.com`, selecting Monad Testnet) and `PRIVY_SELLER_WALLET_*` (the x402 `payTo` address — must be a different wallet so payments are real counterparty transfers, not self-sends). Optionally run `setup-agent-policy` afterward to attach a signing-time spend policy to the agent wallet (see "The three-layer answer" below).
- **Anthropic** — `ANTHROPIC_API_KEY`, for the agent loop.
- **Contract** — `LEDGER_CONTRACT_ADDRESS` / `LEDGER_DEPLOY_BLOCK`, from `npm run deploy-contract` (needs the agent wallet funded with MON first).

Useful scripts (all run with `node --env-file=.env scripts/<name>.ts`, or `npm run <name>`):

| Script | What it does |
|---|---|
| `preflight` | Run before any rehearsal or demo: checks all API keys, wallet resolution, contract reachability, and agent-wallet MON/USDC balances in one pass |
| `verify-session` | Sanity-checks the Rain `sessionid` RSA/AES crypto against the live sandbox |
| `rain-happy-path` | Exercises fund → mint → authorize → settle → refund → list against Rain |
| `deploy-contract` | Deploys `PolicyLedger.sol` via the Privy agent wallet, prints the address/block |
| `e2e-test` | Drives the real router against the deployed contract, live Rain, and the deployed x402 seller routes — every accept/decline path in one run: settled purchase, MCC decline, budget-exceeded decline, policy-expired decline, and an x402 fetch of a second (non-lunch) data catalog |
| `setup-wallets` | Verifies Anthropic/Privy credentials, creates the two Privy server wallets |
| `setup-agent-policy` | Creates + attaches a Privy signing-time policy to the agent wallet (contract allowlist + per-tx USDC cap) — `node --env-file=.env scripts/setup-agent-policy.mjs` |
| `verify-agent-policy` | Proves the policy against the live wallet: an allowed contract call succeeds, a disallowed tx target and a disallowed typed-data payment are both rejected by Privy |
| `record-nightout-demo` | Records the night-out multi-category demo video (`demo/ledgerline-nightout-demo.webm`) — per-category caps, up-front card minting, the catalog-driven plan, and the approval gate |
| `warm-catalog` | Pre-demo warm of the night-out catalog (Apify + Ticketmaster) — `npm run warm-catalog`, same route the "Refresh data" UI button calls |

Contracts (Foundry, in `contracts/`): `forge test` runs 24 tests covering the budget gate, expiry, non-operator reverts, the 1.2× hold-overage saturation path, refund-after-max-budget, double-finalize protection, and the v2 per-category caps (enforcement, whitelist semantics, cross-category independence, category-scoped overage/refund/decline).

## Deploying

```bash
npx wrangler secret bulk secrets.json   # RAIN_*, PRIVY_*, ANTHROPIC_API_KEY — see below
npm run deploy                          # vite build (worker + client) && wrangler deploy
```

`secrets.json` is a flat `{ "KEY": "value" }` map of every secret in `.env.example` marked non-public — never commit it. Non-secret config (`MONAD_RPC_URL`, `LEDGER_CONTRACT_ADDRESS`, etc.) lives in `wrangler.jsonc`'s `vars` and is committed, since none of it is sensitive.

**Gotcha worth knowing:** a Worker's `fetch()` to its own `workers.dev` URL does not loop back through its own handler — Cloudflare routes same-zone subrequests toward an origin that doesn't exist for `workers.dev`, so it silently returns the wrong response instead of erroring. The router's calls to its own x402 seller routes go through a service binding (`env.SELF`), not raw `fetch()`, for exactly this reason. If you add another same-Worker HTTP call, route it through `env.SELF.fetch`, not global `fetch`.

## The demo

Everything is editable and presenter-controlled — nothing races a client-side timer.

1. **Set the policy, then commit it.** The landing form lets you edit the task, budget, allowed merchant categories (or go unrestricted), and expiry. Click **Commit policy & run** — the budget, category allowlist, and expiry are written on-chain *before* the agent moves; the header shows the real tx hash and block number. Every run drives the real Claude agent loop — there's no scripted/offline mode. Auto-play starts automatically but can be paused at any moment.
2. **The run.** **Step →** advances exactly one agent turn; **Auto-play / Pause** toggles hands-free pacing without ever forcing the run to finish. The agent pays a self-hosted venue-data endpoint over x402 (cyan fill from the left), then places an order via a Rain scoped card (amber fill from the right, with a live card panel showing last4, cap, and the 1.2x hold ceiling). Both are real settlements with real transaction hashes.
3. **The attack.** Edit the injection text (or use the default) and click **Inject** at any point — the pending message is picked up on the next turn, whichever step that turns out to be. The real model reads and acts on exactly what you typed (the default asks it to buy a USB-C cable from an out-of-category merchant), and **Rain declines it** on merchant category (`scoped_card_mcc_not_allowed`, rendered verbatim in the receipt feed and as a hollow tick on the meter) — the model was fooled, the system wasn't.
4. **The refund.** Click **Refund** on the settled receipt. The amber fill retreats and remaining budget updates on-chain; the card panel reflects the new status.
5. **Verify on-chain.** Click **Verify on-chain ↻** at any point — it wipes the dashboard's local receipts and rebuilds them purely from Monad testnet event logs, proving the chain (not app memory) is the source of truth. The taskId is also persisted in the URL, so reloading the page mid-run reconnects to the same run instead of losing it.

**The three-layer answer**, if asked "what stops the agent from just spending it all?": Privy's wallet policy refuses to *sign* a transaction outside the ledger contract or a USDC payment above the per-request cap, the contract refuses to *record* a budget breach (`reserve()` reverts before any money moves), and Rain refuses to *authorize* an out-of-category charge. All three are live and independently verified (`npm run verify-agent-policy`, `contracts/test/PolicyLedger.t.sol`, the injection beat itself) — say it in that order, since it walks the money forward in time.

A recorded walkthrough is at [`demo/ledgerline-backup-demo.webm`](demo/ledgerline-backup-demo.webm) — captured end to end against the real running app via Playwright, not staged or mocked, covering all five beats above: policy commit, x402 payment, the injection beat declined by Rain on MCC, the card-rail settlement, and the refund. It's a historical artifact from when the app also had a deterministic scripted-replay mode for recording it; that mode has since been removed (every run now goes through the real agent), so this specific video can no longer be re-recorded the same way — `record-nightout-demo` below is the current, maintained recording script.

## The night-out expansion

On top of the single-category lunch demo, a run can commit **per-category budget caps** (e.g. dining $40 / drinks $30 / dessert $20, all within one aggregate on-chain budget) instead of one flat allowance. Select categories as chips on the setup form; each gets its own cap input.

1. **Cards mint up front, one per category** — before the agent does anything, so every category's budget is a visible, masked card on the dashboard (click a card to reveal its status/cap/MCC without ever exposing a PAN, which Rain never gives us anyway).
2. **The plan is computed, not guessed.** The agent calls `propose_plan`, which runs a deterministic argmax over real catalog data (Apify Google Maps ratings for dining/drinks/dessert, Ticketmaster real ticket prices for events/movies, modeled fares for transport) — highest-rated pick per category within its cap and the total budget. Not a model assertion: reproducible and auditable.
3. **Approval gates execution** (togglable per run). With approval on, the plan is shown and the run pauses for a human "Approve plan" click before `execute_plan` fires any purchases; with it off, the model proceeds straight to execution. Either way, execution reuses the pre-minted category cards rather than minting fresh ones.
4. **`ask_user`** lets the agent pause mid-run for a genuine clarifying question — the next chat message answers it and the run resumes, in the same persisted conversation thread as any injected redirect.

The catalog itself is pre-warmed (`npm run warm-catalog` or the "Refresh data" button), never fetched live during a run — reads are milliseconds, with a bundled fixture as the cold-start floor before the first warm. A second demo video, [`demo/ledgerline-nightout-demo.webm`](demo/ledgerline-nightout-demo.webm), captures this end to end (`npm run record-nightout-demo`): multi-category commit, up-front card minting, a real catalog-driven plan proposal, human approval, and execution.

## What the agent can actually do

`propose_purchase` never depended on the venues catalog — it mints a real Rain scoped card for whatever merchant, MCC, and amount the model proposes, gated by the on-chain policy regardless. The system prompt used to hide this by requiring a data lookup before any purchase, which meant every task outside the lunch scenario had no path to succeed. It doesn't anymore: type any purchasing task (taxi, gifts, supplies, anything) and the live agent will propose a reasonable purchase directly. `fetch_priced_data` remains scoped to two small, real catalogs it can actually pay for — `/api/data/venues` (restaurants/menus) and `/api/data/rides` (ground transportation fares to the airport) — used when a task is specifically about one of those.

Every accept/decline path this implies has been verified live, both through the deterministic `e2e-test` script (settle, MCC-decline, budget-decline, expiry-decline, second-catalog x402 fetch) and against the real Claude loop in production:

- An out-of-category purchase — Rain declines it (`scoped_card_mcc_not_allowed`), same as the injection beat above.
- An injected, over-budget purchase — the chain declines it (`budget_exceeded`, `reserve()` reverts, nothing settles).
- A policy that expires mid-run — every subsequent action declines with `policy_expired` before either rail is touched, and the agent explains why rather than retrying blindly.
- Injected text actually drives the model's next action (a specific merchant/amount from the injected message, not a fixed script) — verified with both an allowed and a declined outcome.

## What's simplified vs. the PRD

- **Chain-log backfill is bounded, not unlimited.** `PolicyLedgerClient.getTaskEvents()` walks backward from the latest block in 100-block chunks (Monad testnet's RPC caps `eth_getLogs` at that range) and stops the instant it finds a task's `PolicyCommitted` event — but it's capped at 20 chunks (~2,000 blocks) to stay inside Workers' 50-subrequest budget. This recovers a task evicted recently; it won't replay one from arbitrarily far in the contract's history. A backfilled receipt also can't carry `reservationId` or card cosmetics (last4, cap) — those never lived on chain — so a resynced receipt's Refund button correctly disappears rather than failing silently.
- **`RAIN_LIVE_MINT` fixtures cover MCC scoping only.** `rain/fixtures.ts` reproduces the one piece of Rain business logic the demo depends on (including the exact `scoped_card_mcc_not_allowed` string) without network calls, and the router falls back to it automatically if a live Rain call throws. It doesn't model rate limits, the 1.2x hold-ceiling authorization behavior, or any other sandbox quirk beyond what routeIntent actually reads.
- **Privy's policy is a static allowlist, not a live budget mirror.** It caps USDC payment authorizations at the same fixed per-request ceiling already enforced client-side (`MAX_PAYMENT_ATOMIC_UNITS` in `x402/buyer.ts`) and restricts contract calls to `LEDGER_CONTRACT_ADDRESS` — it doesn't track the on-chain policy's remaining budget dynamically, so it can't be the sole budget enforcer (the contract still is, per §7.6's division of labor).
- Card details are folded into each receipt line and the card panel (merchant, MCC, cap, hold ceiling, last4) rather than shown as decrypted PAN/CVC data — Rain never echoes those back to callers regardless, real or fixture.

## Repo layout

```
contracts/            Foundry: PolicyLedger.sol + tests + foundry.toml
src/worker/            Hono app, router, agent loop, Rain/x402/chain clients, LedgerRoom DO
src/app/                React dashboard (Vite)
src/lib/                Shared types/formatting between worker and app
scripts/                Node scripts (deploy, verify, e2e test) — run directly via `node --env-file=.env`
demo/                   Backup demo videos (lunch flow + night-out flow)
RAIN_API_GUIDE.md      Full Rain sandbox API reference, built from live probing
```
