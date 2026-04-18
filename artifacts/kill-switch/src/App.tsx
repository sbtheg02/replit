import React, { useState, useEffect, useCallback } from "react";
import { QueryClient, QueryClientProvider, useQueryClient, useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  useGetState,
  useCloseAll,
  useClosePosition,
  useSetLeverage,
  useAdjustMargin,
  useGetLogs,
  getGetStateQueryKey,
  getGetLogsQueryKey,
} from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Lock, Loader2, X, Terminal, AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
  },
});

const ALLOWED_LEVERAGES = [67, 77, 81, 85];

// ---------------------------------------------------------------------------
// Password screen
// ---------------------------------------------------------------------------

function PasswordScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) { setError("ACCESS KEY REQUIRED"); return; }
    localStorage.setItem("killswitch_password", password.trim());
    onAuthenticated();
  };

  return (
    <div className="min-h-[100dvh] w-full flex items-center justify-center bg-[#0a0a0a] text-[#e5e5e5] p-4 font-mono">
      <Card className="w-full max-w-sm border-[#333] bg-[#111]">
        <CardHeader className="space-y-2 border-b border-[#333] pb-6">
          <div className="flex items-center justify-center mb-2">
            <Lock className="h-12 w-12 text-[#888]" strokeWidth={1.5} />
          </div>
          <CardTitle className="text-center text-xl tracking-widest text-[#e5e5e5] uppercase">BTCUSDT Control Panel</CardTitle>
        </CardHeader>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              type="password"
              placeholder="Access key"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(""); }}
              className="font-mono text-lg tracking-widest text-center border-[#333] bg-black/50 h-14 text-white"
              autoFocus
              autoComplete="off"
            />
            {error && <p className="text-red-500 text-xs text-center">{error}</p>}
            <Button type="submit" className="w-full h-14 tracking-widest uppercase text-base bg-[#333] text-white hover:bg-[#444] border border-[#444]">
              UNLOCK
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main app
// ---------------------------------------------------------------------------

