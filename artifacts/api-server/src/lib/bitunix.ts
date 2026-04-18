import crypto from "crypto";
import { logger } from "./logger.js";

const API_KEY = process.env["BITUNIX_API_KEY"];
const API_SECRET = process.env["BITUNIX_API_SECRET"];
const BASE_URL = "https://fapi.bitunix.com";

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

function sign(timestamp: string, nonce: string, body = ""): string {
  // Official Bitunix signing: SHA256(SHA256(timestamp + nonce + body + secret))
  const raw = `${timestamp}${nonce}${body}${API_SECRET}`;
  const first = crypto.createHash("sha256").update(raw).digest();
  return crypto.createHash("sha256").update(first).digest("hex");
}

function buildHeaders(body = ""): Record<string, string> {
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const signature = sign(timestamp, nonce, body);
  return {
    "api-key": API_KEY ?? "",
    timestamp,
    nonce,
    sign: signature,
    "Content-Type": "application/json",
  };
}

// ---------------------------------------------------------------------------
// Core fetch helper
// ---------------------------------------------------------------------------

async function fetchBitunix(
  path: string,
  method: "GET" | "POST",
  body?: object,
  timeoutMs = 5000,
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const bodyStr = body !== undefined ? JSON.stringify(body) : "";
  const headers = buildHeaders(method === "POST" ? bodyStr : "");

  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: method === "POST" ? bodyStr : undefined,
      signal: controller.signal,
    });

    const json = await res.json();

    if (!res.ok) {
      logger.warn(
        { status: res.status, path, body: json },
        "Bitunix non-200 response",
      );
    }

    return json;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// Position mode cache (5-minute TTL)
// ---------------------------------------------------------------------------

type PositionMode = "ONE_WAY" | "HEDGE" | "UNKNOWN";

let _positionModeCache: { mode: PositionMode; expiresAt: number } | null = null;

export async function getPositionMode(): Promise<PositionMode> {
  if (_positionModeCache && Date.now() < _positionModeCache.expiresAt) {
    return _positionModeCache.mode;
  }
  try {
    const json = (await fetchBitunix(
      "/api/v1/futures/account/get_account",
      "GET",
      undefined,
      3000,
    )) as { data?: { positionMode?: string } };
    const raw = json.data?.positionMode;
    const mode: PositionMode =
      raw === "ONE_WAY" ? "ONE_WAY" : raw === "HEDGE" ? "HEDGE" : "UNKNOWN";
    _positionModeCache = { mode, expiresAt: Date.now() + 5 * 60 * 1000 };
    logger.info({ mode }, "Position mode detected");
    return mode;
  } catch (err) {
    logger.warn({ err }, "Failed to detect position mode, defaulting to UNKNOWN");
    return "UNKNOWN";
  }
}

export function invalidatePositionModeCache(): void {
  _positionModeCache = null;
}

// ---------------------------------------------------------------------------
// Leverage setter
// ---------------------------------------------------------------------------

export async function setLeverage(
  symbol: string,
  leverage: number,
): Promise<void> {
  const result = (await fetchBitunix(
    "/api/v1/futures/account/change_leverage",
    "POST",
    { symbol, leverage: String(leverage) },
  )) as { code?: number; msg?: string };

  if (result.code !== 0) {
    throw new Error(
      `Leverage set failed (code=${result.code}): ${result.msg ?? JSON.stringify(result)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Market order placement
// ---------------------------------------------------------------------------

export interface MarketOrderResult {
  orderId?: string;
  [key: string]: unknown;
}

export async function placeMarketOrder(params: {
  symbol: string;
  side: "BUY" | "SELL";
  qty: string;
  positionMode: PositionMode;
}): Promise<MarketOrderResult> {
  const body: Record<string, string> = {
    symbol: params.symbol,
    side: params.side,
    orderType: "MARKET",
    qty: params.qty,
  };

  // tradeSide is required in HEDGE mode; include it when mode is HEDGE or UNKNOWN
  // (safer to always include than to omit in hedge mode)
  if (params.positionMode !== "ONE_WAY") {
    body["tradeSide"] = "OPEN";
  }

  const result = (await fetchBitunix(
    "/api/v1/futures/trade/place_order",
    "POST",
    body,
  )) as { code?: number; msg?: string; data?: { orderId?: string } };

  if (result.code !== 0) {
    throw new Error(
      `Place order failed (code=${result.code}): ${result.msg ?? JSON.stringify(result)}`,
    );
  }

  return { orderId: result.data?.orderId };
}

// ---------------------------------------------------------------------------
// Existing exports
// ---------------------------------------------------------------------------

export interface RawPosition {
  positionId?: string;
  symbol?: string;
  side?: string;
  size?: string;
  qty?: string;
  avgOpenPrice?: string;
  markPrice?: string;
  unrealisedPnl?: string;
  leverage?: string;
  [key: string]: unknown;
}

export async function closeAllPositions(symbol?: string): Promise<unknown> {
  const payload: Record<string, string> = {};
  if (symbol) payload["symbol"] = symbol;
  return fetchBitunix(
    "/api/v1/futures/trade/close_all_position",
    "POST",
    payload,
  );
}

export async function flashClosePosition(positionId: string): Promise<unknown> {
  return fetchBitunix("/api/v1/futures/trade/flash_close_position", "POST", {
    positionId,
  });
}

export async function getOpenPositions(): Promise<RawPosition[]> {
  const json = (await fetchBitunix(
    "/api/v1/futures/position/get_pending_positions",
    "GET",
  )) as { data?: RawPosition[] };
  return Array.isArray(json.data) ? json.data : [];
}
