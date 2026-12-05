import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  GitFork,
  History,
  Play,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import type {
  MonitoredServer,
  ProcessActionRecord,
  ProcessActionType,
  ProcessHistoryRecord,
  ProcessSnapshot,
} from "../types/sentinel";

interface LiveProcessIntelligenceViewProps {
  servers: MonitoredServer[];
  processes: ProcessSnapshot[];
  history: ProcessHistoryRecord[];
  actions: ProcessActionRecord[];
  wsConnected: boolean;
  lastWsAt: string | null;
  cpuThreshold: number;
  ramThreshold: number;
  onRefresh: () => Promise<void>;
  onUpdateThresholds: (cpu: number, ram: number) => Promise<boolean>;
  onExplainProcess: (serverId: string, pid: number, processUid: string) => Promise<ProcessSnapshot | null>;
  onApproveAction: (payload: {
    server_id: string;
    pid: number;
    process_name: string;
    action_type: ProcessActionType;
    approver_name: string;
    rationale: string;
  }) => Promise<boolean>;
  onRejectAction: (payload: {
    server_id: string;
    pid: number;
    process_name: string;
    action_type: ProcessActionType;
    approver_name: string;
    reason: string;
  }) => Promise<boolean>;
}

type SubViewMode = "table" | "tree" | "history" | "alerts";

interface TreeNode {
  proc: ProcessSnapshot;
  children: TreeNode[];
}

function formatClock(iso?: string | null): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour12: false });
}

function formatStartDate(iso?: string | null): string {
  if (!iso) return "--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour12: false })}`;
}

