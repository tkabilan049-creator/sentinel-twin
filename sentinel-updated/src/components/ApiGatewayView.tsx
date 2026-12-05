import React, { useState } from "react";
import { Activity, AlertCircle, CheckCircle2, Play, RotateCcw, Terminal, Zap } from "lucide-react";
import type { CircuitState, GatewayState } from "../types/sentinel";

interface ApiGatewayViewProps {
  gateway: GatewayState;
  onRefreshState: () => Promise<void>;
  onResetBaseline: () => Promise<void>;
  onNotify: (message: string) => void;
}

interface ProbeSummary {
  status: number;
  latencyMs: number;
  traceId: string;
  path: string;
  upstream: string;
  circuit: string;
  message: string;
  timestamp: string;
}

function circuitBadgeClass(circuit: CircuitState): string {
  if (circuit === "OPEN") return "bg-rose-500/15 text-rose-300 border-rose-500/35";
  if (circuit === "HALF-OPEN") return "bg-amber-500/15 text-amber-300 border-amber-500/35";
  return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
}

export const ApiGatewayView: React.FC<ApiGatewayViewProps> = ({
  gateway,
  onRefreshState,
  onResetBaseline,
  onNotify,
}) => {
  const [method, setMethod] = useState<"POST" | "GET">("POST");
  const [selectedPath, setSelectedPath] = useState<string>("/gateway/checkout");
  const [isSending, setIsSending] = useState(false);
  const [isBursting, setIsBursting] = useState(false);
  const [lastResponse, setLastResponse] = useState<ProbeSummary | null>(null);
  const [burstStats, setBurstStats] = useState<{ ok: number; failed: number; avgMs: number } | null>(null);

  const errorPct =
    gateway.totalRequests > 0
      ? ((gateway.totalErrors / gateway.totalRequests) * 100).toFixed(2)
      : "0.00";

  const sendSingleProbe = async () => {
    setIsSending(true);
    try {
      const resp = await fetch(selectedPath, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify({ orderId: `ord_${Date.now()}`, amount: 49.0 }) : undefined,
      });
      const data = (await resp.json()) as ProbeSummary;
      setLastResponse(data);
      await onRefreshState();
      onNotify(`${method} ${selectedPath} returned HTTP ${data.status} in ${data.latencyMs}ms`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Gateway probe failed");
    } finally {
      setIsSending(false);
    }
  };

  const sendBurst = async () => {
    setIsBursting(true);
    try {
      const promises = Array.from({ length: 10 }, () =>
        fetch(selectedPath, {
          method,
          headers: { "Content-Type": "application/json" },
          body: method === "POST" ? JSON.stringify({ burst: true }) : undefined,
        }).then((r) => r.json() as Promise<ProbeSummary>)
      );
      const results = await Promise.all(promises);
      const ok = results.filter((r) => r.status < 400).length;
      const failed = results.length - ok;
      const avgMs = Math.round(results.reduce((acc, r) => acc + r.latencyMs, 0) / results.length);
      setBurstStats({ ok, failed, avgMs });
      setLastResponse(results[results.length - 1] ?? null);
      await onRefreshState();
      onNotify(`Burst finished: ${ok}/10 passed, ${failed} failed (avg ${avgMs}ms)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Burst probe failed");
    } finally {
      setIsBursting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-amber-200 font-medium">
          DEMO / SIMULATED API GATEWAY — Seeded L7 gateway counters &amp; chaos probes run on an in-memory Express sandbox, separate from real computer telemetry.
        </span>
        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
          SIMULATED SANDBOX
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">GATEWAY NODE &amp; CIRCUIT</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              DEMO
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 mt-1.5">
            <b className="text-xl font-semibold text-white">sentinel-gw-01</b>
            <span className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${circuitBadgeClass(gateway.circuitBreaker)}`}>
              {gateway.circuitBreaker}
            </span>
          </div>
          <span className="text-xs text-[#8B9BB4] block mt-1.5 tabular-nums">
            ap-south-1a/1b · {gateway.appInstances} simulated app workers
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">TOTAL REQUESTS</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SIMULATED
            </span>
          </div>
          <b className="text-2xl font-semibold font-mono text-white block mt-1.5 tabular-nums">
            {gateway.totalRequests.toLocaleString()}
          </b>
          <span className="text-xs text-[#8B9BB4] block mt-1.5">Seeded Express L7 demo gateway counter</span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">GATEWAY 5XX RATE</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SIMULATED
            </span>
          </div>
          <b
            className={`text-2xl font-semibold font-mono block mt-1.5 tabular-nums ${
              gateway.fault !== "none" ? "text-rose-400" : "text-[#3DDC97]"
            }`}
          >
            {errorPct}%
          </b>
          <span className="text-xs text-[#8B9BB4] block mt-1.5 font-mono tabular-nums">
            {gateway.totalErrors.toLocaleString()} simulated upstream errors
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">ACTIVE FAULT INJECTION</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SANDBOX
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 mt-1.5">
            <b className="text-xl font-semibold text-white uppercase font-mono">
              {gateway.fault === "none" ? "NOMINAL" : gateway.fault}
            </b>
            {gateway.fault === "none" ? (
              <CheckCircle2 className="w-5 h-5 text-[#3DDC97]" />
            ) : (
              <AlertCircle className="w-5 h-5 text-rose-400" />
            )}
          </div>
          <span className="text-xs text-[#8B9BB4] block mt-1.5">
            {gateway.fault === "none" ? "All simulated routes passing probes" : "Simulated chaos active on gateway middleware"}
          </span>
        </article>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-4 items-start">
        <div className="space-y-4">
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div>
                <h2 className="text-base font-semibold text-white">Simulated Gateway Route Table</h2>
                <p className="text-xs text-[#8B9BB4] mt-0.5">
                  Click any route to target it in the sandbox HTTP request tester.
                </p>
              </div>
              <span className="text-xs font-mono text-amber-300">EXPRESS DEMO SANDBOX</span>
            </div>

            <div className="hidden sm:grid grid-cols-[64px_1.4fr_1.3fr_80px_76px_95px] gap-3 px-3 py-2 text-[10px] font-medium tracking-wider text-[#6F809B] border-b border-white/[0.07]">
              <span>METHOD</span>
              <span>ROUTE PATH</span>
              <span>UPSTREAM TARGET</span>
              <span>P95</span>
              <span>REQS</span>
              <span>CIRCUIT</span>
            </div>

            <div className="divide-y divide-white/[0.05]">
              {gateway.routes.map((route) => {
                const selected = selectedPath === route.path;
                return (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => {
                      setSelectedPath(route.path);
                      setMethod(route.method);
                    }}
                    className={`w-full grid grid-cols-1 sm:grid-cols-[64px_1.4fr_1.3fr_80px_76px_95px] gap-2 sm:gap-3 px-3 py-3 text-left items-center transition-colors ${
                      selected ? "bg-white/[0.05]" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold w-fit ${
                        route.method === "POST" ? "bg-sky-500/15 text-sky-300" : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {route.method}
                    </span>
                    <span className="font-mono text-xs text-white truncate">{route.path}</span>
                    <span className="font-mono text-[11px] text-[#8B9BB4] truncate">{route.upstream}</span>
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        route.p95LatencyMs > 300 ? "text-rose-400" : "text-white"
                      }`}
                    >
                      {route.p95LatencyMs}ms
                    </span>
                    <span className="font-mono text-xs text-[#B8C5D9] tabular-nums">
                      {route.requests.toLocaleString()}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border w-fit ${circuitBadgeClass(
                        route.circuit
                      )}`}
                    >
                      {route.circuit}
                    </span>
                  </button>
                );
              })}
            </div>
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#3DDC97]" />
                <h2 className="text-sm font-semibold text-white">Live Gateway Access Stream</h2>
              </div>
              <span className="text-[11px] font-mono text-[#6F809B] tabular-nums">
                Most recent {gateway.recentLogs.length} HTTP traces
              </span>
            </div>

            <div className="space-y-1.5 font-mono text-xs bg-[#080D15] border border-white/[0.06] rounded-lg p-3 max-h-[300px] overflow-y-auto">
              {gateway.recentLogs.map((log) => (
                <div
                  key={log.id}
                  className="grid grid-cols-[64px_48px_1.2fr_54px_1.6fr] gap-2.5 py-1.5 border-b border-white/[0.04] last:border-b-0 items-center"
                >
                  <time className="text-[#6F809B] tabular-nums">{log.timestamp}</time>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold text-center tabular-nums ${
                      log.status >= 500
                        ? "bg-rose-500/15 text-rose-300"
                        : log.status >= 400
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-emerald-500/15 text-emerald-300"
                    }`}
                  >
                    {log.status}
                  </span>
                  <span className="text-white truncate">
                    {log.method} {log.path}
                  </span>
                  <span className="text-[#8B9BB4] tabular-nums text-right">{log.latencyMs}ms</span>
                  <span className="text-[#9FB0C7] truncate text-[11px]">{log.message}</span>
                </div>
              ))}
            </div>
          </article>
        </div>

        <aside className="space-y-4">
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-4">
            <div>
              <span className="text-[11px] font-semibold tracking-wider text-[#3DDC97]">LIVE REQUEST RUNNER</span>
              <h2 className="text-base font-semibold text-white mt-1">Test live API Gateway endpoint</h2>
              <p className="text-xs text-[#8B9BB4] mt-0.5">
                Dispatches real HTTP requests to the Express gateway and records upstream status, trace ID, and latency.
              </p>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as "POST" | "GET")}
                  aria-label="HTTP Method"
                  className="rounded-lg border border-white/[0.1] bg-[#080D15] px-2.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#3DDC97]"
                >
                  <option value="POST">POST</option>
                  <option value="GET">GET</option>
                </select>
                <select
                  value={selectedPath}
                  onChange={(e) => setSelectedPath(e.target.value)}
                  aria-label="Gateway Route"
                  className="flex-1 rounded-lg border border-white/[0.1] bg-[#080D15] px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#3DDC97]"
                >
                  <option value="/gateway/checkout">/gateway/checkout</option>
                  <option value="/gateway/orders">/gateway/orders</option>
                  <option value="/gateway/catalog">/gateway/catalog</option>
                  <option value="/gateway/auth/token">/gateway/auth/token</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isSending || isBursting}
                  onClick={() => void sendSingleProbe()}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] disabled:opacity-50 text-[#070B12] transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  {isSending ? "Sending..." : "Send HTTP probe"}
                </button>
                <button
                  type="button"
                  disabled={isSending || isBursting}
                  onClick={() => void sendBurst()}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-50 text-white transition-colors"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-300" />
                  {isBursting ? "Bursting..." : "Burst 10 requests"}
                </button>
              </div>
            </div>

            {burstStats && (
              <div className="rounded-lg border border-white/[0.08] bg-[#080D15] p-3 grid grid-cols-3 gap-2 text-center">
                <div>
                  <span className="text-[10px] text-[#6F809B] block">2XX OK</span>
                  <b className="text-sm font-mono text-[#3DDC97] tabular-nums">{burstStats.ok}</b>
                </div>
                <div>
                  <span className="text-[10px] text-[#6F809B] block">5XX FAIL</span>
                  <b className="text-sm font-mono text-rose-400 tabular-nums">{burstStats.failed}</b>
                </div>
                <div>
                  <span className="text-[10px] text-[#6F809B] block">AVG LAT</span>
                  <b className="text-sm font-mono text-white tabular-nums">{burstStats.avgMs}ms</b>
                </div>
              </div>
            )}

            {lastResponse && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span className="text-[#8B9BB4]">LAST GATEWAY RESPONSE</span>
                  <span className={lastResponse.status >= 400 ? "text-rose-400" : "text-[#3DDC97]"}>
                    HTTP {lastResponse.status} · {lastResponse.latencyMs}ms
                  </span>
                </div>
                <pre className="rounded-lg border border-white/[0.06] bg-[#080D15] p-3 text-[11px] font-mono text-[#C8D4E6] overflow-x-auto">
                  {JSON.stringify(lastResponse, null, 2)}
                </pre>
              </div>
            )}

            {gateway.fault !== "none" && (
              <button
                type="button"
                onClick={() => void onResetBaseline()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.07] text-white transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#3DDC97]" />
                Restore Healthy Gateway
              </button>
            )}
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-[#9FB0C7]">
              <Activity className="w-4 h-4 text-[#3DDC97]" />
              <span>Circuit breakers enforce fail-fast protection across upstream pools.</span>
            </div>
          </article>
        </aside>
      </div>
    </div>
  );
};
