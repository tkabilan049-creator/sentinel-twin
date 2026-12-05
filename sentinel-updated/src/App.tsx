import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FlaskConical,
  LayoutDashboard,
  Network,
  Radio,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { AiInvestigationView } from "./components/AiInvestigationView";
import { ApiGatewayView } from "./components/ApiGatewayView";
import { CommandCenterView } from "./components/CommandCenterView";
import { DigitalTwinView } from "./components/DigitalTwinView";
import { DownloadModal } from "./components/DownloadModal";
import { IncidentsView } from "./components/IncidentsView";
import { LiveProcessIntelligenceView } from "./components/LiveProcessIntelligenceView";
import { LiveServerActivityView } from "./components/LiveServerActivityView";
import { RecoveryLabView } from "./components/RecoveryLabView";
import { SentinelChatDrawer } from "./components/SentinelChatDrawer";
import { SettingsView } from "./components/SettingsView";
import {
  DEFAULT_GATEWAY_STATE,
  DEFAULT_SETTINGS,
  FAULT_SCENARIOS,
  INITIAL_NODES,
  RECOVERY_STRATEGIES,
  SEED_INCIDENTS,
  VIEW_META,
  createInitialClientTelemetry,
} from "./data/sentinelBaseline";
import type {
  AuditLogEntry,
  ChatMessage,
  CorrelatedIncident,
  DigitalTwinSimulationResult,
  FaultId,
  GatewayState,
  IncidentRecord,
  LiveRecoveryRecord,
  LiveRecoveryStrategyId,
  LiveRecoveryStrategyInfo,
  LiveServerEvent,
  MonitoredServer,
  NavTabId,
  NodeId,
  ProcessActionRecord,
  ProcessActionType,
  ProcessHistoryRecord,
  ProcessSnapshot,
  SentinelSettings,
  StrategyId,
  TelemetrySample,
  TopologyNode,
  VerificationResult,
} from "./types/sentinel";

