import crypto from "crypto";
import { logger } from "./logger.js";

const API_KEY = process.env["BITUNIX_API_KEY"];
const API_SECRET = process.env["BITUNIX_API_SECRET"];
const BASE_URL = "https://fapi.bitunix.com";
const MARGIN_COIN = "USDT";

// ---------------------------------------------------------------------------
// Signing — Bitunix double-SHA256
//
// Official formula (https://openapidoc.bitunix.com/doc/common/sign.html):
//   digest = SHA256(nonce + timestamp + apiKey + queryParams + body)
//   sign   = SHA256(digest + secretKey)
//
// queryParams: for GET, strip all '=' and '&' from the query string.
//   e.g. ?symbol=BTCUSDT&marginCoin=USDT  →  "symbolBTCUSDTmarginCoinUSDT"
// body: for POST, compact JSON with no extra spaces.
//       for GET, body = "".
// ---------------------------------------------------------------------------

function sha256hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

function toSignQueryParams(queryStr: string): string {
  return queryStr.replace(/[=&]/g, "");
}

function buildSign(nonce: string, timestamp: string, queryParams: string, body: string): string {
  const digest = sha256hex(nonce + timestamp + (API_KEY ?? "") + queryParams + body);
  return sha256hex(digest + (API_SECRET ?? ""));
}

function buildHeaders(queryParams: string, body: string): Record<string, string> {
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const signature = buildSign(nonce, timestamp, queryParams, body);
  return {
    "api-key": API_KEY ?? "",
    timestamp,
    nonce,
    sign: signature,
    "Content-Type": "application/json",
    language: "en-US",
  };
}

// ---------------------------------------------------------------------------
// Core fetch helper
// ---------------------------------------------------------------------------

async function fetchBitunix(
  path: string,
  method: "GET" | "POST",
  body?: object,
  queryParams?: Record<string, string>,
  timeoutMs = 6000,
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const queryStr = queryParams ? new URLSearchParams(queryParams).toString() : "";
  const bodyStr = body !== undefined ? JSON.stringify(body) : "";

  const signQueryParams = method === "GET" ? toSignQueryParams(queryStr) : "";
  const signBody = method === "POST" ? bodyStr : "";
  const headers = buildHeaders(signQueryParams, signBody);

  const url = queryStr ? `${BASE_URL}${path}?${queryStr}` : `${BASE_URL}${path}`;

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: method === "POST" ? bodyStr : undefined,
      signal: controller.signal,
    });

    const json = (await res.json()) as { code?: number | string; msg?: string; data?: unknown };

    logger.info({ path, method, httpStatus: res.status, code: json.code, msg: json.msg }, "Bitunix response");

    if (!res.ok) {
      logger.warn({ status: res.status, path, response: json }, "Bitunix non-200 HTTP");
    }

    const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
    if (code !== undefined && code !== 0) {
      logger.warn({ path, code: json.code, msg: json.msg }, "Bitunix non-zero code");
    }

    return json;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ---------------------------------------------------------------------------
// getPositionMode — detect ONE_WAY vs HEDGE from account endpoint
// ---------------------------------------------------------------------------

export type PositionMode = "ONE_WAY" | "HEDGE" | "UNKNOWN";

let _positionModeCache: { mode: PositionMode; expiresAt: number } | null = null;

