import { Router } from "express";
import { canExecuteKill, canFire, positionLockKey, releaseKill, release } from "../lib/cooldown.js";
import {
  getLeverageMarginMode,
  setLeverage,
  adjustPositionMargin,
  getOpenPositions,
  closeAllPositions,
  flashClosePosition,
  getPositionMode,
  placeMarketOrder,
  type LeverageMarginMode,
  type RawPosition,
} from "../lib/bitunix.js";
import { logEvent, readLogs } from "../lib/actionLog.js";

const router = Router();

const COOLDOWN_SECONDS = parseInt(process.env["KILL_COOLDOWN"] ?? "3", 10);
const APP_PASSWORD = process.env["APP_PASSWORD"];
const TRIGGER_TOKEN = process.env["INTERNAL_TRIGGER_TOKEN"];
const TRIGGER_MAX_AGE_MS = 10_000;

const SYMBOL = "BTCUSDT";
const ALLOWED_LEVERAGES = [67, 77, 81, 85];
const DEFAULT_LEVERAGE = parseInt(process.env["DEFAULT_LEVERAGE"] ?? "81", 10);

const TRADE_LOCK_KEY = "trade_entry";
const TRADE_LOCK_SECONDS = 3;

// ---------------------------------------------------------------------------
// Auth helper
// ---------------------------------------------------------------------------

type Handler = Parameters<typeof router.post>[1];
type Req = Parameters<Handler>[0];
type Res = Parameters<Handler>[1];

function requireAppKey(req: Req, res: Res): boolean {
  const key = req.headers["x-key"];
  if (!APP_PASSWORD || key !== APP_PASSWORD) {
    res.status(403).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Trade entry execution
// ---------------------------------------------------------------------------

async function executeTrade(
  direction: "long" | "short",
  amount: string,
  res: Res,
): Promise<void> {
  const start = Date.now();
  const side = direction === "long" ? "BUY" : "SELL";
  const action = direction === "long" ? "open_long" : "open_short";

  logEvent({
    ts: Date.now(),
    action,
    source: "manual_ui",
    status: "requested",
    symbol: SYMBOL,
    amount,
    leverageTarget: DEFAULT_LEVERAGE,
    exchangeEndpoint: "/api/v1/futures/trade/place_order",
  });

  try {
    const positions = await getOpenPositions({ symbol: SYMBOL });
    if (positions.length > 0) {
      release(TRADE_LOCK_KEY);
      logEvent({
        ts: Date.now(),
        action,
        source: "manual_ui",
        status: "blocked",
        symbol: SYMBOL,
        amount,
        error: `Existing ${SYMBOL} position detected`,
      });
      res.status(409).json({ error: `Existing ${SYMBOL} position detected. Close it first.` });
      return;
    }

    const positionMode = await getPositionMode();

    try {
      await setLeverage(SYMBOL, DEFAULT_LEVERAGE);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      release(TRADE_LOCK_KEY);
      logEvent({
        ts: Date.now(),
        action: "set_leverage",
        source: "manual_ui",
        status: "error",
        symbol: SYMBOL,
        leverageTarget: DEFAULT_LEVERAGE,
        error: message,
      });
      res.status(500).json({ error: `Leverage set failed: ${message}` });
      return;
    }

    const result = await placeMarketOrder({ symbol: SYMBOL, side, qty: amount, positionMode });
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action,
      source: "manual_ui",
      status: "submitted",
      symbol: SYMBOL,
      amount,
      leverageTarget: DEFAULT_LEVERAGE,
      positionMode,
      durationMs,
    });

    res.json({ ok: true, orderId: result.orderId, symbol: SYMBOL, side: direction === "long" ? "LONG" : "SHORT", durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;
    release(TRADE_LOCK_KEY);
    logEvent({
      ts: Date.now(),
      action,
      source: "manual_ui",
      status: "error",
      symbol: SYMBOL,
      amount,
      leverageTarget: DEFAULT_LEVERAGE,
      error: message,
      durationMs,
    });
    res.status(500).json({ error: message });
  }
}

// POST /trade/long
router.post("/trade/long", async (req, res) => {
  if (!requireAppKey(req, res)) return;
  const { amount } = req.body as { amount?: string };
  const qty = String(amount ?? "").trim();
  if (!qty || isNaN(parseFloat(qty)) || parseFloat(qty) <= 0) {
    res.status(400).json({ error: "Invalid amount. Provide a positive numeric quantity." });
    return;
  }
  if (!canFire(TRADE_LOCK_KEY, TRADE_LOCK_SECONDS)) {
    res.status(409).json({ error: "Trade lock active. Wait before retrying." });
    return;
  }
  await executeTrade("long", qty, res);
});

// POST /trade/short
router.post("/trade/short", async (req, res) => {
  if (!requireAppKey(req, res)) return;
  const { amount } = req.body as { amount?: string };
  const qty = String(amount ?? "").trim();
  if (!qty || isNaN(parseFloat(qty)) || parseFloat(qty) <= 0) {
    res.status(400).json({ error: "Invalid amount. Provide a positive numeric quantity." });
    return;
  }
  if (!canFire(TRADE_LOCK_KEY, TRADE_LOCK_SECONDS)) {
    res.status(409).json({ error: "Trade lock active. Wait before retrying." });
    return;
  }
  await executeTrade("short", qty, res);
});

// ---------------------------------------------------------------------------
// Verification helpers — Bitunix is source of truth
// ---------------------------------------------------------------------------

async function pollUntilFlat(
  symbol: string,
  maxPolls = 8,
  intervalMs = 700,
): Promise<{ status: "CLOSED" | "STILL_OPEN"; remaining: number }> {
  for (let i = 0; i < maxPolls; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const positions = await getOpenPositions({ symbol });
      if (positions.length === 0) return { status: "CLOSED", remaining: 0 };
    } catch {
      // transient — continue
    }
  }
  const final = await getOpenPositions({ symbol });
  return { status: final.length === 0 ? "CLOSED" : "STILL_OPEN", remaining: final.length };
}

async function pollUntilPositionGone(
  positionId: string,
  symbol: string,
  maxPolls = 6,
  intervalMs = 600,
): Promise<"CLOSED" | "STILL_OPEN"> {
  for (let i = 0; i < maxPolls; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const positions = await getOpenPositions({ symbol });
      if (!positions.some((p) => p.positionId === positionId)) return "CLOSED";
    } catch {
      // transient — continue
    }
  }
  return "STILL_OPEN";
}