export const LiveProcessIntelligenceView: React.FC<LiveProcessIntelligenceViewProps> = ({
  servers,
  processes,
  history,
  actions,
  wsConnected,
  lastWsAt,
  cpuThreshold,
  ramThreshold,
  onRefresh,
  onUpdateThresholds,
  onExplainProcess,
  onApproveAction,
  onRejectAction,
}) => {
  const [subView, setSubView] = useState<SubViewMode>("table");
  const [serverFilter, setServerFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [onlyAnomalies, setOnlyAnomalies] = useState(false);
  const [includeStopped, setIncludeStopped] = useState(true);
  const [historyTypeFilter, setHistoryTypeFilter] = useState<string>("all");

  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [timelineSamples, setTimelineSamples] = useState<ProcessHistoryRecord[]>([]);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [explainingUid, setExplainingUid] = useState<string | null>(null);

  const [editCpuThresh, setEditCpuThresh] = useState<number>(cpuThreshold);
  const [editRamThresh, setEditRamThresh] = useState<number>(ramThreshold);
  const [savingThresh, setSavingThresh] = useState(false);
  const [threshSavedMsg, setThreshSavedMsg] = useState<string | null>(null);

  const [expandedPids, setExpandedPids] = useState<Record<string, boolean>>({});

  const [actionType, setActionType] = useState<ProcessActionType>("investigate_deep");
  const [approverName, setApproverName] = useState("Arjun Mehta (Admin)");
  const [actionRationale, setActionRationale] = useState(
    "Reviewing process behavior and resource usage before any remediation."
  );
  const [submittingAction, setSubmittingAction] = useState(false);
  const [actionBanner, setActionBanner] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setEditCpuThresh(cpuThreshold);
    setEditRamThresh(ramThreshold);
  }, [cpuThreshold, ramThreshold]);

  const filteredProcesses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return processes.filter((p) => {
      if (serverFilter !== "all" && p.server_id !== serverFilter) return false;
      if (!includeStopped && !p.is_running) return false;
      if (onlyAnomalies && !p.anomaly_flag) return false;
      if (statusFilter !== "all") {
        if (statusFilter === "running_only" && !p.is_running) return false;
        else if (statusFilter === "stopped" && p.is_running) return false;
        else if (statusFilter !== "running_only" && statusFilter !== "stopped" && p.status.toLowerCase() !== statusFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${p.name} ${p.pid} ${p.ppid} ${p.server_hostname ?? ""} ${p.server_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [processes, serverFilter, includeStopped, onlyAnomalies, statusFilter, searchQuery]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return history.filter((h) => {
      if (serverFilter !== "all" && h.server_id !== serverFilter) return false;
      if (historyTypeFilter !== "all" && h.event_type !== historyTypeFilter) return false;
      if (q) {
        const hay = `${h.name} ${h.pid} ${h.ppid} ${h.event_type} ${JSON.stringify(h.details)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [history, serverFilter, historyTypeFilter, searchQuery]);

  const selectedProcess = useMemo(
    () => processes.find((p) => p.process_uid === selectedUid) ?? filteredProcesses[0] ?? null,
    [processes, filteredProcesses, selectedUid]
  );

  // Fetch per-process resource consumption timeline whenever selection or processes refresh
  useEffect(() => {
    if (!selectedProcess) {
      setTimelineSamples([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setLoadingTimeline(true);
      try {
        const res = await fetch(
          `/api/processes/metrics/${encodeURIComponent(selectedProcess.server_id)}/${selectedProcess.pid}?limit=45`
        );
        if (res.ok && !cancelled) {
          const data = await res.json();
          setTimelineSamples(data.samples ?? []);
        }
      } finally {
        if (!cancelled) setLoadingTimeline(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [selectedProcess?.process_uid, selectedProcess?.last_seen_at]);

  // Summary counts
  const runningCount = useMemo(
    () => processes.filter((p) => (serverFilter === "all" || p.server_id === serverFilter) && p.is_running).length,
    [processes, serverFilter]
  );
  const startedRecentCount = useMemo(
    () => history.filter((h) => (serverFilter === "all" || h.server_id === serverFilter) && h.event_type === "started").length,
    [history, serverFilter]
  );
  const stoppedRecentCount = useMemo(
    () =>
      history.filter(
        (h) =>
          (serverFilter === "all" || h.server_id === serverFilter) &&
          (h.event_type === "stopped" || h.event_type === "crashed")
      ).length,
    [history, serverFilter]
  );
  const alertProcs = useMemo(
    () =>
      processes.filter(
        (p) => (serverFilter === "all" || p.server_id === serverFilter) && p.anomaly_flag && p.is_running
      ),
    [processes, serverFilter]
  );

  // Build parent -> child process tree per server
  const processTreeRoots = useMemo(() => {
    const activeList = filteredProcesses.filter((p) => p.is_running);
    const byKey = new Map<string, TreeNode>();
    activeList.forEach((proc) => {
      byKey.set(`${proc.server_id}:${proc.pid}`, { proc, children: [] });
    });
    const roots: TreeNode[] = [];
    byKey.forEach((node) => {
      const parentKey = `${node.proc.server_id}:${node.proc.ppid}`;
      const parentNode = byKey.get(parentKey);
      if (parentNode && node.proc.pid !== node.proc.ppid) {
        parentNode.children.push(node);
      } else {
        roots.push(node);
      }
    });
    const sortNodes = (nodes: TreeNode[]) => {
      nodes.sort((a, b) => b.proc.cpu_percent - a.proc.cpu_percent || a.proc.pid - b.proc.pid);
      nodes.forEach((n) => sortNodes(n.children));
    };
    sortNodes(roots);
    return roots;
  }, [filteredProcesses]);

  // SVG chart paths for selected process resource consumption over time
  const chartSvg = useMemo(() => {
    if (timelineSamples.length === 0) return { cpu: "", ram: "", maxCpu: 100 };
    const w = 440;
    const h = 110;
    const step = w / Math.max(1, timelineSamples.length - 1);
    const maxCpu = Math.max(100, ...timelineSamples.map((s) => s.cpu_percent));
    const yCpu = (v: number) => Number((h - 10 - (Math.min(maxCpu, v) / maxCpu) * (h - 20)).toFixed(1));
    const yRam = (v: number) => Number((h - 10 - (Math.min(100, v) / 100) * (h - 20)).toFixed(1));
    const cpuPts = timelineSamples.map((s, idx) => `${(idx * step).toFixed(1)} ${yCpu(s.cpu_percent)}`);
    const ramPts = timelineSamples.map((s, idx) => `${(idx * step).toFixed(1)} ${yRam(s.memory_percent)}`);
    return {
      cpu: cpuPts.length > 1 ? `M${cpuPts.join(" L")}` : "",
      ram: ramPts.length > 1 ? `M${ramPts.join(" L")}` : "",
      maxCpu,
    };
  }, [timelineSamples]);

  const handleSaveThresholds = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingThresh(true);
    setThreshSavedMsg(null);
    try {
      const ok = await onUpdateThresholds(editCpuThresh, editRamThresh);
      setThreshSavedMsg(ok ? "Saved & synced via WebSocket" : "Failed to save thresholds");
    } finally {
      setSavingThresh(false);
    }
  };

  const handleExplainClick = async (proc: ProcessSnapshot) => {
    setExplainingUid(proc.process_uid);
    try {
      await onExplainProcess(proc.server_id, proc.pid, proc.process_uid);
    } finally {
      setExplainingUid(null);
    }
  };

  const handleApprove = async () => {
    if (!selectedProcess) return;
    setSubmittingAction(true);
    setActionBanner(null);
    try {
      const ok = await onApproveAction({
        server_id: selectedProcess.server_id,
        pid: selectedProcess.pid,
        process_name: selectedProcess.name,
        action_type: actionType,
        approver_name: approverName.trim() || "Administrator",
        rationale: actionRationale.trim() || "Administrator-approved process inspection",
      });
      setActionBanner(
        ok
          ? { ok: true, text: `Approved "${actionType}" for ${selectedProcess.name} (PID ${selectedProcess.pid}).` }
          : {
              ok: false,
              text: "Action blocked: termination is restricted exclusively to controlled_test sandbox processes.",
            }
      );
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleReject = async () => {
    if (!selectedProcess) return;
    setSubmittingAction(true);
    setActionBanner(null);
    try {
      const ok = await onRejectAction({
        server_id: selectedProcess.server_id,
        pid: selectedProcess.pid,
        process_name: selectedProcess.name,
        action_type: actionType,
        approver_name: approverName.trim() || "Administrator",
        reason: actionRationale.trim() || "Rejected by administrator",
      });
      setActionBanner(
        ok
          ? { ok: true, text: `Rejected "${actionType}" and recorded decision in audit log.` }
          : { ok: false, text: "Failed to record rejection." }
      );
    } finally {
      setSubmittingAction(false);
    }
  };

  const renderTreeNodes = (nodes: TreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      const key = `${node.proc.server_id}:${node.proc.pid}`;
      const hasChildren = node.children.length > 0;
      const expanded = expandedPids[key] ?? depth < 2;
      const selected = selectedProcess?.process_uid === node.proc.process_uid;
      return (
        <div key={node.proc.process_uid}>
          <div
            onClick={() => setSelectedUid(node.proc.process_uid)}
            style={{ paddingLeft: `${12 + depth * 18}px` }}
            className={`flex items-center justify-between gap-2 py-2 pr-3 border-b border-white/[0.05] text-xs cursor-pointer transition-colors ${
              selected ? "bg-[#3DDC97]/10 text-white" : "hover:bg-white/[0.03] text-[#D4DFEF]"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setExpandedPids((prev) => ({ ...prev, [key]: !expanded }));
                  }}
                  className="p-0.5 rounded hover:bg-white/[0.08] text-[#8B9BB4]"
                >
                  {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
              ) : (
                <span className="w-4 inline-block text-center text-[#6F809B]">└</span>
              )}
              <span className="font-medium text-white truncate">{node.proc.name}</span>
              <span className="font-mono text-[11px] text-[#8B9BB4] tabular-nums">
                PID {node.proc.pid} / PPID {node.proc.ppid}
              </span>
              {hasChildren && (
                <span className="font-mono text-[10px] text-[#6F809B] tabular-nums">
                  ({node.children.length} child{node.children.length === 1 ? "" : "ren"})
                </span>
              )}
            </div>
            <div className="flex items-center gap-4 font-mono text-[11px] tabular-nums shrink-0">
              <span className={node.proc.cpu_percent >= cpuThreshold ? "text-amber-300 font-semibold" : "text-[#3DDC97]"}>
                {node.proc.cpu_percent.toFixed(1)}% CPU
              </span>
              <span className={node.proc.memory_percent >= ramThreshold ? "text-rose-300 font-semibold" : "text-sky-300"}>
                {node.proc.memory_percent.toFixed(1)}% RAM
              </span>
              <span className="text-[#8B9BB4] w-16 text-right">{node.proc.status}</span>
            </div>
          </div>
          {hasChildren && expanded && renderTreeNodes(node.children, depth + 1)}
        </div>
      );
    });
  };

  const onlineAgents = useMemo(
    () =>
      servers.filter((srv) => {
        if (srv.status === "offline" || srv.connection_state === "disconnected") return false;
        const ts = Date.parse(srv.last_seen_at);
        return !Number.isNaN(ts) && Date.now() - ts <= 18_000;
      }),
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

  return (
    <div className="space-y-4">
      {/* Live WebSocket Status & Configurable Threshold Bar */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0C121C] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${
              wsConnected ? "text-[#3DDC97]" : "text-amber-300"
            }`}
          >
            {wsConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {wsConnected ? "WEBSOCKET LIVE" : "RECONNECTING WEBSOCKET..."}
          </span>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
              onlineAgents.length > 0
                ? "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                : "bg-rose-500/15 text-rose-300 border-rose-500/30"
            }`}
          >
            {onlineAgents.length > 0 ? `LIVE · ${onlineAgents.length} AGENT ONLINE` : "OFFLINE"}
          </span>
          <span className="text-[#8B9BB4] tabular-nums">
            {runningCount} active · {history.length} history events
            {onlineAgents.length === 0 && latestHeartbeatServer
              ? ` · Last heartbeat ${formatClock(latestHeartbeatServer.last_seen_at)} (${latestHeartbeatServer.hostname})`
              : lastWsAt
                ? ` · Last frame ${formatClock(lastWsAt)}`
                : ""}
          </span>
        </div>

        <form onSubmit={handleSaveThresholds} className="flex flex-wrap items-center gap-2 text-xs">
          <Sliders className="w-3.5 h-3.5 text-[#8B9BB4]" />
          <label className="text-[#8B9BB4]">CPU Alert %</label>
          <input
            type="number"
            min={5}
            max={100}
            step={1}
            value={editCpuThresh}
            onChange={(e) => setEditCpuThresh(Number(e.target.value))}
            className="w-16 px-2 py-1 rounded border border-white/[0.1] bg-[#080D15] text-white font-mono tabular-nums"
          />
          <label className="text-[#8B9BB4]">RAM Alert %</label>
          <input
            type="number"
            min={5}
            max={100}
            step={1}
            value={editRamThresh}
            onChange={(e) => setEditRamThresh(Number(e.target.value))}
            className="w-16 px-2 py-1 rounded border border-white/[0.1] bg-[#080D15] text-white font-mono tabular-nums"
          />
          <button
            type="submit"
            disabled={savingThresh}
            className="px-2.5 py-1 rounded border border-[#3DDC97]/35 bg-[#3DDC97]/15 hover:bg-[#3DDC97]/25 text-[#3DDC97] font-medium whitespace-nowrap"
          >
            {savingThresh ? "Saving..." : "Apply Thresholds"}
          </button>
          {threshSavedMsg && <span className="text-[11px] text-[#3DDC97]">{threshSavedMsg}</span>}
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white whitespace-nowrap"
          >
            <RefreshCw className="w-3 h-3 text-[#3DDC97]" />
            Sync
          </button>
        </form>
      </div>

      {/* 4-Column Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <span className="text-xs text-[#8B9BB4] block">Running Processes</span>
          <b className="text-2xl font-semibold font-mono text-white block mt-1 tabular-nums">{runningCount}</b>
          <span className="text-xs text-[#6F809B] block mt-1">
            Live OS process snapshots via psutil
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <span className="text-xs text-[#8B9BB4] block">Newly Started Detected</span>
          <b className="text-2xl font-semibold font-mono text-[#3DDC97] block mt-1 tabular-nums">
            {startedRecentCount}
          </b>
          <span className="text-xs text-[#6F809B] block mt-1">
            Automatic new PID &amp; start-time detection
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <span className="text-xs text-[#8B9BB4] block">Stopped / Exited Processes</span>
          <b className="text-2xl font-semibold font-mono text-amber-300 block mt-1 tabular-nums">
            {stoppedRecentCount}
          </b>
          <span className="text-xs text-[#6F809B] block mt-1">
            Terminated &amp; crash-exit lifecycle records
          </span>
        </article>

        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4">
          <span className="text-xs text-[#8B9BB4] block">Threshold Alerts Active</span>
          <b
            className={`text-2xl font-semibold font-mono block mt-1 tabular-nums ${
              alertProcs.length > 0 ? "text-rose-400" : "text-white"
            }`}
          >
            {alertProcs.length}
          </b>
          <span className="text-xs text-[#6F809B] block mt-1 tabular-nums">
            CPU &ge; {cpuThreshold}% or RAM &ge; {ramThreshold}% (review only)
          </span>
        </article>
      </div>

      {/* View Mode Tabs & Search/Filter Toolbar */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[#080D15] border border-white/[0.06]">
            {(
              [
                { id: "table", label: "Process Table", icon: <Cpu className="w-3.5 h-3.5" /> },
                { id: "tree", label: "Process Tree", icon: <GitFork className="w-3.5 h-3.5" /> },
                { id: "history", label: "Activity Timeline & History", icon: <History className="w-3.5 h-3.5" /> },
                { id: "alerts", label: `Alerts & Approvals (${alertProcs.length})`, icon: <ShieldAlert className="w-3.5 h-3.5" /> },
              ] as Array<{ id: SubViewMode; label: string; icon: React.ReactNode }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubView(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  subView === tab.id
                    ? "bg-[#3DDC97]/15 text-[#3DDC97] border border-[#3DDC97]/30"
                    : "text-[#8B9BB4] hover:text-white border border-transparent"
                }`}
              >
                {tab.icon}
                {tab.label}
              </button>
            ))}
          </div>

          <div className="text-[11px] text-[#8B9BB4] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#3DDC97]" />
            <span>Metadata only · No auto-termination · Admin approval required</span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-center">
          <div className="relative lg:col-span-2">
            <Search className="w-3.5 h-3.5 text-[#6F809B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search process name, PID, or parent PID..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white placeholder:text-[#6F809B] focus:outline-none focus:border-[#3DDC97]/50"
            />
          </div>

          <select
            value={serverFilter}
            onChange={(e) => setServerFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
          >
            <option value="all">All Authorized Computers</option>
            {servers.map((s) => (
              <option key={s.server_id} value={s.server_id}>
                {s.hostname} ({s.os_name})
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
          >
            <option value="all">All Process States</option>
            <option value="running_only">Active Only</option>
            <option value="running">Status: running</option>
            <option value="sleeping">Status: sleeping</option>
            <option value="stopped">Stopped / Exited</option>
            <option value="crashed">Crashed</option>
          </select>

          <div className="flex items-center justify-between gap-2 text-xs text-[#9FB0C7]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={onlyAnomalies}
                onChange={(e) => setOnlyAnomalies(e.target.checked)}
                className="accent-[#3DDC97]"
              />
              Alerts only
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={includeStopped}
                onChange={(e) => setIncludeStopped(e.target.checked)}
                className="accent-[#3DDC97]"
              />
              Show stopped
            </label>
          </div>
        </div>
      </div>

      {/* Main Split: Process Views (Left) + Resource Graph / AI Explain / Admin Approval (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-[1.45fr_1fr] gap-4 items-start">
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] overflow-hidden">
          {processes.length === 0 ? (
            <div className="p-8 text-center space-y-2.5">
              <Terminal className="w-6 h-6 text-[#3DDC97] mx-auto" />
              <h3 className="text-sm font-semibold text-white">Waiting for Process Telemetry</h3>
              <p className="text-xs text-[#8B9BB4] max-w-lg mx-auto">
                Start the Python monitoring agent on your authorized Windows or Linux computer to stream live processes,
                start/stop lifecycle updates, and resource charts over WebSocket:
              </p>
              <pre className="rounded-lg bg-[#05080F] border border-white/[0.08] p-3 text-[11px] font-mono text-[#D4DFEF] text-left max-w-xl mx-auto overflow-x-auto">
{`# Windows 10 / 11 PowerShell:
.\\scripts\\start-windows.ps1 -WithAgent -WinEventLog -WatchService "Spooler,W32Time"

# Or run agent directly:
.venv\\Scripts\\python.exe agent\\sentinel_agent.py --server-url http://127.0.0.1:3000 --win-eventlog

# Linux / macOS:
.venv/bin/python agent/sentinel_agent.py --server-url http://127.0.0.1:3000`}
              </pre>
            </div>
          ) : subView === "table" ? (
            <div>
              <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-white">Running &amp; Recent Processes</h2>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold border ${
                      onlineAgents.length > 0
                        ? "bg-emerald-500/15 text-[#3DDC97] border-emerald-500/30"
                        : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                    }`}
                  >
                    {onlineAgents.length > 0 ? "LIVE PSUTIL" : "OFFLINE SNAPSHOT"}
                  </span>
                </div>
                <span className="font-mono text-xs text-[#8B9BB4] tabular-nums">
                  {filteredProcesses.length} shown
                </span>
              </div>
              <div className="overflow-x-auto max-h-[620px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-[#090E17] border-b border-white/[0.08] text-[11px] font-mono text-[#8B9BB4]">
                    <tr>
                      <th className="py-2.5 px-3">Process Name</th>
                      <th className="py-2.5 px-2 text-right">PID</th>
                      <th className="py-2.5 px-2 text-right">PPID</th>
                      <th className="py-2.5 px-2 text-right">CPU %</th>
                      <th className="py-2.5 px-2 text-right">RAM % / MB</th>
                      <th className="py-2.5 px-2">Status</th>
                      <th className="py-2.5 px-3">Started</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {filteredProcesses.map((proc) => {
                      const active = selectedProcess?.process_uid === proc.process_uid;
                      return (
                        <tr
                          key={proc.process_uid}
                          onClick={() => setSelectedUid(proc.process_uid)}
                          className={`cursor-pointer transition-colors ${
                            active ? "bg-[#3DDC97]/10" : "hover:bg-white/[0.03]"
                          }`}
                        >
                          <td className="py-2 px-3">
                            <div className="font-medium text-white truncate max-w-[200px]">{proc.name}</div>
                            <div className="text-[11px] text-[#6F809B] font-mono">
                              {proc.server_hostname || proc.server_id}
                              {proc.anomaly_flag ? " · Threshold Alert" : ""}
                            </div>
                          </td>
                          <td className="py-2 px-2 text-right font-mono text-[#D4DFEF] tabular-nums">{proc.pid}</td>
                          <td className="py-2 px-2 text-right font-mono text-[#8B9BB4] tabular-nums">{proc.ppid}</td>
                          <td
                            className={`py-2 px-2 text-right font-mono font-semibold tabular-nums ${
                              proc.cpu_percent >= cpuThreshold ? "text-rose-400" : "text-[#3DDC97]"
                            }`}
                          >
                            {proc.cpu_percent.toFixed(1)}%
                          </td>
                          <td
                            className={`py-2 px-2 text-right font-mono tabular-nums ${
                              proc.memory_percent >= ramThreshold ? "text-rose-400 font-semibold" : "text-sky-300"
                            }`}
                          >
                            {proc.memory_percent.toFixed(1)}% · {proc.memory_mb.toFixed(0)} MB
                          </td>
                          <td className="py-2 px-2 font-mono text-[11px]">
                            <span
                              className={
                                !proc.is_running
                                  ? "text-amber-300"
                                  : proc.anomaly_flag
                                    ? "text-rose-300"
                                    : "text-[#3DDC97]"
                              }
                            >
                              {proc.is_running ? proc.status : proc.status === "crashed" ? "crashed" : "stopped"}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[#8B9BB4] whitespace-nowrap tabular-nums">
                            {formatClock(proc.start_time)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : subView === "tree" ? (
            <div>
              <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">Parent-Child Process Tree</h2>
                  <p className="text-xs text-[#8B9BB4]">
                    Click branches to expand/collapse parent-child hierarchies on authorized machines.
                  </p>
                </div>
                <span className="font-mono text-xs text-[#3DDC97] tabular-nums">
                  {processTreeRoots.length} root node{processTreeRoots.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className="max-h-[620px] overflow-y-auto">
                {processTreeRoots.length === 0 ? (
                  <p className="p-6 text-xs text-[#8B9BB4]">No active processes match the current filter.</p>
                ) : (
                  renderTreeNodes(processTreeRoots, 0)
                )}
              </div>
            </div>
          ) : subView === "history" ? (
            <div>
              <div className="px-4 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Process Activity Timeline &amp; Searchable History</h2>
                  <p className="text-xs text-[#8B9BB4]">
                    Automatic newly started, stopped, crashed, and threshold-spike records stored in SQLite.
                  </p>
                </div>
                <select
                  value={historyTypeFilter}
                  onChange={(e) => setHistoryTypeFilter(e.target.value)}
                  className="px-2.5 py-1 rounded border border-white/[0.1] bg-[#080D15] text-xs text-white"
                >
                  <option value="all">All Transitions</option>
                  <option value="started">Started</option>
                  <option value="stopped">Stopped</option>
                  <option value="crashed">Crashed</option>
                  <option value="resource_spike">Resource Spike</option>
                </select>
              </div>
              <div className="divide-y divide-white/[0.05] max-h-[620px] overflow-y-auto">
                {filteredHistory.length === 0 ? (
                  <p className="p-6 text-xs text-[#8B9BB4]">No lifecycle transitions match your search yet.</p>
                ) : (
                  filteredHistory.map((item) => (
                    <div
                      key={item.history_id}
                      onClick={() => setSelectedUid(item.process_uid)}
                      className="px-4 py-3 hover:bg-white/[0.03] cursor-pointer flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                          <span
                            className={`font-semibold uppercase ${
                              item.event_type === "started"
                                ? "text-[#3DDC97]"
                                : item.event_type === "crashed" || item.event_type === "resource_spike"
                                  ? "text-rose-400"
                                  : "text-amber-300"
                            }`}
                          >
                            {item.event_type}
                          </span>
                          <span className="text-white font-semibold">{item.name}</span>
                          <span className="text-[#8B9BB4] tabular-nums">
                            PID {item.pid} / PPID {item.ppid}
                          </span>
                        </div>
                        <p className="text-[#9FB0C7]">
                          {String(item.details?.reason || `CPU ${item.cpu_percent}% · RAM ${item.memory_percent}% (${item.memory_mb} MB)`)}
                        </p>
                      </div>
                      <span className="font-mono text-[11px] text-[#6F809B] whitespace-nowrap tabular-nums">
                        {formatClock(item.timestamp)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="p-4 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-white">High Resource Alerts &amp; Approval Ledger</h2>
                <p className="text-xs text-[#8B9BB4]">
                  Processes exceeding CPU/RAM thresholds are flagged for human review—never labeled malicious or killed automatically.
                </p>
              </div>

              {alertProcs.length === 0 ? (
                <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-4 text-xs text-[#8B9BB4]">
                  No active processes currently exceed CPU &ge; {cpuThreshold}% or RAM &ge; {ramThreshold}%.
                </div>
              ) : (
                <div className="space-y-2">
                  {alertProcs.map((ap) => (
                    <div
                      key={ap.process_uid}
                      onClick={() => setSelectedUid(ap.process_uid)}
                      className="rounded-lg border border-rose-500/30 bg-rose-500/[0.06] p-3 cursor-pointer flex items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-white">
                          {ap.name} (PID {ap.pid})
                        </span>
                        <p className="text-[#D4DFEF] mt-0.5">{ap.anomaly_reason}</p>
                      </div>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setSelectedUid(ap.process_uid);
                          handleExplainClick(ap);
                        }}
                        className="px-2.5 py-1 rounded bg-[#3DDC97]/15 text-[#3DDC97] border border-[#3DDC97]/30 font-semibold shrink-0"
                      >
                        Explain with AI
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-2 border-t border-white/[0.08] space-y-2">
                <h3 className="text-xs font-semibold text-white">Administrator Process Action Decisions</h3>
                {actions.length === 0 ? (
                  <p className="text-xs text-[#8B9BB4]">No administrator process approvals or rejections recorded yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-60 overflow-y-auto">
                    {actions.map((act) => (
                      <div
                        key={act.action_id}
                        className="rounded border border-white/[0.06] bg-[#080D15] px-3 py-2 text-xs flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <span className={act.decision === "approved" ? "text-[#3DDC97] font-mono" : "text-rose-300 font-mono"}>
                            {act.decision.toUpperCase()}
                          </span>{" "}
                          <span className="text-white font-medium">
                            {act.action_type} · {act.process_name} (PID {act.pid})
                          </span>
                          <p className="text-[11px] text-[#8B9BB4] truncate">
                            By {act.approver_name} — {act.rationale}
                          </p>
                        </div>
                        <span className="font-mono text-[10px] text-[#6F809B] shrink-0">
                          {formatClock(act.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </article>

        {/* Right Column: Selected Process Detail, Time-Series Chart, AI Explanation & Admin Approval */}
        <div className="space-y-4">
          {selectedProcess ? (
            <>
              <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-[11px] font-mono text-[#3DDC97]">PROCESS INSPECTOR</span>
                    <h3 className="text-base font-semibold text-white truncate">{selectedProcess.name}</h3>
                    <div className="text-xs font-mono text-[#8B9BB4] tabular-nums">
                      PID {selectedProcess.pid} · PPID {selectedProcess.ppid} ·{" "}
                      {selectedProcess.server_hostname || selectedProcess.server_id}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={explainingUid === selectedProcess.process_uid}
                    onClick={() => handleExplainClick(selectedProcess)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] disabled:opacity-50 text-[#070B12] shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {explainingUid === selectedProcess.process_uid ? "Explaining..." : "Explain with AI"}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg border border-white/[0.06] bg-[#080D15] p-3 text-xs font-mono tabular-nums">
                  <div>
                    <span className="text-[10px] text-[#6F809B] block">CPU</span>
                    <span className="text-white font-semibold">{selectedProcess.cpu_percent.toFixed(1)}%</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6F809B] block">MEMORY</span>
                    <span className="text-white font-semibold">
                      {selectedProcess.memory_percent.toFixed(1)}% ({selectedProcess.memory_mb.toFixed(0)} MB)
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6F809B] block">STATUS</span>
                    <span className={selectedProcess.is_running ? "text-[#3DDC97]" : "text-amber-300"}>
                      {selectedProcess.is_running ? selectedProcess.status : "stopped"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#6F809B] block">STARTED</span>
                    <span className="text-[#B8C5D9] text-[11px]">{formatStartDate(selectedProcess.start_time)}</span>
                  </div>
                </div>

                {/* Resource Consumption Over Time Chart */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-white flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-[#3DDC97]" />
                      Resource Consumption Over Time
                    </span>
                    <span className="font-mono text-[11px] text-[#8B9BB4] tabular-nums">
                      {loadingTimeline ? "Loading..." : `${timelineSamples.length} sample(s)`}
                    </span>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-2.5">
                    {timelineSamples.length < 2 ? (
                      <p className="text-[11px] text-[#8B9BB4] py-4 text-center">
                        Collecting time-series samples for PID {selectedProcess.pid}...
                      </p>
                    ) : (
                      <svg viewBox="0 0 440 110" className="w-full h-28 overflow-visible" role="img" aria-label="Process resource history">
                        <line x1="0" y1="55" x2="440" y2="55" stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                        {chartSvg.ram && <path d={chartSvg.ram} fill="none" stroke="#38BDF8" strokeWidth="1.75" />}
                        {chartSvg.cpu && <path d={chartSvg.cpu} fill="none" stroke="#3DDC97" strokeWidth="2.1" />}
                      </svg>
                    )}
                    <div className="flex items-center justify-between text-[10px] font-mono text-[#8B9BB4] pt-1">
                      <span className="text-[#3DDC97]">Green: CPU %</span>
                      <span className="text-sky-400">Blue: RAM %</span>
                    </div>
                  </div>
                </div>
              </article>

              {/* AI Behavior Explanation Card */}
              <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">AI Process Behavior Explanation</h3>
                  {selectedProcess.ai_explanation && (
                    <span className="font-mono text-[11px] text-[#3DDC97] tabular-nums">
                      {selectedProcess.ai_explanation.confidence_percent}% confidence · {selectedProcess.ai_explanation.model}
                    </span>
                  )}
                </div>

                {selectedProcess.ai_explanation ? (
                  <div className="space-y-2 text-xs">
                    {selectedProcess.ai_explanation.insufficient_evidence && (
                      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-amber-200 flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>More investigation is needed — explanation grounded strictly in partial process metadata.</span>
                      </div>
                    )}
                    <p className="text-[#D4DFEF] leading-relaxed">{selectedProcess.ai_explanation.summary}</p>
                    <div className="text-[11px] text-[#9FB0C7]">
                      <strong className="text-white">Parent/Child Context:</strong>{" "}
                      {selectedProcess.ai_explanation.parent_child_context}
                    </div>
                    <div className="text-[11px] text-[#9FB0C7]">
                      <strong className="text-white">Observed Facts:</strong>
                      <ul className="list-disc list-inside mt-0.5 space-y-0.5">
                        {selectedProcess.ai_explanation.observed_facts.map((f, idx) => (
                          <li key={idx}>{f}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="text-[11px] text-[#3DDC97]">
                      <strong>Recommended Admin Action:</strong>{" "}
                      {selectedProcess.ai_explanation.recommended_admin_action}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#8B9BB4]">
                    Click <strong>Explain with AI</strong> to analyze this process using collected telemetry, parent-child
                    relationships, and lifecycle history. Sentinel never classifies a process as malicious from its name or resource usage alone.
                  </p>
                )}
              </article>

              {/* Administrator Approval Panel for Process Management */}
              <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Administrator Process Action</h3>
                  <span className="font-mono text-[11px] text-amber-300">Approval Required</span>
                </div>

                <select
                  value={actionType}
                  onChange={(e) => setActionType(e.target.value as ProcessActionType)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white"
                >
                  <option value="investigate_deep">Run Deep AI Evidence Investigation</option>
                  <option value="simulate_restart_test">Simulate Restart in Controlled Test Sandbox</option>
                  <option value="terminate_controlled_test">Approve Controlled Test Termination (sandbox only)</option>
                </select>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <input
                    type="text"
                    value={approverName}
                    onChange={(e) => setApproverName(e.target.value)}
                    placeholder="Administrator Name"
                    className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
                  />
                  <input
                    type="text"
                    value={actionRationale}
                    onChange={(e) => setActionRationale(e.target.value)}
                    placeholder="Reason / Rationale"
                    className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
                  />
                </div>

                {actionBanner && (
                  <div
                    className={`rounded-lg border p-2.5 text-xs flex items-center gap-2 ${
                      actionBanner.ok
                        ? "border-emerald-500/30 bg-emerald-500/10 text-[#3DDC97]"
                        : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                    }`}
                  >
                    {actionBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <Server className="w-4 h-4 shrink-0" />}
                    <span>{actionBanner.text}</span>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submittingAction}
                    onClick={handleApprove}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] disabled:opacity-50 text-[#070B12]"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Approve Action
                  </button>
                  <button
                    type="button"
                    disabled={submittingAction}
                    onClick={handleReject}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 text-rose-200"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Reject
                  </button>
                </div>
              </article>
            </>
          ) : (
            <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 text-xs text-[#8B9BB4]">
              Select any process from the table, tree, or timeline to view its resource chart, parent/child tree, and AI analysis.
            </article>
          )}
        </div>
      </div>
    </div>
  );
};
