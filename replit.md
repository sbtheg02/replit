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

### BTCUSDT 81x Control Panel (`artifacts/kill-switch`)
- **URL**: `/` (root)
- **Purpose**: Single-market, single-leverage isolated futures execution tool for BTCUSDT at 81x
- **Tech**: React + Vite, dark monospace cockpit theme, mobile-first
- **Features**:
  - Password screen (localStorage `killswitch_password`)
  - System state badge: READY / X OPEN / EXECUTING / ERROR
  - Amount input (QTY in BTC)
  - OPEN LONG 81x + OPEN SHORT 81x buttons (blocked when position exists)
  - "CLOSE CURRENT POSITION FIRST" guard when BTCUSDT position is open
  - Per-position CLOSE button via flash close
  - CLOSE ALL NOW button with confirmation dialog
  - Position mode badge (HEDGE / ONE_WAY / UNKNOWN)
  - Leverage indicator (81x)
  - Last action timestamp
  - Collapsible audit log panel (last 5 entries)
  - Logout

### API Server (`artifacts/api-server`)
- **URL**: `/api`
- **Bitunix base**: `https://fapi.bitunix.com`
- **Signing**: SHA256(SHA256(`timestamp + nonce + body + secret`))
- **Routes**:
  - `GET /api/healthz` — health check
  - `POST /api/trade/long` — set leverage 81 → check no existing BTCUSDT position → place market BUY → log
  - `POST /api/trade/short` — set leverage 81 → check no existing BTCUSDT position → place market SELL → log
  - `GET /api/positions` — list open positions + detected positionMode
  - `POST /api/positions/:positionId/close` — flash close single position (per-position lock)
  - `POST /api/kill` — close ALL positions (cooldown lock, verify + retry, no blind retries)
  - `GET /api/logs` — last 50 audit entries
  - `POST /api/trigger/close` — external trigger endpoint (INTERNAL_TRIGGER_TOKEN auth, 10s staleness check)
- **Bitunix client** (`lib/bitunix.ts`):
  - `getPositionMode()` — detects ONE_WAY vs HEDGE, cached 5 min
  - `setLeverage(symbol, leverage)` — sets leverage, throws on failure
  - `placeMarketOrder(params)` — includes `tradeSide: "OPEN"` for HEDGE/UNKNOWN mode
  - `getOpenPositions()` — GET pending positions
  - `closeAllPositions()`, `flashClosePosition(positionId)`
- **Lock/cooldown** (`lib/cooldown.ts`):
  - `trade_entry` lock — 3s window prevents double-tap on entry
  - `__kill__` lock — 3s cooldown on CLOSE ALL
  - Per-position lock via `position:{id}` key

## Environment Variables

- `BITUNIX_API_KEY` — Bitunix futures API key (trade-only, no withdrawals)
- `BITUNIX_API_SECRET` — Bitunix futures API secret
- `APP_PASSWORD` — password sent as `x-key` header by the UI
- `DEFAULT_SYMBOL` — (optional, default BTCUSDT)
- `DEFAULT_LEVERAGE` — (optional, default 81)
- `KILL_COOLDOWN` — (optional, default 3) cooldown seconds between CLOSE ALL calls
- `INTERNAL_TRIGGER_TOKEN` — (optional) secret token for `/api/trigger/close` external endpoint

## Operational rules — Bitunix as source of truth
- All position state comes from Bitunix, never from local cache or button-click assumptions
- GET /api/positions filters by `symbol=BTCUSDT` and includes the query string in the signing payload (required for GET with query params)
- Position polling interval: 5s (frontend), burst-invalidated after any action
- Close All: polls Bitunix up to 8×700ms (~5.6s) before returning. If still open after first round, retries close and polls again. Returns `status: "CLOSED" | "STILL_OPEN"`
- Flash Close: polls Bitunix up to 6×600ms (~3.6s) for the specific positionId to disappear. Returns `status: "CLOSED" | "STILL_OPEN"`
- UI shows amber VERIFY warning when backend returns STILL_OPEN — never shows "Closed" without Bitunix confirmation
- Block new BTCUSDT entries if any BTCUSDT position already exists (returns 409)
- Set leverage before every entry order; abort if leverage set fails
- No blind retries: only retry CLOSE ALL if verification confirms positions still open
- Per-position lock prevents duplicate flash-close requests within 1 second
- All secrets stay server-side only — never exposed to browser
- Position mode detected lazily and cached; includes tradeSide: "OPEN" in hedge and unknown modes
- Position fields exposed: positionId, symbol, side, qty, marginMode, positionMode, leverage, entryPrice, markPrice, liqPrice, unrealisedPnl

## Chart feature
- Backend: `GET /api/klines?symbol=&interval=&limit=` proxies Bitunix `GET /api/v1/futures/market/kline`
- Supported intervals: `3min`, `1h`, `2h`, `6h` (Bitunix native intervals)
- Frontend: `useKlines` hook polls every 5s; `CandleChart` renders Heikin Ashi SVG candles
- Heikin Ashi: green = up, red = down, yellow = forming (last candle of fetch)
- 1h countdown ticker updates every second, computed from `Math.ceil(now / 3_600_000) * 3_600_000 - now`

## UI layout order (post-redesign)
1. Header: title + WS dot + refresh + exit
2. Favorites bar (collapsible PAIRS toggle)
3. Position card: when OPEN shows PnL hero → entry | mark → margin | leverage → size | liq; when FLAT shows live price + available/equity
4. Chart: interval tabs (3min/1h/2h/6h), 1h countdown, Heikin Ashi candles (last 10)
5. Leverage selector (4 buttons: 71×/77×/81×/85×)
6. Qty input (label auto-shows base asset: BTC, ETH, etc.)
7. LONG / SHORT buttons
8. CLOSE ALL (red)
9. Account (collapsible)
10. Audit log (collapsible)
