import crypto from "crypto";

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

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs = 5000,
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

export async function closeAllPositions(): Promise<unknown> {
  const body = "{}";
  const headers = buildHeaders(body);
  const res = await fetchWithTimeout(
    `${BASE_URL}/api/v1/futures/trade/close_all_position`,
    { method: "POST", headers, body },
    5000,
  );
  return res.json();
}

export interface RawPosition {
  symbol?: string;
  side?: string;
  size?: string;
  avgOpenPrice?: string;
  unrealisedPnl?: string;
  [key: string]: unknown;
}

export async function getOpenPositions(): Promise<RawPosition[]> {
  const headers = buildHeaders();
  const res = await fetchWithTimeout(
    `${BASE_URL}/api/v1/futures/position/get_pending_positions`,
    { method: "GET", headers },
    5000,
  );
  const json = (await res.json()) as { data?: RawPosition[] };
  return Array.isArray(json.data) ? json.data : [];
}
