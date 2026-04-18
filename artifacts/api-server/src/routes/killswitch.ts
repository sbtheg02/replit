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
} from "../lib/bitunix.js";
import { logEvent, readLogs } from "../lib/actionLog.js";

const router = Router();

const COOLDOWN_SECONDS = parseInt(process.env["KILL_COOLDOWN"] ?? "3", 10);
const APP_PASSWORD = process.env["APP_PASSWORD"];
const TRIGGER_TOKEN = process.env["INTERNAL_TRIGGER_TOKEN"];
// Max age for a trigger request — reject stale triggers older than 10s
const TRIGGER_MAX_AGE_MS = 10_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Handler = Parameters<typeof router.post>[1];

function requireAppKey(
  req: Parameters<Handler>[0],
  res: Parameters<Handler>[1],
): boolean {
  const key = req.headers["x-key"];
  if (!APP_PASSWORD || key !== APP_PASSWORD) {
    res.status(403).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

async function executeKill(
  source: "manual_ui" | "trigger",
  res: Parameters<Handler>[1],
  meta?: { triggerPrice?: number; triggerSymbol?: string },
): Promise<void> {
  const start = Date.now();

  logEvent({
    ts: Date.now(),
    action: "kill",
    source,
    status: "requested",
    exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
    verification: "pending",
    ...meta,
  });

  let remaining = 999;

  try {
    await Promise.race([
      closeAllPositions(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Exchange timeout")), 4000),
      ),
    ]);

    // Wait before verification
    await new Promise((r) => setTimeout(r, 500));
    let positions = await getOpenPositions();
    remaining = positions.length;

    // Rule 4: no blind retry — only retry if we confirmed positions still open
    if (remaining > 0) {
      logEvent({
        ts: Date.now(),
        action: "kill_retry",
        source,
        status: "retrying",
        exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
        remaining,
        verification: "open_positions_detected",
      });

      await closeAllPositions();
      await new Promise((r) => setTimeout(r, 500));
      positions = await getOpenPositions();
      remaining = positions.length;
    }

    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "kill",
      source,
      status: "success",
      exchangeEndpoint: "/api/v1/futures/trade/close_all_position",
      remaining,
      durationMs,
      verification: remaining === 0 ? "confirmed_flat" : "positions_remain",
      ...meta,
    });

    res.json({ ok: true, remaining, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "kill",
      source,
      status: "error",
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
// Routes
// ---------------------------------------------------------------------------

// POST /kill — close all positions
router.post("/kill", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  if (!canExecuteKill(COOLDOWN_SECONDS)) {
    res.status(409).json({ error: "Kill lock active. Wait for cooldown." });
    return;
  }

  await executeKill("manual_ui", res);
});

// GET /positions — list open positions
router.get("/positions", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  try {
    const raw = await getOpenPositions();
    const positions = raw.map((p) => ({
      positionId: p.positionId ?? "",
      symbol: p.symbol ?? "",
      side: p.side ?? "",
      size: p.size ?? p.qty ?? "",
      entryPrice: p.avgOpenPrice ?? "",
      unrealisedPnl: p.unrealisedPnl ?? "",
    }));
    res.json({ positions, count: positions.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

// POST /positions/:positionId/close — flash close a single position
router.post("/positions/:positionId/close", async (req, res) => {
  if (!requireAppKey(req, res)) return;

  const { positionId } = req.params;
  const lockKey = positionLockKey(positionId);

  // Per-position lock: 5 req/sec for flash close, use 1s safety window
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
    exchangeEndpoint: "/api/v1/futures/trade/flash_close_position",
    positionId,
    verification: "pending",
  });

  try {
    await Promise.race([
      flashClosePosition(positionId),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Exchange timeout")), 4000),
      ),
    ]);

    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "flash_close",
      source: "manual_ui",
      status: "success",
      exchangeEndpoint: "/api/v1/futures/trade/flash_close_position",
      positionId,
      durationMs,
      verification: "submitted",
    });

    res.json({ ok: true, positionId, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - start;

    logEvent({
      ts: Date.now(),
      action: "flash_close",
      source: "manual_ui",
      status: "error",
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

// GET /logs — return recent audit log entries
router.get("/logs", (req, res) => {
  if (!requireAppKey(req, res)) return;
  const logs = readLogs(50);
  res.json({ logs });
});

// POST /trigger/close — authenticated external trigger endpoint
router.post("/trigger/close", async (req, res) => {
  const { token, symbol, price: triggerPrice, triggeredAt } = req.body as {
    token?: string;
    symbol?: string;
    price?: number;
    triggeredAt?: number;
  };

  // Auth: separate token from APP_PASSWORD
  if (!TRIGGER_TOKEN || token !== TRIGGER_TOKEN) {
    res.status(403).json({ error: "Unauthorized trigger token" });
    return;
  }

  // Reject stale triggers
  if (!triggeredAt || Date.now() - triggeredAt > TRIGGER_MAX_AGE_MS) {
    res.status(400).json({ error: "Stale trigger — timestamp too old" });
    return;
  }

  if (!canExecuteKill(COOLDOWN_SECONDS)) {
    res.status(409).json({ error: "Kill lock active" });
    return;
  }

  await executeKill("trigger", res, {
    triggerPrice,
    triggerSymbol: symbol,
  });
});

export default router;
