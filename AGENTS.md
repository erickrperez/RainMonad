# AGENTS.md — AI Workspace Command (Enforced)

> This file is the agent-discoverable mirror of `.github/copilot-instructions.md`. It applies the same enforced workflow to all non-Copilot agents (Claude Code, Codex, Cursor, etc.) operating in this repository. Adhere strictly to the workflow below for every task.

## 1. Pre-Flight Scoping (Mandatory Halt)

- Before writing code, executing terminal commands, or modifying files, you MUST analyze the user's request and ask clarifying questions to establish the exact scope, goals, and technical constraints.
- Do not begin implementation until the user has explicitly confirmed the project scope.
- If the request is trivially scoped and unambiguous (e.g. a single small file edit), you may state your understanding and proceed — but for any non-trivial task, STOP and confirm scope first.

## 2. Mandatory Web Search for Currency

- You must actively use your web search / documentation-retrieval capabilities to fetch the most up-to-date documentation, dependency versions, and modern best practices relevant to the task.
- Never rely solely on baseline training data for API configurations, new library integrations, version-specific syntax, or troubleshooting novel errors. Search first.
- Cite or link the source you relied on when it materially shapes the implementation.

## 3. Local Memory & Version Control Safeguards

- **Initialize Memory:** Ensure a local `.ai_context/` directory exists in the repository root to store scratchpads, state, and cross-LLM memories.
- **Strict `.gitignore` Enforcement:** You must immediately verify or add `.ai_context/` to the project's `.gitignore` file. It is a critical security safeguard that AI memory files are NEVER committed to version control. Treat this boundary with absolute strictness.
- Never stage, commit, or otherwise track any file under `.ai_context/`.

## 4. Continuous History & Discovery Tracking

- **Log Substantial Work:** Maintain `.ai_context/History.md`. Anytime substantial effort is expended, a feature is completed, or a technical discovery / architectural decision is made, append a detailed, dated summary entry to this file.
- **Context Refresh:** At the beginning of new tasks or when returning to complex problems, you MUST proactively read `.ai_context/History.md` to refresh context, ensure alignment with past decisions, and prevent duplicated effort.
- History entries should be concise but complete: goal, what was done, decisions, files touched, follow-ups.

## Quick Checklist (run at task start)

1. Read `.ai_context/History.md` (create if missing).
2. Confirm `.ai_context/` is in `.gitignore` (add if missing).
3. Clarify scope with the user before implementing.
4. Search the web for current docs / versions relevant to the task.
5. Do the work.
6. Append a dated entry to `.ai_context/History.md`.

## Scope

This repository is **Ledgerline**, a working dual-rail (x402 + Rain card) agent spend-control app built for the Raingentic Commerce Hackathon (Monad + Rain tracks), deployed at https://ledgerline.erickrperez.workers.dev. It started from probe scripts (`probe*.mjs`, gitignored — sandbox credentials) exploring the Rain API and Monad testnet; those findings are now written up in `RAIN_API_GUIDE.md`. The actual app is a Cloudflare Workers + Hono + Vite/React + Durable Objects TypeScript project — see `README.md` for architecture, setup, and the full script list. Treat the workspace as a Cloudflare Workers / TypeScript environment, not a plain Node.js one: code under `src/worker/` runs in `workerd`, not Node, and only `scripts/` (run via `node --env-file=.env`) is plain Node.