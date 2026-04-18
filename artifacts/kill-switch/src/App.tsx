import React, { useState, useEffect } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { 
  useGetPositions, 
  useGetLogs, 
  useKillAll, 
  useClosePosition,
  getGetPositionsQueryKey, 
  getGetLogsQueryKey 
} from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertCircle, AlertTriangle, CheckCircle2, ShieldAlert, Terminal, XCircle, Power, Lock, Loader2 } from "lucide-react";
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
      setError("PASSWORD REQUIRED");
      return;
    }
    localStorage.setItem("killswitch_password", password.trim());
    onAuthenticated();
  };

  return (
    <div className="min-h-[100dvh] w-full flex items-center justify-center bg-background text-foreground p-4 font-mono">
      <Card className="w-full max-w-sm border-border bg-card">
        <CardHeader className="space-y-2 border-b border-border pb-6">
          <div className="flex items-center justify-center mb-2">
            <Lock className="h-12 w-12 text-muted-foreground" strokeWidth={1.5} />
          </div>
          <CardTitle className="text-center text-xl tracking-widest text-primary uppercase">Authentication Required</CardTitle>
        </CardHeader>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="password" className="text-xs tracking-wider text-muted-foreground uppercase">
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
                className="font-mono text-lg tracking-widest text-center border-border bg-black/50 h-14"
                autoFocus
                autoComplete="off"
              />
              {error && <p className="text-destructive text-xs text-center mt-2">{error}</p>}
            </div>
            <Button type="submit" className="w-full h-14 tracking-widest uppercase text-base" variant="secondary">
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
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [closingIds, setClosingIds] = useState<Set<string>>(new Set());
  
  const token = localStorage.getItem("killswitch_password") || "";

  const { data: positionsData, isError: isPositionsError, error: positionsError } = useGetPositions({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetPositionsQueryKey(),
      refetchInterval: 5000,
    }
  });

  const { data: logsData } = useGetLogs({
    request: { headers: { "x-key": token } },
    query: {
      queryKey: getGetLogsQueryKey(),
      refetchInterval: 10000,
    }
  });

  const killAll = useKillAll({
    request: { headers: { "x-key": token } },
    mutation: {
      onSuccess: () => {
        setIsConfirmOpen(false);
        toast.success("Kill action executed successfully.");
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      },
      onError: (err: any) => {
        toast.error(`Kill action failed: ${err.message || "Unknown error"}`);
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      }
    }
  });

  const closePosition = useClosePosition({
    request: { headers: { "x-key": token } },
    mutation: {
      onMutate: (vars) => {
        setClosingIds(prev => new Set(prev).add(vars.positionId));
      },
      onSuccess: () => {
        toast.success("Position closed successfully.");
      },
      onError: (err: any) => {
        toast.error(`Failed to close position: ${err.message || "Unknown error"}`);
      },
      onSettled: (data, error, vars) => {
        setClosingIds(prev => {
          const next = new Set(prev);
          next.delete(vars.positionId);
          return next;
        });
        client.invalidateQueries({ queryKey: getGetPositionsQueryKey() });
        client.invalidateQueries({ queryKey: getGetLogsQueryKey() });
      }
    }
  });

  const handleLogout = () => {
    localStorage.removeItem("killswitch_password");
    window.location.reload();
  };

  const openCount = positionsData?.count ?? 0;
  const isAnyClosing = closingIds.size > 0;
  const isExecuting = killAll.isPending || isAnyClosing;
  const isError = isPositionsError || killAll.isError || closePosition.isError;
  const lastLog = logsData?.logs?.[0];
  
  // Status Bar Color logic
  let statusText = "SYNCING...";
  let statusColor = "text-muted-foreground";
  let statusBg = "bg-muted/10";
  let StatusIcon = ShieldAlert;
  let iconClass = "h-8 w-8";

  if (isExecuting) {
    statusText = "EXECUTING";
    statusColor = "text-amber-500 animate-pulse";
    statusBg = "bg-amber-500/10 border-amber-500/30";
    StatusIcon = Loader2;
    iconClass += " animate-spin";
  } else if (isError) {
    statusText = "ERROR";
    statusColor = "text-destructive";
    statusBg = "bg-destructive/10 border-destructive/30";
    StatusIcon = XCircle;
  } else if (positionsData) {
    if (openCount === 0) {
      statusText = "READY";
      statusColor = "text-emerald-500";
      statusBg = "bg-emerald-500/10 border-emerald-500/30";
      StatusIcon = CheckCircle2;
    } else {
      statusText = `${openCount} OPEN`;
      statusColor = "text-destructive";
      statusBg = "bg-destructive/10 border-destructive/30";
      StatusIcon = AlertTriangle;
    }
  }

  // Handle Unauthorized error globally here to drop password
  useEffect(() => {
    if (isPositionsError) {
      // Very loose check - usually 401 or 403 indicates auth failure
      const errMsg = (positionsError as any)?.message?.toLowerCase() || "";
      if (errMsg.includes("unauthorized") || errMsg.includes("401") || errMsg.includes("forbidden") || errMsg.includes("403")) {
        handleLogout();
      }
    }
  }, [isPositionsError, positionsError]);

  return (
    <div className="min-h-[100dvh] bg-background text-foreground flex flex-col font-mono">
      {/* HEADER */}
      <header className="flex-none p-4 flex items-center justify-between border-b border-border">
        <div className="flex items-center gap-2">
          <Terminal className="h-5 w-5 text-muted-foreground" />
          <span className="font-bold tracking-widest text-sm text-muted-foreground">BITUNIX SYS</span>
        </div>
        <button 
          onClick={handleLogout}
          className="text-xs text-muted-foreground hover:text-foreground transition-colors tracking-widest"
        >
          LOGOUT
        </button>
      </header>

      <main className="flex-1 flex flex-col p-4 gap-6 max-w-2xl mx-auto w-full">
        {/* STATUS PANEL */}
        <div className={`border rounded-md p-6 flex flex-col items-center justify-center ${statusBg} transition-colors duration-500 relative`}>
          <p className="text-sm tracking-widest mb-2 text-muted-foreground font-semibold">SYSTEM STATUS</p>
          <div className="flex items-center gap-3">
            <StatusIcon className={`${iconClass} ${statusColor}`} />
            <h2 className={`text-4xl font-bold tracking-tight ${statusColor}`}>
              {statusText}
            </h2>
          </div>
          {lastLog && (
            <p className="text-xs text-muted-foreground mt-4 opacity-70">
              Last action: {format(new Date(lastLog.ts), "HH:mm:ss.SSS")}
            </p>
          )}
          {isPositionsError && (
            <p className="text-destructive text-sm mt-2 font-bold flex items-center gap-1">
              <XCircle className="h-4 w-4" /> CONNECTION ERROR
            </p>
          )}
        </div>

        {/* POSITIONS LIST */}
        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-bold tracking-widest text-muted-foreground mb-1">
            OPEN POSITIONS
          </h3>
          {positionsData && openCount === 0 ? (
            <div className="border border-border/50 border-dashed rounded-md p-8 flex items-center justify-center bg-card/30">
              <span className="text-muted-foreground tracking-widest text-sm">NO OPEN POSITIONS</span>
            </div>
          ) : (
            <div className="space-y-2">
              {positionsData?.positions?.map((pos) => {
                const isLong = pos.side.toUpperCase() === "LONG";
                const pnl = parseFloat(pos.unrealisedPnl || "0");
                const isPnlPositive = pnl >= 0;
                const isClosing = closingIds.has(pos.positionId);

                return (
                  <div key={pos.positionId} className="flex items-center justify-between p-3 border border-border rounded-md bg-card">
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm truncate">{pos.symbol}</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-sm font-bold tracking-wider ${isLong ? "bg-emerald-500/20 text-emerald-500" : "bg-destructive/20 text-destructive"}`}>
                          {pos.side.toUpperCase()}
                        </span>
                      </div>
                      <div className="text-xs text-muted-foreground flex items-center gap-3">
                        <span>Sz: <span className="text-foreground">{pos.size}</span></span>
                        <span>EP: <span className="text-foreground">{pos.entryPrice}</span></span>
                      </div>
                      <div className="text-[10px] text-muted-foreground/40 truncate max-w-[150px]" title={pos.positionId}>
                        ID: {pos.positionId}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 pl-2 shrink-0">
                      <div className={`text-sm font-bold text-right w-20 ${isPnlPositive ? 'text-emerald-500' : 'text-destructive'}`}>
                        {isPnlPositive ? '+' : ''}{pnl.toFixed(4)}
                      </div>
                      <Button 
                        variant="outline" 
                        size="sm" 
                        className="font-mono text-xs h-8 border-destructive/30 text-destructive hover:bg-destructive hover:text-destructive-foreground tracking-wider"
                        disabled={isClosing || killAll.isPending}
                        onClick={() => closePosition.mutate({ positionId: pos.positionId })}
                      >
                        {isClosing ? (
                          <span className="flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> CLOSING</span>
                        ) : "CLOSE"}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* KILL BUTTON */}
        <div className="flex-1 flex items-center justify-center py-6">
          <button
            disabled={killAll.isPending || openCount === 0}
            onClick={() => setIsConfirmOpen(true)}
            className={`
              w-full max-w-[280px] aspect-square rounded-full flex flex-col items-center justify-center
              border-4 transition-all duration-200 uppercase tracking-widest font-bold shadow-2xl
              ${killAll.isPending 
                ? 'border-destructive/50 bg-destructive/10 text-destructive animate-pulse' 
                : openCount === 0
                  ? 'border-muted bg-muted/5 text-muted-foreground opacity-50 cursor-not-allowed'
                  : 'border-destructive bg-destructive/10 text-destructive hover:bg-destructive/20 active:scale-95'
              }
            `}
          >
            <Power className="h-14 w-14 mb-3" strokeWidth={2.5} />
            <span className="text-2xl">CLOSE ALL</span>
            <span className="text-lg mt-1 opacity-80">NOW</span>
          </button>
        </div>

        {/* RECENT LOGS */}
        <div className="border border-border rounded-md p-4 bg-card/50">
          <h3 className="text-xs font-bold tracking-widest text-muted-foreground mb-4 flex justify-between items-center">
            <span>ACTION LOG</span>
            <span className="text-[10px] opacity-50">LAST 50</span>
          </h3>
          <div className="space-y-2 overflow-y-auto max-h-48 pr-2">
            {!logsData?.logs?.length ? (
              <p className="text-xs text-muted-foreground opacity-50 text-center py-4">NO RECENT ACTIONS</p>
            ) : (
              logsData.logs.slice(0, 50).map((log, i) => (
                <div key={i} className="flex flex-col sm:flex-row sm:items-center justify-between text-xs border-b border-border/50 pb-2 last:border-0 last:pb-0 gap-1">
                  <span className="text-muted-foreground shrink-0">
                    {format(new Date(log.ts), "HH:mm:ss.SSS")}
                  </span>
                  {log.error ? (
                    <span className="text-destructive font-bold truncate max-w-[300px]" title={log.error}>
                      ERR: {log.error}
                    </span>
                  ) : (
                    <span className="text-emerald-500 font-bold truncate text-right">
                      {log.action === "flash_close_position" ? `CLOSED POS (${log.durationMs}ms)` : `REM: ${log.remaining} (${log.durationMs}ms)`}
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </main>

      {/* CONFIRMATION DIALOG */}
      <Dialog open={isConfirmOpen} onOpenChange={setIsConfirmOpen}>
        <DialogContent className="border-destructive/30 bg-background sm:max-w-[425px] font-mono">
          <DialogHeader>
            <DialogTitle className="text-destructive text-xl tracking-widest uppercase flex items-center gap-2">
              <AlertCircle className="h-6 w-6" />
              Confirm Kill Action
            </DialogTitle>
            <DialogDescription className="text-foreground text-base pt-4">
              This will immediately attempt to market close <strong className="text-destructive">{openCount}</strong> open positions.
              <br/><br/>
              This action cannot be reversed.
            </DialogDescription>
          </DialogHeader>
          
          {killAll.isError && (
            <div className="bg-destructive/10 border border-destructive/30 text-destructive p-3 rounded text-sm mt-2 font-bold break-all">
              ERR: {(killAll.error as any)?.message || "Unknown error"}
            </div>
          )}

          <DialogFooter className="mt-6 sm:justify-between flex-row gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsConfirmOpen(false)}
              disabled={killAll.isPending}
              className="flex-1 font-mono tracking-widest border-border hover:bg-muted"
            >
              CANCEL
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => killAll.mutate()}
              disabled={killAll.isPending}
              className="flex-1 font-mono tracking-widest font-bold"
            >
              {killAll.isPending ? "EXECUTING..." : "EXECUTE"}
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
    // Add dark class to html to force dark mode globally
    document.documentElement.classList.add('dark');
    
    const token = localStorage.getItem("killswitch_password");
    setIsAuthenticated(!!token);
  }, []);

  if (isAuthenticated === null) return null; // loading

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