function MainApp() {
  const client = useQueryClient();
  const token = localStorage.getItem("killswitch_password") || "";

  const [amount, setAmount] = useState("");
  const [closingIds, setClosingIds] = useState<Set<string>>(new Set());
  const [isTrading, setIsTrading] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [verifyWarning, setVerifyWarning] = useState<string | null>(null);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(true);

  // Margin adjustment modal state
  const [marginPos, setMarginPos] = useState<{ positionId: string; side: string; currentMargin: string } | null>(null);
  const [marginAmount, setMarginAmount] = useState("");
  const [marginDirection, setMarginDirection] = useState<"add" | "reduce">("add");

  // Leverage feedback
  const [leveragePending, setLeveragePending] = useState<number | null>(null);
  const [leverageConfirmed, setLeverageConfirmed] = useState<number | null>(null);

  useEffect(() => {
    if (!lastError) return;
    const t = setTimeout(() => setLastError(null), 10000);
    return () => clearTimeout(t);
  }, [lastError]);

  useEffect(() => {
    if (!verifyWarning) return;
    const t = setTimeout(() => setVerifyWarning(null), 30000);
    return () => clearTimeout(t);
  }, [verifyWarning]);

  useEffect(() => {
    if (!leverageConfirmed) return;
    const t = setTimeout(() => setLeverageConfirmed(null), 5000);
    return () => clearTimeout(t);
  }, [leverageConfirmed]);

  // State poll (positions + leverage + mode)
  const { data: stateData, isError: isStateError, error: stateError } = useGetState({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetStateQueryKey(),
      refetchInterval: 5000,
    },
  });

  const { data: logsData } = useGetLogs({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetLogsQueryKey(),
      refetchInterval: logsOpen ? 10000 : false,
    },
  });

  const handleLogout = useCallback(() => {
    localStorage.removeItem("killswitch_password");
    window.location.reload();
  }, []);

  useEffect(() => {
    if (!isStateError) return;
    const msg = (stateError as { message?: string })?.message?.toLowerCase() ?? "";
    if (msg.includes("unauthorized") || msg.includes("401") || msg.includes("403") || msg.includes("forbidden")) {
      handleLogout();
    }
  }, [isStateError, stateError, handleLogout]);

  // ---- Close All ----
  const killAll = useCloseAll({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: (data) => {
        setIsConfirmOpen(false);
        setLastError(null);
        if (data.status === "STILL_OPEN") {
          setVerifyWarning(`STILL OPEN — Bitunix reports ${data.remaining ?? "?"} position(s) remaining. Verify on exchange.`);
        } else {
          setVerifyWarning(null);
          toast.success("All positions closed — confirmed flat by Bitunix.");
        }
        client.invalidateQueries({ queryKey: getGetStateQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: unknown) => {
        setIsConfirmOpen(false);
        setLastError(`Close All Error: ${(err as { message?: string })?.message ?? "Unknown error"}`);
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
    },
  });

  // ---- Close Position ----
  const closePosition = useClosePosition({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: (vars) => {
        setClosingIds((prev) => new Set(prev).add(vars.positionId));
        setLastError(null);
      },
      onSuccess: (data, vars) => {
        setClosingIds((prev) => { const n = new Set(prev); n.delete(vars.positionId); return n; });
        if (data.status === "STILL_OPEN") {
          setVerifyWarning(`Position ${vars.positionId.substring(0, 10)}… still on Bitunix. Verify on exchange.`);
        } else {
          setVerifyWarning(null);
          toast.success("Position closed — confirmed by Bitunix.");
        }
        client.invalidateQueries({ queryKey: getGetStateQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: unknown, vars) => {
        setClosingIds((prev) => { const n = new Set(prev); n.delete(vars.positionId); return n; });
        setLastError(`Close Error: ${(err as { message?: string })?.message ?? "Unknown error"}`);
      },
    },
  });

  // ---- Set Leverage ----
  const setLevMutation = useSetLeverage({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: (data) => {
        setLeveragePending(null);
        setLeverageConfirmed(data.confirmed ?? null);
        toast.success(`Leverage confirmed: ${data.confirmed ?? data.requested}x`);
        client.invalidateQueries({ queryKey: getGetStateQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: unknown) => {
        setLeveragePending(null);
        setLastError(`Leverage Error: ${(err as { message?: string })?.message ?? "Unknown error"}`);
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
    },
  });

  // ---- Adjust Margin ----
  const adjustMarginMutation = useAdjustMargin({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: (data) => {
        setMarginPos(null);
        setMarginAmount("");
        toast.success(`Margin adjusted — confirmed: ${data.confirmedMargin ?? "updated"}`);
        client.invalidateQueries({ queryKey: getGetStateQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: unknown) => {
        setLastError(`Margin Error: ${(err as { message?: string })?.message ?? "Unknown error"}`);
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
    },
  });

  // ---- Trade (direct fetch — not in generated client) ----
  const executeTrade = useMutation({
    mutationFn: async ({ direction, qty }: { direction: "long" | "short"; qty: string }) => {
      const res = await fetch(`/api/trade/${direction}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-key": token },
        body: JSON.stringify({ amount: qty }),
      });
      const json = await res.json() as { error?: string; ok?: boolean };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      return json;
    },
    onMutate: () => { setIsTrading(true); setLastError(null); },
    onSuccess: (_, vars) => {
      toast.success(`${vars.direction === "long" ? "Long" : "Short"} position opened`);
      client.invalidateQueries({ queryKey: getGetStateQueryKey() });
      client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
    },
    onError: (err: unknown) => {
      const msg = (err as { message?: string })?.message ?? "Unknown error";
      setLastError(msg.includes("409") ? "CLOSE CURRENT POSITION FIRST" : `Trade Error: ${msg}`);
    },
    onSettled: () => setIsTrading(false),
  });

  const handleTrade = (direction: "long" | "short") => {
    const val = parseFloat(amount);
    if (isNaN(val) || val <= 0) { setLastError("Enter a valid positive amount"); return; }
    executeTrade.mutate({ direction, qty: amount });
  };

  const handleSetLeverage = (lev: number) => {
    setLeveragePending(lev);
    setLeverageConfirmed(null);
    setLevMutation.mutate({ data: { leverage: lev as 67 | 77 | 81 | 85 } });
  };

  const handleMarginSubmit = () => {
    if (!marginPos) return;
    const val = parseFloat(marginAmount);
    if (isNaN(val) || val <= 0) { setLastError("Enter a positive amount"); return; }
    const signed = marginDirection === "reduce" ? String(-val) : String(val);
    adjustMarginMutation.mutate({
      positionId: marginPos.positionId,
      data: { amount: signed, side: marginPos.side },
    });
  };

  const positions = stateData?.positions ?? [];
  const openCount = stateData?.count ?? 0;
  const confirmedLeverage = stateData?.leverage ?? null;
  const marginMode = stateData?.marginMode ?? null;
  const positionMode = stateData?.positionMode ?? null;
  const isExecuting = killAll.isPending || isTrading || closingIds.size > 0 || setLevMutation.isPending;
  const hasPositions = openCount > 0;
  const isTradeDisabled = isTrading || hasPositions || !amount.trim();

  const isConnected = stateData != null;

  let statusText = "READY";
  let statusColor = isConnected ? "text-green-500" : "text-[#888]";
  let statusBorder = isConnected ? "border-green-500/50" : "border-[#333]";
  let statusBg = isConnected ? "bg-green-500/5" : "bg-transparent";

  if (lastError) {
    statusText = "ERROR";
    statusColor = "text-red-500";
    statusBorder = "border-red-500";
    statusBg = "bg-red-500/10";
  } else if (isExecuting) {
    statusText = "EXECUTING";
    statusColor = "text-amber-500";
    statusBorder = "border-amber-500";
    statusBg = "bg-amber-500/10 animate-pulse";
  } else if (hasPositions) {
    statusText = `${openCount} OPEN`;
    statusColor = "text-amber-500";
    statusBorder = "border-amber-500";
    statusBg = "bg-amber-500/10";
  }

  return (
    <div className="min-h-[100dvh] bg-[#0a0a0a] text-[#e5e5e5] flex flex-col font-mono selection:bg-white/20">
      {/* Header */}
      <header className="flex-none p-4 flex items-center justify-between border-b border-[#333] bg-[#0a0a0a] sticky top-0 z-10">
        <div className="flex items-center gap-3">
          <Terminal className="h-5 w-5 text-[#888]" />
          <span className="font-bold tracking-widest text-sm text-white">BTCUSDT Control</span>
        </div>
        <div className="bg-[#333] text-[10px] font-bold px-2 py-1 rounded tracking-widest text-[#888]">
          ISOLATED FUTURES
        </div>
      </header>

      <main className="flex-1 flex flex-col p-4 gap-6 max-w-xl mx-auto w-full">

        {/* Status Row */}
        <div className="flex items-center gap-3">
          <div className={`px-4 py-2 border rounded font-bold tracking-widest text-sm ${statusColor} ${statusBorder} ${statusBg} flex-1 text-center`}>
            {statusText}
          </div>
          {positionMode && (
            <div className={`px-3 py-2 border rounded font-bold tracking-widest text-xs whitespace-nowrap ${
              positionMode === "UNKNOWN"
                ? "border-amber-500 text-amber-500 bg-amber-500/10"
                : "border-[#333] text-[#888]"
            }`}>
              MODE: {positionMode}
            </div>
          )}
        </div>

        {/* Verify Warning */}
        {verifyWarning && (
          <div className="bg-amber-500/10 border border-amber-500 text-amber-400 p-3 rounded text-xs font-bold flex justify-between items-start gap-2 break-all tracking-wide">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>VERIFY: {verifyWarning}</span>
            </div>
            <button onClick={() => setVerifyWarning(null)} className="p-1 hover:bg-amber-500/20 rounded shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Leverage Selector */}
        <div className="space-y-2">
          <label className="text-xs font-bold tracking-widest text-[#888]">LEVERAGE</label>
          <div className="grid grid-cols-4 gap-2">
            {ALLOWED_LEVERAGES.map((lev) => {
              const isActive = lev === confirmedLeverage;
              const isPending = lev === leveragePending;
              const isJustConfirmed = lev === leverageConfirmed;
              return (
                <button
                  key={lev}
                  disabled={setLevMutation.isPending}
                  onClick={() => handleSetLeverage(lev)}
                  className={`h-12 font-bold tracking-widest text-sm rounded border transition-colors ${
                    isPending
                      ? "border-amber-500 text-amber-500 bg-amber-500/10 animate-pulse"
                      : isJustConfirmed
                      ? "border-green-500 text-green-400 bg-green-500/10"
                      : isActive
                      ? "border-white text-white bg-white/10"
                      : "border-[#333] text-[#888] hover:border-[#666] hover:text-[#ccc]"
                  } disabled:cursor-not-allowed`}
                >
                  {isPending ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : `${lev}x`}
                </button>
              );
            })}
          </div>
          {leverageConfirmed && (
            <p className="text-[10px] text-green-500 tracking-wider text-center">
              ✓ CONFIRMED {leverageConfirmed}x
            </p>
          )}
        </div>

        {/* Amount Input */}
        <div className="space-y-2">
          <label className="text-xs font-bold tracking-widest text-[#888]">QTY (BTC)</label>
          <Input
            type="text"
            placeholder="0.001"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="h-16 text-2xl font-mono tracking-widest border-[#333] bg-[#111] text-white focus-visible:ring-1 focus-visible:ring-[#666] focus-visible:ring-offset-0 placeholder:text-[#444]"
          />
          <p className="text-[10px] text-[#555] tracking-wider">
            Leverage target: {confirmedLeverage ? `${confirmedLeverage}x` : "—"} · Symbol: BTCUSDT
          </p>
        </div>

        {/* Entry Buttons */}
        <div className="space-y-2">
          <div className="flex gap-3">
            <button
              disabled={isTradeDisabled}
              onClick={() => handleTrade("long")}
              className={`flex-1 h-14 font-bold tracking-widest text-sm uppercase rounded border transition-colors ${
                isTradeDisabled
                  ? "bg-[#1a1a1a] text-[#555] border-[#2a2a2a] cursor-not-allowed"
                  : "bg-[#16a34a] text-white border-[#15803d] hover:bg-[#15803d] active:scale-[0.98]"
              }`}
            >
              {executeTrade.isPending && executeTrade.variables?.direction === "long"
                ? <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                : `OPEN LONG${confirmedLeverage ? ` ${confirmedLeverage}x` : ""}`}
            </button>
            <button
              disabled={isTradeDisabled}
              onClick={() => handleTrade("short")}
              className={`flex-1 h-14 font-bold tracking-widest text-sm uppercase rounded border transition-colors ${
                isTradeDisabled
                  ? "bg-[#1a1a1a] text-[#555] border-[#2a2a2a] cursor-not-allowed"
                  : "bg-[#dc2626] text-white border-[#b91c1c] hover:bg-[#b91c1c] active:scale-[0.98]"
              }`}
            >
              {executeTrade.isPending && executeTrade.variables?.direction === "short"
                ? <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                : `OPEN SHORT${confirmedLeverage ? ` ${confirmedLeverage}x` : ""}`}
            </button>
          </div>
          {hasPositions && (
            <p className="text-center text-xs font-bold text-amber-500 tracking-widest mt-2">
              CLOSE CURRENT POSITION FIRST
            </p>
          )}
        </div>

        {/* Global Error */}
        {lastError && (
          <div className="bg-red-500/10 border border-red-500/30 text-red-500 p-3 rounded text-sm font-bold flex justify-between items-center break-all">
            <span>ERR: {lastError}</span>
            <button onClick={() => setLastError(null)} className="p-1 hover:bg-red-500/20 rounded">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Position Cards — always visible */}
        <div className="space-y-3 mt-2">
          <h3 className="text-xs font-bold tracking-widest text-[#888]">OPEN POSITIONS</h3>
          {!hasPositions ? (
            <div className="border border-[#222] rounded bg-[#111] p-4 text-center text-[#555] text-xs font-bold tracking-widest">
              {stateData == null ? "LOADING..." : "FLAT — NO OPEN POSITIONS"}
            </div>
          ) : (
            <div className="space-y-3">
              {positions.map((pos) => {
                const isLong = pos.side.toUpperCase() === "LONG";
                const pnl = parseFloat(pos.unrealisedPnl || "0");
                const isPnlPositive = pnl >= 0;
                const isClosing = closingIds.has(pos.positionId);
                const isIsolated = (pos.marginMode ?? "").toUpperCase().includes("ISOL");

                return (
                  <div key={pos.positionId} className="border border-[#333] rounded bg-[#111] p-4 flex flex-col gap-3">
                    <div className="flex justify-between items-center border-b border-[#222] pb-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xl text-white">{pos.symbol}</span>
                        <span className={`text-xs px-2 py-0.5 rounded font-bold tracking-widest ${isLong ? "bg-[#16a34a]/20 text-[#4ade80]" : "bg-[#dc2626]/20 text-[#f87171]"}`}>
                          {pos.side.toUpperCase()}
                        </span>
                        {pos.marginMode && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded border border-[#333] text-[#666] tracking-widest font-bold">
                            {pos.marginMode.toUpperCase()}
                          </span>
                        )}
                      </div>
                      <button
                        disabled={isClosing || isExecuting}
                        onClick={() => closePosition.mutate({ positionId: pos.positionId })}
                        className="text-xs font-bold tracking-widest px-4 py-2 border border-[#333] rounded hover:bg-[#333] disabled:opacity-50 transition-colors"
                      >
                        {isClosing ? "..." : "CLOSE"}
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-y-2 text-sm">
                      <div className="flex flex-col">
                        <span className="text-[#666] text-[10px] tracking-widest">SIZE</span>
                        <span className="font-bold">{pos.qty}</span>
                      </div>
                      <div className="flex flex-col text-right">
                        <span className="text-[#666] text-[10px] tracking-widest">PNL</span>
                        <span className={`font-bold ${isPnlPositive ? "text-[#4ade80]" : "text-[#f87171]"}`}>
                          {isPnlPositive ? "+" : ""}{pnl.toFixed(5)}
                        </span>
                      </div>
                      {pos.entryPrice && (
                        <div className="flex flex-col">
                          <span className="text-[#666] text-[10px] tracking-widest">ENTRY</span>
                          <span className="text-[#ccc]">{pos.entryPrice}</span>
                        </div>
                      )}
                      {pos.margin && (
                        <div className="flex flex-col text-right">
                          <span className="text-[#666] text-[10px] tracking-widest">MARGIN</span>
                          <span className="text-[#ccc]">{pos.margin}</span>
                        </div>
                      )}
                      {pos.liqPrice && (
                        <div className="flex flex-col col-span-2">
                          <span className="text-[#666] text-[10px] tracking-widest">LIQ PRICE</span>
                          <span className="text-amber-500 font-bold">{pos.liqPrice}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex justify-between items-center pt-2 mt-1 border-t border-[#222]">
                      <span className="text-[#444] text-[10px] truncate max-w-[200px]">
                        ID: {pos.positionId.substring(0, 12)}…
                      </span>
                      <div className="flex items-center gap-2">
                        {pos.leverage && (
                          <span className="text-[#888] text-[10px] font-bold">{pos.leverage}x</span>
                        )}
                        {isIsolated && (
                          <button
                            onClick={() => {
                              setMarginPos({ positionId: pos.positionId, side: pos.side, currentMargin: pos.margin ?? "" });
                              setMarginAmount("");
                              setMarginDirection("add");
                            }}
                            className="text-[10px] font-bold tracking-widest px-2 py-1 border border-[#444] rounded hover:bg-[#333] text-[#888] hover:text-white transition-colors"
                          >
                            ADJUST
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Close All Button */}
        <div className="mt-4">
          <button
            onClick={() => setIsConfirmOpen(true)}
            className="w-full h-16 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold tracking-widest text-lg rounded uppercase transition-all active:scale-[0.98] border border-[#7f1d1d] shadow-[0_0_15px_rgba(220,38,38,0.2)]"
          >
            CLOSE ALL NOW
          </button>
        </div>

        {/* Audit Log */}
        <div className="mt-8 border border-[#333] rounded bg-[#111] overflow-hidden">
          <button
            onClick={() => setLogsOpen(!logsOpen)}
            className="w-full p-3 flex justify-between items-center bg-[#1a1a1a] hover:bg-[#222] transition-colors"
          >
            <span className="text-xs font-bold tracking-widest text-[#888]">AUDIT LOG</span>
            {logsOpen ? <ChevronUp className="w-4 h-4 text-[#666]" /> : <ChevronDown className="w-4 h-4 text-[#666]" />}
          </button>
          {logsOpen && (
            <div className="p-3 space-y-2 max-h-48 overflow-y-auto text-[11px] font-mono leading-tight">
              {!logsData?.logs?.length ? (
                <div className="text-[#555] text-center py-2">NO RECORDS</div>
              ) : (
                logsData.logs.slice(0, 10).map((log, i) => (
                  <div key={i} className="flex flex-col border-b border-[#222] pb-2 last:border-0 last:pb-0">
                    <div className="flex gap-2">
                      <span className="text-[#555] shrink-0">{log.ts != null ? format(new Date(log.ts), "HH:mm:ss.SSS") : "—"}</span>
                      <span className="text-[#aaa] font-bold">{log.action}</span>
                      <span className={log.error ? "text-red-500" : "text-[#4ade80]"}>[{log.status}]</span>
                    </div>
                    {log.error && <div className="text-red-500/80 pl-[75px] truncate mt-0.5">ERR: {log.error}</div>}
                    {(log.symbol || log.amount) && !log.error && (
                      <div className="text-[#777] pl-[75px] mt-0.5">
                        {log.symbol} {log.amount} {log.leverageTarget ? `${log.leverageTarget}x` : ""}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Logout */}
        <div className="mt-8 text-center pb-8">
          <button
            onClick={handleLogout}
            className="text-[10px] text-[#555] hover:text-[#aaa] tracking-widest uppercase transition-colors"
          >
            Disconnect Session
          </button>
        </div>
      </main>

      {/* Confirm Close All */}
      <Dialog open={isConfirmOpen} onOpenChange={setIsConfirmOpen}>
        <DialogContent className="border-[#333] bg-[#111] sm:max-w-md font-mono text-[#e5e5e5]">
          <DialogHeader>
            <DialogTitle className="text-red-500 tracking-widest uppercase">Confirm Action</DialogTitle>
            <DialogDescription className="text-[#888] pt-2 font-mono">
              Close all <strong className="text-white">{openCount}</strong> open position(s) immediately?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4 flex gap-3">
            <Button
              variant="outline"
              onClick={() => setIsConfirmOpen(false)}
              disabled={killAll.isPending}
              className="flex-1 font-mono tracking-widest border-[#333] hover:bg-[#222] text-white hover:text-white"
            >
              CANCEL
            </Button>
            <Button
              variant="destructive"
              onClick={() => killAll.mutate()}
              disabled={killAll.isPending}
              className="flex-1 font-mono tracking-widest font-bold bg-red-600 hover:bg-red-700 text-white"
            >
              {killAll.isPending ? "EXECUTING..." : "CONFIRM"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Adjust Margin Modal */}
      <Dialog open={!!marginPos} onOpenChange={(open) => { if (!open) setMarginPos(null); }}>
        <DialogContent className="border-[#333] bg-[#111] sm:max-w-sm font-mono text-[#e5e5e5]">
          <DialogHeader>
            <DialogTitle className="tracking-widest uppercase text-[#e5e5e5]">Adjust Margin</DialogTitle>
            <DialogDescription className="text-[#888] font-mono text-xs pt-1">
              {marginPos?.side.toUpperCase()} · current margin: {marginPos?.currentMargin || "—"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* Add / Reduce toggle */}
            <div className="flex gap-2">
              <button
                onClick={() => setMarginDirection("add")}
                className={`flex-1 h-10 font-bold tracking-widest text-sm rounded border transition-colors ${
                  marginDirection === "add"
                    ? "border-green-500 text-green-400 bg-green-500/10"
                    : "border-[#333] text-[#888] hover:border-[#555]"
                }`}
              >
                + ADD
              </button>
              <button
                onClick={() => setMarginDirection("reduce")}
                className={`flex-1 h-10 font-bold tracking-widest text-sm rounded border transition-colors ${
                  marginDirection === "reduce"
                    ? "border-amber-500 text-amber-400 bg-amber-500/10"
                    : "border-[#333] text-[#888] hover:border-[#555]"
                }`}
              >
                − REDUCE
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-bold tracking-widest text-[#888]">AMOUNT (USDT)</label>
              <Input
                type="text"
                placeholder="100"
                value={marginAmount}
                onChange={(e) => setMarginAmount(e.target.value)}
                className="h-12 text-xl font-mono tracking-widest border-[#333] bg-black/50 text-white"
                autoFocus
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setMarginPos(null)}
              disabled={adjustMarginMutation.isPending}
              className="font-mono tracking-widest border-[#333] hover:bg-[#222] text-white hover:text-white"
            >
              CANCEL
            </Button>
            <Button
              onClick={handleMarginSubmit}
              disabled={adjustMarginMutation.isPending || !marginAmount.trim()}
              className="font-mono tracking-widest font-bold bg-[#333] hover:bg-[#444] text-white border border-[#555]"
            >
              {adjustMarginMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "SUBMIT"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

function AppContent() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);

  useEffect(() => {
    document.documentElement.classList.add("dark");
    setIsAuthenticated(!!localStorage.getItem("killswitch_password"));
  }, []);

  if (isAuthenticated === null) return null;
  if (!isAuthenticated) return <PasswordScreen onAuthenticated={() => setIsAuthenticated(true)} />;
  return <MainApp />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AppContent />
      <Toaster theme="dark" position="top-center" />
    </QueryClientProvider>
  );
}
