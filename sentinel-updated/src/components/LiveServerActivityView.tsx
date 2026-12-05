import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Database,
  FileCode2,
  Filter,
  GitBranch,
  HardDrive,
  History,
  Play,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from "lucide-react";
import type {
  AuditLogEntry,
  CorrelatedIncident,
  DigitalTwinSimulationResult,
  LiveRecoveryRecord,
  LiveRecoveryStrategyId,
  LiveRecoveryStrategyInfo,
  LiveServerEvent,
  LiveSeverity,
  MonitoredServer,
  RecoveryVerification,
  ServerMetricSample,
} from "../types/sentinel";

interface LiveServerActivityViewProps {
  servers: MonitoredServer[];
  events: LiveServerEvent[];
  incidents: CorrelatedIncident[];
  auditLogs: AuditLogEntry[];
  strategies: LiveRecoveryStrategyInfo[];
  sseConnected: boolean;
  lastSseAt: string | null;
  focusedIncidentId: string | null;
  onClearFocusedIncident: () => void;
  onRefreshAll: () => void;
  onRunAiAnalyze: (eventId: string) => Promise<void>;
  onRunSimulation: (payload: {
    server_id: string;
    strategy_id: LiveRecoveryStrategyId;
    incident_id?: string | null;
    event_id?: string | null;
  }) => Promise<DigitalTwinSimulationResult | null>;
  onApproveRecovery: (payload: {
    server_id: string;
    strategy_id: LiveRecoveryStrategyId;
    incident_id?: string | null;
    event_id?: string | null;
    simulation_id?: string | null;
    approver_name: string;
    rationale: string;
  }) => Promise<LiveRecoveryRecord | null>;
  onRejectRecovery: (payload: {
    server_id: string;
    strategy_id: LiveRecoveryStrategyId;
    incident_id?: string | null;
    event_id?: string | null;
    approver_name: string;
    reason: string;
  }) => Promise<boolean>;
}

const SEVERITY_BADGES: Record<LiveSeverity, string> = {
  CRITICAL: "bg-rose-500/15 text-rose-300 border-rose-500/35",
  HIGH: "bg-orange-500/15 text-orange-300 border-orange-500/35",
  MEDIUM: "bg-amber-500/15 text-amber-300 border-amber-500/35",
  LOW: "bg-sky-500/15 text-sky-300 border-sky-500/35",
  INFO: "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30",
};

const CATEGORIES = [
  { id: "all", label: "All Categories" },
  { id: "cpu", label: "CPU Usage" },
  { id: "ram", label: "RAM Usage" },
  { id: "disk", label: "Disk Usage" },
  { id: "network", label: "Network" },
  { id: "process", label: "Processes" },
  { id: "app_lifecycle", label: "App Start / Stop" },
  { id: "app_crash", label: "App Crash" },
  { id: "file_event", label: "File Events" },
  { id: "config_change", label: "Config Changes" },
  { id: "service_status", label: "System Services" },
  { id: "database", label: "Database Events" },
  { id: "auth", label: "Auth / Login" },
];

