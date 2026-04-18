import crypto from "crypto";
import { logger } from "./logger.js";

const API_KEY = process.env["BITUNIX_API_KEY"];
const API_SECRET = process.env["BITUNIX_API_SECRET"];
const BASE_URL = "https://fapi.bitunix.com";

function sign(timestamp: string, nonce: string, body = ""): string {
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

// Shared async client — reuse connections to fapi.bitunix.com
let _controller: AbortController | null = null;

async function fetchBitunix(
  path: string,
  method: "GET" | "POST",
  body?: object,
  timeoutMs = 5000,
): Promise<unknown> {
  _controller = new AbortController();
  const timeoutId = setTimeout(() => _controller?.abort(), timeoutMs);

  const bodyStr = body !== undefined ? JSON.stringify(body) : "";
  const headers = buildHeaders(method === "POST" ? bodyStr : "");

  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: method === "POST" ? bodyStr : undefined,
      signal: _controller.signal,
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
    _controller = null;
  }
}

export interface RawPosition {
  positionId?: string;
  symbol?: string;
  side?: string;
  size?: string;
  qty?: string;
  avgOpenPrice?: string;
  unrealisedPnl?: string;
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
