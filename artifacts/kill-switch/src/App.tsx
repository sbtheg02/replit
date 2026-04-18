import React, { useState, useEffect, useCallback } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  useGetPositions,
  useGetLogs,
  useKillAll,
  useClosePosition,
  useTradeLong,
  useTradeShort,
  useSetLeverage,
  useAdjustMargin,
  getGetPositionsQueryKey,
  getGetLogsQueryKey,
} from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Lock, Loader2, X, Terminal, AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";

const VALID_LEVERAGES = [71, 77, 81, 85] as const;
type ValidLeverage = (typeof VALID_LEVERAGES)[number];

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
  },
});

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
          <CardTitle className="text-center text-xl tracking-widest text-[#e5e5e5] uppercase">System Locked</CardTitle>
        </CardHeader>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="password" className="text-xs tracking-wider text-[#888] uppercase">Access Key</label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => { setPassword(e.target.value); setError(""); }}
                className="font-mono text-lg tracking-widest text-center border-[#333] bg-black/50 h-14 text-white"
                autoFocus
                autoComplete="off"
              />
              {error && <p className="text-red-500 text-xs text-center mt-2">{error}</p>}
            </div>
            <Button type="submit" className="w-full h-14 tracking-widest uppercase text-base bg-[#333] text-white hover:bg-[#444] border border-[#444]">
              Initialize
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Margin Modal ────────────────────────────────────────────────────────────

interface MarginModalState {
  positionId: string;
  side: string;
  currentMargin: string;
  marginRate: string;
}

