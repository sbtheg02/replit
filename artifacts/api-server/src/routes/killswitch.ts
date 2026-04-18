import { Router } from "express";
import {
  canExecuteKill,
  canFire,
  positionLockKey,
  releaseKill,
  release,
} from "../lib/cooldown.js";
import {
  closeAllPositions,
  flashClosePosition,
  getOpenPositions,
  getPositionMode,
  setLeverage,
  placeMarketOrder,
} from "../lib/bitunix.js";
import { logEvent, readLogs } from "../lib/actionLog.js";

const router = Router();

const COOLDOWN_SECONDS = parseInt(process.env["KILL_COOLDOWN"] ?? "3", 10);
const APP_PASSWORD = process.env["APP_PASSWORD"];
const TRIGGER_TOKEN = process.env["INTERNAL_TRIGGER_TOKEN"];
const TRIGGER_MAX_AGE_MS = 10_000;

const SYMBOL = process.env["DEFAULT_SYMBOL"] ?? "BTCUSDT";
const LEVERAGE_TARGET = parseInt(process.env["DEFAULT_LEVERAGE"] ?? "81", 10);

const TRADE_LOCK_KEY = "trade_entry";
const TRADE_LOCK_SECONDS = 3;

// ---------------------------------------------------------------------------
// Helpers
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

/**
 * Poll Bitunix until the symbol has no open positions, or we time out.
 * Bitunix is the source of truth — we do not assume success from the close call alone.
 */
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
      // transient fetch error — continue polling
    }
  }
  // Final definitive check
  const final = await getOpenPositions({ symbol });
  return {
    status: final.length === 0 ? "CLOSED" : "STILL_OPEN",
    remaining: final.length,
  };
}

/**
 * Poll Bitunix until a specific positionId is no longer in the pending list, or we time out.
 */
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
      const stillOpen = positions.some((p) => p.positionId === positionId);
      if (!stillOpen) return "CLOSED";
    } catch {
      // transient error — continue polling
    }
  }
  return "STILL_OPEN";
}

// ---------------------------------------------------------------------------
// Kill switch execution (used by /kill and /trigger/close)
// ---------------------------------------------------------------------------

async function executeKill(
  source: "manual_ui" | "trigger",
  res: Res,
  meta?: { triggerPrice?: number; triggerSymbol?: string },
): Promise<void> {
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
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Exchange timeout")), 5000),
      ),
    ]);

    // Verify: poll Bitunix until flat or timeout (~5.6s)
    let { status, remaining } = await pollUntilFlat(SYMBOL, 8, 700);

    // If still open after first round, submit one more close and poll again
    if (status === "STILL_OPEN") {
      logEvent({
        ts: Date.now(),
        action: "kill_retry",
        source,
        status: "retrying",
        symbol: SYMBOL,
        exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
        remaining,
        verification: "still_open_after_first_close",
      });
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
      exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
      error: message,
      durationMs,
      verification: "unknown",
      ...meta,
    });

    releaseKill();
    res.status(500).json({ error: message });
  }
}

// ---------------------------------------------------------------------------
// Trade entry (long/short)
// ---------------------------------------------------------------------------

