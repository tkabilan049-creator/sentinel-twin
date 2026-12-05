import React, { useMemo } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Cpu,
  Database,
  Globe,
  HardDrive,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  WifiOff,
  Zap,
} from "lucide-react";
import { FAULT_SCENARIOS } from "../data/sentinelBaseline";
import type {
  FaultId,
  GatewayState,
  IncidentRecord,
  MonitoredServer,
  NavTabId,
  NodeId,
  SentinelSettings,
  TelemetrySample,
  TopologyNode,
} from "../types/sentinel";

interface CommandCenterViewProps {
  telemetry: TelemetrySample[];
  gateway: GatewayState;
  incidents: IncidentRecord[];
  activeIncident: IncidentRecord | null;
  nodes: Record<NodeId, TopologyNode>;
  settings: SentinelSettings;
  activeScenario: Exclude<FaultId, "none"> | null;
  liveServers: MonitoredServer[];
  liveEventCount: number;
  liveOpenIncidentCount: number;
  onTriggerScenario: (fault: Exclude<FaultId, "none">) => void;
  onResetBaseline: () => void;
  onNavigate: (tab: NavTabId) => void;
  onSelectIncident: (incidentId: string, navigateTo?: NavTabId) => void;
  onSelectNode: (nodeId: NodeId) => void;
  onOpenAi: (prompt?: string) => void;
}

const SCENARIO_ICONS: Record<Exclude<FaultId, "none">, React.ReactNode> = {
  cpu: <Cpu className="w-4 h-4 text-amber-400" />,
  ram: <HardDrive className="w-4 h-4 text-amber-400" />,
  db: <Database className="w-4 h-4 text-rose-400" />,
  api: <Globe className="w-4 h-4 text-amber-400" />,
  crash: <AlertTriangle className="w-4 h-4 text-rose-400" />,
  net: <WifiOff className="w-4 h-4 text-rose-400" />,
};

