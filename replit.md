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
- **Purpose**: Emergency panel to instantly close all open Bitunix futures positions
- **Tech**: React + Vite, Tailwind CSS, dark monospace theme
- **Features**:
  - Password entry screen (stored in localStorage as `killswitch_password`)
  - Real-time position count (polled every 10s via GET /api/positions)
  - CLOSE ALL NOW button with confirmation dialog
  - Action log (last 5 entries, polled every 30s via GET /api/logs)
  - Logout button

### API Server (`artifacts/api-server`)
- **URL**: `/api`
- **Routes**:
  - `GET /api/healthz` — health check
  - `POST /api/kill` — close all Bitunix positions (x-key auth, 3s cooldown)
  - `GET /api/positions` — fetch open positions (x-key auth)
  - `GET /api/logs` — fetch kill switch action log (x-key auth)
- **Bitunix integration**: `artifacts/api-server/src/lib/bitunix.ts`
- **Cooldown logic**: `artifacts/api-server/src/lib/cooldown.ts`
- **Action log**: `artifacts/api-server/src/lib/actionLog.ts` (appends to `logs/actions.jsonl`)

## Required Secrets

- `BITUNIX_API_KEY` — Bitunix futures API key
- `BITUNIX_API_SECRET` — Bitunix futures API secret
- `APP_PASSWORD` — password sent as `x-key` header to authenticate kill switch requests
- `KILL_COOLDOWN` — (optional env var) cooldown in seconds between kills, default 3