function MarginModal({
  state,
  token,
  onClose,
  onSuccess,
}: {
  state: MarginModalState;
  token: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [tab, setTab] = useState<"ADD" | "REDUCE">("ADD");
  const [amount, setAmount] = useState("");

  const adjustMargin = useAdjustMargin({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: () => {
        toast.success(`Margin ${tab === "ADD" ? "increased" : "reduced"} — refreshing position.`);
        setAmount("");
        onSuccess();
        onClose();
      },
      onError: (err: any) => {
        toast.error(`Margin error: ${err.message || "Unknown error"}`);
      },
    },
  });

  const handleConfirm = () => {
    const val = parseFloat(amount);
    if (isNaN(val) || val <= 0) {
      toast.error("Enter a valid positive USDT amount.");
      return;
    }
    adjustMargin.mutate({
      positionId: state.positionId,
      data: { amount: String(val), type: tab, side: state.side },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="border-[#333] bg-[#111] sm:max-w-sm font-mono text-[#e5e5e5]">
        <DialogHeader>
          <DialogTitle className="tracking-widest uppercase text-sm">Adjust Margin</DialogTitle>
          <DialogDescription className="text-[#666] font-mono text-xs">
            {state.side.toUpperCase()} · Current margin: {state.currentMargin || "—"} USDT
            {state.marginRate ? ` · Rate: ${state.marginRate}` : ""}
          </DialogDescription>
        </DialogHeader>

        {/* Tabs */}
        <div className="flex gap-2 mt-2">
          {(["ADD", "REDUCE"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`flex-1 py-2 text-xs font-bold tracking-widest rounded border transition-colors ${
                tab === t
                  ? t === "ADD"
                    ? "bg-[#16a34a]/20 border-[#16a34a] text-[#4ade80]"
                    : "bg-[#dc2626]/20 border-[#dc2626] text-[#f87171]"
                  : "bg-transparent border-[#333] text-[#555]"
              }`}
            >
              {t === "ADD" ? "INCREASE" : "REDUCE"}
            </button>
          ))}
        </div>

        {/* Amount input */}
        <div className="space-y-1 mt-3">
          <label className="text-[10px] tracking-widest text-[#666] uppercase">Amount (USDT)</label>
          <div className="relative">
            <Input
              type="text"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="h-14 text-xl font-mono tracking-widest border-[#333] bg-black/50 text-white pr-16 focus-visible:ring-1 focus-visible:ring-[#666] focus-visible:ring-offset-0 placeholder:text-[#333]"
              autoFocus
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[#555] text-xs font-bold tracking-widest">USDT</span>
          </div>
        </div>

        <DialogFooter className="mt-4 flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={adjustMargin.isPending}
            className="flex-1 font-mono tracking-widest border-[#333] hover:bg-[#222] text-white hover:text-white"
          >
            CANCEL
          </Button>
          <Button
            type="button"
            onClick={handleConfirm}
            disabled={adjustMargin.isPending || !amount.trim()}
            className={`flex-1 font-mono tracking-widest font-bold ${
              tab === "ADD"
                ? "bg-[#16a34a] hover:bg-[#15803d] text-white border-[#15803d]"
                : "bg-[#dc2626] hover:bg-[#b91c1c] text-white border-[#b91c1c]"
            }`}
          >
            {adjustMargin.isPending ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "CONFIRM"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main App ────────────────────────────────────────────────────────────────

function MainApp() {
  const client = useQueryClient();
  const token = localStorage.getItem("killswitch_password") || "";

  const [amount, setAmount] = useState("");
  const [selectedLeverage, setSelectedLeverage] = useState<ValidLeverage>(81);
  const [isSettingLev, setIsSettingLev] = useState(false);
  const [closingIds, setClosingIds] = useState<Set<string>>(new Set());
  const [isTrading, setIsTrading] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [verifyWarning, setVerifyWarning] = useState<string | null>(null);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(true);
  const [marginModal, setMarginModal] = useState<MarginModalState | null>(null);

  useEffect(() => {
    if (!lastError) return;
    const timer = setTimeout(() => setLastError(null), 10000);
    return () => clearTimeout(timer);
  }, [lastError]);

  useEffect(() => {
    if (!verifyWarning) return;
    const timer = setTimeout(() => setVerifyWarning(null), 30000);
    return () => clearTimeout(timer);
  }, [verifyWarning]);

  const { data: positionsData, isError: isPositionsError, error: positionsError } = useGetPositions({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetPositionsQueryKey(),
      refetchInterval: 5000,
    },
  });

  const { data: logsData } = useGetLogs({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetLogsQueryKey(),
      refetchInterval: 30000,
    },
  });

  const handleLogout = useCallback(() => {
    localStorage.removeItem("killswitch_password");
    window.location.reload();
  }, []);

  useEffect(() => {
    if (isPositionsError) {
      const errMsg = (positionsError as any)?.message?.toLowerCase() || "";
      if (errMsg.includes("unauthorized") || errMsg.includes("401") || errMsg.includes("forbidden") || errMsg.includes("403")) {
        handleLogout();
      }
    }
  }, [isPositionsError, positionsError, handleLogout]);

  // Leverage — standalone setter
  const setLevHook = useSetLeverage({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: (data) => {
        toast.success(`Leverage set to ${data.leverage}x on exchange.`);
      },
      onError: (err: any) => {
        setLastError(`Leverage error: ${err.message || "Unknown error"}`);
      },
      onSettled: () => setIsSettingLev(false),
    },
  });

  const handleSetLeverage = (lev: ValidLeverage) => {
    setSelectedLeverage(lev);
    setIsSettingLev(true);
    setLevHook.mutate({ data: { leverage: lev } });
  };

  // Kill all
  const killAll = useKillAll({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: (data) => {
        setIsConfirmOpen(false);
        setLastError(null);
        if (data.status === "STILL_OPEN") {
          setVerifyWarning(`STILL OPEN — Bitunix reports ${data.remaining ?? "unknown"} position(s) remaining. Verify on exchange directly.`);
        } else {
          setVerifyWarning(null);
          toast.success("All positions closed — confirmed flat by Bitunix.");
        }
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any) => {
        setIsConfirmOpen(false);
        setLastError(`Close All Error: ${err.message || "Unknown error"}`);
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
    },
  });

  // Close single position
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
          setVerifyWarning(`Position ${vars.positionId.substring(0, 10)}... still appears on Bitunix. Verify on exchange.`);
        } else {
          setVerifyWarning(null);
          toast.success("Position closed — confirmed by Bitunix.");
        }
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any, vars) => {
        setClosingIds((prev) => { const n = new Set(prev); n.delete(vars.positionId); return n; });
        setLastError(`Close Error: ${err.message || "Unknown error"}`);
      },
    },
  });

  // Open Long
  const tradeLong = useTradeLong({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: () => { setIsTrading(true); setLastError(null); },
      onSuccess: () => {
        toast.success(`Long opened at ${selectedLeverage}x`);
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any) => {
        const msg = err.message || "Unknown error";
        setLastError(msg.includes("409") ? "CLOSE CURRENT POSITION FIRST" : `Trade Error: ${msg}`);
      },
      onSettled: () => setIsTrading(false),
    },
  });

  // Open Short
  const tradeShort = useTradeShort({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: () => { setIsTrading(true); setLastError(null); },
      onSuccess: () => {
        toast.success(`Short opened at ${selectedLeverage}x`);
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any) => {
        const msg = err.message || "Unknown error";
        setLastError(msg.includes("409") ? "CLOSE CURRENT POSITION FIRST" : `Trade Error: ${msg}`);
      },
      onSettled: () => setIsTrading(false),
    },
  });

  const handleTrade = (side: "long" | "short") => {
    const val = parseFloat(amount);
    if (isNaN(val) || val <= 0) { setLastError("Enter a valid positive BTC quantity"); return; }
    const body = { amount, leverage: selectedLeverage };
    if (side === "long") tradeLong.mutate({ data: body });
    else tradeShort.mutate({ data: body });
  };

  const openCount = positionsData?.count ?? 0;
  const isExecuting = killAll.isPending || isTrading || closingIds.size > 0;
  const hasPositions = openCount > 0;

  let statusText = "READY";
  let statusColor = "text-[#888]";
  let statusBorder = "border-[#333]";
  let statusBg = "bg-transparent";
  if (lastError) { statusText = "ERROR"; statusColor = "text-red-500"; statusBorder = "border-red-500"; statusBg = "bg-red-500/10"; }
  else if (isExecuting) { statusText = "EXECUTING"; statusColor = "text-amber-500"; statusBorder = "border-amber-500"; statusBg = "bg-amber-500/10 animate-pulse"; }
  else if (hasPositions) { statusText = `${openCount} OPEN`; statusColor = "text-amber-500"; statusBorder = "border-amber-500"; statusBg = "bg-amber-500/10"; }

  const isTradeDisabled = isTrading || hasPositions || !amount.trim();

  return (
    <div className="min-h-[100dvh] bg-[#0a0a0a] text-[#e5e5e5] flex flex-col font-mono selection:bg-white/20">
      {/* Header */}
      <header className="flex-none p-4 flex items-center justify-between border-b border-[#333] bg-[#0a0a0a] sticky top-0 z-10">
        <div className="flex items-center gap-3">
          <Terminal className="h-5 w-5 text-[#888]" />
          <span className="font-bold tracking-widest text-sm text-white">BTCUSDT Control</span>
        </div>
        <div className="bg-[#333] text-[10px] font-bold px-2 py-1 rounded tracking-widest">
          ISOLATED FUTURES
        </div>
      </header>

      <main className="flex-1 flex flex-col p-4 gap-5 max-w-xl mx-auto w-full">

        {/* Status Row */}
        <div className="flex items-center gap-3 mt-1">
          <div className={`px-4 py-2 border rounded font-bold tracking-widest text-sm ${statusColor} ${statusBorder} ${statusBg} flex-1 text-center`}>
            {statusText}
          </div>
          {positionsData?.positionMode && (
            <div className={`px-3 py-2 border rounded font-bold tracking-widest text-xs whitespace-nowrap ${
              positionsData.positionMode === "UNKNOWN"
                ? "border-amber-500 text-amber-500 bg-amber-500/10"
                : "border-[#333] text-[#888]"
            }`}>
              {positionsData.positionMode}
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

        {/* ── Leverage Selection ─────────────────────────────────── */}
        <div className="space-y-2">
          <label className="text-xs font-bold tracking-widest text-[#888]">LEVERAGE</label>
          <div className="grid grid-cols-4 gap-2">
            {VALID_LEVERAGES.map((lev) => {
              const isSelected = selectedLeverage === lev;
              return (
                <button
                  key={lev}
                  disabled={isSettingLev || isExecuting}
                  onClick={() => handleSetLeverage(lev)}
                  className={`h-10 text-sm font-bold tracking-wider rounded border transition-colors ${
                    isSelected
                      ? "bg-white text-black border-white"
                      : "bg-transparent text-[#888] border-[#333] hover:border-[#666] hover:text-[#ccc]"
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  {isSettingLev && isSelected
                    ? <Loader2 className="w-3 h-3 animate-spin mx-auto" />
                    : `${lev}x`}
                </button>
              );
            })}
          </div>
        </div>

        {/* ── Qty Input ─────────────────────────────────────────── */}
        <div className="space-y-2">
          <label className="text-xs font-bold tracking-widest text-[#888]">QTY (BTC)</label>
          <div className="relative">
            <Input
              type="text"
              inputMode="decimal"
              placeholder="0.001"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="h-16 text-2xl font-mono tracking-widest border-[#333] bg-[#111] text-white pr-14 focus-visible:ring-1 focus-visible:ring-[#666] focus-visible:ring-offset-0 placeholder:text-[#444]"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[#555] text-xs font-bold">BTC</span>
          </div>
        </div>

        {/* ── Entry Buttons ─────────────────────────────────────── */}
        <div className="space-y-2">
          <div className="flex gap-3">
            <button
              disabled={isTradeDisabled}
              onClick={() => handleTrade("long")}
              className={`flex-1 h-14 font-bold tracking-widest text-sm uppercase rounded transition-colors ${
                isTradeDisabled
                  ? "bg-[#222] text-[#555] border border-[#333] cursor-not-allowed"
                  : "bg-[#16a34a] text-white border border-[#15803d] hover:bg-[#15803d] active:scale-[0.98]"
              }`}
            >
              {tradeLong.isPending ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : `OPEN LONG ${selectedLeverage}x`}
            </button>
            <button
              disabled={isTradeDisabled}
              onClick={() => handleTrade("short")}
              className={`flex-1 h-14 font-bold tracking-widest text-sm uppercase rounded transition-colors ${
                isTradeDisabled
                  ? "bg-[#222] text-[#555] border border-[#333] cursor-not-allowed"
                  : "bg-[#dc2626] text-white border border-[#b91c1c] hover:bg-[#b91c1c] active:scale-[0.98]"
              }`}
            >
              {tradeShort.isPending ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : `OPEN SHORT ${selectedLeverage}x`}
            </button>
          </div>
          {hasPositions && (
            <p className="text-center text-xs font-bold text-amber-500 tracking-widest">
              CLOSE CURRENT POSITION FIRST
            </p>
          )}
        </div>

        {/* ── Error Banner ──────────────────────────────────────── */}
        {lastError && (
          <div className="bg-red-500/10 border border-red-500/30 text-red-500 p-3 rounded text-sm font-bold flex justify-between items-center break-all">
            <span>ERR: {lastError}</span>
            <button onClick={() => setLastError(null)} className="p-1 hover:bg-red-500/20 rounded shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* ── Open Positions ────────────────────────────────────── */}
        {hasPositions && (
          <div className="space-y-3">
            <h3 className="text-xs font-bold tracking-widest text-[#888]">OPEN POSITIONS</h3>
            <div className="space-y-3">
              {positionsData?.positions?.map((pos) => {
                const isLong = pos.side.toUpperCase() === "LONG";
                const pnl = parseFloat(pos.unrealisedPnl || "0");
                const isPnlPositive = pnl >= 0;
                const isClosing = closingIds.has(pos.positionId);

                return (
                  <div key={pos.positionId} className="border border-[#333] rounded bg-[#111] p-4 flex flex-col gap-3">
                    {/* Top row: symbol + side + close button */}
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
                        className="text-xs font-bold tracking-widest px-4 py-2 border border-[#444] rounded hover:bg-[#333] disabled:opacity-50 transition-colors"
                      >
                        {isClosing ? "..." : "CLOSE"}
                      </button>
                    </div>

                    {/* Data grid */}
                    <div className="grid grid-cols-2 gap-y-2 text-sm">
                      <div className="flex flex-col">
                        <span className="text-[#666] text-[10px] tracking-widest">SIZE (BTC)</span>
                        <span className="font-bold">{pos.size || pos.qty}</span>
                      </div>
                      <div className="flex flex-col text-right">
                        <span className="text-[#666] text-[10px] tracking-widest">PNL (USDT)</span>
                        <span className={`font-bold ${isPnlPositive ? "text-[#4ade80]" : "text-[#f87171]"}`}>
                          {isPnlPositive ? "+" : ""}{pnl.toFixed(4)}
                        </span>
                      </div>
                      {pos.entryPrice && (
                        <div className="flex flex-col">
                          <span className="text-[#666] text-[10px] tracking-widest">ENTRY (USDT)</span>
                          <span className="text-[#ccc]">{pos.entryPrice}</span>
                        </div>
                      )}
                      {pos.margin && (
                        <div className="flex flex-col text-right">
                          <span className="text-[#666] text-[10px] tracking-widest">MARGIN (USDT)</span>
                          <span className="text-[#ccc]">{pos.margin}</span>
                        </div>
                      )}
                      {pos.liqPrice && (
                        <div className="flex flex-col col-span-2">
                          <span className="text-[#666] text-[10px] tracking-widest">LIQ PRICE (USDT)</span>
                          <span className="text-amber-500 font-bold">{pos.liqPrice}</span>
                        </div>
                      )}
                    </div>

                    {/* Footer: ID + leverage + adjust margin button */}
                    <div className="flex justify-between items-center pt-2 border-t border-[#222] gap-2">
                      <span className="text-[#444] text-[10px] truncate max-w-[120px]">
                        ID: {pos.positionId.substring(0, 10)}…
                      </span>
                      {pos.leverage && (
                        <span className="text-[#888] text-[10px] font-bold shrink-0">{pos.leverage}x</span>
                      )}
                      <button
                        disabled={isExecuting}
                        onClick={() => setMarginModal({
                          positionId: pos.positionId,
                          side: pos.side,
                          currentMargin: pos.margin || "",
                          marginRate: (pos as any).marginRate || "",
                        })}
                        className="text-[10px] font-bold tracking-widest px-3 py-1.5 border border-[#333] rounded hover:bg-[#222] disabled:opacity-40 transition-colors shrink-0"
                      >
                        ADJUST MARGIN
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Close All ─────────────────────────────────────────── */}
        <div className="mt-2">
          <button
            onClick={() => setIsConfirmOpen(true)}
            className="w-full h-16 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold tracking-widest text-lg rounded uppercase transition-all active:scale-[0.98] border border-[#7f1d1d] shadow-[0_0_15px_rgba(220,38,38,0.2)]"
          >
            CLOSE ALL NOW
          </button>
        </div>

        {/* ── Audit Log ─────────────────────────────────────────── */}
        <div className="mt-4 border border-[#333] rounded bg-[#111] overflow-hidden">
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
                logsData.logs.slice(0, 5).map((log, i) => (
                  <div key={i} className="flex flex-col border-b border-[#222] pb-2 last:border-0 last:pb-0">
                    <div className="flex gap-2">
                      <span className="text-[#555] shrink-0">{format(new Date(log.ts), "HH:mm:ss.SSS")}</span>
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
        <div className="mt-6 text-center pb-8">
          <button
            onClick={() => { localStorage.removeItem("killswitch_password"); window.location.reload(); }}
            className="text-[10px] text-[#555] hover:text-[#aaa] tracking-widest uppercase transition-colors"
          >
            Disconnect Session
          </button>
        </div>
      </main>

      {/* ── Close All Confirmation Dialog ─────────────────────── */}
      <Dialog open={isConfirmOpen} onOpenChange={setIsConfirmOpen}>
        <DialogContent className="border-[#333] bg-[#111] sm:max-w-md font-mono text-[#e5e5e5]">
          <DialogHeader>
            <DialogTitle className="text-red-500 tracking-widest uppercase">Confirm Action</DialogTitle>
            <DialogDescription className="text-[#888] pt-2 font-mono">
              Close all <strong className="text-white">{openCount}</strong> open position{openCount !== 1 ? "s" : ""} immediately?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4 flex gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsConfirmOpen(false)}
              disabled={killAll.isPending}
              className="flex-1 font-mono tracking-widest border-[#333] hover:bg-[#222] text-white hover:text-white"
            >
              CANCEL
            </Button>
            <Button
              type="button"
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

      {/* ── Margin Modal ──────────────────────────────────────── */}
      {marginModal && (
        <MarginModal
          state={marginModal}
          token={token}
          onClose={() => setMarginModal(null)}
          onSuccess={() => {
            client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
            client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
          }}
        />
      )}
    </div>
  );
}

// ─── App shell ───────────────────────────────────────────────────────────────

function AppContent() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);

  useEffect(() => {
    document.documentElement.classList.add("dark");
    const token = localStorage.getItem("killswitch_password");
    setIsAuthenticated(!!token);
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
