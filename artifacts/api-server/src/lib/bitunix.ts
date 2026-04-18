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

/** Coerce Bitunix's data payload (array or object) to a single record. */
function extractAccountItem(data: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(data) && data.length > 0) return data[0] as Record<string, unknown>;
  if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  return undefined;
}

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
    )) as { code?: number | string; msg?: string; data?: unknown };

    const item = resolveAccountItem(json.data);
    const raw = item?.["positionMode"] as string | undefined;
    const mode: PositionMode =
      raw === "ONE_WAY" ? "ONE_WAY" : raw === "HEDGE" ? "HEDGE" : "UNKNOWN";
    _positionModeCache = { mode, expiresAt: Date.now() + 5 * 60 * 1000 };
    logger.info({ mode, itemKeys: item ? Object.keys(item) : null }, "Position mode detected");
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

/** Resolve the account record from Bitunix's response, handling all known formats. */
function resolveAccountItem(data: unknown): Record<string, unknown> | undefined {
  // Format 1: flat array  [ { marginCoin, available, ... } ]
  if (Array.isArray(data) && data.length > 0) return data[0] as Record<string, unknown>;
  // Format 2: plain object  { available, balance, ... }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    // Format 2a: nested accountList  { accountList: [...] }
    if (Array.isArray(d["accountList"]) && (d["accountList"] as unknown[]).length > 0)
      return (d["accountList"] as Record<string, unknown>[])[0];
    // Format 2b: nested list  { list: [...] }
    if (Array.isArray(d["list"]) && (d["list"] as unknown[]).length > 0)
      return (d["list"] as Record<string, unknown>[])[0];
    // Format 2c: nested data  { data: {...} }
    if (d["data"] && typeof d["data"] === "object")
      return d["data"] as Record<string, unknown>;
    // Format 2d: the object itself is the account record
    return d;
  }
  return undefined;
}

export async function getAccountInfo(): Promise<AccountInfo> {
  // marginCoin=USDT is required — try that first, fall back to no param if rejected
  let json: { code?: number | string; msg?: string; data?: unknown } | null = null;
  let lastErrMsg = "no response";

  for (const params of [{ marginCoin: "USDT" }, {} as Record<string, string>]) {
    let raw: { code?: number | string; msg?: string; data?: unknown };
    try {
      raw = (await fetchBitunix(
        "/api/v1/futures/account",
        "GET",
        undefined,
        Object.keys(params).length ? params : undefined,
        5000,
      )) as { code?: number | string; msg?: string; data?: unknown };
    } catch (err) {
      lastErrMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ params, err: lastErrMsg }, "Account fetch error, trying next params");
      continue;
    }

    const c = typeof raw.code === "string" ? parseInt(raw.code, 10) : raw.code;
    if (c !== undefined && c !== 0) {
      lastErrMsg = `code=${raw.code}: ${raw.msg ?? "unknown"}`;
      logger.warn({ params, code: raw.code }, "Account info non-zero, trying next params");
      continue;
    }

    // Success with code=0 — check if data is populated
    const hasData = raw.data !== null && raw.data !== undefined
      && !(Array.isArray(raw.data) && (raw.data as unknown[]).length === 0);
    if (hasData) { json = raw; break; }
    logger.warn({ params }, "Account info returned empty data, trying without filter");
    json = raw; // keep as fallback even if empty
  }

  if (!json) {
    throw new Error(`Account info failed: ${lastErrMsg}`);
  }

  const item = resolveAccountItem(json?.data);

  logger.info(
    {
      rawDataType: Array.isArray(json?.data) ? "array" : typeof json?.data,
      rawDataKeys: json?.data && typeof json?.data === "object" && !Array.isArray(json?.data)
        ? Object.keys(json.data as object)
        : null,
      itemKeys: item ? Object.keys(item) : null,
    },
    "Bitunix account info fields",
  );

  // Try multiple possible field name variants Bitunix uses across API versions
  const str = (k: string, ...aliases: string[]) => {
    for (const key of [k, ...aliases]) {
      const v = item?.[key];
      if (v !== undefined && v !== null && v !== "") return String(v);
    }
    return "0";
  };

  return {
    available: str("available", "availableBalance", "availableBal"),
    balance: str("balance", "totalEquity", "equity", "totalBalance"),
    frozen: str("frozen", "frozenBalance", "frozenBal", "orderMargin"),
    unrealizedPNL: str("unrealizedPNL", "unrealizedPnl", "unrealisedPNL", "unRealizedPNL"),
    bonus: str("bonus", "voucherBalance"),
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
  // Try without marginCoin first (some Bitunix API versions reject it with code 10007)
  let json: { code?: number | string; msg?: string; data?: unknown } | null = null;

  for (const params of [{ symbol }, { symbol, marginCoin: "USDT" }]) {
    try {
      json = (await fetchBitunix(
        "/api/v1/futures/account/get_leverage_margin_mode",
        "GET",
        undefined,
        params,
        5000,
      )) as { code?: number | string; msg?: string; data?: unknown };

      const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
      if (code === 0) break; // success
      logger.warn({ params, code: json.code, msg: json.msg }, "getLeverageMarginMode non-zero, trying next params");
    } catch (err) {
      logger.warn({ err, params }, "getLeverageMarginMode fetch error");
    }
  }

  if (!json) {
    logger.warn({ symbol }, "getLeverageMarginMode: no successful response, returning defaults");
    return { leverage: 0, marginMode: "UNKNOWN" };
  }

  const code = typeof json.code === "string" ? parseInt(json.code, 10) : json.code;
  if (code !== undefined && code !== 0) {
    // Non-fatal — caller must handle missing leverage gracefully
    logger.warn({ symbol, code: json.code, msg: json.msg }, "getLeverageMarginMode failed, returning defaults");
    return { leverage: 0, marginMode: "UNKNOWN" };
  }

  const d = extractAccountItem(json.data) ?? ({} as Record<string, unknown>);

  logger.info({ symbol, data: d, keys: Object.keys(d) }, "Bitunix leverage/margin mode data");

  const leverage =
    typeof d["leverage"] === "number"
      ? d["leverage"]
      : parseInt(String(d["leverage"] ?? d["longLeverage"] ?? d["buyLeverage"] ?? "0"), 10);
  const marginMode = String(
    d["marginMode"] ?? d["positionType"] ?? d["marginType"] ?? "UNKNOWN",
  );

  return { leverage: isNaN(leverage) ? 0 : leverage, marginMode };
}

