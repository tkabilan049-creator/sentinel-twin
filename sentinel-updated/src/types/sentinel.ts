export type NavTabId =
  | "command"
  | "live_activity"
  | "process_intelligence"
  | "gateway"
  | "twin"
  | "investigation"
  | "recovery"
  | "incidents"
  | "settings";

export type FaultId = "none" | "cpu" | "ram" | "db" | "api" | "crash" | "net";
export type CircuitState = "CLOSED" | "HALF-OPEN" | "OPEN";
export type StrategyId = "restart" | "scale" | "rollback" | "isolate";
export type NodeId = "edge" | "gateway" | "web" | "app" | "db";

export interface GatewayRoute {
  id: string;
  method: "POST" | "GET";
  path: string;
  upstream: string;
  requests: number;
  errors: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  circuit: CircuitState;
  rateLimitRpm: number;
}

export interface GatewayLog {
  id: string;
  timestamp: string;
  traceId: string;
  method: string;
  path: string;
  status: number;
  latencyMs: number;
  upstream: string;
  message: string;
}

export interface TelemetrySample {
  ts: number;
  cpu: number;
  mem: number;
  rps: number;
  p95: number;
  errorRate: number;
}

export interface ProbeCheck {
  path: string;
  status: number;
  latencyMs: number;
  ok: boolean;
}

export interface VerificationResult {
  passed: boolean;
  checkedAt: string;
  probes: ProbeCheck[];
}

export interface GatewayState {
  fault: FaultId;
  circuitBreaker: CircuitState;
  appInstances: number;
  totalRequests: number;
  totalErrors: number;
  routes: GatewayRoute[];
  recentLogs: GatewayLog[];
  telemetryHistory: TelemetrySample[];
  lastVerification: VerificationResult | null;
}

export interface TopologyDependency {
  label: string;
  status: "healthy" | "warning" | "critical";
  statusText: string;
}

export interface TopologyNode {
  id: NodeId;
  name: string;
  subtitle: string;
  description: string;
  status: "healthy" | "warning" | "critical";
  uptime: string;
  cpu: number;
  vcpu: string;
  latencyMs: number;
  bandwidth?: string;
  rps?: number;
  dependencies: TopologyDependency[];
  position: { xPct: number; yPct: number };
}

export interface RecoveryStrategy {
  id: StrategyId;
  name: string;
  description: string;
  rtoSeconds: number;
  rtoLabel: string;
  impactPct: string;
  costDelta: string;
  risk: "Low" | "Medium" | "High";
  confidence: number;
  summaryHeadline: string;
  summaryBody: string;
  whyWins: string[];
}

export interface IncidentAnalysis {
  rootCauseTitle: string;
  analysisText: string;
  confidence: number;
  evidence: string[];
  recommendedStrategyId: StrategyId;
  recommendedTitle: string;
  recommendedSub: string;
  observerSignal: string;
  knowledgeMatch: string;
  costImpactNote: string;
  source?: string;
}

export interface IncidentRecord {
  id: string;
  title: string;
  type: string;
  severity: "SEV-1" | "SEV-2";
  status: "In progress" | "Resolved";
  simulated: boolean;
  detectedAt: string;
  detectedAgo: string;
  affectedServiceId: NodeId;
  affectedServiceName: string;
  hostName: string;
  recoverySummary: string;
  logCountLabel: string;
  logs: Array<{ time: string; level: string; message: string }>;
  metrics: {
    p95LatencyMs: number;
    p95Delta: string;
    p95Budget: string;
    errorRate: number;
    errorDelta: string;
    failedRequests: number;
    throughputRps: number;
    throughputSub: string;
    capacityRps: string;
  };
  timeline: Array<{ time: string; text: string; tone: "info" | "primary" | "warning" | "danger" }>;
  analysis: IncidentAnalysis;
  selectedStrategyId: StrategyId;
  stepperStep: number;
  verification?: VerificationResult | null;
}

export interface SentinelSettings {
  cpuThreshold: number;
  memThreshold: number;
  errThreshold: number;
  answerStyle: "Concise" | "Detailed" | "Executive";
  autoInvestigate: boolean;
  autoHealLowRisk: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "ai";
  text: string;
  note?: string;
  isError?: boolean;
}

export interface CollectorCapability {
  name: string;
  supported: boolean;
  active: boolean;
  mechanism: string;
  note: string;
}

export interface ServerHealthMetrics {
  cpu_percent: number;
  ram_percent: number;
  ram_used_mb: number;
  ram_total_mb: number;
  disk_percent: number;
  disk_free_gb: number;
  net_bytes_sent: number;
  net_bytes_recv: number;
  net_connections: number;
  process_count: number;
  load_avg_1m: number;
  uptime_seconds: number;
  top_processes?: Array<{
    pid: number;
    name: string;
    cpu_percent: number;
    memory_percent: number;
    status: string;
  }>;
}

export interface MonitoredServer {
  server_id: string;
  hostname: string;
  os_name: string;
  os_version: string;
  agent_version: string;
  environment: string;
  status: "online" | "degraded" | "critical" | "offline";
  connection_state?: "connected" | "disconnected" | "unknown";
  registered_at: string;
  last_seen_at: string;
  capabilities: CollectorCapability[];
  latest_metrics: Partial<ServerHealthMetrics>;
  event_count?: number;
  open_incidents?: number;
}

export type LiveSeverity = "INFO" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type LiveRecoveryStrategyId =
  | "restart_test_app"
  | "scale_test_workers"
  | "rollback_test_config"
  | "isolate_test_route"
  | "clear_test_temp_cache";

