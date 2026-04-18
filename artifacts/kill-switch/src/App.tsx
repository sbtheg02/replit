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
  getGetPositionsQueryKey, 
  getGetLogsQueryKey 
} from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Lock, Loader2, X, Terminal, ShieldAlert, CheckCircle2, AlertTriangle, XCircle, Power, ChevronDown, ChevronUp } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";

// Initialize Query Client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

function PasswordScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError("ACCESS KEY REQUIRED");
      return;
    }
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
              <label htmlFor="password" className="text-xs tracking-wider text-[#888] uppercase">
                Access Key
              </label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError("");
                }}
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

  // Auto-clear lastError after 10s
  useEffect(() => {
    if (!lastError) return;
    const timer = setTimeout(() => setLastError(null), 10000);
    return () => clearTimeout(timer);
  }, [lastError]);

  // Auto-clear verifyWarning after 30s
  useEffect(() => {
    if (!verifyWarning) return;
    const timer = setTimeout(() => setVerifyWarning(null), 30000);
    return () => clearTimeout(timer);
  }, [verifyWarning]);

  const { data: positionsData, isError: isPositionsError, error: positionsError } = useGetPositions({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetPositionsQueryKey(),
      // Poll every 5s — Bitunix is the source of truth, never rely on local state
      refetchInterval: 5000,
    }
  });

  const { data: logsData } = useGetLogs({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetLogsQueryKey(),
      refetchInterval: 30000,
    }
  });

  const handleLogout = () => {
    localStorage.removeItem("killswitch_password");
    window.location.reload();
  };

  useEffect(() => {
    if (isPositionsError) {
      const errMsg = (positionsError as any)?.message?.toLowerCase() || "";
      if (errMsg.includes("unauthorized") || errMsg.includes("401") || errMsg.includes("forbidden") || errMsg.includes("403")) {
        handleLogout();
      }
    }
  }, [isPositionsError, positionsError]);

  const killAll = useKillAll({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: (data) => {
        setIsConfirmOpen(false);
        setLastError(null);
        // Backend polls Bitunix and returns status — do not assume closed from button click
        if (data.status === "STILL_OPEN") {
          setVerifyWarning(
            `STILL OPEN — Bitunix reports ${data.remaining ?? "unknown"} position(s) remaining. Verify on exchange directly.`
          );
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
      }
    }
  });

  const closePosition = useClosePosition({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: (vars) => {
        setClosingIds(prev => new Set(prev).add(vars.positionId));
        setLastError(null);
      },
      onSuccess: (data, vars) => {
        setClosingIds(prev => {
          const next = new Set(prev);
          next.delete(vars.positionId);
          return next;
        });
        // Only show success when Bitunix confirms the position is gone
        if (data.status === "STILL_OPEN") {
          setVerifyWarning(
            `Position ${vars.positionId.substring(0, 10)}... still appears on Bitunix. Verify on exchange.`
          );
        } else {
          setVerifyWarning(null);
          toast.success("Position closed — confirmed by Bitunix.");
        }
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any, vars) => {
        setClosingIds(prev => {
          const next = new Set(prev);
          next.delete(vars.positionId);
          return next;
        });
        setLastError(`Close Error: ${err.message || "Unknown error"}`);
      }
    }
  });

  const tradeLong = useTradeLong({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: () => {
        setIsTrading(true);
        setLastError(null);
      },
      onSuccess: () => {
        toast.success("Long position opened");
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any) => {
        const msg = err.message || "Unknown error";
        if (msg.includes("409")) {
          setLastError("CLOSE CURRENT POSITION FIRST");
        } else {
          setLastError(`Trade Error: ${msg}`);
        }
      },
      onSettled: () => {
        setIsTrading(false);
      }
    }
  });

  const tradeShort = useTradeShort({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: () => {
        setIsTrading(true);
        setLastError(null);
      },
      onSuccess: () => {
        toast.success("Short position opened");
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any) => {
        const msg = err.message || "Unknown error";
        if (msg.includes("409")) {
          setLastError("CLOSE CURRENT POSITION FIRST");
        } else {
          setLastError(`Trade Error: ${msg}`);
        }
      },
      onSettled: () => {
        setIsTrading(false);
      }
    }
  });

  const handleTrade = (side: "long" | "short") => {
    const val = parseFloat(amount);
    if (isNaN(val) || val <= 0) {
      setLastError("Enter a valid positive amount");
      return;
    }
    if (side === "long") {
      tradeLong.mutate({ data: { amount } });
    } else {
      tradeShort.mutate({ data: { amount } });
    }
  };

  const openCount = positionsData?.count ?? 0;
  const isExecuting = killAll.isPending || isTrading || closingIds.size > 0;
  const hasPositions = openCount > 0;
  
  let statusText = "READY";
  let statusColor = "text-[#888]";
  let statusBorder = "border-[#333]";
  let statusBg = "bg-transparent";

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

  const isTradeDisabled = isTrading || hasPositions || !amount.trim();

  return (
    <div className="min-h-[100dvh] bg-[#0a0a0a] text-[#e5e5e5] flex flex-col font-mono selection:bg-white/20">
      {/* Header */}
      <header className="flex-none p-4 flex items-center justify-between border-b border-[#333] bg-[#0a0a0a] sticky top-0 z-10">
        <div className="flex items-center gap-3">
          <Terminal className="h-5 w-5 text-[#888]" />
          <span className="font-bold tracking-widest text-sm text-white">BTCUSDT 81x Control</span>
        </div>
        <div className="bg-[#333] text-[10px] font-bold px-2 py-1 rounded tracking-widest">
          ISOLATED FUTURES
        </div>
      </header>

      <main className="flex-1 flex flex-col p-4 gap-6 max-w-xl mx-auto w-full">
        {/* Status Row */}
        <div className="flex items-center gap-3">
          <div className={`px-4 py-2 border rounded font-bold tracking-widest text-sm ${statusColor} ${statusBorder} ${statusBg} flex-1 text-center`}>
            {statusText}
          </div>
          {positionsData?.positionMode && (
            <div className={`px-3 py-2 border rounded font-bold tracking-widest text-xs whitespace-nowrap ${
              positionsData.positionMode === "UNKNOWN" 
                ? "border-amber-500 text-amber-500 bg-amber-500/10" 
                : "border-[#333] text-[#888]"
            }`}>
              MODE: {positionsData.positionMode}
            </div>
          )}
        </div>

        {/* Verification Warning — shown when Bitunix confirms position still open after close attempt */}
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
          <p className="text-[10px] text-[#666] tracking-wider">Leverage target: 81x · Symbol: BTCUSDT</p>
        </div>

        {/* Entry Buttons */}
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
              {tradeLong.isPending ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : "OPEN LONG 81x"}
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
              {tradeShort.isPending ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : "OPEN SHORT 81x"}
            </button>
          </div>
          {hasPositions && (
            <p className="text-center text-xs font-bold text-amber-500 tracking-widest mt-2">
              CLOSE CURRENT POSITION FIRST
            </p>
          )}
        </div>

        {/* Global Error Display */}
        {lastError && (
          <div className="bg-red-500/10 border border-red-500/30 text-red-500 p-3 rounded text-sm font-bold flex justify-between items-center break-all">
            <span>ERR: {lastError}</span>
            <button onClick={() => setLastError(null)} className="p-1 hover:bg-red-500/20 rounded">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Position Card */}
        {hasPositions && (
          <div className="space-y-3 mt-2">
            <h3 className="text-xs font-bold tracking-widest text-[#888]">OPEN POSITIONS</h3>
            <div className="space-y-3">
              {positionsData?.positions?.map((pos) => {
                const isLong = pos.side.toUpperCase() === "LONG";
                const pnl = parseFloat(pos.unrealisedPnl || "0");
                const isPnlPositive = pnl >= 0;
                const isClosing = closingIds.has(pos.positionId);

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
                        <span className="font-bold">{pos.size}</span>
                      </div>
                      <div className="flex flex-col text-right">
                        <span className="text-[#666] text-[10px] tracking-widest">PNL</span>
                        <span className={`font-bold ${isPnlPositive ? 'text-[#4ade80]' : 'text-[#f87171]'}`}>
                          {isPnlPositive ? '+' : ''}{pnl.toFixed(5)}
                        </span>
                      </div>
                      {pos.entryPrice && (
                        <div className="flex flex-col">
                          <span className="text-[#666] text-[10px] tracking-widest">ENTRY</span>
                          <span className="text-[#ccc]">{pos.entryPrice}</span>
                        </div>
                      )}
                      {pos.markPrice && (
                        <div className="flex flex-col text-right">
                          <span className="text-[#666] text-[10px] tracking-widest">MARK</span>
                          <span className="text-[#ccc]">{pos.markPrice}</span>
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
                        ID: {pos.positionId.substring(0, 12)}...
                      </span>
                      {pos.leverage && (
                        <span className="text-[#888] text-[10px] font-bold">{pos.leverage}x</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Close All Button */}
        <div className="mt-4">
          <button
            onClick={() => setIsConfirmOpen(true)}
            className="w-full h-16 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold tracking-widest text-lg rounded uppercase transition-all active:scale-[0.98] border border-[#7f1d1d] shadow-[0_0_15px_rgba(220,38,38,0.2)]"
          >
            CLOSE ALL NOW
          </button>
        </div>

        {/* Audit Log Panel */}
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
                logsData.logs.slice(0, 5).map((log, i) => (
                  <div key={i} className="flex flex-col border-b border-[#222] pb-2 last:border-0 last:pb-0">
                    <div className="flex gap-2">
                      <span className="text-[#555] shrink-0">{format(new Date(log.ts), "HH:mm:ss.SSS")}</span>
                      <span className="text-[#aaa] font-bold">{log.action}</span>
                      <span className={log.error ? "text-red-500" : "text-[#4ade80]"}>
                        [{log.status}]
                      </span>
                    </div>
                    {log.error && <div className="text-red-500/80 pl-[75px] truncate mt-0.5">ERR: {log.error}</div>}
                    {(log.symbol || log.amount) && !log.error && (
                      <div className="text-[#777] pl-[75px] mt-0.5">
                        {log.symbol} {log.amount} {log.leverageTarget ? `${log.leverageTarget}x` : ''}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Logout Link */}
        <div className="mt-8 text-center pb-8">
          <button 
            onClick={handleLogout}
            className="text-[10px] text-[#555] hover:text-[#aaa] tracking-widest uppercase transition-colors"
          >
            Disconnect Session
          </button>
        </div>
      </main>

      {/* Confirmation Dialog */}
      <Dialog open={isConfirmOpen} onOpenChange={setIsConfirmOpen}>
        <DialogContent className="border-[#333] bg-[#111] sm:max-w-md font-mono text-[#e5e5e5]">
          <DialogHeader>
            <DialogTitle className="text-red-500 tracking-widest uppercase">Confirm Action</DialogTitle>
            <DialogDescription className="text-[#888] pt-2 font-mono">
              Close all <strong className="text-white">{openCount}</strong> open positions immediately?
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
    </div>
  );
}

function AppContent() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    const token = localStorage.getItem("killswitch_password");
    setIsAuthenticated(!!token);
  }, []);

  if (isAuthenticated === null) return null;

  if (!isAuthenticated) {
    return <PasswordScreen onAuthenticated={() => setIsAuthenticated(true)} />;
  }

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