// ---------------------------------------------------------------------------
// Ticker price (public endpoint — no auth required)
// ---------------------------------------------------------------------------

export async function getTickerPrice(symbol: string): Promise<string | null> {
  try {
    // Public endpoint — build URL directly without auth headers
    const url = `https://fapi.bitunix.com/api/v1/futures/market/tickers?symbol=${encodeURIComponent(symbol)}`;
    const res = await fetch(url, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    const json = (await res.json()) as { code?: number; data?: unknown };
    if (json.code !== 0) return null;

    // data may be an array or a single object
    const item = Array.isArray(json.data) ? json.data[0] : json.data;
    if (!item || typeof item !== "object") return null;

    const d = item as Record<string, unknown>;
    logger.info({ symbol, keys: Object.keys(d), lastPrice: d["lastPrice"], last: d["last"] }, "Ticker price data");

    // Bitunix returns 'lastPrice' or 'last' for last traded price (confirmed from prod logs)
    const price =
      d["lastPrice"] ?? d["lastPr"] ?? d["last"] ?? d["close"] ?? d["price"] ?? d["markPrice"] ?? d["markPr"];
    return price != null ? String(price) : null;
  } catch (err) {
    logger.warn({ err, symbol }, "getTickerPrice failed");
    return null;
  }
}

export async function getTickerPrices(symbols: string[]): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  // Batch: try to get all tickers at once (Bitunix supports no-symbol = all tickers)
  try {
    const url = `https://fapi.bitunix.com/api/v1/futures/market/tickers`;
    const res = await fetch(url, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    const json = (await res.json()) as { code?: number; data?: unknown };
    if (json.code === 0 && Array.isArray(json.data)) {
      for (const item of json.data as Record<string, unknown>[]) {
        const sym = String(item["symbol"] ?? "");
        if (!sym) continue;
        const price = item["lastPrice"] ?? item["lastPr"] ?? item["last"] ?? item["close"] ?? item["price"] ?? item["markPrice"] ?? item["markPr"];
        if (price != null) results[sym] = String(price);
      }
    }
  } catch (err) {
    logger.warn({ err }, "getTickerPrices batch failed");
  }

  // Fill any missing symbols individually
  const missing = symbols.filter((s) => !results[s]);
  await Promise.allSettled(
    missing.map(async (sym) => {
      const p = await getTickerPrice(sym);
      if (p) results[sym] = p;
    }),
  );
  return results;
}

// ---------------------------------------------------------------------------
// K-line (candlestick) data
// ---------------------------------------------------------------------------

export interface KlineBar {
  ts: number;    // candle open-time ms
  open: number;
  high: number;
  low: number;
  close: number;
  vol: number;
}

export async function getKlines(
  symbol: string,
  interval: string,
  limit = 20,
): Promise<KlineBar[]> {
  const url =
    `https://fapi.bitunix.com/api/v1/futures/market/kline` +
    `?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  const json = (await res.json()) as { code?: number; data?: unknown };
  if (json.code !== 0 || !Array.isArray(json.data)) {
    logger.warn({ symbol, interval, code: json.code }, "getKlines: unexpected response");
    return [];
  }

  return (json.data as Record<string, unknown>[])
    .map((item): KlineBar => {
      if (Array.isArray(item)) {
        // Possible array format: [ts, open, high, low, close, vol]
        return {
          ts: Number(item[0]),
          open: Number(item[1]),
          high: Number(item[2]),
          low: Number(item[3]),
          close: Number(item[4]),
          vol: Number(item[5] ?? 0),
        };
      }
      return {
        ts: Number(item["ts"] ?? item["time"] ?? item["timestamp"] ?? item["openTime"] ?? 0),
        open: Number(item["open"] ?? item["o"] ?? 0),
        high: Number(item["high"] ?? item["h"] ?? 0),
        low: Number(item["low"] ?? item["l"] ?? 0),
        close: Number(item["close"] ?? item["c"] ?? 0),
        vol: Number(item["vol"] ?? item["volume"] ?? item["v"] ?? 0),
      };
    })
    .filter((b) => b.ts > 0 && b.high > 0 && b.high >= b.low);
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