async function executeTrade(
  direction: "long" | "short",
  amount: string,
  source: "manual_ui",
  res: Res,
): Promise<void> {
  const start = Date.now();
  const side = direction === "long" ? "BUY" : "SELL";

  logEvent({
    ts: Date.now(),
    action: direction === "long" ? "open_long" : "open_short",
    source,
    status: "requested",
    symbol: SYMBOL,
    amount,
    leverageTarget: LEVERAGE_TARGET,
    exchangeEndpoint: "/api/v1/futures/trade/place_order",
  });

  try {
    // Block entry if a BTCUSDT position already exists
    const positions = await getOpenPositions({ symbol: SYMBOL });
    const existing = positions.filter((p) => p.symbol === SYMBOL);

    if (existing.length > 0) {
      release(TRADE_LOCK_KEY);
      logEvent({
        ts: Date.now(),
        action: direction === "long" ? "open_long" : "open_short",
        source,
        status: "blocked",
        symbol: SYMBOL,
        amount,
        leverageTarget: LEVERAGE_TARGET,
        exchangeEndpoint: "/api/v1/futures/trade/place_order",
        error: `Existing ${SYMBOL} position detected`,
      });
      res.status(409).json({
        error: `Existing ${SYMBOL} position detected. Close it first.`,
      });
      return;
    }

    const positionMode = await getPositionMode();

    // Set leverage — abort if it fails
    try {
      await setLeverage(SYMBOL, LEVERAGE_TARGET);
      logEvent({
        ts: Date.now(),
        action: "set_leverage",
        source,
        status: "success",
        symbol: SYMBOL,
        leverageTarget: LEVERAGE_TARGET,
        positionMode,
        exchangeEndpoint: "/api/v1/futures/account/change_leverage",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      release(TRADE_LOCK_KEY);
      logEvent({
        ts: Date.now(),
        action: "set_leverage",
        source,
        status: "error",
        symbol: SYMBOL,
        leverageTarget: LEVERAGE_TARGET,
        exchangeEndpoint: "/api/v1/futures/account/change_leverage",
        error: message,
      });
      res.status(500).json({ error: `Leverage set failed: ${message}` });
      return;
    }

    const result = await placeMarketOrder({
      symbol: SYMBOL,
      side,
      qty: amount,
      positionMode,
    });

    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: direction === "long" ? "open_long" : "open_short",
      source,
      status: "submitted",
      symbol: SYMBOL,
      amount,
      leverageTarget: LEVERAGE_TARGET,
      positionMode,
      exchangeEndpoint: "/api/v1/futures/trade/place_order",
      durationMs,
    });

    res.json({
      ok: true,
      orderId: result.orderId,
      symbol: SYMBOL,
      side: direction === "long" ? "LONG" : "SHORT",
      durationMs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;
    release(TRADE_LOCK_KEY);

    logEvent({
      ts: Date.now(),
      action: direction === "long" ? "open_long" : "open_short",
      source,
      status: "error",
      symbol: SYMBOL,
      amount,
      leverageTarget: LEVERAGE_TARGET,
      exchangeEndpoint: "/api/v1/futures/trade/place_order",
      error: message,
      durationMs,
    });

    res.status(500).json({ error: message });
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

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

  await executeTrade("long", qty, "manual_ui", res);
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

  await executeTrade("short", qty, "manual_ui", res);
});

// POST /kill — close all BTCUSDT positions
router.post("/kill", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  if (!canExecuteKill(COOLDOWN_SECONDS)) {
    res.status(409).json({ error: "Kill lock active. Wait for cooldown." });
    return;
  }

  await executeKill("manual_ui", res);
});

// GET /positions — live BTCUSDT positions from Bitunix
router.get("/positions", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  try {
    const [raw, positionMode] = await Promise.all([
      getOpenPositions({ symbol: SYMBOL }),
      getPositionMode(),
    ]);

    const positions = raw.map((p) => ({
      positionId: p.positionId ?? "",
      symbol: p.symbol ?? "",
      side: p.side ?? "",
      qty: p.qty ?? "",
      size: p.qty ?? "",
      marginMode: p.marginMode ?? "",
      positionMode: p.positionMode ?? "",
      leverage: p.leverage !== undefined ? String(p.leverage) : "",
      entryPrice: p.avgOpenPrice ?? "",
      liqPrice: p.liqPrice ?? "",
      unrealisedPnl: p.unrealizedPNL ?? "",
      margin: p.margin ?? "",
      realizedPNL: p.realizedPNL ?? "",
    }));

    res.json({ positions, count: positions.length, positionMode });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

// POST /positions/:positionId/close — flash close a single position, then verify
router.post("/positions/:positionId/close", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  const { positionId } = req.params;
  const lockKey = positionLockKey(positionId);

  if (!canFire(lockKey, 1)) {
    res.status(409).json({ error: "Position lock active. Wait before retrying." });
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
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Exchange timeout")), 5000),
      ),
    ]);

    // Verify with Bitunix: poll until positionId disappears from pending list
    const status = await pollUntilPositionGone(positionId, SYMBOL, 6, 600);
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "flash_close",
      source: "manual_ui",
      status: status === "CLOSED" ? "success" : "still_open",
      symbol: SYMBOL,
      exchangeEndpoint: "/api/v1/futures/trade/flash_close_position",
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
      exchangeEndpoint: "/api/v1/futures/trade/flash_close_position",
      positionId,
      error: message,
      durationMs,
      verification: "unknown",
    });

    release(lockKey);
    res.status(500).json({ error: message });
  }
});

// GET /logs — recent audit entries
router.get("/logs", (req, res) => {
  if (!requireAppKey(req, res)) return;
  const logs = readLogs(50);
  res.json({ logs });
});

// POST /trigger/close — external trigger endpoint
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
