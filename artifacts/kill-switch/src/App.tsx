import React, { useState, useCallback, useEffect } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  useGetState,
  useSetLeverage,
  useCloseAll,
  useClosePosition,
  useAdjustMargin,
  useGetLogs,
  getGetStateQueryKey,
  getGetLogsQueryKey,
  type Position,
} from "@workspace/api-client-react";
import { Lock, Loader2, AlertTriangle } from "lucide-react";

// ---------------------------------------------------------------------------
// Query client
// ---------------------------------------------------------------------------

const qc = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// ---------------------------------------------------------------------------
// Auth gate
// ---------------------------------------------------------------------------

function PasswordGate({ onAuth }: { onAuth: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pw.trim()) { setErr("ENTER ACCESS KEY"); return; }
    localStorage.setItem("ks_pw", pw.trim());
    onAuth();
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-[#080808] p-4 font-mono">
      <div className="w-full max-w-xs border border-[#2a2a2a] bg-[#111] p-8 rounded-lg">
        <div className="flex justify-center mb-6">
          <Lock className="h-10 w-10 text-[#555]" strokeWidth={1.5} />
        </div>
        <p className="text-center text-xs tracking-widest text-[#888] mb-6 uppercase">
          BTCUSDT Control Panel
        </p>
        <form onSubmit={submit} className="space-y-4">
          <input
            type="password"
            placeholder="Access key"
            value={pw}
            onChange={e => setPw(e.target.value)}
            className="w-full bg-[#0a0a0a] border border-[#333] text-[#e0e0e0] px-4 py-3 rounded text-sm font-mono focus:outline-none focus:border-[#555] placeholder-[#444]"
            autoFocus
          />
          {err && <p className="text-red-400 text-xs text-center tracking-wider">{err}</p>}
          <button
            type="submit"
            className="w-full bg-[#1a1a1a] border border-[#333] text-[#ccc] py-3 rounded text-sm tracking-widest uppercase hover:bg-[#222] hover:border-[#555] transition-colors"
          >
            UNLOCK
          </button>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small components
// ---------------------------------------------------------------------------

function Badge({ label, color = "#444" }: { label: string; color?: string }) {
  return (
    <span
      style={{ borderColor: color, color }}
      className="text-[10px] tracking-widest border px-1.5 py-0.5 rounded font-mono uppercase"
    >
      {label}
    </span>
  );
}

function PnlValue({ raw }: { raw: string }) {
  const n = parseFloat(raw || "0");
  const color = n > 0 ? "#4ade80" : n < 0 ? "#f87171" : "#888";
  const sign = n > 0 ? "+" : "";
  return (
    <span style={{ color }} className="font-mono font-bold">
      {sign}{raw || "0"}
    </span>
  );
}

function Spinner() {
  return <Loader2 className="h-3 w-3 animate-spin inline" />;
}

// ---------------------------------------------------------------------------
// Margin modal
// ---------------------------------------------------------------------------

function MarginModal({
  position,
  token,
  onClose,
  onDone,
}: {
  position: Position;
  token: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const adjustMutation = useAdjustMargin({
    request: { headers: { "x-key": token } },
  });

  const submit = (direction: 1 | -1) => {
    const n = parseFloat(amount);
    if (isNaN(n) || n <= 0) return;
    const signedAmount = String(direction * n);
    adjustMutation.mutate(
      { positionId: position.positionId, data: { amount: signedAmount, side: position.side } },
      {
        onSuccess: (data) => {
          const confirmed = data.confirmedMargin ? `New margin: ${data.confirmedMargin} USDT` : "Adjusted";
          setResult(confirmed);
          setTimeout(() => { onDone(); onClose(); }, 1500);
        },
        onError: (e: Error) => setResult(`Error: ${e.message}`),
      },
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-xs bg-[#111] border border-[#333] rounded-lg p-6 font-mono">
        <div className="flex items-center justify-between mb-5">
          <p className="text-xs tracking-widest text-[#888] uppercase">
            Adjust Margin
          </p>
          <Badge label={position.side} color={position.side === "LONG" ? "#4ade80" : "#f87171"} />
        </div>

        <p className="text-[10px] text-[#555] mb-1 tracking-wider uppercase">Current margin</p>
        <p className="text-[#ccc] text-lg font-bold mb-4">{position.margin || "—"} <span className="text-xs text-[#555]">USDT</span></p>

        <input
          type="number"
          placeholder="Amount (USDT)"
          value={amount}
          onChange={e => setAmount(e.target.value)}
          className="w-full bg-[#0a0a0a] border border-[#333] text-[#e0e0e0] px-4 py-3 rounded text-sm font-mono mb-4 focus:outline-none focus:border-[#555] placeholder-[#444]"
          disabled={adjustMutation.isPending}
          min="0"
          step="any"
        />

        {result && (
          <p className={`text-xs text-center mb-3 ${result.startsWith("Error") ? "text-red-400" : "text-green-400"}`}>
            {result}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 mb-3">
          <button
            onClick={() => submit(1)}
            disabled={adjustMutation.isPending || !amount}
            className="bg-[#0a2a0a] border border-[#1a4a1a] text-green-400 py-3 rounded text-xs tracking-widest uppercase font-bold hover:bg-[#0f3a0f] disabled:opacity-40 transition-colors"
          >
            {adjustMutation.isPending ? <Spinner /> : "ADD"}
          </button>
          <button
            onClick={() => submit(-1)}
            disabled={adjustMutation.isPending || !amount}
            className="bg-[#2a0a0a] border border-[#4a1a1a] text-red-400 py-3 rounded text-xs tracking-widest uppercase font-bold hover:bg-[#3a0f0f] disabled:opacity-40 transition-colors"
          >
            {adjustMutation.isPending ? <Spinner /> : "REDUCE"}
          </button>
        </div>
        <button
          onClick={onClose}
          disabled={adjustMutation.isPending}
          className="w-full text-[#555] text-xs tracking-wider uppercase py-2 hover:text-[#888] transition-colors"
        >
          CANCEL
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Position card
// ---------------------------------------------------------------------------

function PositionCard({
  pos,
  marginMode,
  token,
  onRefresh,
}: {
  pos: Position;
  marginMode: string | null;
  token: string;
  onRefresh: () => void;
}) {
  const [showMarginModal, setShowMarginModal] = useState(false);
  const [closeResult, setCloseResult] = useState<"CLOSED" | "STILL_OPEN" | null>(null);

  const closeMutation = useClosePosition({
    request: { headers: { "x-key": token } },
  });

  const handleClose = () => {
    setCloseResult(null);
    closeMutation.mutate(
      { positionId: pos.positionId },
      {
        onSuccess: (data) => {
          setCloseResult(data.status as "CLOSED" | "STILL_OPEN");
          if (data.status === "CLOSED") setTimeout(onRefresh, 300);
        },
        onError: () => setCloseResult("STILL_OPEN"),
      },
    );
  };

  const isLong = pos.side === "LONG";
  const sideColor = isLong ? "#4ade80" : "#f87171";
  const isIsolated = marginMode === "ISOLATION";

  return (
    <>
      <div className="border border-[#222] bg-[#111] rounded-lg p-4 font-mono">
        {/* Top row */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <span style={{ color: sideColor }} className="text-base font-bold tracking-wider">
              {pos.side}
            </span>
            {pos.leverage && (
              <span className="text-[#555] text-xs">{pos.leverage}x</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isIsolated && (
              <Badge label="ISOLATED" color="#888" />
            )}
            <span className="text-[#ccc] text-sm font-bold">{pos.qty} BTC</span>
          </div>
        </div>

        {/* Price row */}
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 mb-3 text-xs">
          {pos.entryPrice && (
            <div>
              <span className="text-[#555] tracking-wider">ENTRY  </span>
              <span className="text-[#bbb]">{pos.entryPrice}</span>
            </div>
          )}
          {pos.liqPrice && (
            <div>
              <span className="text-[#555] tracking-wider">LIQ    </span>
              <span className="text-amber-400 font-bold">{pos.liqPrice}</span>
            </div>
          )}
          {pos.margin && (
            <div>
              <span className="text-[#555] tracking-wider">MARGIN </span>
              <span className="text-[#bbb]">{pos.margin} USDT</span>
            </div>
          )}
          {pos.unrealisedPnl !== undefined && (
            <div>
              <span className="text-[#555] tracking-wider">PNL    </span>
              <PnlValue raw={pos.unrealisedPnl} />
            </div>
          )}
        </div>

        {/* Close result */}
        {closeResult === "STILL_OPEN" && (
          <div className="flex items-center gap-1.5 mb-2 text-amber-400 text-xs tracking-wider">
            <AlertTriangle className="h-3 w-3" />
            STILL OPEN — verify on exchange
          </div>
        )}
        {closeResult === "CLOSED" && (
          <div className="text-green-400 text-xs tracking-wider mb-2">
            ✓ CONFIRMED CLOSED
          </div>
        )}

        {/* Action buttons */}
        <div className="flex gap-2 mt-1">
          {isIsolated && (
            <button
              onClick={() => setShowMarginModal(true)}
              disabled={closeMutation.isPending}
              className="flex-1 bg-[#181818] border border-[#2a2a2a] text-[#aaa] py-2.5 rounded text-xs tracking-widest uppercase hover:bg-[#222] hover:border-[#444] disabled:opacity-40 transition-colors"
            >
              ADJUST MARGIN
            </button>
          )}
          <button
            onClick={handleClose}
            disabled={closeMutation.isPending}
            className="flex-1 bg-[#200a0a] border border-[#3a1515] text-red-400 py-2.5 rounded text-xs tracking-widest uppercase font-bold hover:bg-[#2a1010] hover:border-[#551a1a] disabled:opacity-40 transition-colors"
          >
            {closeMutation.isPending ? (
              <span className="flex items-center justify-center gap-1.5"><Spinner /> VERIFYING</span>
            ) : "CLOSE"}
          </button>
        </div>
      </div>

      {showMarginModal && (
        <MarginModal
          position={pos}
          token={token}
          onClose={() => setShowMarginModal(false)}
          onDone={onRefresh}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Main panel
// ---------------------------------------------------------------------------

const LEVERAGE_OPTIONS = [67, 77, 81, 85] as const;

function Panel({ token, onLogout }: { token: string; onLogout: () => void }) {
  const client = useQueryClient();
  const [showKillConfirm, setShowKillConfirm] = useState(false);
  const [killResult, setKillResult] = useState<{ status: string; remaining?: number } | null>(null);
  const [leverageResult, setLeverageResult] = useState<{
    confirmed: number | null;
    pending: boolean;
  } | null>(null);
  const [showLog, setShowLog] = useState(false);

  const reqOpts = { request: { headers: { "x-key": token } } };

  const stateQuery = useGetState({
    query: { queryKey: getGetStateQueryKey(), refetchInterval: 5000 },
    ...reqOpts,
  });

  const logsQuery = useGetLogs({
    query: { queryKey: getGetLogsQueryKey(), refetchInterval: 10000, enabled: showLog },
    ...reqOpts,
  });

  const leverageMutation = useSetLeverage(reqOpts);
  const killMutation = useCloseAll(reqOpts);

  const refresh = useCallback(() => {
    client.invalidateQueries({ queryKey: getGetStateQueryKey() });
    client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
  }, [client]);

  const state = stateQuery.data;
  const isLoading = stateQuery.isLoading;
  const hasError = stateQuery.isError;

  const currentLeverage = state?.leverage ?? null;
  const marginMode = state?.marginMode ?? null;
  const positionMode = state?.positionMode ?? null;
  const positions = state?.positions ?? [];

  const handleLeverage = (lev: number) => {
    setLeverageResult({ confirmed: null, pending: true });
    leverageMutation.mutate(
      { data: { leverage: lev as 67 | 77 | 81 | 85 } },
      {
        onSuccess: (data) => {
          setLeverageResult({ confirmed: data.confirmed ?? null, pending: false });
          refresh();
          setTimeout(() => setLeverageResult(null), 4000);
        },
        onError: (e: Error) => {
          setLeverageResult(null);
          alert(`Leverage error: ${e.message}`);
        },
      },
    );
  };

  const handleKill = () => {
    setShowKillConfirm(false);
    setKillResult(null);
    killMutation.mutate(undefined, {
      onSuccess: (data) => {
        setKillResult({ status: data.status, remaining: data.remaining });
        refresh();
      },
      onError: (e: Error) => {
        setKillResult({ status: "ERROR" });
        alert(`Close all error: ${e.message}`);
      },
    });
  };

  // Auto-clear 401/403 errors
  useEffect(() => {
    if (stateQuery.error) {
      const msg = stateQuery.error instanceof Error ? stateQuery.error.message : "";
      if (msg.includes("403") || msg.includes("401")) onLogout();
    }
  }, [stateQuery.error, onLogout]);

  return (
    <div className="min-h-[100dvh] bg-[#080808] text-[#e0e0e0] font-mono flex flex-col">
      {/* Header */}
      <div className="border-b border-[#1a1a1a] px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-[#e0e0e0] font-bold tracking-wider text-sm">BTCUSDT</span>
          {currentLeverage ? (
            <span className="text-[#888] text-xs">{currentLeverage}x</span>
          ) : null}
          {marginMode ? (
            <Badge label={marginMode === "ISOLATION" ? "ISO" : marginMode} color="#666" />
          ) : null}
          {positionMode && positionMode !== "UNKNOWN" ? (
            <Badge label={positionMode === "ONE_WAY" ? "1-WAY" : positionMode} color="#555" />
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {isLoading && <Loader2 className="h-3 w-3 animate-spin text-[#555]" />}
          {hasError && !isLoading && (
            <span className="text-red-500 text-[10px] tracking-wider">API ERROR</span>
          )}
          <button
            onClick={onLogout}
            className="text-[#444] text-[10px] tracking-wider hover:text-[#888] transition-colors uppercase"
          >
            LOCK
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 max-w-lg mx-auto w-full">

        {/* Status bar */}
        <div className="bg-[#111] border border-[#1e1e1e] rounded-lg px-4 py-3 flex items-center justify-between">
          {positions.length === 0 ? (
            <span className="text-[#555] text-xs tracking-widest uppercase">NO OPEN POSITIONS</span>
          ) : (
            <span className="text-[#ccc] text-xs tracking-widest uppercase">
              {positions.length} POSITION{positions.length > 1 ? "S" : ""} OPEN
            </span>
          )}
          <div className="flex items-center gap-1.5">
            <div className={`h-1.5 w-1.5 rounded-full ${hasError ? "bg-red-500" : "bg-green-500 animate-pulse"}`} />
            <span className="text-[#444] text-[10px] tracking-wider">LIVE</span>
          </div>
        </div>

        {/* Leverage selector */}
        <div className="bg-[#111] border border-[#1e1e1e] rounded-lg p-4">
          <p className="text-[#555] text-[10px] tracking-widest uppercase mb-3">Set Leverage</p>
          <div className="grid grid-cols-4 gap-2">
            {LEVERAGE_OPTIONS.map((lev) => {
              const isActive = currentLeverage === lev;
              const isConfirmed = leverageResult?.confirmed === lev;
              const isPendingThis = leverageResult?.pending && leverageMutation.isPending;
              return (
                <button
                  key={lev}
                  onClick={() => handleLeverage(lev)}
                  disabled={leverageMutation.isPending}
                  className={`py-4 rounded text-sm font-bold tracking-wider transition-all ${
                    isConfirmed
                      ? "bg-green-900/30 border border-green-600 text-green-400"
                      : isActive
                      ? "bg-[#1a1a1a] border border-[#555] text-[#e0e0e0]"
                      : "bg-[#0d0d0d] border border-[#222] text-[#666] hover:border-[#444] hover:text-[#aaa]"
                  } disabled:opacity-40`}
                >
                  {isPendingThis ? <Spinner /> : `${lev}x`}
                </button>
              );
            })}
          </div>
          {leverageResult !== null && !leverageResult.pending && (
            <p className="text-xs text-center mt-2 text-green-400 tracking-wider">
              {leverageResult.confirmed
                ? `✓ CONFIRMED ${leverageResult.confirmed}x`
                : "SET — verify on exchange"}
            </p>
          )}
          {leverageResult?.pending && (
            <p className="text-xs text-center mt-2 text-[#888] tracking-wider">
              <Spinner /> SETTING LEVERAGE…
            </p>
          )}
        </div>

        {/* Position cards */}
        {positions.length > 0 && (
          <div className="space-y-3">
            {positions.map((pos) => (
              <PositionCard
                key={pos.positionId}
                pos={pos}
                marginMode={marginMode}
                token={token}
                onRefresh={refresh}
              />
            ))}
          </div>
        )}

        {/* Close All */}
        {positions.length > 0 && (
          <div>
            {!showKillConfirm && !killMutation.isPending && (
              <button
                onClick={() => { setShowKillConfirm(true); setKillResult(null); }}
                className="w-full bg-[#200808] border border-[#500] text-red-400 py-5 rounded-lg text-sm font-bold tracking-widest uppercase hover:bg-[#2a0a0a] hover:border-[#700] transition-colors active:scale-[0.98]"
              >
                CLOSE ALL POSITIONS
              </button>
            )}

            {showKillConfirm && !killMutation.isPending && (
              <div className="border border-red-900/60 rounded-lg p-4 bg-[#150505]">
                <p className="text-red-400 text-xs text-center tracking-widest uppercase mb-4">
                  Close all BTCUSDT positions?
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => setShowKillConfirm(false)}
                    className="py-3 rounded border border-[#333] text-[#888] text-xs tracking-widest uppercase hover:border-[#555] transition-colors"
                  >
                    CANCEL
                  </button>
                  <button
                    onClick={handleKill}
                    className="py-3 rounded bg-red-900/40 border border-red-700 text-red-300 text-xs tracking-widest uppercase font-bold hover:bg-red-900/60 transition-colors"
                  >
                    CONFIRM
                  </button>
                </div>
              </div>
            )}

            {killMutation.isPending && (
              <div className="w-full border border-[#333] bg-[#111] py-5 rounded-lg flex items-center justify-center gap-2 text-[#888] text-xs tracking-widest uppercase">
                <Spinner /> CLOSING ALL · VERIFYING…
              </div>
            )}

            {killResult && !killMutation.isPending && (
              <div className={`w-full border py-3 rounded-lg text-center text-xs tracking-widest uppercase font-bold ${
                killResult.status === "CLOSED"
                  ? "border-green-800 bg-green-900/20 text-green-400"
                  : "border-amber-700 bg-amber-900/20 text-amber-400"
              }`}>
                {killResult.status === "CLOSED"
                  ? "✓ ALL POSITIONS CONFIRMED CLOSED"
                  : `⚠ STILL OPEN · ${killResult.remaining ?? "?"} REMAINING`}
              </div>
            )}
          </div>
        )}

        {/* Audit log */}
        <div className="border border-[#1a1a1a] rounded-lg overflow-hidden">
          <button
            onClick={() => setShowLog(!showLog)}
            className="w-full px-4 py-3 flex items-center justify-between text-[#555] text-[10px] tracking-widest uppercase hover:text-[#888] transition-colors"
          >
            <span>AUDIT LOG</span>
            <span>{showLog ? "▲ HIDE" : "▼ SHOW"}</span>
          </button>
          {showLog && (
            <div className="border-t border-[#1a1a1a] max-h-48 overflow-y-auto">
              {logsQuery.isLoading ? (
                <div className="px-4 py-3 text-[#555] text-xs">Loading…</div>
              ) : (logsQuery.data?.logs ?? []).length === 0 ? (
                <div className="px-4 py-3 text-[#444] text-xs tracking-wider">NO LOG ENTRIES</div>
              ) : (
                (logsQuery.data?.logs ?? []).map((entry, i) => {
                  const d = new Date(entry.ts ?? 0);
                  const t = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
                  const isErr = entry.status === "error" || entry.status === "still_open";
                  const isOk = entry.status === "success";
                  return (
                    <div
                      key={i}
                      className={`px-4 py-2 border-b border-[#141414] last:border-0 text-[10px] flex items-start gap-2 ${
                        isErr ? "text-amber-500" : isOk ? "text-green-500/80" : "text-[#555]"
                      }`}
                    >
                      <span className="shrink-0 text-[#444]">{t}</span>
                      <span className="tracking-wider uppercase">
                        {entry.action}
                        {entry.leverageTarget ? ` ${entry.leverageTarget}x` : ""}
                        {entry.amount ? ` ${entry.amount}` : ""}
                        {(entry as Record<string, unknown>)["side"] ? ` ${(entry as Record<string, unknown>)["side"]}` : ""}
                      </span>
                      <span className="ml-auto shrink-0 tracking-wider">{entry.status}</span>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Root — handles auth gate
// ---------------------------------------------------------------------------

function Root() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("ks_pw"));

  const handleAuth = useCallback(() => {
    setToken(localStorage.getItem("ks_pw"));
  }, []);

  const handleLogout = useCallback(() => {
    localStorage.removeItem("ks_pw");
    setToken(null);
  }, []);

  if (!token) return <PasswordGate onAuth={handleAuth} />;
  return <Panel token={token} onLogout={handleLogout} />;
}

export default function App() {
  return (
    <QueryClientProvider client={qc}>
      <Root />
    </QueryClientProvider>
  );
}