const NAV_ITEMS: Array<{ id: NavTabId; label: string; icon: React.ReactNode }> = [
  { id: "command", label: "Command Center", icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: "live_activity", label: "Live Server Activity", icon: <Radio className="w-4 h-4" /> },
  { id: "process_intelligence", label: "Live Process Intelligence", icon: <Cpu className="w-4 h-4" /> },
  { id: "gateway", label: "API Gateway", icon: <Terminal className="w-4 h-4" /> },
  { id: "twin", label: "Digital Twin", icon: <Network className="w-4 h-4" /> },
  { id: "investigation", label: "AI Investigation", icon: <Search className="w-4 h-4" /> },
  { id: "recovery", label: "Recovery Lab", icon: <FlaskConical className="w-4 h-4" /> },
  { id: "incidents", label: "Incidents", icon: <ShieldAlert className="w-4 h-4" /> },
  { id: "settings", label: "Settings", icon: <Settings className="w-4 h-4" /> },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTabId>("command");

  // Legacy Control Plane & Chaos Twin state
  const [telemetry, setTelemetry] = useState<TelemetrySample[]>(createInitialClientTelemetry);
  const [gateway, setGateway] = useState<GatewayState>(DEFAULT_GATEWAY_STATE);
  const [nodes, setNodes] = useState<Record<NodeId, TopologyNode>>(INITIAL_NODES);
  const [incidents, setIncidents] = useState<IncidentRecord[]>(SEED_INCIDENTS);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string>(SEED_INCIDENTS[0].id);
  const [selectedNodeId, setSelectedNodeId] = useState<NodeId>("app");
  const [activeScenario, setActiveScenario] = useState<Exclude<FaultId, "none"> | null>(null);
  const [selectedStrategyId, setSelectedStrategyId] = useState<StrategyId>("restart");
  const [executionProgress, setExecutionProgress] = useState<number | null>(null);
  const [lastVerification, setLastVerification] = useState<VerificationResult | null>(null);
  const [suggestedFallback, setSuggestedFallback] = useState<StrategyId | null>(null);
  const [aiAnalyzingChaos, setAiAnalyzingChaos] = useState(false);

  // Settings, Copilot, Export & Chaos Approval Modal
  const [settings, setSettings] = useState<SentinelSettings>(DEFAULT_SETTINGS);
  const [policyUpdatedAt, setPolicyUpdatedAt] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: "seed-ai-1",
      role: "ai",
      text: "Sentinel Copilot online. Ask about live server agent telemetry, gateway routes, correlated incidents, or Digital Twin recovery plans.",
    },
  ]);
  const [chatLoading, setChatLoading] = useState(false);
  const [pendingChatPrompt, setPendingChatPrompt] = useState("");
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [chaosApprovalOpen, setChaosApprovalOpen] = useState(false);
  const [toast, setToast] = useState<{ title: string; body: string } | null>(null);

  // Real-Time Server Monitoring Agent State (FastAPI + SQLite + SSE)
  const [liveServers, setLiveServers] = useState<MonitoredServer[]>([]);
  const [liveEvents, setLiveEvents] = useState<LiveServerEvent[]>([]);
  const [liveIncidents, setLiveIncidents] = useState<CorrelatedIncident[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [liveStrategies, setLiveStrategies] = useState<LiveRecoveryStrategyInfo[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [lastSseAt, setLastSseAt] = useState<string | null>(null);
  const [focusedLiveIncidentId, setFocusedLiveIncidentId] = useState<string | null>(null);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());

  // Live Process Intelligence State (WebSocket + FastAPI + SQLite)
  const [liveProcesses, setLiveProcesses] = useState<ProcessSnapshot[]>([]);
  const [processHistory, setProcessHistory] = useState<ProcessHistoryRecord[]>([]);
  const [processActions, setProcessActions] = useState<ProcessActionRecord[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [lastWsAt, setLastWsAt] = useState<string | null>(null);
  const [procCpuThreshold, setProcCpuThreshold] = useState<number>(75);
  const [procRamThreshold, setProcRamThreshold] = useState<number>(50);

  const incidentCounterRef = useRef(2040);

  const showToast = useCallback((title: string, body: string) => {
    setToast({ title, body });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Poll legacy gateway telemetry state
  const fetchGatewayState = useCallback(async () => {
    try {
      const res = await fetch("/api/gateway/state");
      if (!res.ok) return;
      const data = (await res.json()) as GatewayState;
      setGateway(data);
      if (Array.isArray(data.telemetryHistory) && data.telemetryHistory.length > 0) {
        setTelemetry(data.telemetryHistory);
      }
      if (data.lastVerification) {
        setLastVerification(data.lastVerification);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  // Load FastAPI real-time monitoring snapshot
  const refreshLiveMonitoring = useCallback(async () => {
    try {
      const [srvRes, evRes, incRes, auditRes, stratRes] = await Promise.all([
        fetch("/api/servers"),
        fetch("/api/events?limit=150"),
        fetch("/api/incidents"),
        fetch("/api/audit-logs?limit=100"),
        fetch("/api/recovery/strategies"),
      ]);

      if (srvRes.ok) {
        const d = await srvRes.json();
        setLiveServers(d.servers ?? []);
      }
      if (evRes.ok) {
        const d = await evRes.json();
        setLiveEvents(d.events ?? []);
      }
      if (incRes.ok) {
        const d = await incRes.json();
        setLiveIncidents(d.incidents ?? []);
      }
      if (auditRes.ok) {
        const d = await auditRes.json();
        setAuditLogs(d.audit_logs ?? []);
      }
      if (stratRes.ok) {
        const d = await stratRes.json();
        setLiveStrategies(d.strategies ?? []);
      }

      const [procRes, histRes, actRes, polRes] = await Promise.all([
        fetch("/api/processes?limit=300"),
        fetch("/api/processes/history?limit=150"),
        fetch("/api/processes/actions?limit=50"),
        fetch("/api/settings/policy"),
      ]);
      if (procRes.ok) {
        const d = await procRes.json();
        setLiveProcesses(d.processes ?? []);
        if (typeof d.cpu_threshold === "number") setProcCpuThreshold(d.cpu_threshold);
        if (typeof d.ram_threshold === "number") setProcRamThreshold(d.ram_threshold);
      }
      if (histRes.ok) {
        const d = await histRes.json();
        setProcessHistory(d.history ?? []);
      }
      if (actRes.ok) {
        const d = await actRes.json();
        setProcessActions(d.actions ?? []);
      }
      if (polRes.ok) {
        const d = await polRes.json();
        if (d.policy) {
          setSettings({
            cpuThreshold: d.policy.cpu_threshold ?? DEFAULT_SETTINGS.cpuThreshold,
            memThreshold: d.policy.ram_threshold ?? DEFAULT_SETTINGS.memThreshold,
            errThreshold: d.policy.err_threshold ?? DEFAULT_SETTINGS.errThreshold,
            answerStyle: d.policy.answer_style ?? DEFAULT_SETTINGS.answerStyle,
            autoInvestigate: Boolean(d.policy.auto_investigate ?? DEFAULT_SETTINGS.autoInvestigate),
            autoHealLowRisk: Boolean(d.policy.auto_heal_low_risk ?? DEFAULT_SETTINGS.autoHealLowRisk),
          });
          setPolicyUpdatedAt(d.policy.updated_at ?? null);
        }
      }
    } catch {
      // FastAPI starting or temporarily unavailable
    }
  }, []);

  useEffect(() => {
    fetchGatewayState();
    refreshLiveMonitoring();
    const gwTimer = window.setInterval(fetchGatewayState, 2500);
    const liveTimer = window.setInterval(refreshLiveMonitoring, 12000);
    const stalenessTimer = window.setInterval(() => setNowTickMs(Date.now()), 5000);
    return () => {
      window.clearInterval(gwTimer);
      window.clearInterval(liveTimer);
      window.clearInterval(stalenessTimer);
    };
  }, [fetchGatewayState, refreshLiveMonitoring]);

  // Real-time SSE stream subscription (zero manual refresh needed)
  useEffect(() => {
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      source = new EventSource("/api/stream/events");

      source.addEventListener("connected", () => {
        setSseConnected(true);
        setLastSseAt(new Date().toISOString());
      });

      source.addEventListener("server_health", (evt) => {
        setSseConnected(true);
        setLastSseAt(new Date().toISOString());
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as { server?: MonitoredServer };
          const srv = parsed.server;
          if (!srv) return;
          const resolvedConn =
            srv.connection_state ?? (srv.status === "offline" ? ("disconnected" as const) : ("connected" as const));
          setLiveServers((prev) => {
            const exists = prev.some((item) => item.server_id === srv.server_id);
            const next = exists
              ? prev.map((item) => (item.server_id === srv.server_id ? { ...item, ...srv, connection_state: resolvedConn } : item))
              : [{ ...srv, connection_state: resolvedConn }, ...prev];
            return next;
          });
        } catch {
          // ignore malformed SSE frame
        }
      });

      source.addEventListener("event_created", (evt) => {
        setSseConnected(true);
        setLastSseAt(new Date().toISOString());
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as { event?: LiveServerEvent };
          const ev = parsed.event;
          if (!ev) return;
          setLiveEvents((prev) => {
            const without = prev.filter((item) => item.event_id !== ev.event_id);
            return [ev, ...without].slice(0, 200);
          });
          if (ev.severity === "CRITICAL" || ev.severity === "HIGH") {
            showToast(`Live ${ev.severity} Event · ${ev.server_hostname || ev.server_id}`, ev.title);
          }
        } catch {
          // ignore
        }
      });

      source.addEventListener("event_analyzed", (evt) => {
        setSseConnected(true);
        setLastSseAt(new Date().toISOString());
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as { event?: LiveServerEvent };
          const ev = parsed.event;
          if (!ev) return;
          setLiveEvents((prev) => {
            const exists = prev.some((item) => item.event_id === ev.event_id);
            return exists
              ? prev.map((item) => (item.event_id === ev.event_id ? ev : item))
              : [ev, ...prev].slice(0, 200);
          });
        } catch {
          // ignore
        }
      });

      source.addEventListener("incident_updated", (evt) => {
        setSseConnected(true);
        setLastSseAt(new Date().toISOString());
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as { incident?: CorrelatedIncident };
          const inc = parsed.incident;
          if (!inc) return;
          setLiveIncidents((prev) => {
            const exists = prev.some((item) => item.incident_id === inc.incident_id);
            return exists
              ? prev.map((item) => (item.incident_id === inc.incident_id ? inc : item))
              : [inc, ...prev];
          });
        } catch {
          // ignore
        }
      });

      source.addEventListener("recovery_updated", () => {
        setLastSseAt(new Date().toISOString());
        refreshLiveMonitoring();
      });

      source.addEventListener("audit_logged", (evt) => {
        setLastSseAt(new Date().toISOString());
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as { audit?: AuditLogEntry };
          const entry = parsed.audit;
          if (!entry) return;
          setAuditLogs((prev) => [entry, ...prev].slice(0, 100));
        } catch {
          // ignore
        }
      });

      source.addEventListener("policy_updated", (evt) => {
        setLastSseAt(new Date().toISOString());
        try {
          const parsed = JSON.parse((evt as MessageEvent).data) as { policy?: Record<string, unknown> };
          const p = parsed.policy;
          if (!p) return;
          setSettings((prev) => ({
            ...prev,
            cpuThreshold: typeof p.cpu_threshold === "number" ? p.cpu_threshold : prev.cpuThreshold,
            memThreshold: typeof p.ram_threshold === "number" ? p.ram_threshold : prev.memThreshold,
            errThreshold: typeof p.err_threshold === "number" ? p.err_threshold : prev.errThreshold,
            answerStyle: (p.answer_style as SentinelSettings["answerStyle"]) ?? prev.answerStyle,
            autoInvestigate: typeof p.auto_investigate === "boolean" ? p.auto_investigate : prev.autoInvestigate,
            autoHealLowRisk: typeof p.auto_heal_low_risk === "boolean" ? p.auto_heal_low_risk : prev.autoHealLowRisk,
          }));
          if (typeof p.updated_at === "string") setPolicyUpdatedAt(p.updated_at);
        } catch {
          // ignore
        }
      });

      source.onerror = () => {
        setSseConnected(false);
        source?.close();
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [refreshLiveMonitoring, showToast]);

  // Real-Time WebSocket for Process Intelligence (/api/ws/processes)
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let disposed = false;

    const connectWs = () => {
      if (disposed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/api/ws/processes`);

      ws.onopen = () => {
        setWsConnected(true);
        setLastWsAt(new Date().toISOString());
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 20000);
      };

      ws.onmessage = (evt) => {
        setWsConnected(true);
        setLastWsAt(new Date().toISOString());
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === "initial_sync") {
            if (Array.isArray(msg.processes)) setLiveProcesses(msg.processes);
            if (Array.isArray(msg.history)) setProcessHistory(msg.history);
            if (typeof msg.cpu_threshold === "number") setProcCpuThreshold(msg.cpu_threshold);
            if (typeof msg.ram_threshold === "number") setProcRamThreshold(msg.ram_threshold);
          } else if (msg.type === "process_update") {
            if (Array.isArray(msg.processes)) {
              setLiveProcesses((prev) => {
                const otherServers = prev.filter((p) => p.server_id !== msg.server_id);
                const stoppedSame = prev.filter((p) => p.server_id === msg.server_id && !p.is_running).slice(0, 40);
                return [...msg.processes, ...stoppedSame, ...otherServers].slice(0, 400);
              });
            }
            const newTransitions: ProcessHistoryRecord[] = [
              ...(Array.isArray(msg.alerts) ? msg.alerts : []),
              ...(Array.isArray(msg.started) ? msg.started : []),
              ...(Array.isArray(msg.stopped) ? msg.stopped : []),
            ];
            if (newTransitions.length > 0) {
              setProcessHistory((prev) => {
                const seen = new Set(prev.map((h) => h.history_id));
                const fresh = newTransitions.filter((t) => !seen.has(t.history_id));
                return [...fresh, ...prev].slice(0, 200);
              });
            }
            if (Array.isArray(msg.alerts) && msg.alerts.length > 0) {
              const firstAlert = msg.alerts[0];
              showToast("Process Resource Alert", `${firstAlert.name} (PID ${firstAlert.pid}): ${firstAlert.details?.reason || "Threshold exceeded"}`);
            }
          } else if (msg.type === "process_ai_analyzed" && msg.process) {
            setLiveProcesses((prev) =>
              prev.map((p) => (p.process_uid === msg.process.process_uid ? msg.process : p))
            );
          } else if (msg.type === "thresholds_updated") {
            if (typeof msg.cpu_threshold === "number") setProcCpuThreshold(msg.cpu_threshold);
            if (typeof msg.ram_threshold === "number") setProcRamThreshold(msg.ram_threshold);
          } else if (msg.type === "process_action_logged" && msg.action) {
            setProcessActions((prev) => [msg.action, ...prev].slice(0, 50));
          } else if (msg.type === "agent_status" && msg.server_id) {
            setLiveServers((prev) =>
              prev.map((srv) =>
                srv.server_id === msg.server_id
                  ? {
                      ...srv,
                      status: msg.status || "offline",
                      connection_state: msg.connection_state || "disconnected",
                    }
                  : srv
              )
            );
          }
        } catch {
          // ignore invalid frame
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer !== null) window.clearInterval(pingTimer);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connectWs, 3000);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connectWs();
    return () => {
      disposed = true;
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [showToast]);

  const activeIncident = useMemo(
    () => incidents.find((i) => i.id === selectedIncidentId) ?? incidents[0] ?? null,
    [incidents, selectedIncidentId]
  );

  // Trigger simulated chaos scenario in gateway digital twin
  const handleTriggerScenario = useCallback(
    async (fault: Exclude<FaultId, "none">) => {
      const template = FAULT_SCENARIOS[fault];
      if (!template) return;

      setActiveScenario(fault);
      setSuggestedFallback(null);
      setLastVerification(null);

      try {
        await fetch("/api/chaos/inject", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fault }),
        });
        await fetchGatewayState();
      } catch {
        // continue local state update
      }

      // Apply node status overrides
      setNodes(() => {
        const next: Record<NodeId, TopologyNode> = structuredClone(INITIAL_NODES);
        (Object.keys(template.nodeOverrides) as NodeId[]).forEach((nid) => {
          const ov = template.nodeOverrides[nid];
          if (ov && next[nid]) {
            next[nid] = { ...next[nid], ...ov };
          }
        });
        return next;
      });

      const nextNum = incidentCounterRef.current++;
      const newId = `INC-${nextNum}`;
      const nowTime = new Date().toTimeString().slice(0, 8);
      const newIncident: IncidentRecord = {
        id: newId,
        title: template.title,
        type: template.type,
        severity: template.severity,
        status: "In progress",
        simulated: true,
        detectedAt: nowTime.slice(0, 5),
        detectedAgo: "just now",
        affectedServiceId: template.affectedServiceId,
        affectedServiceName: template.affectedServiceName,
        hostName: template.hostName,
        recoverySummary: RECOVERY_STRATEGIES[template.recommendedStrategyId].name,
        logCountLabel: `${template.logs.length} lines · live`,
        logs: template.logs.map((l) => ({ time: nowTime, level: l.level, message: l.message })),
        metrics: { ...template.metrics },
        timeline: [
          { time: nowTime.slice(0, 5), text: `Observer: ${template.observerSignal}`, tone: "danger" },
          { time: nowTime.slice(0, 5), text: `Diagnostician: ${template.rootCauseTitle}`, tone: "warning" },
          {
            time: nowTime.slice(0, 5),
            text: `Strategist: Recommended ${RECOVERY_STRATEGIES[template.recommendedStrategyId].name}`,
            tone: "primary",
          },
        ],
        analysis: {
          rootCauseTitle: template.rootCauseTitle,
          analysisText: template.analysisText,
          confidence: 92,
          evidence: template.evidence,
          recommendedStrategyId: template.recommendedStrategyId,
          recommendedTitle: RECOVERY_STRATEGIES[template.recommendedStrategyId].name,
          recommendedSub: `${RECOVERY_STRATEGIES[template.recommendedStrategyId].risk} risk · Est. RTO ${RECOVERY_STRATEGIES[template.recommendedStrategyId].rtoLabel}`,
          observerSignal: template.observerSignal,
          knowledgeMatch: template.knowledgeMatch,
          costImpactNote: template.costImpactNote,
          source: "sandbox-twin",
        },
        selectedStrategyId: template.recommendedStrategyId,
        stepperStep: 4,
      };

      setIncidents((prev) => [newIncident, ...prev]);
      setSelectedIncidentId(newId);
      setSelectedNodeId(template.affectedServiceId);
      setSelectedStrategyId(template.recommendedStrategyId);
      showToast(`${newId} Simulated`, `${template.label} injected into Gateway Digital Twin.`);

      if (settings.autoInvestigate) {
        setAiAnalyzingChaos(true);
        try {
          const res = await fetch("/api/sentinel/investigate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              incident: newIncident,
              topology: INITIAL_NODES,
              telemetry: telemetry.slice(-12),
              pastIncidents: SEED_INCIDENTS,
            }),
          });
          if (res.ok) {
            const payload = await res.json();
            if (payload.analysis) {
              setIncidents((prev) =>
                prev.map((item) =>
                  item.id === newId
                    ? { ...item, analysis: { ...item.analysis, ...payload.analysis, source: payload.model } }
                    : item
                )
              );
            }
          }
        } catch {
          // keep baseline diagnosis
        } finally {
          setAiAnalyzingChaos(false);
        }
      }
    },
    [fetchGatewayState, settings.autoInvestigate, showToast, telemetry]
  );

  const handleResetBaseline = useCallback(async () => {
    setActiveScenario(null);
    setSuggestedFallback(null);
    setNodes(structuredClone(INITIAL_NODES));
    try {
      await fetch("/api/chaos/inject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fault: "none" }),
      });
      await fetchGatewayState();
    } catch {
      // ignore
    }
    showToast("Baseline Restored", "Control plane returned to nominal healthy state.");
  }, [fetchGatewayState, showToast]);

  const handleExecuteChaosRecovery = useCallback(async () => {
    if (!activeIncident) return;
    setChaosApprovalOpen(false);
    setExecutionProgress(15);

    const timer = window.setInterval(() => {
      setExecutionProgress((prev) => (prev !== null && prev < 85 ? prev + 15 : prev));
    }, 180);

    try {
      const res = await fetch("/api/chaos/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategyId: selectedStrategyId }),
      });
      const data = await res.json();
      window.clearInterval(timer);
      setExecutionProgress(100);
      window.setTimeout(() => setExecutionProgress(null), 400);

      if (data.verification) {
        setLastVerification(data.verification);
      }
      if (data.recovered) {
        setSuggestedFallback(null);
        setActiveScenario(null);
        setNodes(structuredClone(INITIAL_NODES));
        setIncidents((prev) =>
          prev.map((inc) =>
            inc.id === activeIncident.id
              ? {
                  ...inc,
                  status: "Resolved",
                  recoverySummary: RECOVERY_STRATEGIES[selectedStrategyId].name,
                  stepperStep: 8,
                  verification: data.verification,
                }
              : inc
          )
        );
        showToast("Recovery Verified", `${RECOVERY_STRATEGIES[selectedStrategyId].name} passed all HTTP probes.`);
      } else {
        setSuggestedFallback(data.suggestedFallback ?? "restart");
        showToast("Verification Failed", "Fault persisted after probe check. Inspect alternative strategy.");
      }
      await fetchGatewayState();
    } catch {
      window.clearInterval(timer);
      setExecutionProgress(null);
    }
  }, [activeIncident, fetchGatewayState, selectedStrategyId, showToast]);

  const handleReRunChaosInvestigation = useCallback(async () => {
    if (!activeIncident) return;
    setAiAnalyzingChaos(true);
    try {
      const res = await fetch("/api/sentinel/investigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incident: activeIncident,
          topology: nodes,
          telemetry: telemetry.slice(-15),
          pastIncidents: incidents.slice(0, 5),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.analysis) {
          setIncidents((prev) =>
            prev.map((inc) =>
              inc.id === activeIncident.id
                ? { ...inc, analysis: { ...inc.analysis, ...data.analysis, source: data.model } }
                : inc
            )
          );
          if (data.analysis.recommendedStrategyId) {
            setSelectedStrategyId(data.analysis.recommendedStrategyId);
          }
          showToast("AI Investigation Updated", `Gemini ${data.model} completed root-cause diagnosis.`);
        }
      }
    } finally {
      setAiAnalyzingChaos(false);
    }
  }, [activeIncident, incidents, nodes, showToast, telemetry]);

  const handleSendChat = useCallback(
    async (question: string) => {
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: "user",
        text: question,
      };
      setChatMessages((prev) => [...prev, userMsg]);
      setChatLoading(true);
      setPendingChatPrompt("");

      try {
        const res = await fetch("/api/sentinel/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question,
            answerStyle: settings.answerStyle,
            history: chatMessages.slice(-6),
            context: {
              activeTab,
              activeIncident: activeIncident
                ? {
                    id: activeIncident.id,
                    title: activeIncident.title,
                    status: activeIncident.status,
                    metrics: activeIncident.metrics,
                  }
                : null,
              liveServersCount: liveServers.length,
              liveEventsCount: liveEvents.length,
              openLiveIncidents: liveIncidents.filter((i) => i.status === "open").length,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Chat request failed");
        }
        setChatMessages((prev) => [
          ...prev,
          {
            id: `ai-${Date.now()}`,
            role: "ai",
            text: data.answer,
            note: `Model: ${data.model ?? "gemini-4-hydrogen"}`,
          },
        ]);
      } catch (err) {
        setChatMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "ai",
            text: err instanceof Error ? err.message : "Unable to reach Sentinel Copilot.",
            isError: true,
          },
        ]);
      } finally {
        setChatLoading(false);
      }
    },
    [activeIncident, activeTab, chatMessages, liveEvents.length, liveIncidents, liveServers.length, settings.answerStyle]
  );

  // Live agent backend actions
  const handleRunLiveAiAnalyze = useCallback(
    async (eventId: string) => {
      const res = await fetch(`/api/ai/analyze/${encodeURIComponent(eventId)}`, { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.event) {
          setLiveEvents((prev) =>
            prev.map((item) => (item.event_id === eventId ? data.event : item))
          );
        }
      }
    },
    []
  );

  const handleRunLiveSimulation = useCallback(
    async (payload: {
      server_id: string;
      strategy_id: LiveRecoveryStrategyId;
      incident_id?: string | null;
      event_id?: string | null;
    }): Promise<DigitalTwinSimulationResult | null> => {
      const res = await fetch("/api/digital-twin/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.simulation ?? null;
    },
    []
  );

  const handleApproveLiveRecovery = useCallback(
    async (payload: {
      server_id: string;
      strategy_id: LiveRecoveryStrategyId;
      incident_id?: string | null;
      event_id?: string | null;
      simulation_id?: string | null;
      approver_name: string;
      rationale: string;
    }): Promise<LiveRecoveryRecord | null> => {
      const res = await fetch("/api/recovery/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, target_environment: "controlled_test" }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      await refreshLiveMonitoring();
      return (data.recovery as LiveRecoveryRecord) ?? null;
    },
    [refreshLiveMonitoring]
  );

  const handleRejectLiveRecovery = useCallback(
    async (payload: {
      server_id: string;
      strategy_id: LiveRecoveryStrategyId;
      incident_id?: string | null;
      event_id?: string | null;
      approver_name: string;
      reason: string;
    }): Promise<boolean> => {
      const res = await fetch("/api/recovery/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return false;
      await refreshLiveMonitoring();
      return true;
    },
    [refreshLiveMonitoring]
  );

  // Process Intelligence API handlers
  const handleUpdateProcessThresholds = useCallback(async (cpu: number, ram: number): Promise<boolean> => {
    const res = await fetch("/api/processes/thresholds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cpu_threshold: cpu, ram_threshold: ram }),
    });
    if (!res.ok) return false;
    setProcCpuThreshold(cpu);
    setProcRamThreshold(ram);
    return true;
  }, []);

  const handleExplainProcess = useCallback(
    async (serverId: string, pid: number, processUid: string): Promise<ProcessSnapshot | null> => {
      const res = await fetch("/api/processes/ai-explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ server_id: serverId, pid, process_uid: processUid }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (data.process) {
        setLiveProcesses((prev) =>
          prev.map((p) => (p.process_uid === data.process.process_uid ? data.process : p))
        );
        return data.process;
      }
      return null;
    },
    []
  );

  const handleApproveProcessAction = useCallback(
    async (payload: {
      server_id: string;
      pid: number;
      process_name: string;
      action_type: ProcessActionType;
      approver_name: string;
      rationale: string;
    }): Promise<boolean> => {
      const res = await fetch("/api/processes/action/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, target_environment: "controlled_test" }),
      });
      if (!res.ok) return false;
      await refreshLiveMonitoring();
      return true;
    },
    [refreshLiveMonitoring]
  );

  const handleRejectProcessAction = useCallback(
    async (payload: {
      server_id: string;
      pid: number;
      process_name: string;
      action_type: ProcessActionType;
      approver_name: string;
      reason: string;
    }): Promise<boolean> => {
      const res = await fetch("/api/processes/action/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return false;
      await refreshLiveMonitoring();
      return true;
    },
    [refreshLiveMonitoring]
  );

  const handleUpdateSettings = useCallback(
    (patch: Partial<SentinelSettings>) => {
      setSettings((prev) => {
        const merged = { ...prev, ...patch };
        fetch("/api/settings/policy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cpu_threshold: merged.cpuThreshold,
            ram_threshold: merged.memThreshold,
            err_threshold: merged.errThreshold,
            answer_style: merged.answerStyle,
            auto_investigate: merged.autoInvestigate,
            auto_heal_low_risk: merged.autoHealLowRisk,
          }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (d?.policy?.updated_at) setPolicyUpdatedAt(d.policy.updated_at);
          })
          .catch(() => {});
        return merged;
      });
    },
    []
  );

  const handleResetSettings = useCallback(() => {
    handleUpdateSettings(DEFAULT_SETTINGS);
  }, [handleUpdateSettings]);

  const meta = VIEW_META[activeTab] ?? VIEW_META.command;
  const openLiveIncidentsCount = liveIncidents.filter((i) => i.status === "open").length;
  const onlineAgentsCount = useMemo(
    () =>
      liveServers.filter((srv) => {
        if (srv.status === "offline" || srv.connection_state === "disconnected") return false;
        const ts = Date.parse(srv.last_seen_at);
        return !Number.isNaN(ts) && nowTickMs - ts <= 18_000;
      }).length,
    [liveServers, nowTickMs]
  );

  const latestHeartbeatClock = useMemo(() => {
    let bestTs = 0;
    let bestIso: string | null = null;
    for (const srv of liveServers) {
      const ts = Date.parse(srv.last_seen_at);
      if (!Number.isNaN(ts) && ts > bestTs) {
        bestTs = ts;
        bestIso = srv.last_seen_at;
      }
    }
    if (!bestIso) return null;
    return new Date(bestIso).toLocaleTimeString([], { hour12: false });
  }, [liveServers]);

  return (
    <div className="min-h-screen bg-[#070B12] text-[#E6EEF8] flex flex-col lg:flex-row">
      {/* Left Navigation Sidebar */}
      <aside className="lg:w-64 lg:shrink-0 border-b lg:border-b-0 lg:border-r border-white/[0.08] bg-[#090E17] flex flex-col">
        <div className="px-5 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-[#3DDC97]/15 border border-[#3DDC97]/35 flex items-center justify-center">
              <Activity className="w-4 h-4 text-[#3DDC97]" />
            </span>
            <div>
              <h1 className="text-sm font-bold tracking-wide text-white">SENTINEL TWIN</h1>
              <span className="text-[11px] font-mono text-[#3DDC97]">Test First. Fix Second.</span>
            </div>
          </div>
        </div>

        <nav className="p-3 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible flex-1">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? "bg-[#3DDC97]/15 text-[#3DDC97] border border-[#3DDC97]/30"
                    : "text-[#8B9BB4] hover:text-white hover:bg-white/[0.04] border border-transparent"
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  {item.icon}
                  {item.label}
                </span>
                {item.id === "live_activity" && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                      sseConnected ? "bg-[#3DDC97]/20 text-[#3DDC97]" : "bg-white/[0.06] text-[#8B9BB4]"
                    }`}
                  >
                    {liveEvents.length}
                  </span>
                )}
                {item.id === "process_intelligence" && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                      wsConnected ? "bg-[#3DDC97]/20 text-[#3DDC97]" : "bg-white/[0.06] text-[#8B9BB4]"
                    }`}
                  >
                    {liveProcesses.filter((p) => p.is_running).length}
                  </span>
                )}
                {item.id === "incidents" && openLiveIncidentsCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-amber-500/20 text-amber-300 tabular-nums">
                    {openLiveIncidentsCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block p-4 border-t border-white/[0.08] space-y-2 text-[11px] font-mono">
          <div className="flex items-center justify-between text-[#8B9BB4]">
            <span>SSE Stream</span>
            <span className={sseConnected ? "text-[#3DDC97]" : "text-amber-300"}>
              {sseConnected ? "LIVE" : "CONNECTING"}
            </span>
          </div>
          <div className="flex items-center justify-between text-[#8B9BB4]">
            <span>Agent Status</span>
            <span className={onlineAgentsCount > 0 ? "text-[#3DDC97]" : "text-rose-300"}>
              {onlineAgentsCount > 0 ? `LIVE (${onlineAgentsCount} ONLINE)` : "OFFLINE"}
            </span>
          </div>
          {onlineAgentsCount === 0 && latestHeartbeatClock && (
            <div className="flex items-center justify-between text-[#6F809B]">
              <span>Last Heartbeat</span>
              <span className="tabular-nums text-[#B8C5D9]">{latestHeartbeatClock}</span>
            </div>
          )}
          <div className="flex items-center justify-between text-[#8B9BB4]">
            <span>Recovery Scope</span>
            <span className="text-[#3DDC97]">controlled_test</span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="px-5 py-3.5 border-b border-white/[0.08] bg-[#090E17]/80 backdrop-blur-sm flex flex-wrap items-center justify-between gap-3 sticky top-0 z-30">
          <div>
            <h2 className="text-base font-semibold text-white">{meta.title}</h2>
            <p className="text-xs text-[#8B9BB4]">{meta.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono ${
                onlineAgentsCount > 0
                  ? "border-emerald-500/30 bg-[#0C121C] text-[#3DDC97]"
                  : "border-rose-500/30 bg-[#0C121C] text-rose-300"
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              {onlineAgentsCount > 0
                ? `LIVE · ${onlineAgentsCount}/${liveServers.length} Agent Online`
                : latestHeartbeatClock
                  ? `Agent OFFLINE · Last heartbeat ${latestHeartbeatClock}`
                  : "Agent OFFLINE"}
            </span>
            <button
              type="button"
              onClick={() => {
                setPendingChatPrompt("");
                setChatOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12] transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Ask Sentinel
            </button>
            <button
              type="button"
              onClick={() => setDownloadOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white"
            >
              <Download className="w-3.5 h-3.5 text-[#3DDC97]" />
              Export
            </button>
          </div>
        </header>

        <main className="flex-1 p-5 max-w-[1600px] w-full mx-auto">
          {activeTab === "command" && (
            <CommandCenterView
              telemetry={telemetry}
              gateway={gateway}
              incidents={incidents}
              activeIncident={activeIncident}
              nodes={nodes}
              settings={settings}
              activeScenario={activeScenario}
              liveServers={liveServers}
              liveEventCount={liveEvents.length}
              liveOpenIncidentCount={openLiveIncidentsCount}
              onTriggerScenario={handleTriggerScenario}
              onResetBaseline={handleResetBaseline}
              onNavigate={setActiveTab}
              onSelectIncident={(id, nav) => {
                setSelectedIncidentId(id);
                if (nav) setActiveTab(nav);
              }}
              onSelectNode={setSelectedNodeId}
              onOpenAi={(prompt) => {
                if (prompt) setPendingChatPrompt(prompt);
                setChatOpen(true);
              }}
            />
          )}

          {activeTab === "live_activity" && (
            <LiveServerActivityView
              servers={liveServers}
              events={liveEvents}
              incidents={liveIncidents}
              auditLogs={auditLogs}
              strategies={liveStrategies}
              sseConnected={sseConnected}
              lastSseAt={lastSseAt}
              focusedIncidentId={focusedLiveIncidentId}
              onClearFocusedIncident={() => setFocusedLiveIncidentId(null)}
              onRefreshAll={refreshLiveMonitoring}
              onRunAiAnalyze={handleRunLiveAiAnalyze}
              onRunSimulation={handleRunLiveSimulation}
              onApproveRecovery={handleApproveLiveRecovery}
              onRejectRecovery={handleRejectLiveRecovery}
            />
          )}

          {activeTab === "process_intelligence" && (
            <LiveProcessIntelligenceView
              servers={liveServers}
              processes={liveProcesses}
              history={processHistory}
              actions={processActions}
              wsConnected={wsConnected}
              lastWsAt={lastWsAt}
              cpuThreshold={procCpuThreshold}
              ramThreshold={procRamThreshold}
              onRefresh={refreshLiveMonitoring}
              onUpdateThresholds={handleUpdateProcessThresholds}
              onExplainProcess={handleExplainProcess}
              onApproveAction={handleApproveProcessAction}
              onRejectAction={handleRejectProcessAction}
            />
          )}

          {activeTab === "gateway" && (
            <ApiGatewayView
              gateway={gateway}
              onRefreshState={fetchGatewayState}
              onResetBaseline={handleResetBaseline}
              onNotify={(msg) => showToast("API Gateway", msg)}
            />
          )}

          {activeTab === "twin" && (
            <DigitalTwinView
              nodes={nodes}
              selectedNodeId={selectedNodeId}
              activeScenario={activeScenario}
              circuitBreaker={gateway.circuitBreaker}
              onSelectNode={setSelectedNodeId}
              onRunRecovery={(nodeId) => {
                setSelectedNodeId(nodeId);
                setActiveTab("recovery");
              }}
              onInvestigateNode={(nodeId) => {
                setSelectedNodeId(nodeId);
                setActiveTab("investigation");
              }}
            />
          )}

          {activeTab === "investigation" && activeIncident && (
            <AiInvestigationView
              incident={activeIncident}
              isAnalyzing={aiAnalyzingChaos}
              analysisError={null}
              onRunAiAnalysis={() => handleReRunChaosInvestigation()}
              onSimulateRecovery={(strategyId) => {
                setSelectedStrategyId(strategyId);
                setActiveTab("recovery");
              }}
              onOpenAi={(prompt) => {
                setPendingChatPrompt(prompt ?? "");
                setChatOpen(true);
              }}
            />
          )}

          {activeTab === "recovery" && activeIncident && (
            <RecoveryLabView
              incident={activeIncident}
              selectedStrategyId={selectedStrategyId}
              executionProgress={executionProgress}
              lastVerification={lastVerification}
              suggestedFallback={suggestedFallback}
              onSelectStrategy={setSelectedStrategyId}
              onRequestApproval={() => setChaosApprovalOpen(true)}
            />
          )}

          {activeTab === "incidents" && (
            <IncidentsView
              incidents={incidents}
              liveIncidents={liveIncidents}
              onSelectIncident={(id, nav) => {
                setSelectedIncidentId(id);
                if (nav) setActiveTab(nav);
              }}
              onSelectLiveIncident={(liveId) => {
                setFocusedLiveIncidentId(liveId);
                setActiveTab("live_activity");
              }}
            />
          )}

          {activeTab === "settings" && (
            <SettingsView
              settings={settings}
              policyUpdatedAt={policyUpdatedAt}
              onUpdateSettings={handleUpdateSettings}
              onResetSettings={handleResetSettings}
            />
          )}
        </main>
      </div>

      {/* Human Approval Modal for Chaos Recovery Lab */}
      {chaosApprovalOpen && activeIncident && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-white/[0.1] bg-[#0C121C] p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-300">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3 className="text-sm font-semibold text-white">Authorize Recovery Execution</h3>
              </div>
              <button
                type="button"
                onClick={() => setChaosApprovalOpen(false)}
                className="text-[#8B9BB4] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#9FB0C7] leading-relaxed">
              Approve executing <strong className="text-white">{RECOVERY_STRATEGIES[selectedStrategyId].name}</strong>{" "}
              against <span className="font-mono text-[#3DDC97]">{activeIncident.affectedServiceName}</span> and running
              post-recovery HTTP health probes?
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setChaosApprovalOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium border border-white/[0.1] text-[#B8C5D9] hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteChaosRecovery}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12]"
              >
                Approve &amp; Execute
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-40 max-w-sm rounded-xl border border-[#3DDC97]/35 bg-[#0C121C] px-4 py-3 shadow-2xl flex items-start gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-[#3DDC97] mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white">{toast.title}</div>
            <div className="text-[11px] text-[#9FB0C7] mt-0.5">{toast.body}</div>
          </div>
        </div>
      )}

      <SentinelChatDrawer
        open={chatOpen}
        messages={chatMessages}
        loading={chatLoading}
        pendingPrompt={pendingChatPrompt}
        onClose={() => setChatOpen(false)}
        onSend={handleSendChat}
      />

      <DownloadModal open={downloadOpen} onClose={() => setDownloadOpen(false)} />
    </div>
  );
}