// ---------------------------------------------------------------------------
// Map raw position to API shape
// ---------------------------------------------------------------------------

function mapPosition(p: RawPosition) {
  return {
    positionId: p.positionId ?? "",
    symbol: p.symbol ?? "",
    side: p.side ?? "",
    qty: p.qty ?? "",
    marginMode: p.marginMode ?? "",
    positionMode: p.positionMode ?? "",
    leverage: p.leverage !== undefined ? String(p.leverage) : "",
    entryPrice: p.avgOpenPrice ?? "",
    liqPrice: p.liqPrice ?? "",
    unrealisedPnl: p.unrealizedPNL ?? "",
    margin: p.margin ?? "",
    realizedPNL: p.realizedPNL ?? "",
  };
}

// ---------------------------------------------------------------------------
// GET /state — current leverage + positions in one call
// ---------------------------------------------------------------------------

router.get("/state", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  try {
    const [lmm, raw] = await Promise.all([
      getLeverageMarginMode(SYMBOL),
      getOpenPositions({ symbol: SYMBOL }),
    ]);

    res.json({
      symbol: SYMBOL,
      leverage: lmm?.leverage ?? null,
      marginMode: lmm?.marginMode ?? null,
      positionMode: lmm?.positionMode ?? null,
      positions: raw.map(mapPosition),
      count: raw.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

// ---------------------------------------------------------------------------
// POST /leverage — set leverage, then verify with Bitunix
// ---------------------------------------------------------------------------

router.post("/leverage", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  const { leverage } = req.body as { leverage?: number };
  const lev = Number(leverage);

  if (!ALLOWED_LEVERAGES.includes(lev)) {
    res.status(400).json({ error: `Leverage must be one of ${ALLOWED_LEVERAGES.join(", ")}x` });
    return;
  }

  const start = Date.now();
  logEvent({
    ts: Date.now(),
    action: "set_leverage",
    source: "manual_ui",
    status: "requested",
    symbol: SYMBOL,
    leverageTarget: lev,
    exchangeEndpoint: "/api/v1/futures/account/change_leverage",
  });

  try {
    await setLeverage(SYMBOL, lev);

    // Verify: re-read from Bitunix
    const confirmed = await getLeverageMarginMode(SYMBOL);
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "set_leverage",
      source: "manual_ui",
      status: "success",
      symbol: SYMBOL,
      leverageTarget: lev,
      confirmedLeverage: confirmed?.leverage,
      exchangeEndpoint: "/api/v1/futures/account/change_leverage",
      durationMs,
    });

    res.json({ ok: true, requested: lev, confirmed: confirmed?.leverage ?? null, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;
    logEvent({
      ts: Date.now(),
      action: "set_leverage",
      source: "manual_ui",
      status: "error",
      symbol: SYMBOL,
      leverageTarget: lev,
      exchangeEndpoint: "/api/v1/futures/account/change_leverage",
      error: message,
      durationMs,
    });
    res.status(500).json({ error: message });
  }
});

// ---------------------------------------------------------------------------
// POST /kill — close all BTCUSDT positions, verify until flat
// ---------------------------------------------------------------------------

async function executeKill(source: "manual_ui" | "trigger", res: Res, meta?: object): Promise<void> {
  const start = Date.now();

  logEvent({
    ts: Date.now(),
    action: "kill",
    source,
    status: "requested",
    symbol: SYMBOL,
    exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
    verification: "pending",
    ...meta,
  });

  try {
    await Promise.race([
      closeAllPositions(SYMBOL),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Exchange timeout")), 5000)),
    ]);

    let { status, remaining } = await pollUntilFlat(SYMBOL, 8, 700);

    if (status === "STILL_OPEN") {
      logEvent({ ts: Date.now(), action: "kill_retry", source, status: "retrying", symbol: SYMBOL, remaining });
      await closeAllPositions(SYMBOL);
      const second = await pollUntilFlat(SYMBOL, 5, 700);
      status = second.status;
      remaining = second.remaining;
    }

    const durationMs = Date.now() - start;
    logEvent({
      ts: Date.now(),
      action: "kill",
      source,
      status: status === "CLOSED" ? "success" : "still_open",
      symbol: SYMBOL,
      exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
      remaining,
      durationMs,
      verification: status === "CLOSED" ? "confirmed_flat" : "positions_remain",
      ...meta,
    });

    res.json({ ok: true, status, remaining, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;
    logEvent({
      ts: Date.now(),
      action: "kill",
      source,
      status: "error",
      symbol: SYMBOL,
      error: message,
      durationMs,
      verification: "unknown",
      ...meta,
    });
    releaseKill();
    res.status(500).json({ error: message });
  }
}

router.post("/kill", async (req, res) => {
  if (!requireAppKey(req, res)) return;
  if (!canExecuteKill(COOLDOWN_SECONDS)) {
    res.status(409).json({ error: "Kill lock active. Wait for cooldown." });
    return;
  }
  await executeKill("manual_ui", res);
});

// ---------------------------------------------------------------------------
// POST /positions/:positionId/close — flash close single position, verify
// ---------------------------------------------------------------------------

router.post("/positions/:positionId/close", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  const { positionId } = req.params;
  const lockKey = positionLockKey(positionId);

  if (!canFire(lockKey, 1)) {
    res.status(409).json({ error: "Position lock active." });
    return;
  }

  const start = Date.now();
  logEvent({
    ts: Date.now(),
    action: "flash_close",
    source: "manual_ui",
    status: "requested",
    symbol: SYMBOL,
    exchangeEndpoint: "/api/v1/futures/trade/flash_close_position",
    positionId,
    verification: "pending",
  });

  try {
    await Promise.race([
      flashClosePosition(positionId),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Exchange timeout")), 5000)),
    ]);

    const status = await pollUntilPositionGone(positionId, SYMBOL, 6, 600);
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "flash_close",
      source: "manual_ui",
      status: status === "CLOSED" ? "success" : "still_open",
      symbol: SYMBOL,
      positionId,
      durationMs,
      verification: status === "CLOSED" ? "confirmed_gone" : "still_in_pending_list",
    });

    res.json({ ok: true, status, positionId, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;
    logEvent({
      ts: Date.now(),
      action: "flash_close",
      source: "manual_ui",
      status: "error",
      symbol: SYMBOL,
      positionId,
      error: message,
      durationMs,
      verification: "unknown",
    });
    release(lockKey);
    res.status(500).json({ error: message });
  }
});

// ---------------------------------------------------------------------------
// POST /positions/:positionId/margin — adjust isolated position margin
// body: { amount: string (positive = add, negative = reduce), side: string }
// ---------------------------------------------------------------------------

router.post("/positions/:positionId/margin", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  const { positionId } = req.params;
  const { amount, side } = req.body as { amount?: string; side?: string };

  if (!amount || !side) {
    res.status(400).json({ error: "amount and side are required" });
    return;
  }

  const amountNum = parseFloat(amount);
  if (isNaN(amountNum) || amountNum === 0) {
    res.status(400).json({ error: "amount must be a non-zero number" });
    return;
  }

  const start = Date.now();
  logEvent({
    ts: Date.now(),
    action: "adjust_margin",
    source: "manual_ui",
    status: "requested",
    symbol: SYMBOL,
    positionId,
    amount,
    side,
    exchangeEndpoint: "/api/v1/futures/account/adjust_position_margin",
  });

  try {
    await adjustPositionMargin({ symbol: SYMBOL, side, amount });

    // Verify: re-read position to confirm new margin
    const positions = await getOpenPositions({ symbol: SYMBOL });
    const updated = positions.find((p) => p.positionId === positionId);
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "adjust_margin",
      source: "manual_ui",
      status: "success",
      symbol: SYMBOL,
      positionId,
      amount,
      side,
      confirmedMargin: updated?.margin,
      durationMs,
    });

    res.json({
      ok: true,
      positionId,
      amount,
      side,
      confirmedMargin: updated?.margin ?? null,
      durationMs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;
    logEvent({
      ts: Date.now(),
      action: "adjust_margin",
      source: "manual_ui",
      status: "error",
      symbol: SYMBOL,
      positionId,
      amount,
      side,
      error: message,
      durationMs,
    });
    res.status(500).json({ error: message });
  }
});

// ---------------------------------------------------------------------------
// GET /logs
// ---------------------------------------------------------------------------

router.get("/logs", (req, res) => {
  if (!requireAppKey(req, res)) return;
  res.json({ logs: readLogs(30) });
});

// ---------------------------------------------------------------------------
// POST /trigger/close — external webhook trigger
// ---------------------------------------------------------------------------

router.post("/trigger/close", async (req, res) => {
  const { token, symbol, price: triggerPrice, triggeredAt } = req.body as {
    token?: string;
    symbol?: string;
    price?: number;
    triggeredAt?: number;
  };

  if (!TRIGGER_TOKEN || token !== TRIGGER_TOKEN) {
    res.status(403).json({ error: "Unauthorized trigger token" });
    return;
  }

  if (!triggeredAt || Date.now() - triggeredAt > TRIGGER_MAX_AGE_MS) {
    res.status(400).json({ error: "Stale trigger — timestamp too old" });
    return;
  }

  if (!canExecuteKill(COOLDOWN_SECONDS)) {
    res.status(409).json({ error: "Kill lock active" });
    return;
  }

  await executeKill("trigger", res, { triggerPrice, triggerSymbol: symbol });
});

export default router;
