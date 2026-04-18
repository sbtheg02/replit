# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.

## Artifacts

### Bitunix Kill Switch (`artifacts/kill-switch`)
- **URL**: `/` (root)
- **Purpose**: Emergency mobile-first panel to instantly close Bitunix futures positions
- **Tech**: React + Vite, Tailwind CSS, dark monospace theme
- **Features**:
  - Password entry screen (stored in localStorage as `killswitch_password`)
  - System state badge: READY / X OPEN / EXECUTING / ERROR
  - Real-time position count + list (polled every 10s via GET /api/positions)
  - Per-position CLOSE button using flash close (useClosePosition mutation)
  - Giant CLOSE ALL NOW button with confirmation dialog (useKillAll mutation)
  - Last action timestamp from recent log
  - Action log panel (last 5 entries, polled every 30s via GET /api/logs)
  - Logout button

### API Server (`artifacts/api-server`)
- **URL**: `/api`
- **Bitunix base**: `https://fapi.bitunix.com`
- **Signing**: SHA256(SHA256(`timestamp + nonce + body + secret`))
- **Routes**:
  - `GET /api/healthz` — health check
  - `POST /api/kill` — close ALL positions (x-key auth, cooldown lock, verify + retry)
  - `GET /api/positions` — list open positions (x-key auth)
  - `POST /api/positions/:positionId/close` — flash close single position (x-key auth, per-position lock)
  - `GET /api/logs` — last 50 audit entries (x-key auth)
  - `POST /api/trigger/close` — external trigger endpoint (INTERNAL_TRIGGER_TOKEN auth, 10s staleness check)
- **Bitunix integration**: `artifacts/api-server/src/lib/bitunix.ts`
- **Lock/cooldown logic**: `artifacts/api-server/src/lib/cooldown.ts`
- **Audit log**: `artifacts/api-server/src/lib/actionLog.ts` (appends to `logs/actions.jsonl`)

## Required Secrets

- `BITUNIX_API_KEY` — Bitunix futures API key (trade-only, no withdrawals)
- `BITUNIX_API_SECRET` — Bitunix futures API secret
- `APP_PASSWORD` — password sent as `x-key` header to authenticate all UI requests
- `KILL_COOLDOWN` — (optional env var) cooldown in seconds between kill requests, default 3
- `INTERNAL_TRIGGER_TOKEN` — (optional) secret token for external trigger endpoint `/api/trigger/close`

## Execution rules
- `/kill` hot path: authenticate → lock → call Bitunix → verify positions → retry once if open → log → return
- No blind retries: only retry close-all if verification shows positions still open
- Per-position lock prevents duplicate flash-close requests within 1 second
- All secrets stay server-side only — never exposed to browser
