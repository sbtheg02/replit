# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Validation**: Zod (`zod/v4`)
- **API codegen**: Orval (from OpenAPI spec in `lib/api-spec/openapi.yaml`)
- **Build**: esbuild (CJS bundle)

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec. **Always fix `lib/api-zod/src/index.ts` after codegen** — orval adds a broken `export * from "./generated/api.schemas"` line; keep only `export * from "./generated/api";`
- `pnpm --filter @workspace/api-server run dev` — run API server locally

## Artifacts

### BTCUSDT Control Panel (`artifacts/kill-switch`)
- **URL**: `/` (root)
- **Purpose**: Minimal BTCUSDT-only Bitunix futures control panel
- **Tech**: React + Vite, dark monospace cockpit theme, mobile-first
- **Auth**: Password gate, stored in `localStorage["ks_pw"]`, sent as `x-key` header
- **Layout** (child-simple, no clutter):
  1. Header bar — BTCUSDT symbol, confirmed leverage, margin mode, position mode badges
  2. Status bar — live position count + polling indicator
  3. Leverage row — 4 large buttons: 67x, 77x, 81x, 85x (active leverage highlighted; shows CONFIRMED after verify)
  4. Position cards — side badge, qty, entry price, liq price, margin, PnL; ADJUST MARGIN button (only when ISOLATION mode) + CLOSE button per position
  5. CLOSE ALL POSITIONS button (only when positions exist) — requires one confirmation tap
  6. Audit log — collapsible, last 30 entries

### API Server (`artifacts/api-server`)
- **URL**: `/api`
- **Bitunix base**: `https://fapi.bitunix.com`
- **Signing** (correct formula per official docs):
  - `digest = SHA256(nonce + timestamp + apiKey + queryParams + body)`
  - `sign = SHA256(digest + secretKey)`
  - GET queryParams: strip all `=` and `&` from the URL query string (e.g. `?symbol=BTCUSDT` → `"symbolBTCUSDT"`)
  - POST body: compact JSON string
- **Routes**:
  - `GET /api/state` — leverage, marginMode, positionMode, positions (one call for all UI state)
  - `POST /api/leverage` — set leverage (67/77/81/85), verify with re-read, return confirmed value
  - `POST /api/kill` — close ALL positions (cooldown lock, verify + retry, returns CLOSED | STILL_OPEN)
  - `POST /api/positions/:positionId/close` — flash close single position, verify gone (per-position lock)
  - `POST /api/positions/:positionId/margin` — adjust isolated position margin (positive = add, negative = reduce); body: { amount, side }
  - `GET /api/logs` — last 30 audit entries
  - `GET /api/healthz` — health check
  - `POST /api/trigger/close` — external webhook trigger (INTERNAL_TRIGGER_TOKEN auth, 10s staleness check)
- **Bitunix client** (`artifacts/api-server/src/lib/bitunix.ts`):
  - `getLeverageMarginMode(symbol)` — GET `/api/v1/futures/account/get_leverage_margin_mode?symbol=BTCUSDT&marginCoin=USDT`; returns leverage (int), marginMode, positionMode
  - `setLeverage(symbol, leverage)` — POST `/api/v1/futures/account/change_leverage`; throws on non-zero code
  - `adjustPositionMargin({ symbol, side, amount })` — POST `/api/v1/futures/account/adjust_position_margin`
  - `getOpenPositions({ symbol? })` — GET `/api/v1/futures/position/get_pending_positions`; throws on non-zero code; handles nested data shapes
  - `closeAllPositions(symbol)` — POST `/api/v1/futures/trade/close_all_position`
  - `flashClosePosition(positionId)` — POST `/api/v1/futures/trade/flash_close_position`
- **Lock/cooldown** (`artifacts/api-server/src/lib/cooldown.ts`):
  - `__kill__` lock — 3s cooldown on CLOSE ALL
  - Per-position lock via `position:{id}` key — 1s window prevents duplicate close requests

## Operational Rules — Bitunix as Source of Truth
- All state comes from Bitunix; never from local cache or button-click assumptions
- After leverage change: re-read `getLeverageMarginMode` and return confirmed value; UI shows ✓ CONFIRMED {N}x
- After margin adjust: re-read position and return confirmed margin value
- After close actions: poll `getOpenPositions` until flat (CLOSE ALL: 8×700ms + optional retry) or positionId gone (flash close: 6×600ms)
- UI never shows success until Bitunix confirms; shows VERIFYING and STILL_OPEN warnings faithfully
- Adjust margin is only surfaced when marginMode is ISOLATION
- All Bitunix API responses are logged at info level (code, msg, path) — check deployment logs to diagnose exchange issues
- GET signing: query params strip `=` and `&` (e.g. `symbolBTCUSDTmarginCoinUSDT`)
- POST signing: compact JSON body (no extra spaces)

## Environment Variables
- `BITUNIX_API_KEY` — Bitunix futures API key
- `BITUNIX_API_SECRET` — Bitunix futures API secret
- `APP_PASSWORD` — password sent as `x-key` header from UI
- `KILL_COOLDOWN` — (optional, default 3) cooldown seconds between CLOSE ALL calls
- `INTERNAL_TRIGGER_TOKEN` — (optional) secret for `/api/trigger/close` external webhook
