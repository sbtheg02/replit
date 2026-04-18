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

### Bitunix Futures Control Panel (`artifacts/kill-switch`)
- **URL**: `/` (root)
- **Purpose**: Multi-symbol futures execution dashboard — decision-first UI backed entirely by Bitunix REST + WebSocket
- **Tech**: React + Vite, dark monospace cockpit theme, mobile-first
- **Features**:
  - Password screen (localStorage `killswitch_password`)
  - Editable favorites strip (localStorage `ks_favorites_v1`): add/remove pairs in edit mode, persists across sessions
  - Multi-symbol prices via Bitunix WebSocket + REST fallback
  - **Combined position+chart card** (single scrolling card):
    - Header: pair name, FLAT/LONG/SHORT badge, leverage badge, margin mode badge
    - OPEN state: UNREALIZED PNL hero (text-4xl, +/- coloured) + 2-col grid (ENTRY / MARK PRICE / MARGIN USED / LEVERAGE / SIZE / LIQ PRICE)
    - FLAT state: clearly labelled MARK PRICE (text-3xl) + AVAILABLE / EQUITY account summary
    - Embedded Heikin Ashi chart: default **3min / 10 candles**; tabs for 3min · 1h · 2h · 6h; yellow forming candle; time labels at first, mid, last candle; "NOW" label on active bar
    - 1h countdown (seconds-precision) displayed alongside chart tabs
    - CLOSE POSITION + MARGIN buttons appear below chart only when position is open
  - Leverage selector: 71× / 77× / 81× / 85× (default 81×)
  - QTY input (base-asset-aware label)
  - LONG / SHORT market-order buttons
  - CLOSE ALL NOW with confirmation dialog
  - Collapsible account panel + audit log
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