export async function getPositionMode(): Promise<PositionMode> {
  if (_positionModeCache && Date.now() < _positionModeCache.expiresAt) {
    return _positionModeCache.mode;
  }
  try {
    const json = (await fetchBitunix(
      "/api/v1/futures/account",
      "GET",
      undefined,
      { marginCoin: "USDT" },
      3000,
    )) as { code?: number | string; msg?: string; data?: Array<Record<string, unknown>> };

    const accountItem = Array.isArray(json.data) ? json.data[0] : undefined;
    const raw = accountItem?.["positionMode"] as string | undefined;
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
// placeMarketOrder — POST /api/v1/futures/trade/place_order
// ---------------------------------------------------------------------------

export interface MarketOrderResult {
  orderId?: string;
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
// getLeverageMarginMode — source of truth for current leverage & mode
// GET /api/v1/futures/account/get_leverage_margin_mode
// ---------------------------------------------------------------------------

export interface LeverageMarginMode {
  symbol: string;
  marginCoin: string;
  marginMode: "ISOLATION" | "CROSS" | string;
  leverage: number;
  positionMode: "ONE_WAY" | "HEDGE" | string;
}

export async function getLeverageMarginMode(symbol: string): Promise<LeverageMarginMode | null> {
  const json = (await fetchBitunix(
    "/api/v1/futures/account/get_leverage_margin_mode",
    "GET",
    undefined,
    { symbol, marginCoin: MARGIN_COIN },
    5000,
  )) as { code?: number | string; msg?: string; data?: Record<string, unknown> };

  const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
  if (code !== undefined && code !== 0) {
    logger.warn({ code: json.code, msg: json.msg }, "getLeverageMarginMode failed");
    return null;
  }

  logger.info(
    { dataKeys: json.data ? Object.keys(json.data) : null, data: json.data },
    "getLeverageMarginMode data",
  );

  if (!json.data) return null;
  return {
    symbol: (json.data["symbol"] as string) ?? symbol,
    marginCoin: (json.data["marginCoin"] as string) ?? MARGIN_COIN,
    marginMode: (json.data["marginMode"] as string) ?? "UNKNOWN",
    leverage: Number(json.data["leverage"] ?? 0),
    positionMode: (json.data["positionMode"] as string) ?? "UNKNOWN",
  };
}

// ---------------------------------------------------------------------------
// setLeverage — POST /api/v1/futures/account/change_leverage
// ---------------------------------------------------------------------------

export async function setLeverage(symbol: string, leverage: number): Promise<void> {
  const result = (await fetchBitunix(
    "/api/v1/futures/account/change_leverage",
    "POST",
    { symbol, leverage: String(leverage), marginCoin: MARGIN_COIN },
  )) as { code?: number | string; msg?: string };

  const code = typeof result.code === "string" ? parseInt(result.code, 10) : result.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`Leverage set failed (code=${result.code}): ${result.msg ?? JSON.stringify(result)}`);
  }
}

// ---------------------------------------------------------------------------
// adjustPositionMargin — POST /api/v1/futures/account/adjust_position_margin
// amount: positive = add margin, negative = reduce margin
// ---------------------------------------------------------------------------

export async function adjustPositionMargin(params: {
  symbol: string;
  side: string;
  amount: string;
}): Promise<void> {
  const result = (await fetchBitunix(
    "/api/v1/futures/account/adjust_position_margin",
    "POST",
    {
      symbol: params.symbol,
      amount: params.amount,
      marginCoin: MARGIN_COIN,
      side: params.side.toUpperCase(),
    },
  )) as { code?: number | string; msg?: string };

  const code = typeof result.code === "string" ? parseInt(result.code, 10) : result.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`Margin adjustment failed (code=${result.code}): ${result.msg ?? JSON.stringify(result)}`);
  }
}

// ---------------------------------------------------------------------------
// getOpenPositions — GET /api/v1/futures/position/get_pending_positions
// ---------------------------------------------------------------------------

export interface RawPosition {
  positionId?: string;
  symbol?: string;
  side?: string;
  qty?: string;
  entryValue?: string;
  marginMode?: string;
  positionMode?: string;
  leverage?: number | string;
  fee?: string;
  funding?: string;
  realizedPNL?: string;
  margin?: string;
  unrealizedPNL?: string;
  liqPrice?: string;
  marginRate?: string;
  avgOpenPrice?: string;
  ctime?: number;
  mtime?: number;
  [key: string]: unknown;
}

export async function getOpenPositions(params?: {
  symbol?: string;
  positionId?: string;
}): Promise<RawPosition[]> {
  const queryParams: Record<string, string> = {};
  if (params?.symbol) queryParams["symbol"] = params.symbol;
  if (params?.positionId) queryParams["positionId"] = params.positionId;

  const json = (await fetchBitunix(
    "/api/v1/futures/position/get_pending_positions",
    "GET",
    undefined,
    Object.keys(queryParams).length > 0 ? queryParams : undefined,
  )) as { code?: number | string; msg?: string; data?: unknown };

  const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`Bitunix positions error (code=${json.code}): ${json.msg ?? "unknown"}`);
  }

  logger.info(
    {
      dataType: typeof json.data,
      isArray: Array.isArray(json.data),
      isNull: json.data === null,
      objectKeys: !Array.isArray(json.data) && json.data && typeof json.data === "object"
        ? Object.keys(json.data as object)
        : null,
      count: Array.isArray(json.data) ? (json.data as unknown[]).length : null,
    },
    "getOpenPositions data shape",
  );

  const data = json.data;
  if (Array.isArray(data)) return data as RawPosition[];
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const nested = data as Record<string, unknown>;
    const inner = nested["list"] ?? nested["positions"] ?? nested["items"] ?? nested["data"] ?? nested["resultList"];
    if (Array.isArray(inner)) {
      logger.info({ count: inner.length }, "Positions found in nested field");
      return inner as RawPosition[];
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// closeAllPositions — POST /api/v1/futures/trade/close_all_position
// ---------------------------------------------------------------------------

export async function closeAllPositions(symbol?: string): Promise<void> {
  const payload: Record<string, string> = {};
  if (symbol) payload["symbol"] = symbol;
  const result = (await fetchBitunix("/api/v1/futures/trade/close_all_position", "POST", payload)) as {
    code?: number | string; msg?: string;
  };
  const code = typeof result.code === "string" ? parseInt(result.code, 10) : result.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`Close all failed (code=${result.code}): ${result.msg}`);
  }
}

// ---------------------------------------------------------------------------
// flashClosePosition — POST /api/v1/futures/trade/flash_close_position
// ---------------------------------------------------------------------------

export async function flashClosePosition(positionId: string): Promise<void> {
  const result = (await fetchBitunix("/api/v1/futures/trade/flash_close_position", "POST", {
    positionId,
  })) as { code?: number | string; msg?: string };
  const code = typeof result.code === "string" ? parseInt(result.code, 10) : result.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`Flash close failed (code=${result.code}): ${result.msg}`);
  }
}
