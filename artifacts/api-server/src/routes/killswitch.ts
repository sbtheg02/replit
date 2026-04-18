import { Router } from "express";
import { canExecute } from "../lib/cooldown.js";
import { closeAllPositions, getOpenPositions } from "../lib/bitunix.js";
import { logEvent, readLogs } from "../lib/actionLog.js";

const router = Router();

const COOLDOWN_SECONDS = parseInt(process.env["KILL_COOLDOWN"] ?? "3", 10);
const APP_PASSWORD = process.env["APP_PASSWORD"];

function authMiddleware(
  req: Parameters<Parameters<typeof router.use>[0]>[0],
  res: Parameters<Parameters<typeof router.use>[0]>[1],
  next: Parameters<Parameters<typeof router.use>[0]>[2],
): void {
  const key = req.headers["x-key"];
  if (!APP_PASSWORD || key !== APP_PASSWORD) {
    res.status(403).json({ error: "Unauthorized" });
    return;
  }
  next();
}

router.post("/kill", authMiddleware, async (req, res) => {
  if (!canExecute(COOLDOWN_SECONDS)) {
    res.status(429).json({ error: "Cooldown active. Try again shortly." });
    return;
  }

  const start = Date.now();

  try {
    await Promise.race([
      closeAllPositions(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Close timeout")), 4000),
      ),
    ]);

    await new Promise((r) => setTimeout(r, 500));
    let positions = await getOpenPositions();
    let remaining = positions.length;

    if (remaining > 0) {
      await closeAllPositions();
      await new Promise((r) => setTimeout(r, 500));
      positions = await getOpenPositions();
      remaining = positions.length;
    }

    const durationMs = Date.now() - start;
    logEvent({ ts: Date.now(), remaining, durationMs });

    res.json({ ok: true, remaining, durationMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logEvent({ ts: Date.now(), error: message });
    res.status(500).json({ error: message });
  }
});

router.get("/positions", authMiddleware, async (req, res) => {
  try {
    const raw = await getOpenPositions();
    const positions = raw.map((p) => ({
      symbol: p.symbol ?? "",
      side: p.side ?? "",
      size: p.size ?? "",
      entryPrice: p.avgOpenPrice ?? "",
      unrealisedPnl: p.unrealisedPnl ?? "",
    }));
    res.json({ positions, count: positions.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.get("/logs", authMiddleware, (req, res) => {
  const logs = readLogs(50);
  res.json({ logs });
});

export default router;
