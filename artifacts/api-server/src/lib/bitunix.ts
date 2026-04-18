import crypto from "crypto";
import { logger } from "./logger.js";

const API_KEY = process.env["BITUNIX_API_KEY"];
const API_SECRET = process.env["BITUNIX_API_SECRET"];
const BASE_URL = "https://fapi.bitunix.com";

// ---------------------------------------------------------------------------
// Signing — Bitunix double-SHA256
//
// Official formula (https://openapidoc.bitunix.com/doc/common/sign.html):
//   digest = SHA256(nonce + timestamp + apiKey + queryParams + body)
//   sign   = SHA256(digest + secretKey)
//
// queryParams: for GET, strip all '=' and '&' from the query string.
//   e.g. ?symbol=BTCUSDT  →  "symbolBTCUSDT"
// body: for POST, compact JSON with no extra spaces.
//       for GET, body = "".
// ---------------------------------------------------------------------------

function sha256hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

function toSignQueryParams(queryStr: string): string {
  return queryStr.replace(/[=&]/g, "");
}

function buildSign(
  nonce: string,
  timestamp: string,
  queryParams: string,
  body: string,
): string {
  const digest = sha256hex(
    nonce + timestamp + (API_KEY ?? "") + queryParams + body,
  );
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

async function fetchBitunix(
  path: string,
  method: "GET" | "POST",
  body?: object,
  queryParams?: Record<string, string>,
  timeoutMs = 5000,
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const queryStr = queryParams
    ? new URLSearchParams(queryParams).toString()
    : "";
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

    const json = (await res.json()) as {
      code?: number | string;
      msg?: string;
      data?: unknown;
    };

    logger.info(
      { path, method, httpStatus: res.status, code: json.code, msg: json.msg },
      "Bitunix response",
    );

    if (!res.ok) {
      logger.warn(
        { status: res.status, path, response: json },
        "Bitunix non-200 HTTP response",
      );
    }

    const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
    if (code !== undefined && code !== 0) {
      logger.warn(
        { path, code: json.code, msg: json.msg },
        "Bitunix non-zero response code",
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
      "/api/v1/futures/account",
      "GET",
      undefined,
      { marginCoin: "USDT" },
      3000,
    )) as {
      code?: number | string;
      msg?: string;
      data?: Array<Record<string, unknown>>;
    };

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
// Account info — balance, available USDT, total equity
// ---------------------------------------------------------------------------

export interface AccountInfo {
  available: string;
  balance: string;
  frozen: string;
  unrealizedPNL: string;
  bonus: string;
  positionMode: string;
}

export async function getAccountInfo(): Promise<AccountInfo> {
  const json = (await fetchBitunix(
    "/api/v1/futures/account",
    "GET",
    undefined,
    { marginCoin: "USDT" },
    5000,
  )) as {
    code?: number | string;
    msg?: string;
    data?: Array<Record<string, unknown>>;
  };

  const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
  if (code !== undefined && code !== 0) {
    throw new Error(`Account info failed (code=${json.code}): ${json.msg ?? "unknown"}`);
  }

  const item = Array.isArray(json.data) ? json.data[0] : undefined;

  logger.info(
    { keys: item ? Object.keys(item) : null },
    "Bitunix account info fields",
  );

  const str = (k: string) => String(item?.[k] ?? item?.[k.toLowerCase()] ?? "0");

  return {
    available: str("available"),
    balance: str("balance"),
    frozen: str("frozen"),
    unrealizedPNL: str("unrealizedPNL"),
    bonus: str("bonus"),
    positionMode: String(item?.["positionMode"] ?? "UNKNOWN"),
  };
}

// ---------------------------------------------------------------------------
// Leverage + margin mode per symbol
// ---------------------------------------------------------------------------

export interface LeverageMarginMode {
  leverage: number;
  marginMode: string; // "ISOLATED" | "CROSS"
}

export async function getLeverageMarginMode(
  symbol: string,
): Promise<LeverageMarginMode> {
  const json = (await fetchBitunix(
    "/api/v1/futures/account/get_leverage_margin_mode",
    "GET",
    undefined,
    { symbol, marginCoin: "USDT" },
    5000,
  )) as {
    code?: number | string;
    msg?: string;
    data?: Record<string, unknown>;
  };

  const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
  if (code !== undefined && code !== 0) {
    throw new Error(
      `getLeverageMarginMode failed (code=${json.code}): ${json.msg ?? "unknown"}`,
    );
  }

  logger.info(
    { data: json.data },
    "Bitunix leverage/margin mode",
  );

  const d = (json.data ?? {}) as Record<string, unknown>;
  // Bitunix may return leverage as a number or string
  const leverage =
    typeof d["leverage"] === "number"
      ? d["leverage"]
      : parseInt(String(d["leverage"] ?? d["longLeverage"] ?? "0"), 10);
  const marginMode = String(d["marginMode"] ?? d["positionType"] ?? "UNKNOWN");

  return { leverage: isNaN(leverage) ? 0 : leverage, marginMode };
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
    { symbol, leverage, marginCoin: "USDT" },
  )) as { code?: number; msg?: string };

  if (result.code !== 0) {
    throw new Error(
      `Leverage set failed (code=${result.code}): ${result.msg ?? JSON.stringify(result)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Margin adjustment (isolated positions only)
// ---------------------------------------------------------------------------

export async function adjustPositionMargin(params: {
  symbol: string;
  side: string;
  amount: string;
  type: "ADD" | "REDUCE";
}): Promise<void> {
  const signedAmount =
    params.type === "REDUCE" ? `-${params.amount}` : params.amount;

  const result = (await fetchBitunix(
    "/api/v1/futures/account/adjust_position_margin",
    "POST",
    {
      symbol: params.symbol,
      side: params.side.toUpperCase(),
      amount: signedAmount,
      marginCoin: "USDT",
    },
  )) as { code?: number; msg?: string };

  if (result.code !== 0) {
    throw new Error(
      `Margin adjust failed (code=${result.code}): ${result.msg ?? JSON.stringify(result)}`,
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
// Position data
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

  const code =
    typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
  if (code !== undefined && code !== 0) {
    throw new Error(
      `Bitunix positions error (code=${json.code}): ${json.msg ?? "unknown error"}`,
    );
  }

  const data = json.data;
  if (Array.isArray(data)) return data as RawPosition[];
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const nested = data as Record<string, unknown>;
    const inner =
      nested["list"] ?? nested["positions"] ?? nested["items"] ?? nested["data"] ?? nested["resultList"];
    if (Array.isArray(inner)) return inner as RawPosition[];
  }
  return [];
}

export async function closeAllPositions(symbol?: string): Promise<unknown> {
  const payload: Record<string, string> = {};
  if (symbol) payload["symbol"] = symbol;
  return fetchBitunix("/api/v1/futures/trade/close_all_position", "POST", payload);
}

export async function flashClosePosition(positionId: string): Promise<unknown> {
  return fetchBitunix("/api/v1/futures/trade/flash_close_position", "POST", { positionId });
}