export interface GeminiTenPointAnalysis {
  what_happened: string;
  when_happened: string;
  affected_server: string;
  involved_component: string;
  available_evidence: string[];
  likely_cause: string;
  severity: string;
  possible_impact: string;
  recommended_action: string;
  confidence_percent: number;
  confidence_label: "LOW" | "MEDIUM" | "HIGH";
  insufficient_evidence: boolean;
  confirmed_facts: string[];
  suspected_relationships: string[];
  recommended_strategy_id?: LiveRecoveryStrategyId | null;
  model: string;
  analyzed_at: string;
}

export interface LiveServerEvent {
  event_id: string;
  server_id: string;
  server_hostname?: string | null;
  server_status?: string | null;
  timestamp: string;
  received_at: string;
  category: string;
  severity: LiveSeverity;
  title: string;
  description: string;
  component: string;
  metadata: Record<string, unknown>;
  metrics_snapshot?: Partial<ServerHealthMetrics> | null;
  ai_status: "pending" | "analyzing" | "completed" | "insufficient_evidence" | "error";
  ai_analysis?: GeminiTenPointAnalysis | null;
  ai_error?: string | null;
  incident_id?: string | null;
}

export interface CorrelatedIncident {
  incident_id: string;
  server_id: string;
  title: string;
  summary: string;
  severity: LiveSeverity;
  status: "open" | "resolved";
  created_at: string;
  updated_at: string;
  confirmed_facts: string[];
  suspected_relationships: string[];
  timeline: Array<{
    timestamp: string;
    event_id?: string;
    category: string;
    severity: string;
    component: string;
    text: string;
    evidence_type: "confirmed_fact" | "suspected_relationship";
  }>;
  recommended_strategy_id?: LiveRecoveryStrategyId | null;
  events: LiveServerEvent[];
}

export interface DigitalTwinSimulationResult {
  simulation_id: string;
  server_id: string;
  incident_id?: string | null;
  event_id?: string | null;
  strategy_id: LiveRecoveryStrategyId;
  strategy_name: string;
  is_simulated: boolean;
  is_estimated: boolean;
  disclaimer: string;
  created_at: string;
  risk_level: string;
  estimated_rto_seconds: number;
  before_metrics: Record<string, unknown>;
  after_metrics: Record<string, unknown>;
  dependency_impact: Array<{
    component: string;
    dependency: string;
    estimated_effect: string;
  }>;
  expected_benefits: string[];
  risks: string[];
}

export interface ServerMetricSample {
  sample_id: string;
  server_id: string;
  timestamp: string;
  cpu_percent: number;
  ram_percent: number;
  disk_percent: number;
  net_bytes_sent: number;
  net_bytes_recv: number;
  process_count: number;
  status: string;
}

export interface RecoveryVerification {
  strategy_id: string;
  passed: boolean;
  verified_at: string;
  checks: Array<{
    check: string;
    passed: boolean;
    detail: string;
  }>;
}

export interface LiveRecoveryRecord {
  recovery_id: string;
  server_id: string;
  incident_id?: string | null;
  event_id?: string | null;
  simulation_id?: string | null;
  strategy_id: LiveRecoveryStrategyId;
  strategy_name: string;
  decision: string;
  approver_name: string;
  rationale: string;
  target_environment: string;
  execution_status: string;
  execution_output?: {
    environment?: string;
    sandbox_dir?: string;
    actions_taken?: string[];
    verification?: RecoveryVerification;
  };
  created_at: string;
}

export interface LiveRecoveryStrategyInfo {
  strategy_id: LiveRecoveryStrategyId;
  name: string;
  description: string;
  risk_level: string;
  estimated_rto_seconds: number;
  expected_benefits: string[];
  risks: string[];
}

export interface AuditLogEntry {
  audit_id: string;
  timestamp: string;
  actor: string;
  action: string;
  resource_type: string;
  resource_id: string;
  details: Record<string, unknown>;
}

export interface ProcessAiExplanation {
  summary: string;
  behavior_classification: "NORMAL" | "ELEVATED_RESOURCE_NEEDS_REVIEW" | "INSUFFICIENT_EVIDENCE";
  observed_facts: string[];
  parent_child_context: string;
  possible_causes: string[];
  recommended_admin_action: string;
  confidence_percent: number;
  insufficient_evidence: boolean;
  model: string;
  analyzed_at: string;
}

export interface ProcessSnapshot {
  process_uid: string;
  server_id: string;
  server_hostname?: string | null;
  pid: number;
  ppid: number;
  name: string;
  cpu_percent: number;
  memory_percent: number;
  memory_mb: number;
  status: string;
  start_time: string;
  is_running: boolean;
  last_seen_at: string;
  anomaly_flag: boolean;
  anomaly_reason?: string | null;
  ai_explanation?: ProcessAiExplanation | null;
}

export interface ProcessHistoryRecord {
  history_id: string;
  server_id: string;
  server_hostname?: string | null;
  process_uid: string;
  pid: number;
  ppid: number;
  name: string;
  event_type: "started" | "stopped" | "crashed" | "resource_spike" | "sample";
  cpu_percent: number;
  memory_percent: number;
  memory_mb: number;
  status: string;
  start_time: string;
  timestamp: string;
  details: Record<string, unknown>;
}

export type ProcessActionType = "investigate_deep" | "simulate_restart_test" | "terminate_controlled_test";

export interface ProcessActionRecord {
  action_id: string;
  server_id: string;
  pid: number;
  process_name: string;
  action_type: ProcessActionType;
  decision: "approved" | "rejected";
  approver_name: string;
  rationale: string;
  target_environment: string;
  execution_status: string;
  result?: Record<string, unknown>;
  created_at: string;
}