export const CommandCenterView: React.FC<CommandCenterViewProps> = ({
  telemetry,
  gateway,
  incidents,
  activeIncident,
  nodes,
  settings,
  activeScenario,
  liveServers,
  liveEventCount,
  liveOpenIncidentCount,
  onTriggerScenario,
  onResetBaseline,
  onNavigate,
  onSelectIncident,
  onSelectNode,
  onOpenAi,
}) => {
  const openIncidents = useMemo(
    () => incidents.filter((item) => item.status === "In progress"),
    [incidents]
  );

  const latest = telemetry[telemetry.length - 1] ?? {
    ts: Date.now(),
    cpu: 41,
    mem: 54,
    rps: 1520,
    p95: 28,
    errorRate: 0.1,
  };

  const peakCpu = useMemo(
    () => Math.max(...telemetry.map((t) => t.cpu), latest.cpu),
    [telemetry, latest.cpu]
  );
  const peakRps = useMemo(
    () => Math.max(...telemetry.map((t) => t.rps), latest.rps),
    [telemetry, latest.rps]
  );

  const healthScore = useMemo(() => {
    const list = Object.values(nodes);
    const crit = list.filter((n) => n.status === "critical").length;
    const warn = list.filter((n) => n.status === "warning").length;
    if (crit === 0 && warn === 0 && openIncidents.length === 0) return 99.8;
    const penalty = crit * 14.5 + warn * 6.2 + openIncidents.length * 4.1;
    return Math.max(24, Number((100 - penalty).toFixed(1)));
  }, [nodes, openIncidents.length]);

  const healthLabel = healthScore >= 95 ? "NOMINAL" : healthScore >= 70 ? "DEGRADED" : "CRITICAL";
  const healthBadgeClass =
    healthScore >= 95
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
      : healthScore >= 70
        ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
        : "bg-rose-500/15 text-rose-300 border-rose-500/30";

  const memGb = ((latest.mem / 100) * 64).toFixed(1);

  const chartPaths = useMemo(() => {
    if (telemetry.length === 0) {
      return { cpu: "", mem: "", rps: "", area: "" };
    }
    const width = 700;
    const height = 165;
    const step = width / Math.max(1, telemetry.length - 1);
    const yCoord = (pct: number) => {
      const clamped = Math.max(0, Math.min(100, pct));
      return Number((145 - (clamped / 100) * 125).toFixed(1));
    };

    const cpuPts = telemetry.map((t, idx) => `${(idx * step).toFixed(1)} ${yCoord(t.cpu)}`);
    const memPts = telemetry.map((t, idx) => `${(idx * step).toFixed(1)} ${yCoord(t.mem)}`);
    const rpsPts = telemetry.map((t, idx) => `${(idx * step).toFixed(1)} ${yCoord((t.rps / 2000) * 100)}`);

    const cpuLine = `M${cpuPts.join(" L")}`;
    return {
      cpu: cpuLine,
      mem: `M${memPts.join(" L")}`,
      rps: `M${rpsPts.join(" L")}`,
      area: `${cpuLine} L${width} ${height} L0 ${height} Z`,
    };
  }, [telemetry]);

  const onlineServers = useMemo(
    () =>
      liveServers.filter((srv) => {
        if (srv.status === "offline" || srv.connection_state === "disconnected") return false;
        const ts = Date.parse(srv.last_seen_at);
        return !Number.isNaN(ts) && Date.now() - ts <= 18_000;
      }),
    [liveServers]
  );
  const primaryRealHost = onlineServers[0] ?? null;
  const lastKnownServer = useMemo(() => {
    let best: MonitoredServer | null = null;
    let bestTs = 0;
    for (const srv of liveServers) {
      const ts = Date.parse(srv.last_seen_at);
      if (!Number.isNaN(ts) && ts > bestTs) {
        bestTs = ts;
        best = srv;
      }
    }
    return best;
  }, [liveServers]);

  const formatHeartbeatClock = (iso?: string | null) => {
    if (!iso) return "--:--:--";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour12: false });
  };

  return (
    <div className="space-y-4">
      <div
        className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-[#0C121C] ${
          onlineServers.length > 0 ? "border-[#3DDC97]/30" : "border-rose-500/30"
        }`}
      >
        <div className="flex items-center gap-3">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              onlineServers.length > 0 ? "bg-[#3DDC97]" : "bg-rose-400"
            }`}
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-xs font-semibold text-white">Real-Time Agent Stream</strong>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                  onlineServers.length > 0
                    ? "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                    : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                }`}
              >
                {onlineServers.length > 0 ? `LIVE · ${onlineServers.length} AGENT ONLINE` : "OFFLINE"}
              </span>
              <span className="text-[11px] font-mono text-[#8B9BB4] tabular-nums">
                · {liveServers.length} registered · {liveEventCount} real events · {liveOpenIncidentCount} correlated open
              </span>
            </div>
            {primaryRealHost ? (
              <p className="text-xs text-[#9FB0C7] font-mono tabular-nums mt-0.5">
                LIVE host <span className="text-white">{primaryRealHost.hostname}</span> ({primaryRealHost.os_name}): CPU{" "}
                <span className="text-[#3DDC97]">{primaryRealHost.latest_metrics?.cpu_percent ?? 0}%</span> · RAM{" "}
                <span className="text-sky-300">{primaryRealHost.latest_metrics?.ram_percent ?? 0}%</span> · Disk{" "}
                <span className="text-white">{primaryRealHost.latest_metrics?.disk_percent ?? 0}%</span> · Procs{" "}
                <span className="text-white">{primaryRealHost.latest_metrics?.process_count ?? 0}</span> · Heartbeat{" "}
                <span className="text-[#3DDC97]">{formatHeartbeatClock(primaryRealHost.last_seen_at)}</span>
              </p>
            ) : (
              <p className="text-xs text-[#8B9BB4] mt-0.5">
                {lastKnownServer ? (
                  <>
                    <span className="text-rose-300 font-mono">
                      Last successful heartbeat: {formatHeartbeatClock(lastKnownServer.last_seen_at)} ({lastKnownServer.hostname})
                    </span>
                    {" · "}Run{" "}
                    <code className="font-mono text-[#3DDC97]">.\scripts\start-windows.ps1 -WithAgent</code> to resume LIVE telemetry.
                  </>
                ) : (
                  <>
                    No Python psutil monitoring agent currently heartbeating. Run{" "}
                    <code className="font-mono text-[#3DDC97]">.\scripts\start-windows.ps1 -WithAgent</code> (or open{" "}
                    <button
                      type="button"
                      onClick={() => onNavigate("live_activity")}
                      className="text-[#3DDC97] hover:underline font-medium"
                    >
                      Live Server Activity
                    </button>
                    ) to stream LIVE host telemetry.
                  </>
                )}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate("live_activity")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12] transition-colors whitespace-nowrap"
        >
          Open Live Server Activity
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {activeIncident && activeIncident.status === "In progress" && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-semibold text-rose-300">{activeIncident.id}</span>
                <span className="text-xs font-semibold text-white">{activeIncident.title}</span>
              </div>
              <p className="text-xs text-rose-200/80">
                Simulated chaos scenario active · {activeIncident.affectedServiceName} ({activeIncident.hostName}) · P95 {activeIncident.metrics.p95LatencyMs}ms
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectIncident(activeIncident.id, "investigation")}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 border border-rose-400/30 transition-colors"
            >
              Inspect AI Diagnosis
            </button>
            <button
              type="button"
              onClick={() => onSelectIncident(activeIncident.id, "recovery")}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12] transition-colors"
            >
              Simulate &amp; Recover
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">MESH HEALTH SCORE</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              DEMO
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 mt-1.5">
            <b className="text-2xl font-semibold font-mono text-white tabular-nums">{healthScore}%</b>
            <span className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${healthBadgeClass}`}>
              {healthLabel}
            </span>
          </div>
          <span className="text-xs text-[#8B9BB4] block mt-1.5">
            {openIncidents.length === 0 ? "5/5 simulated microservices nominal" : `${openIncidents.length} chaos fault active`}
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">GATEWAY THROUGHPUT</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SIMULATED
            </span>
          </div>
          <b className="text-2xl font-semibold font-mono text-white block mt-1.5 tabular-nums">
            {latest.rps.toLocaleString()} rps
          </b>
          <span className="text-xs text-[#8B9BB4] block mt-1.5 tabular-nums">
            Peak {peakRps.toLocaleString()} rps · {gateway.appInstances} simulated workers
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">CLUSTER CPU &amp; MEMORY</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SIMULATED
            </span>
          </div>
          <b
            className={`text-2xl font-semibold font-mono block mt-1.5 tabular-nums ${
              latest.cpu >= settings.cpuThreshold ? "text-rose-400" : "text-white"
            }`}
          >
            {latest.cpu}% / {memGb} GB
          </b>
          <span className="text-xs text-[#8B9BB4] block mt-1.5 tabular-nums">
            Simulated twin cluster · RAM {latest.mem}% of 64 GB
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">GATEWAY P95 LATENCY</span>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              SIMULATED
            </span>
          </div>
          <b
            className={`text-2xl font-semibold font-mono block mt-1.5 tabular-nums ${
              latest.p95 > 300 ? "text-rose-400" : "text-[#3DDC97]"
            }`}
          >
            {latest.p95}ms
          </b>
          <span className="text-xs text-[#8B9BB4] block mt-1.5 tabular-nums">
            Circuit: {gateway.circuitBreaker} · Errors {latest.errorRate}%
          </span>
        </article>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1.6fr_1fr] gap-4 items-start">
        <div className="space-y-4">
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-white">Gateway Sandbox Telemetry Stream</h2>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    DEMO / SIMULATED SANDBOX
                  </span>
                </div>
                <p className="text-xs text-[#8B9BB4] mt-0.5">
                  Rolling 60-sample Gateway Digital Twin chaos testbench · Real host OS metrics live in Server Activity
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-mono">
                <span className="inline-flex items-center gap-1.5 text-[#3DDC97]">
                  <span className="w-2 h-2 rounded-full bg-[#3DDC97]" />
                  CPU {latest.cpu}%
                </span>
                <span className="inline-flex items-center gap-1.5 text-sky-400">
                  <span className="w-2 h-2 rounded-full bg-sky-400" />
                  RAM {latest.mem}%
                </span>
                <span className="inline-flex items-center gap-1.5 text-amber-300">
                  <span className="w-2 h-2 rounded-full bg-amber-300" />
                  RPS {latest.rps}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-3">
              <svg viewBox="0 0 700 170" className="w-full h-44 overflow-visible" role="img" aria-label="Telemetry chart">
                <defs>
                  <linearGradient id="cpuAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3DDC97" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#3DDC97" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {[25, 50, 75, 100].map((pct) => {
                  const y = 145 - (pct / 100) * 125;
                  return (
                    <g key={pct}>
                      <line x1="0" y1={y} x2="700" y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 4" />
                      <text x="4" y={y - 4} fill="#6F809B" fontSize="9" fontFamily="JetBrains Mono, monospace">
                        {pct}%
                      </text>
                    </g>
                  );
                })}
                {chartPaths.area && <path d={chartPaths.area} fill="url(#cpuAreaGrad)" />}
                {chartPaths.rps && <path d={chartPaths.rps} fill="none" stroke="#FBBF24" strokeWidth="1.5" strokeDasharray="4 3" />}
                {chartPaths.mem && <path d={chartPaths.mem} fill="none" stroke="#38BDF8" strokeWidth="1.75" />}
                {chartPaths.cpu && <path d={chartPaths.cpu} fill="none" stroke="#3DDC97" strokeWidth="2.2" />}
              </svg>
            </div>
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-amber-400" />
                  <h2 className="text-base font-semibold text-white">Chaos Simulation Scenarios</h2>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    SANDBOX TESTBENCH
                  </span>
                </div>
                <p className="text-xs text-[#8B9BB4] mt-0.5">
                  Inject synthetic faults into the gateway digital twin to verify Gemini AI diagnosis &amp; recovery probes.
                </p>
              </div>
              <button
                type="button"
                onClick={onResetBaseline}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#3DDC97]" />
                Restore Nominal
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {(Object.values(FAULT_SCENARIOS) as Array<(typeof FAULT_SCENARIOS)[Exclude<FaultId, "none">]>).map(
                (scenario) => {
                  const isActive = activeScenario === scenario.id;
                  return (
                    <button
                      key={scenario.id}
                      type="button"
                      onClick={() => onTriggerScenario(scenario.id)}
                      className={`text-left rounded-lg border p-3 transition-colors ${
                        isActive
                          ? "border-rose-500/50 bg-rose-500/10"
                          : "border-white/[0.08] bg-[#080D15] hover:border-white/20 hover:bg-white/[0.03]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                          {SCENARIO_ICONS[scenario.id]}
                          {scenario.label}
                        </span>
                        <span className="font-mono text-[10px] text-[#6F809B]">{scenario.severity}</span>
                      </div>
                      <p className="text-[11px] text-[#8B9BB4] mt-1.5 leading-snug">{scenario.description}</p>
                    </button>
                  );
                }
              )}
            </div>
          </article>
        </div>

        <aside className="space-y-4">
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">Microservice Mesh Snapshot</h2>
                <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  DEMO
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("twin")}
                className="text-xs font-medium text-[#3DDC97] hover:text-[#6EE7B7] transition-colors"
              >
                Open Digital Twin
              </button>
            </div>
            <div className="space-y-2">
              {Object.values(nodes).map((node) => {
                const dotColor =
                  node.status === "critical"
                    ? "bg-rose-400"
                    : node.status === "warning"
                      ? "bg-amber-400"
                      : "bg-[#3DDC97]";
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => {
                      onSelectNode(node.id);
                      onNavigate("twin");
                    }}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-white/[0.06] bg-[#080D15] hover:bg-white/[0.04] transition-colors text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                      <div className="min-w-0">
                        <span className="text-xs font-semibold text-white block truncate">{node.name}</span>
                        <span className="text-[11px] font-mono text-[#8B9BB4] block truncate">{node.subtitle}</span>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-[#B8C5D9] tabular-nums shrink-0">{node.cpu}% CPU</span>
                  </button>
                );
              })}
            </div>
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">Recent Chaos Incidents</h2>
                <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  SIMULATED
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("incidents")}
                className="text-xs font-medium text-[#3DDC97] hover:text-[#6EE7B7] transition-colors"
              >
                View all
              </button>
            </div>
            <div className="space-y-2">
              {incidents.slice(0, 3).map((inc) => (
                <button
                  key={inc.id}
                  type="button"
                  onClick={() => onSelectIncident(inc.id, "investigation")}
                  className="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg border border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05] transition-colors text-left"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-white">{inc.id}</span>
                      <span
                        className={`text-[10px] font-medium ${
                          inc.status === "In progress" ? "text-amber-300" : "text-[#3DDC97]"
                        }`}
                      >
                        {inc.status}
                      </span>
                    </div>
                    <p className="text-xs text-[#9FB0C7] truncate mt-0.5">{inc.title}</p>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-[#6F809B] shrink-0" />
                </button>
              ))}
            </div>
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#3DDC97]" />
              <h2 className="text-sm font-semibold text-white">Sentinel AI Guardrails</h2>
            </div>
            <p className="text-xs text-[#9FB0C7] leading-relaxed">
              Test First. Fix Second. All recovery playbooks require Digital Twin verification before production authorization.
            </p>
            <div className="flex items-center justify-between text-xs pt-1">
              <span className="inline-flex items-center gap-1.5 text-[#8B9BB4]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#3DDC97]" />
                {settings.autoHealLowRisk ? "Auto-heal Low Risk ON" : "Human Approval Required"}
              </span>
              <button
                type="button"
                onClick={() =>
                  onOpenAi("Summarize current cluster health, gateway circuit status, and any open incidents.")
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-[#3DDC97] hover:text-[#6EE7B7]"
              >
                <Activity className="w-3.5 h-3.5" />
                Ask Sentinel Copilot
              </button>
            </div>
          </article>
        </aside>
      </div>
    </div>
  );
};