const TIME_WINDOWS = [
  { id: "all", label: "All Time", minutes: null },
  { id: "5", label: "Last 5m", minutes: 5 },
  { id: "15", label: "Last 15m", minutes: 15 },
  { id: "60", label: "Last 1h", minutes: 60 },
  { id: "1440", label: "Last 24h", minutes: 1440 },
];

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, idx)).toFixed(1)} ${units[idx]}`;
}

function formatClock(iso?: string | null): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour12: false });
}

export const LiveServerActivityView: React.FC<LiveServerActivityViewProps> = ({
  servers,
  events,
  incidents,
  auditLogs,
  strategies,
  sseConnected,
  lastSseAt,
  focusedIncidentId,
  onClearFocusedIncident,
  onRefreshAll,
  onRunAiAnalyze,
  onRunSimulation,
  onApproveRecovery,
  onRejectRecovery,
}) => {
  const [serverFilter, setServerFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [timeFilter, setTimeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [analyzingEventId, setAnalyzingEventId] = useState<string | null>(null);

  const [simStrategyId, setSimStrategyId] = useState<LiveRecoveryStrategyId>("restart_test_app");
  const [simulating, setSimulating] = useState(false);
  const [simulationResult, setSimulationResult] = useState<DigitalTwinSimulationResult | null>(null);

  const [approverName, setApproverName] = useState("Arjun Mehta (SRE Lead)");
  const [approvalRationale, setApprovalRationale] = useState(
    "Verified Digital Twin before/after impact metrics; approving controlled_test remediation."
  );
  const [submittingRecovery, setSubmittingRecovery] = useState(false);
  const [recoveryBanner, setRecoveryBanner] = useState<{
    ok: boolean;
    text: string;
    verification?: RecoveryVerification | null;
  } | null>(null);
  const [showAgentGuide, setShowAgentGuide] = useState(false);
  const [hostMetricsHistory, setHostMetricsHistory] = useState<ServerMetricSample[]>([]);
  const [chartServerId, setChartServerId] = useState<string>("");

  useEffect(() => {
    if (!chartServerId && servers.length > 0) {
      setChartServerId(servers[0].server_id);
    } else if (chartServerId && !servers.some((s) => s.server_id === chartServerId) && servers.length > 0) {
      setChartServerId(servers[0].server_id);
    }
  }, [servers, chartServerId]);

  const activeChartServer = useMemo(
    () => servers.find((s) => s.server_id === chartServerId) ?? servers[0] ?? null,
    [servers, chartServerId]
  );

  useEffect(() => {
    if (!activeChartServer) {
      setHostMetricsHistory([]);
      return;
    }
    let cancelled = false;
    const loadMetrics = async () => {
      try {
        const res = await fetch(
          `/api/servers/${encodeURIComponent(activeChartServer.server_id)}/metrics?limit=45`
        );
        if (res.ok && !cancelled) {
          const data = await res.json();
          setHostMetricsHistory(data.samples ?? []);
        }
      } catch {
        // ignore transient network errors
      }
    };
    loadMetrics();
    return () => {
      cancelled = true;
    };
  }, [activeChartServer?.server_id, activeChartServer?.last_seen_at]);

  useEffect(() => {
    if (focusedIncidentId) {
      setSelectedIncidentId(focusedIncidentId);
    } else if (!selectedIncidentId && incidents.length > 0) {
      setSelectedIncidentId(incidents[0].incident_id);
    }
  }, [focusedIncidentId, incidents, selectedIncidentId]);

  const filteredEvents = useMemo(() => {
    const win = TIME_WINDOWS.find((w) => w.id === timeFilter);
    const cutoffMs = win?.minutes ? Date.now() - win.minutes * 60_000 : null;
    const q = searchQuery.trim().toLowerCase();

    return events.filter((ev) => {
      if (serverFilter !== "all" && ev.server_id !== serverFilter) return false;
      if (categoryFilter !== "all" && ev.category !== categoryFilter) return false;
      if (severityFilter !== "all" && ev.severity !== severityFilter) return false;
      if (cutoffMs !== null) {
        const ts = Date.parse(ev.timestamp);
        if (!Number.isNaN(ts) && ts < cutoffMs) return false;
      }
      if (q) {
        const blob = `${ev.event_id} ${ev.title} ${ev.description} ${ev.component} ${ev.category} ${ev.server_hostname ?? ""}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
  }, [events, serverFilter, categoryFilter, severityFilter, timeFilter, searchQuery]);

  const selectedEvent = useMemo(
    () => events.find((e) => e.event_id === selectedEventId) ?? null,
    [events, selectedEventId]
  );

  const activeIncident = useMemo(
    () =>
      incidents.find((i) => i.incident_id === selectedIncidentId) ??
      (selectedEvent?.incident_id ? incidents.find((i) => i.incident_id === selectedEvent.incident_id) : null) ??
      incidents[0] ??
      null,
    [incidents, selectedIncidentId, selectedEvent]
  );

  useEffect(() => {
    if (activeIncident?.recommended_strategy_id) {
      setSimStrategyId(activeIncident.recommended_strategy_id);
    }
  }, [activeIncident?.incident_id, activeIncident?.recommended_strategy_id]);

  const targetServerId =
    selectedEvent?.server_id || activeIncident?.server_id || servers[0]?.server_id || "";

  const handleAnalyzeClick = async (eventId: string) => {
    setAnalyzingEventId(eventId);
    try {
      await onRunAiAnalyze(eventId);
    } finally {
      setAnalyzingEventId(null);
    }
  };

  const handleSimulate = async () => {
    if (!targetServerId) return;
    setSimulating(true);
    setRecoveryBanner(null);
    try {
      const sim = await onRunSimulation({
        server_id: targetServerId,
        strategy_id: simStrategyId,
        incident_id: activeIncident?.incident_id ?? selectedEvent?.incident_id ?? null,
        event_id: selectedEvent?.event_id ?? null,
      });
      if (sim) {
        setSimulationResult(sim);
      }
    } finally {
      setSimulating(false);
    }
  };

  const handleApprove = async () => {
    if (!targetServerId) return;
    setSubmittingRecovery(true);
    setRecoveryBanner(null);
    try {
      const recovery = await onApproveRecovery({
        server_id: targetServerId,
        strategy_id: simStrategyId,
        incident_id: activeIncident?.incident_id ?? selectedEvent?.incident_id ?? null,
        event_id: selectedEvent?.event_id ?? null,
        simulation_id: simulationResult?.simulation_id ?? null,
        approver_name: approverName.trim() || "Administrator",
        rationale: approvalRationale.trim() || "Approved after Digital Twin check",
      });
      setRecoveryBanner(
        recovery
          ? {
              ok: true,
              text: `Executed "${simStrategyId}" in controlled_test environment and recorded human approval in SQLite audit log.`,
              verification: recovery.execution_output?.verification ?? null,
            }
          : { ok: false, text: "Failed to record recovery approval." }
      );
    } finally {
      setSubmittingRecovery(false);
    }
  };

  const handleReject = async () => {
    if (!targetServerId) return;
    setSubmittingRecovery(true);
    setRecoveryBanner(null);
    try {
      const ok = await onRejectRecovery({
        server_id: targetServerId,
        strategy_id: simStrategyId,
        incident_id: activeIncident?.incident_id ?? selectedEvent?.incident_id ?? null,
        event_id: selectedEvent?.event_id ?? null,
        approver_name: approverName.trim() || "Administrator",
        reason: approvalRationale.trim() || "Rejected pending further investigation",
      });
      setRecoveryBanner(
        ok
          ? { ok: true, text: `Rejected "${simStrategyId}" and logged decision to audit ledger.` }
          : { ok: false, text: "Failed to record rejection." }
      );
    } finally {
      setSubmittingRecovery(false);
    }
  };

  const onlineServersCount = useMemo(
    () =>
      servers.filter((srv) => {
        if (srv.status === "offline" || srv.connection_state === "disconnected") return false;
        const ts = Date.parse(srv.last_seen_at);
        return !Number.isNaN(ts) && Date.now() - ts <= 18_000;
      }).length,
    [servers]
  );

  const latestHeartbeatServer = useMemo(() => {
    let best: MonitoredServer | null = null;
    let bestTs = 0;
    for (const srv of servers) {
      const ts = Date.parse(srv.last_seen_at);
      if (!Number.isNaN(ts) && ts > bestTs) {
        bestTs = ts;
        best = srv;
      }
    }
    return best;
  }, [servers]);

  const hostChartPaths = useMemo(() => {
    if (hostMetricsHistory.length < 2) return { cpu: "", ram: "", disk: "" };
    const w = 640;
    const h = 110;
    const step = w / Math.max(1, hostMetricsHistory.length - 1);
    const yCoord = (pct: number) => Number((h - 10 - (Math.min(100, Math.max(0, pct)) / 100) * (h - 20)).toFixed(1));
    return {
      cpu: `M${hostMetricsHistory.map((s, i) => `${(i * step).toFixed(1)} ${yCoord(s.cpu_percent)}`).join(" L")}`,
      ram: `M${hostMetricsHistory.map((s, i) => `${(i * step).toFixed(1)} ${yCoord(s.ram_percent)}`).join(" L")}`,
      disk: `M${hostMetricsHistory.map((s, i) => `${(i * step).toFixed(1)} ${yCoord(s.disk_percent)}`).join(" L")}`,
    };
  }, [hostMetricsHistory]);

  return (
    <div className="space-y-4">
      {/* Live Stream Status & Agent Setup Bar */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0C121C] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono font-semibold border ${
              sseConnected
                ? "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                : "bg-amber-500/15 text-amber-300 border-amber-500/30"
            }`}
          >
            {sseConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {sseConnected ? "SSE LIVE STREAM" : "RECONNECTING STREAM..."}
          </span>
          <span
            className={`px-2 py-1 rounded-md text-xs font-mono font-semibold border ${
              onlineServersCount > 0
                ? "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                : "bg-rose-500/15 text-rose-300 border-rose-500/30"
            }`}
          >
            {onlineServersCount > 0 ? `LIVE · ${onlineServersCount} AGENT ONLINE` : "OFFLINE"}
          </span>
          <span className="text-xs text-[#8B9BB4] font-mono tabular-nums">
            {servers.length} registered · {events.length} events · {incidents.length} correlated incident{incidents.length === 1 ? "" : "s"}
            {onlineServersCount === 0 && latestHeartbeatServer
              ? ` · Last heartbeat ${formatClock(latestHeartbeatServer.last_seen_at)} (${latestHeartbeatServer.hostname})`
              : lastSseAt
                ? ` · Last frame ${formatClock(lastSseAt)}`
                : ""}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAgentGuide((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white"
          >
            <Terminal className="w-3.5 h-3.5 text-[#3DDC97]" />
            {showAgentGuide ? "Hide Agent CLI" : "Connect Python Agent"}
          </button>
          <button
            type="button"
            onClick={onRefreshAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#3DDC97]" />
            Sync Snapshot
          </button>
        </div>
      </div>

      {showAgentGuide && (
        <article className="rounded-xl border border-[#3DDC97]/30 bg-[#08101A] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
              Authorized Server Agent Quickstart (Metadata-Only Collection)
            </h3>
            <button
              type="button"
              onClick={() => setShowAgentGuide(false)}
              className="text-xs text-[#8B9BB4] hover:text-white"
            >
              Close
            </button>
          </div>
          <p className="text-xs text-[#9FB0C7]">
            Run the Python monitoring agent on an authorized host. The agent registers securely with the registration key in{" "}
            <code className="font-mono text-[#3DDC97]">backend/data/.sentinel_register_key</code> (or{" "}
            <code className="font-mono text-[#3DDC97]">SENTINEL_AGENT_REGISTER_KEY</code>), streams real OS metrics &amp; watchdog file events, and queues offline batches in SQLite.
          </p>
          <pre className="rounded-lg bg-[#05080F] border border-white/[0.08] p-3 text-[11px] font-mono text-[#D4DFEF] overflow-x-auto">
{`# Windows 10 / 11 PowerShell (one-time setup + start with optional Event Log & Services):
.\\scripts\\setup-windows.ps1
.\\scripts\\start-windows.ps1 -WithAgent -WinEventLog -WatchService "Spooler,W32Time"

# Or run Windows agent directly in PowerShell:
.venv\\Scripts\\python.exe agent\\sentinel_agent.py \`
  --server-url http://127.0.0.1:3000 \`
  --watch-dir backend\\data\\test_env \`
  --watch-process sample_test_app \`
  --watch-service Spooler,W32Time \`
  --win-eventlog

# Linux / macOS:
.venv/bin/python agent/sentinel_agent.py --server-url http://127.0.0.1:3000 --watch-dir backend/data/test_env

# Trigger real start / crash lifecycle event in controlled_test:
.venv/bin/python agent/sample_test_app.py --duration 3 --crash`}
          </pre>
        </article>
      )}

      {/* Monitored Fleet Cards with Honest Collector Capabilities */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Server className="w-4 h-4 text-[#3DDC97]" />
            Registered Server Agents &amp; Collector Capabilities
          </h2>
          <span className="text-[11px] font-mono text-[#8B9BB4]">
            Capability states: ACTIVE · NOT CONFIGURED · UNAVAILABLE
          </span>
        </div>

        {servers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.15] bg-[#0C121C] p-6 text-center space-y-2">
            <p className="text-sm font-medium text-white">No live monitoring agents connected yet</p>
            <p className="text-xs text-[#8B9BB4] max-w-xl mx-auto">
              Start <code className="font-mono text-[#3DDC97]">agent/sentinel_agent.py</code> to stream live CPU, RAM, disk, network, process lifecycle, and file/config events into SQLite without fabricated data.
            </p>
            <button
              type="button"
              onClick={() => setShowAgentGuide(true)}
              className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] text-[#070B12]"
            >
              <Terminal className="w-3.5 h-3.5" />
              View Agent Start Command
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {servers.map((srv) => {
              const m = srv.latest_metrics || {};
              const connected = srv.connection_state !== "disconnected";
              return (
                <article
                  key={srv.server_id}
                  className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            !connected
                              ? "bg-slate-500"
                              : srv.status === "critical"
                                ? "bg-rose-400"
                                : srv.status === "degraded"
                                  ? "bg-amber-400"
                                  : "bg-[#3DDC97]"
                          }`}
                        />
                        <h3 className="text-sm font-semibold text-white">{srv.hostname}</h3>
                        <span className="font-mono text-[11px] text-[#6F809B]">{srv.server_id}</span>
                      </div>
                      <p className="text-[11px] font-mono text-[#8B9BB4] mt-0.5">
                        {srv.os_name} {srv.os_version} · Agent v{srv.agent_version} · {srv.environment}
                      </p>
                    </div>

                    <div className="text-right">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                          connected
                            ? srv.status === "critical"
                              ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                              : srv.status === "degraded"
                                ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                : "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                            : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                        }`}
                      >
                        {connected ? `LIVE · ${srv.status.toUpperCase()}` : "OFFLINE"}
                      </span>
                      <span className="block text-[10px] font-mono text-[#8B9BB4] mt-1 tabular-nums">
                        {connected ? `Heartbeat ${formatClock(srv.last_seen_at)}` : `Last heartbeat ${formatClock(srv.last_seen_at)}`}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-2 rounded-lg border border-white/[0.06] bg-[#080D15] p-2.5 text-xs font-mono tabular-nums">
                    <div>
                      <span className="text-[10px] text-[#6F809B] flex items-center gap-1">
                        <Cpu className="w-3 h-3" /> CPU
                      </span>
                      <span className="text-white font-semibold">{m.cpu_percent ?? 0}%</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#6F809B] flex items-center gap-1">
                        <Activity className="w-3 h-3" /> RAM
                      </span>
                      <span className="text-white font-semibold">{m.ram_percent ?? 0}%</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#6F809B] flex items-center gap-1">
                        <HardDrive className="w-3 h-3" /> DISK
                      </span>
                      <span className="text-white font-semibold">{m.disk_percent ?? 0}%</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#6F809B] flex items-center gap-1">
                        <Database className="w-3 h-3" /> NET TX/RX
                      </span>
                      <span className="text-white font-semibold text-[11px]">
                        {formatBytes(m.net_bytes_sent)} / {formatBytes(m.net_bytes_recv)}
                      </span>
                    </div>
                  </div>

                  {srv.capabilities && srv.capabilities.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {srv.capabilities.map((cap) => {
                        const stateLabel =
                          cap.supported && cap.active
                            ? "ACTIVE"
                            : !cap.supported
                              ? "UNAVAILABLE"
                              : "NOT CONFIGURED";
                        const stateClass =
                          cap.supported && cap.active
                            ? "border-emerald-500/25 bg-emerald-500/[0.06] text-[#3DDC97]"
                            : !cap.supported
                              ? "border-rose-500/20 bg-rose-500/[0.04] text-[#8B9BB4]"
                              : "border-amber-500/25 bg-amber-500/[0.05] text-amber-300";
                        return (
                          <span
                            key={cap.name}
                            title={`${cap.mechanism}: ${cap.note}`}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono border ${stateClass}`}
                          >
                            {cap.name}: {stateLabel}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {activeChartServer && (
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#3DDC97]" />
                <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                  Real Computer Telemetry History ({activeChartServer.hostname})
                </h3>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                    activeChartServer.connection_state !== "disconnected" && activeChartServer.status !== "offline"
                      ? "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                      : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                  }`}
                >
                  {activeChartServer.connection_state !== "disconnected" && activeChartServer.status !== "offline"
                    ? "LIVE PSUTIL TELEMETRY"
                    : `OFFLINE · LAST HEARTBEAT ${formatClock(activeChartServer.last_seen_at)}`}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-mono">
                <select
                  value={activeChartServer.server_id}
                  onChange={(e) => setChartServerId(e.target.value)}
                  className="px-2 py-1 rounded border border-white/[0.1] bg-[#080D15] text-xs text-white"
                >
                  {servers.map((s) => (
                    <option key={s.server_id} value={s.server_id}>
                      {s.hostname} ({s.connection_state === "disconnected" || s.status === "offline" ? "OFFLINE" : "ONLINE"})
                    </option>
                  ))}
                </select>
                <span className="text-[#3DDC97]">CPU %</span>
                <span className="text-sky-400">RAM %</span>
                <span className="text-amber-300">Disk %</span>
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-2.5">
              {hostMetricsHistory.length < 2 ? (
                <p className="text-xs text-[#8B9BB4] py-4 text-center">
                  Collecting real-time heartbeat samples from {activeChartServer.hostname}...
                </p>
              ) : (
                <svg viewBox="0 0 640 110" className="w-full h-28 overflow-visible" role="img" aria-label="Real host telemetry chart">
                  {[25, 50, 75].map((pct) => {
                    const y = 100 - (pct / 100) * 90;
                    return (
                      <line key={pct} x1="0" y1={y} x2="640" y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 4" />
                    );
                  })}
                  {hostChartPaths.disk && <path d={hostChartPaths.disk} fill="none" stroke="#FBBF24" strokeWidth="1.3" strokeDasharray="4 3" />}
                  {hostChartPaths.ram && <path d={hostChartPaths.ram} fill="none" stroke="#38BDF8" strokeWidth="1.75" />}
                  {hostChartPaths.cpu && <path d={hostChartPaths.cpu} fill="none" stroke="#3DDC97" strokeWidth="2.1" />}
                </svg>
              )}
            </div>
          </article>
        )}
      </section>

      {/* Filter Bar */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-center">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#6F809B] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search events or evidence..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white placeholder:text-[#6F809B] focus:outline-none focus:border-[#3DDC97]/50"
          />
        </div>

        <select
          value={serverFilter}
          onChange={(e) => setServerFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
        >
          <option value="all">All Servers</option>
          {servers.map((s) => (
            <option key={s.server_id} value={s.server_id}>
              {s.hostname} ({s.server_id})
            </option>
          ))}
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
        >
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>

        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
        >
          <option value="all">All Severities</option>
          {(["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"] as LiveSeverity[]).map((sev) => (
            <option key={sev} value={sev}>
              {sev}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-[#6F809B] shrink-0" />
          <select
            value={timeFilter}
            onChange={(e) => setTimeFilter(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
          >
            {TIME_WINDOWS.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Split: Real-Time Event Feed + Event Details / Correlated Timeline / Digital Twin */}
      <div className="grid grid-cols-1 xl:grid-cols-[1.35fr_1fr] gap-4 items-start">
        {/* Real-Time Event Feed */}
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">Real-Time Event Feed</h2>
                <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-emerald-500/15 text-[#3DDC97] border border-emerald-500/30">
                  LIVE AGENT DATA
                </span>
              </div>
              <p className="text-xs text-[#8B9BB4]">
                Click any row to inspect raw metadata evidence and 10-point Gemini AI investigation.
              </p>
            </div>
            <span className="font-mono text-xs text-[#3DDC97] tabular-nums">
              {filteredEvents.length} shown
            </span>
          </div>

          {filteredEvents.length === 0 ? (
            <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-8 text-center text-xs text-[#8B9BB4]">
              Waiting for matching agent events. Trigger a file/config change or run{" "}
              <code className="font-mono text-[#3DDC97]">agent/sample_test_app.py</code> while the agent is connected.
            </div>
          ) : (
            <div className="space-y-2 max-h-[640px] overflow-y-auto pr-1">
              {filteredEvents.map((ev) => {
                const active = ev.event_id === selectedEvent?.event_id;
                const ai = ev.ai_analysis;
                return (
                  <button
                    key={ev.event_id}
                    type="button"
                    onClick={() => {
                      setSelectedEventId(ev.event_id);
                      if (ev.incident_id) setSelectedIncidentId(ev.incident_id);
                    }}
                    className={`w-full text-left rounded-lg border p-3 transition-colors ${
                      active
                        ? "border-[#3DDC97]/60 bg-[#3DDC97]/[0.07]"
                        : "border-white/[0.06] bg-[#080D15] hover:border-white/20"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                            SEVERITY_BADGES[ev.severity] || SEVERITY_BADGES.INFO
                          }`}
                        >
                          {ev.severity}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-white/[0.06] text-[#B8C5D9]">
                          {ev.category}
                        </span>
                        <span className="text-xs font-semibold text-white truncate">{ev.title}</span>
                      </div>
                      <span className="text-[11px] font-mono text-[#6F809B] tabular-nums shrink-0">
                        {formatClock(ev.timestamp)}
                      </span>
                    </div>

                    <p className="text-xs text-[#9FB0C7] mt-1.5 line-clamp-2">{ev.description}</p>

                    <div className="flex flex-wrap items-center justify-between gap-2 mt-2 pt-2 border-t border-white/[0.05] text-[11px] font-mono">
                      <div className="flex flex-wrap items-center gap-2 text-[#8B9BB4]">
                        <span>{ev.server_hostname || ev.server_id}</span>
                        <span>· {ev.component}</span>
                        {ev.incident_id && (
                          <span className="text-amber-300">· {ev.incident_id}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={
                            ev.ai_status === "completed"
                              ? "text-[#3DDC97]"
                              : ev.ai_status === "insufficient_evidence"
                                ? "text-amber-300"
                                : ev.ai_status === "error"
                                  ? "text-rose-400"
                                  : "text-sky-300"
                          }
                        >
                          AI: {ev.ai_status.replace("_", " ")}
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 text-[#6F809B]" />
                      </div>
                    </div>

                    {ai && (
                      <div className="mt-1.5 text-[11px] text-[#B8C5D9] bg-white/[0.03] rounded px-2 py-1 border border-white/[0.05]">
                        <strong className="text-[#3DDC97]">Recommended:</strong> {ai.recommended_action}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </article>

        {/* Right Column: Selected Event 10-Point AI Investigation + Correlated Timeline + Twin & Recovery */}
        <div className="space-y-4">
          {selectedEvent ? (
            <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-mono text-[#3DDC97] uppercase tracking-wider">
                    Event Evidence &amp; 10-Point AI Intelligence
                  </span>
                  <h3 className="text-sm font-semibold text-white mt-0.5">{selectedEvent.title}</h3>
                  <span className="text-[11px] font-mono text-[#6F809B]">
                    {selectedEvent.event_id} · {selectedEvent.server_hostname || selectedEvent.server_id}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={analyzingEventId === selectedEvent.event_id}
                    onClick={() => handleAnalyzeClick(selectedEvent.event_id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-[#3DDC97]/15 hover:bg-[#3DDC97]/25 text-[#3DDC97] border border-[#3DDC97]/30 disabled:opacity-50"
                  >
                    <Sparkles className="w-3 h-3" />
                    {analyzingEventId === selectedEvent.event_id ? "Analyzing..." : "Re-Analyze"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedEventId(null)}
                    className="p-1 rounded text-[#8B9BB4] hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {selectedEvent.ai_analysis ? (
                <div className="space-y-2 text-xs">
                  {selectedEvent.ai_analysis.insufficient_evidence && (
                    <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-amber-200 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Insufficient direct evidence — more investigation is needed before acting.</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2 rounded-lg border border-white/[0.06] bg-[#080D15] p-3">
                    <div>
                      <span className="text-[10px] font-mono text-[#6F809B]">1. WHAT HAPPENED</span>
                      <p className="text-[#D4DFEF]">{selectedEvent.ai_analysis.what_happened}</p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-[10px] font-mono text-[#6F809B]">2. WHEN</span>
                        <p className="text-white font-mono text-[11px]">{selectedEvent.ai_analysis.when_happened}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-mono text-[#6F809B]">3. AFFECTED SERVER</span>
                        <p className="text-white font-mono text-[11px]">{selectedEvent.ai_analysis.affected_server}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-[10px] font-mono text-[#6F809B]">4. COMPONENT</span>
                        <p className="text-white font-mono text-[11px]">{selectedEvent.ai_analysis.involved_component}</p>
                      </div>
                      <div>
                        <span className="text-[10px] font-mono text-[#6F809B]">7. SEVERITY &amp; 10. CONFIDENCE</span>
                        <p className="text-[#3DDC97] font-mono text-[11px] tabular-nums">
                          {selectedEvent.ai_analysis.severity} · {selectedEvent.ai_analysis.confidence_percent}% (
                          {selectedEvent.ai_analysis.confidence_label})
                        </p>
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-mono text-[#6F809B]">5. AVAILABLE EVIDENCE</span>
                      <ul className="list-disc list-inside text-[#B8C5D9] space-y-0.5 mt-0.5">
                        {selectedEvent.ai_analysis.available_evidence.map((evItem, idx) => (
                          <li key={idx}>{evItem}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <span className="text-[10px] font-mono text-[#6F809B]">6. LIKELY CAUSE</span>
                      <p className="text-[#D4DFEF]">{selectedEvent.ai_analysis.likely_cause}</p>
                    </div>
                    <div>
                      <span className="text-[10px] font-mono text-[#6F809B]">8. POSSIBLE IMPACT</span>
                      <p className="text-[#D4DFEF]">{selectedEvent.ai_analysis.possible_impact}</p>
                    </div>
                    <div>
                      <span className="text-[10px] font-mono text-[#3DDC97]">9. RECOMMENDED ADMIN ACTION</span>
                      <p className="text-white font-medium">{selectedEvent.ai_analysis.recommended_action}</p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-3 text-xs text-[#8B9BB4]">
                  AI Status: <strong className="text-white">{selectedEvent.ai_status}</strong>
                  {selectedEvent.ai_error ? ` — ${selectedEvent.ai_error}` : ""}
                </div>
              )}

              <div>
                <span className="text-[10px] font-mono text-[#6F809B] flex items-center gap-1 mb-1">
                  <FileCode2 className="w-3 h-3" /> RAW METADATA SNAPSHOT (SECRETS REDACTED)
                </span>
                <pre className="rounded-lg border border-white/[0.06] bg-[#05080F] p-2.5 text-[11px] font-mono text-[#9FB0C7] max-h-40 overflow-auto">
                  {JSON.stringify(selectedEvent.metadata, null, 2)}
                </pre>
              </div>
            </article>
          ) : (
            <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 text-xs text-[#8B9BB4]">
              Select any event from the live feed to inspect its sanitized metadata and 10-point Gemini AI analysis.
            </article>
          )}

          {/* Correlated Incident Timeline */}
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-[#3DDC97]" />
                <h3 className="text-sm font-semibold text-white">Correlated Incident Timeline</h3>
              </div>
              {focusedIncidentId && (
                <button
                  type="button"
                  onClick={onClearFocusedIncident}
                  className="text-[11px] text-[#8B9BB4] hover:text-white"
                >
                  Clear focus
                </button>
              )}
            </div>

            {incidents.length > 0 && (
              <select
                value={activeIncident?.incident_id ?? ""}
                onChange={(e) => setSelectedIncidentId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white font-mono"
              >
                {incidents.map((inc) => (
                  <option key={inc.incident_id} value={inc.incident_id}>
                    {inc.incident_id} · [{inc.severity}] {inc.title} ({inc.status})
                  </option>
                ))}
              </select>
            )}

            {activeIncident ? (
              <div className="space-y-3 text-xs">
                <p className="text-[#9FB0C7]">{activeIncident.summary}</p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.05] p-2.5 space-y-1">
                    <span className="text-[10px] font-mono font-semibold text-[#3DDC97] block">
                      CONFIRMED FACTS
                    </span>
                    <ul className="space-y-1 text-[11px] text-[#D4DFEF]">
                      {activeIncident.confirmed_facts.map((fact, idx) => (
                        <li key={idx}>• {fact}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.05] p-2.5 space-y-1">
                    <span className="text-[10px] font-mono font-semibold text-amber-300 block">
                      SUSPECTED RELATIONSHIPS
                    </span>
                    {activeIncident.suspected_relationships.length === 0 ? (
                      <p className="text-[11px] text-[#8B9BB4]">No multi-stage cascade hypothesized yet.</p>
                    ) : (
                      <ul className="space-y-1 text-[11px] text-amber-100">
                        {activeIncident.suspected_relationships.map((rel, idx) => (
                          <li key={idx}>• {rel}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {activeIncident.timeline.map((step, idx) => (
                    <div
                      key={idx}
                      className="rounded border border-white/[0.06] bg-[#080D15] px-2.5 py-2 flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[10px] font-mono">
                          <span className="text-[#3DDC97]">{formatClock(step.timestamp)}</span>
                          <span className="text-[#8B9BB4]">· {step.component}</span>
                          <span
                            className={
                              step.evidence_type === "confirmed_fact" ? "text-emerald-300" : "text-amber-300"
                            }
                          >
                            [{step.evidence_type === "confirmed_fact" ? "FACT" : "SUSPECTED"}]
                          </span>
                        </div>
                        <p className="text-[11px] text-[#D4DFEF] mt-0.5">{step.text}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#8B9BB4]">No correlated incidents detected yet.</p>
            )}
          </article>

          {/* Digital Twin Simulation + Human-Approved Controlled Test Recovery */}
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#3DDC97]" />
                <h3 className="text-sm font-semibold text-white">
                  Digital Twin Simulation &amp; Human-Approved Recovery
                </h3>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/30">
                controlled_test only
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <label className="text-[11px] text-[#8B9BB4] block">Allowlisted Recovery Strategy</label>
              <div className="flex flex-wrap gap-2">
                <select
                  value={simStrategyId}
                  onChange={(e) => setSimStrategyId(e.target.value as LiveRecoveryStrategyId)}
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
                >
                  {strategies.map((st) => (
                    <option key={st.strategy_id} value={st.strategy_id}>
                      {st.name} ({st.risk_level} Risk · Est. RTO {st.estimated_rto_seconds}s)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!targetServerId || simulating}
                  onClick={handleSimulate}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-400/30 disabled:opacity-50"
                >
                  <Activity className="w-3.5 h-3.5" />
                  {simulating ? "Simulating..." : "Run Twin Simulation"}
                </button>
              </div>
            </div>

            {simulationResult && (
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.06] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] font-semibold text-sky-300 uppercase">
                    ESTIMATED SIMULATION RESULT (NON-PRODUCTION)
                  </span>
                  <span className="font-mono text-[10px] text-[#8B9BB4]">
                    {simulationResult.simulation_id}
                  </span>
                </div>
                <p className="text-[11px] text-[#B8C5D9]">{simulationResult.disclaimer}</p>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="rounded bg-[#080D15] p-2 border border-white/[0.06]">
                    <span className="text-[10px] text-[#6F809B] block">BEFORE (CURRENT)</span>
                    <span className="text-white block">
                      CPU: {String(simulationResult.before_metrics.cpu_percent ?? "--")}%
                    </span>
                    <span className="text-white block">
                      RAM: {String(simulationResult.before_metrics.ram_percent ?? "--")}%
                    </span>
                    <span className="text-white block">
                      Err Est: {String(simulationResult.before_metrics.estimated_error_risk_pct ?? simulationResult.before_metrics.estimated_error_rate_pct ?? "--")}%
                    </span>
                  </div>
                  <div className="rounded bg-[#080D15] p-2 border border-emerald-500/25">
                    <span className="text-[10px] text-[#3DDC97] block">AFTER (ESTIMATED)</span>
                    <span className="text-[#3DDC97] block">
                      CPU: {String(simulationResult.after_metrics.cpu_percent ?? "--")}%
                    </span>
                    <span className="text-[#3DDC97] block">
                      RAM: {String(simulationResult.after_metrics.ram_percent ?? "--")}%
                    </span>
                    <span className="text-[#3DDC97] block">
                      Err Est: {String(simulationResult.after_metrics.estimated_error_risk_pct ?? simulationResult.after_metrics.estimated_error_rate_pct ?? "--")}%
                    </span>
                  </div>
                </div>
                {simulationResult.expected_benefits?.length > 0 && (
                  <div className="text-[11px] text-[#9FB0C7] space-y-0.5">
                    <span className="font-mono text-[10px] text-[#3DDC97] uppercase">Expected Benefits</span>
                    <ul className="list-disc list-inside">
                      {simulationResult.expected_benefits.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {simulationResult.risks?.length > 0 && (
                  <div className="text-[11px] text-amber-200/90 space-y-0.5">
                    <span className="font-mono text-[10px] text-amber-300 uppercase">Estimated Risks</span>
                    <ul className="list-disc list-inside">
                      {simulationResult.risks.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
              <input
                type="text"
                value={approverName}
                onChange={(e) => setApproverName(e.target.value)}
                placeholder="Administrator Name"
                className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
              />
              <input
                type="text"
                value={approvalRationale}
                onChange={(e) => setApprovalRationale(e.target.value)}
                placeholder="Approval / Rejection rationale"
                className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
              />
            </div>

            {recoveryBanner && (
              <div
                className={`rounded-lg border p-2.5 text-xs space-y-1.5 ${
                  recoveryBanner.ok
                    ? "border-emerald-500/30 bg-emerald-500/10 text-[#3DDC97]"
                    : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                }`}
              >
                <div className="flex items-center gap-2">
                  {recoveryBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <ShieldAlert className="w-4 h-4 shrink-0" />}
                  <span>{recoveryBanner.text}</span>
                </div>
                {recoveryBanner.verification && (
                  <div className="pl-6 text-[11px] font-mono text-[#D4DFEF] space-y-0.5">
                    <div>
                      Post-Recovery Verification:{" "}
                      <span className={recoveryBanner.verification.passed ? "text-[#3DDC97]" : "text-amber-300"}>
                        {recoveryBanner.verification.passed ? "PASSED" : "NEEDS REVIEW"}
                      </span>
                    </div>
                    {recoveryBanner.verification.checks.map((chk, idx) => (
                      <div key={idx} className="text-[#9FB0C7]">
                        • {chk.check}: {chk.detail}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!targetServerId || submittingRecovery}
                onClick={handleApprove}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] disabled:opacity-50 text-[#070B12]"
              >
                <Play className="w-3.5 h-3.5" />
                Approve &amp; Execute in Test Env
              </button>
              <button
                type="button"
                disabled={!targetServerId || submittingRecovery}
                onClick={handleReject}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 text-rose-200"
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject
              </button>
            </div>
          </article>
        </div>
      </div>

      {/* Recovery & Agent Audit Ledger */}
      <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#3DDC97]" />
            <h2 className="text-sm font-semibold text-white">Security &amp; Recovery Audit Ledger</h2>
          </div>
          <span className="font-mono text-xs text-[#8B9BB4] tabular-nums">{auditLogs.length} entries</span>
        </div>

        {auditLogs.length === 0 ? (
          <p className="text-xs text-[#8B9BB4]">Audit entries appear when agents register or recovery decisions are logged.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-white/[0.08] text-[10px] text-[#6F809B]">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Resource</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {auditLogs.slice(0, 12).map((entry) => (
                  <tr key={entry.audit_id}>
                    <td className="py-2 pr-3 text-[#8B9BB4] whitespace-nowrap">{formatClock(entry.timestamp)}</td>
                    <td className="py-2 pr-3 text-white whitespace-nowrap">{entry.actor}</td>
                    <td className="py-2 pr-3 text-[#3DDC97] whitespace-nowrap">{entry.action}</td>
                    <td className="py-2 pr-3 text-[#B8C5D9] whitespace-nowrap">
                      {entry.resource_type}:{entry.resource_id}
                    </td>
                    <td className="py-2 text-[#8B9BB4] truncate max-w-md">{JSON.stringify(entry.details)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </div>
  );
};
