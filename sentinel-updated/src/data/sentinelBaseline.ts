import type {
  FaultId,
  GatewayState,
  IncidentRecord,
  NodeId,
  RecoveryStrategy,
  SentinelSettings,
  StrategyId,
  TelemetrySample,
  TopologyNode,
} from "../types/sentinel";

export const VIEW_META: Record<string, { title: string; subtitle: string }> = {
  command: {
    title: "Command Center",
    subtitle: "ap-south-1 (Mumbai) · Sentinel Autonomous Mesh · Test First. Fix Second.",
  },
  live_activity: {
    title: "Live Server Activity",
    subtitle: "Real-time agent stream · SQLite persistence · Gemini 4 Flash intelligence",
  },
  process_intelligence: {
    title: "Live Process Intelligence",
    subtitle: "Real-time OS process tree, lifecycle history, resource thresholds & WebSocket telemetry",
  },
  gateway: {
    title: "API Gateway",
    subtitle: "Live HTTP ingress, circuit breakers, rate limits, and upstream probes",
  },
  twin: {
    title: "Digital Twin",
    subtitle: "Virtual dependency topology · simulated metrics before production changes",
  },
  investigation: {
    title: "AI Investigation",
    subtitle: "4-agent autonomous root-cause analysis & operational knowledge base",
  },
  recovery: {
    title: "Recovery Lab",
    subtitle: "Controlled remediation workflows, safeguards & live probe verification",
  },
  incidents: {
    title: "Incidents",
    subtitle: "Audit ledger of detected anomalies, remediation runs & post-mortems",
  },
  settings: {
    title: "Settings",
    subtitle: "Autonomous policy thresholds, AI reasoning style & safeguard guardrails",
  },
};

export const INITIAL_NODES: Record<NodeId, TopologyNode> = {
  edge: {
    id: "edge",
    name: "Network Edge",
    subtitle: "11ms · 1.4 Gbps",
    description: "Ingress TLS termination, WAF filtering, and regional Anycast PoP routing.",
    status: "healthy",
    uptime: "99.99%",
    cpu: 24,
    vcpu: "4 vCPU",
    latencyMs: 11,
    bandwidth: "1.4 Gbps",
    dependencies: [
      { label: "Downstream · API Gateway", status: "healthy", statusText: "healthy" },
      { label: "Downstream · Web Server", status: "healthy", statusText: "healthy" },
    ],
    position: { xPct: 5, yPct: 14 },
  },
  gateway: {
    id: "gateway",
    name: "API Gateway",
    subtitle: "22ms · 1,520 rps",
    description: "Envoy-grade L7 HTTP router handling /checkout, /orders, and circuit breaking.",
    status: "healthy",
    uptime: "99.98%",
    cpu: 41,
    vcpu: "8 vCPU",
    latencyMs: 22,
    rps: 1520,
    dependencies: [
      { label: "Upstream · Network Edge", status: "healthy", statusText: "healthy" },
      { label: "Downstream · App Server", status: "healthy", statusText: "healthy" },
    ],
    position: { xPct: 38.75, yPct: 14 },
  },
  web: {
    id: "web",
    name: "Web Server",
    subtitle: "26ms · 38% CPU",
    description: "Serves storefront SSR bundles, static assets, and CDN origin cache.",
    status: "healthy",
    uptime: "99.97%",
    cpu: 38,
    vcpu: "4 vCPU",
    latencyMs: 26,
    dependencies: [
      { label: "Upstream · Network Edge", status: "healthy", statusText: "healthy" },
      { label: "Downstream · App Server", status: "healthy", statusText: "healthy" },
    ],
    position: { xPct: 5, yPct: 54 },
  },
  app: {
    id: "app",
    name: "App Server",
    subtitle: "28ms · nominal",
    description: "Stateless order orchestration and checkout transaction workers.",
    status: "healthy",
    uptime: "99.96%",
    cpu: 44,
    vcpu: "8 vCPU",
    latencyMs: 28,
    dependencies: [
      { label: "Upstream · API Gateway", status: "healthy", statusText: "healthy" },
      { label: "Downstream · Database", status: "healthy", statusText: "healthy" },
      { label: "Internal · Session cache", status: "healthy", statusText: "98% hit" },
    ],
    position: { xPct: 38.75, yPct: 54 },
  },
  db: {
    id: "db",
    name: "Database",
    subtitle: "7ms · primary",
    description: "Primary transactional PostgreSQL cluster with synchronous standby replica.",
    status: "healthy",
    uptime: "99.99%",
    cpu: 32,
    vcpu: "16 vCPU",
    latencyMs: 7,
    dependencies: [
      { label: "Upstream · App Server", status: "healthy", statusText: "healthy" },
      { label: "Replica · ap-south-1b", status: "healthy", statusText: "synced" },
    ],
    position: { xPct: 72.5, yPct: 54 },
  },
};

export const RECOVERY_STRATEGIES: Record<StrategyId, RecoveryStrategy> = {
  restart: {
    id: "restart",
    name: "Restart service",
    description: "Perform a graceful rolling restart on the affected worker pool, clearing hot loops and stale sockets.",
    rtoSeconds: 42,
    rtoLabel: "42s",
    impactPct: "1.2%",
    costDelta: "$0.00/hr",
    risk: "Low",
    confidence: 91,
    summaryHeadline: "Rolling restart is the fastest low-risk remediation",
    summaryBody:
      "Drains active connections and cycles worker processes in ~42 seconds with 1.2% transient retries and zero added cloud compute cost.",
    whyWins: [
      "Recovers in ~42 seconds with zero extra compute spend",
      "1.2% transient request retries; zero data loss",
      "Fully reversible and verified via live HTTP probes",
    ],
  },
  scale: {
    id: "scale",
    name: "Scale resources",
    description: "Provision 2 additional App Server replicas (+40% capacity) to absorb burst load.",
    rtoSeconds: 190,
    rtoLabel: "190s",
    impactPct: "0%",
    costDelta: "+$0.48/hr",
    risk: "Low",
    confidence: 84,
    summaryHeadline: "Horizontal scale-out absorbs burst traffic cleanly",
    summaryBody:
      "Adds 2 warm replicas in ap-south-1b with zero dropped connections, though compute cost increases by $0.48/hr until auto-scale-in.",
    whyWins: [
      "Zero active request drops during pool expansion",
      "Adds +40% throughput headroom immediately",
      "Note: ineffective if root cause is a severed network link or DB deadlock",
    ],
  },
  rollback: {
    id: "rollback",
    name: "Roll back deployment",
    description: "Revert the target deployment artifact to last known healthy digest v4.18.1.",
    rtoSeconds: 140,
    rtoLabel: "140s",
    impactPct: "8%",
    costDelta: "$0.00/hr",
    risk: "Medium",
    confidence: 76,
    summaryHeadline: "Deployment rollback eliminates config regressions",
    summaryBody:
      "Restores release v4.18.1 in ~140 seconds, reverting recent TTL or handler changes with brief 8% session resets.",
    whyWins: [
      "Eliminates faulty release artifacts permanently",
      "Cryptographically verified image digest rollback",
      "Requires human approval due to 8% connection reset impact",
    ],
  },
  isolate: {
    id: "isolate",
    name: "Isolate & reroute",
    description: "Trip circuit breaker on degraded path and shift ingress traffic to healthy standby zone.",
    rtoSeconds: 95,
    rtoLabel: "95s",
    impactPct: "18%",
    costDelta: "+$0.12/hr",
    risk: "High",
    confidence: 88,
    summaryHeadline: "Path isolation protects healthy tiers from cascade",
    summaryBody:
      "Sheds traffic off the broken subnet or node and routes via zone ap-south-1b. Essential when links are cut or nodes fail catastrophically.",
    whyWins: [
      "Stops cascading 504 timeouts across the API Gateway",
      "Reroutes east-west traffic around severed VPC links",
      "Requires human approval before draining primary zone",
    ],
  },
};

export interface FaultScenarioDef {
  id: Exclude<FaultId, "none">;
  label: string;
  description: string;
  title: string;
  type: string;
  severity: "SEV-1" | "SEV-2";
  affectedServiceId: NodeId;
  affectedServiceName: string;
  hostName: string;
  recommendedStrategyId: StrategyId;
  rootCauseTitle: string;
  analysisText: string;
  evidence: string[];
  observerSignal: string;
  knowledgeMatch: string;
  costImpactNote: string;
  logs: Array<{ level: string; message: string }>;
  metrics: IncidentRecord["metrics"];
  nodeOverrides: Partial<Record<NodeId, Partial<TopologyNode>>>;
}

export const FAULT_SCENARIOS: Record<Exclude<FaultId, "none">, FaultScenarioDef> = {
  cpu: {
    id: "cpu",
    label: "CPU spike fault",
    description: "Pin worker cores to 98% and saturate gateway queue",
    title: "Runaway worker thread loop pinning CPU at 98%",
    type: "CPU overload",
    severity: "SEV-1",
    affectedServiceId: "app",
    affectedServiceName: "App Server",
    hostName: "app-server-02",
    recommendedStrategyId: "scale",
    rootCauseTitle: "Regex backtracking loop saturating worker threads",
    analysisText:
      "A hot worker loop pinned App Server CPU to 97%, queueing incoming checkout requests behind event-loop stalls. Adding replica headroom or restarting workers clears saturation cleanly.",
    evidence: [
      "App Server CPU spiked from 44% to 97% within 30s.",
      "Worker event-loop lag exceeded 890ms.",
      "API Gateway p95 jumped to 1,120ms under upstream backpressure.",
    ],
    observerSignal: "App Server CPU > 95% with gateway queue saturation.",
    knowledgeMatch: "Matches CPU contention signature; scaling +2 replicas clears queue.",
    costImpactNote: "Scaling adds ~$0.48/hr temporarily; restart costs $0.00/hr.",
    logs: [
      { level: "WARN", message: "worker-pool-02 event loop blocked for 892ms" },
      { level: "ERROR", message: "CPU utilization at 97.4% across 8 cores" },
      { level: "WARN", message: "API Gateway queuing upstream /gateway/checkout calls" },
    ],
    metrics: {
      p95LatencyMs: 1120,
      p95Delta: "+1,092ms vs baseline",
      p95Budget: "Budget 300ms",
      errorRate: 8.6,
      errorDelta: "+8.5% vs baseline",
      failedRequests: 1240,
      throughputRps: 940,
      throughputSub: "rps · thread-starved",
      capacityRps: "Capacity 2,000 rps",
    },
    nodeOverrides: {
      app: { status: "critical", cpu: 97, latencyMs: 1120, subtitle: "97% CPU · saturated" },
      gateway: { status: "warning", cpu: 64, latencyMs: 680, subtitle: "680ms · queue depth" },
    },
  },
  ram: {
    id: "ram",
    label: "Memory leak fault",
    description: "Memory pressure triggering swap thrashing on App Server",
    title: "Unbounded in-memory buffer leaking 620MB/min",
    type: "RAM exhaustion",
    severity: "SEV-1",
    affectedServiceId: "app",
    affectedServiceName: "App Server",
    hostName: "app-server-02",
    recommendedStrategyId: "restart",
    rootCauseTitle: "Session buffer leak driving 95% RAM pressure & swap stalls",
    analysisText:
      "Heap RSS on app-server-02 climbed to 95%, triggering continuous GC pauses and OOM warnings. Graceful rolling restart frees leaked buffers in 42 seconds with zero added cost.",
    evidence: [
      "App Server RAM climbed from 54% to 95% steadily.",
      "GC stop-the-world pauses averaged 640ms on checkout path.",
      "Auth session cache eviction rate doubled.",
    ],
    observerSignal: "RAM utilization crossed 90% threshold (95% current).",
    knowledgeMatch: "Matches buffer retention leak; rolling restart resolves cleanly.",
    costImpactNote: "Restart frees heap cleanly with $0.00/hr extra spend.",
    logs: [
      { level: "WARN", message: "heap utilization crossed 88% threshold on app-server-02" },
      { level: "ERROR", message: "session cache eviction storm · memory allocation failed" },
      { level: "WARN", message: "OOM risk elevated on app-server-02" },
    ],
    metrics: {
      p95LatencyMs: 980,
      p95Delta: "+952ms vs baseline",
      p95Budget: "Budget 300ms",
      errorRate: 6.2,
      errorDelta: "+6.1% vs baseline",
      failedRequests: 890,
      throughputRps: 1080,
      throughputSub: "rps · GC pause contention",
      capacityRps: "Capacity 2,000 rps",
    },
    nodeOverrides: {
      app: { status: "critical", cpu: 79, latencyMs: 980, subtitle: "95% RAM · GC thrash" },
      gateway: { status: "warning", cpu: 52, latencyMs: 540, subtitle: "HALF-OPEN · 500s" },
    },
  },
  db: {
    id: "db",
    label: "DB pool exhaustion",
    description: "Exhaust PostgreSQL connection slots on primary DB",
    title: "Database connection pool exhausted (500/500 slots)",
    type: "Database failure",
    severity: "SEV-1",
    affectedServiceId: "db",
    affectedServiceName: "Database",
    hostName: "db-primary-01",
    recommendedStrategyId: "restart",
    rootCauseTitle: "Idle transaction locks saturated primary PostgreSQL slots",
    analysisText:
      "Stale unclosed transactions occupied all 500 PostgreSQL connections on db-primary-01, causing /checkout writes to fail HTTP 503. Cycling pool connections restores DB availability—scaling app pods alone worsens connection exhaustion.",
    evidence: [
      "FATAL: remaining connection slots are reserved for superuser.",
      "db-primary-01 handshake stalled > 5,000ms.",
      "API Gateway circuit breaker tripped OPEN on /gateway/checkout.",
    ],
    observerSignal: "DB latency jumped to 2,380ms with 24.5% 503 failures.",
    knowledgeMatch: "Similar to INC-2039 cascade; scaling app tier does not clear DB locks.",
    costImpactNote: "Cycling DB pool restores throughput with $0 extra spend.",
    logs: [
      { level: "ERROR", message: "FATAL: remaining connection slots are reserved for superuser" },
      { level: "ERROR", message: "db-primary-01 unreachable after 5000ms handshake" },
      { level: "WARN", message: "API Gateway circuit breaker OPEN for /gateway/checkout" },
    ],
    metrics: {
      p95LatencyMs: 2380,
      p95Delta: "+2,352ms vs baseline",
      p95Budget: "Budget 300ms",
      errorRate: 24.5,
      errorDelta: "+24.4% vs baseline",
      failedRequests: 4890,
      throughputRps: 520,
      throughputSub: "rps · write transactions failing",
      capacityRps: "Capacity 2,000 rps",
    },
    nodeOverrides: {
      db: { status: "critical", cpu: 96, latencyMs: 2380, subtitle: "down · 500/500 conns" },
      app: { status: "warning", cpu: 72, latencyMs: 1840, subtitle: "1840ms · DB wait" },
      gateway: { status: "critical", cpu: 58, latencyMs: 1920, subtitle: "OPEN · 503 errors" },
    },
  },
  api: {
    id: "api",
    label: "Gateway 504 timeout",
    description: "Raise upstream latency past 30s on /gateway/checkout",
    title: "API gateway /checkout requests timing out with HTTP 504",
    type: "API timeout",
    severity: "SEV-1",
    affectedServiceId: "gateway",
    affectedServiceName: "API Gateway",
    hostName: "api-gw-01",
    recommendedStrategyId: "restart",
    rootCauseTitle: "Session cache misses cascading into 30s gateway timeouts",
    analysisText:
      "Gateway upstream workers stalled waiting for slow /checkout responses, exhausting keepalive descriptors and emitting HTTP 504. Database stayed healthy at 8ms, isolating the fault to the App/Gateway cache.",
    evidence: [
      "Gateway p95 latency jumped to 1,460ms with 504 timeouts.",
      "Circuit breaker shifted to HALF-OPEN on /gateway/checkout.",
      "Database latency stayed flat at 8ms throughout.",
    ],
    observerSignal: "Gateway p95 crossed 300ms SLA budget (+1,160ms excursion).",
    knowledgeMatch: "Matches session-cache timeout signature; graceful restart clears stalls in 42s.",
    costImpactNote: "Restarting worker pool avoids over-provisioning compute nodes.",
    logs: [
      { level: "WARN", message: "gateway worker queue depth 1,840 (> 1,000 limit)" },
      { level: "ERROR", message: "upstream timeout after 30000ms on POST /gateway/checkout (504)" },
      { level: "ERROR", message: "HTTP 504 error rate crossed 11.4% on ingress" },
    ],
    metrics: {
      p95LatencyMs: 1460,
      p95Delta: "+1,432ms vs baseline",
      p95Budget: "Budget 300ms",
      errorRate: 11.4,
      errorDelta: "+11.3% vs baseline",
      failedRequests: 2340,
      throughputRps: 1060,
      throughputSub: "rps · gateway workers blocked",
      capacityRps: "Capacity 2,000 rps",
    },
    nodeOverrides: {
      gateway: { status: "critical", cpu: 84, latencyMs: 1460, subtitle: "1460ms · 504 spike" },
      app: { status: "warning", cpu: 88, latencyMs: 620, subtitle: "620ms · degraded" },
    },
  },
  crash: {
    id: "crash",
    label: "Worker crash (502)",
    description: "Terminate App Server workers (SIGKILL 137)",
    title: "App Server process terminated with fatal exit 137 (502 Bad Gateway)",
    type: "Server crash",
    severity: "SEV-1",
    affectedServiceId: "app",
    affectedServiceName: "App Server",
    hostName: "app-server-02",
    recommendedStrategyId: "restart",
    rootCauseTitle: "Unhandled worker panic caused App Server exit 137",
    analysisText:
      "Primary App Server worker crashed on an unhandled null reference in checkout tokenization, causing the API Gateway to trip OPEN and emit HTTP 502. Restarting or rolling back restores healthy workers in 42 seconds.",
    evidence: [
      "Supervisor reported exit code 137 on app-server-02.",
      "API Gateway returned immediate HTTP 502 Bad Gateway.",
      "Circuit breaker tripped to OPEN to protect upstream edge.",
    ],
    observerSignal: "Sudden throughput drop (-61%) paired with 19.2% 502 responses.",
    knowledgeMatch: "Matches previous worker exit-137 pattern; restart/rollback recovers cleanly.",
    costImpactNote: "No added infrastructure cost for rolling process recovery.",
    logs: [
      { level: "ERROR", message: "fatal runtime panic in checkout/tokenize.ts:142" },
      { level: "ERROR", message: "process app-server-02 terminated (SIGKILL 137)" },
      { level: "WARN", message: "API Gateway returning HTTP 502 Bad Gateway on /checkout" },
    ],
    metrics: {
      p95LatencyMs: 1850,
      p95Delta: "+1,822ms vs baseline",
      p95Budget: "Budget 300ms",
      errorRate: 19.2,
      errorDelta: "+19.1% vs baseline",
      failedRequests: 3910,
      throughputRps: 590,
      throughputSub: "rps · capacity severely degraded",
      capacityRps: "Capacity 2,000 rps",
    },
    nodeOverrides: {
      app: { status: "critical", cpu: 0, latencyMs: 0, uptime: "98.10%", subtitle: "offline · exit 137" },
      gateway: { status: "critical", cpu: 62, latencyMs: 1850, subtitle: "OPEN · 502 errors" },
    },
  },
  net: {
    id: "net",
    label: "Network partition",
    description: "Sever VPC link between API Gateway and App Server",
    title: "East-west packet loss between API Gateway and App Server",
    type: "Network partition",
    severity: "SEV-1",
    affectedServiceId: "gateway",
    affectedServiceName: "API Gateway",
    hostName: "vpc-link-gw-app",
    recommendedStrategyId: "isolate",
    rootCauseTitle: "East-west VPC link between Gateway and App Server severed",
    analysisText:
      "Synthetic probes between API Gateway and App Server show 100% packet loss on subnet ap-south-1a. Isolating the broken path and rerouting via standby mesh restores connectivity—scaling replicas alone will not bypass the cut link.",
    evidence: [
      "TCP SYN retransmissions reached 100% on gateway -> app link.",
      "Web Server -> App Server path remains reachable via zone B.",
      "App Server CPU dropped to 14% because gateway traffic is cut off.",
    ],
    observerSignal: "100% EHOSTUNREACH on east-west subnet 10.24.4.18:8080.",
    knowledgeMatch: "Similar to network partition faults: Isolate & reroute outperforms scaling.",
    costImpactNote: "Cross-AZ reroute adds ~$0.12/hr data transfer until primary subnet heals.",
    logs: [
      { level: "ERROR", message: "EHOSTUNREACH connecting to 10.24.4.18:8080 from api-gw-01" },
      { level: "ERROR", message: "health probe gateway -> app failed (3/3 timeouts)" },
      { level: "WARN", message: "reroute policy candidate: isolate & route via ap-south-1b" },
    ],
    metrics: {
      p95LatencyMs: 2120,
      p95Delta: "+2,092ms vs baseline",
      p95Budget: "Budget 300ms",
      errorRate: 21.8,
      errorDelta: "+21.7% vs baseline",
      failedRequests: 4120,
      throughputRps: 470,
      throughputSub: "rps · link severed",
      capacityRps: "Capacity 2,000 rps",
    },
    nodeOverrides: {
      gateway: { status: "critical", cpu: 52, latencyMs: 2120, subtitle: "OPEN · link cut" },
      app: { status: "warning", cpu: 14, latencyMs: 410, subtitle: "14% CPU · isolated" },
    },
  },
};

export const SEED_INCIDENTS: IncidentRecord[] = [
  {
    id: "INC-2039",
    title: "Database replica WAL lag spike",
    type: "Replica lag",
    severity: "SEV-2",
    status: "Resolved",
    simulated: false,
    detectedAt: "12:37",
    detectedAgo: "1h ago",
    affectedServiceId: "db",
    affectedServiceName: "Database",
    hostName: "db-replica-02",
    recoverySummary: "Isolate & reroute",
    logCountLabel: "642 lines · indexed",
    logs: [
      { time: "12:34:08", level: "WARN", message: "WAL replay lag exceeded 4,200ms on ap-south-1b" },
      { time: "12:35:19", level: "ERROR", message: "read-only query pool stalled waiting for replication checkpoint" },
      { time: "12:38:04", level: "INFO", message: "promoted standby replica-03 and drained lagged reader" },
    ],
    metrics: {
      p95LatencyMs: 310,
      p95Delta: "+180ms during lag window",
      p95Budget: "Budget 300ms",
      errorRate: 0.4,
      errorDelta: "+0.2% vs baseline",
      failedRequests: 94,
      throughputRps: 1620,
      throughputSub: "rps · restored to nominal",
      capacityRps: "Capacity 2,000 rps",
    },
    timeline: [
      { time: "12:37", text: "Observer: WAL replication lag crossed 4s threshold", tone: "info" },
      { time: "12:38", text: "Diagnostician: Bulk index vacuum saturated replica IOPS", tone: "info" },
      { time: "12:40", text: "Executor: Traffic shifted to healthy replica-03", tone: "primary" },
      { time: "12:42", text: "Verifier: HTTP probes 200 OK · lag < 35ms", tone: "primary" },
    ],
    analysis: {
      rootCauseTitle: "Read replica WAL replay stalled by bulk vacuum",
      analysisText:
        "An unscheduled index vacuum saturated disk IOPS on db-replica-02, causing WAL replay lag to spike to 4.2 seconds. Shifting read traffic to replica-03 resolved user latency immediately.",
      confidence: 94,
      evidence: [
        "Disk write queue depth hit 128 on db-replica-02 at 12:34:01.",
        "Primary database CPU remained steady at 34%.",
        "Replica-03 maintained < 35ms replication lag throughout.",
      ],
      recommendedStrategyId: "isolate",
      recommendedTitle: "Isolate & reroute reads to replica-03",
      recommendedSub: "Low risk · Zero write impact · Verified",
      observerSignal: "WAL replay lag exceeded 4,200ms on standby pool.",
      knowledgeMatch: "Standard replica drain playbook resolved within 5 minutes.",
      costImpactNote: "No additional compute cost incurred.",
      source: "knowledge-base",
    },
    selectedStrategyId: "isolate",
    stepperStep: 8,
  },
];

export const DEFAULT_SETTINGS: SentinelSettings = {
  cpuThreshold: 85,
  memThreshold: 88,
  errThreshold: 5,
  answerStyle: "Concise",
  autoInvestigate: true,
  autoHealLowRisk: false,
};

export function createInitialClientTelemetry(): TelemetrySample[] {
  const now = Date.now();
  const samples: TelemetrySample[] = [];
  for (let i = 0; i < 60; i++) {
    const wave = Math.sin(i * 0.25) * 3;
    samples.push({
      ts: now - (60 - i) * 2000,
      cpu: Math.round(41 + wave),
      mem: Math.round(54 + Math.cos(i * 0.18) * 2),
      rps: Math.round(1480 + Math.sin(i * 0.22) * 70),
      p95: Math.round(28 + Math.sin(i * 0.2) * 4),
      errorRate: 0.1,
    });
  }
  return samples;
}

export const DEFAULT_GATEWAY_STATE: GatewayState = {
  fault: "none",
  circuitBreaker: "CLOSED",
  appInstances: 3,
  totalRequests: 148290,
  totalErrors: 142,
  routes: [
    {
      id: "checkout",
      method: "POST",
      path: "/gateway/checkout",
      upstream: "app-server-cluster:8080",
      requests: 42810,
      errors: 48,
      avgLatencyMs: 24,
      p95LatencyMs: 36,
      circuit: "CLOSED",
      rateLimitRpm: 12000,
    },
    {
      id: "orders",
      method: "GET",
      path: "/gateway/orders",
      upstream: "app-server-cluster:8080",
      requests: 39120,
      errors: 31,
      avgLatencyMs: 18,
      p95LatencyMs: 29,
      circuit: "CLOSED",
      rateLimitRpm: 18000,
    },
    {
      id: "catalog",
      method: "GET",
      path: "/gateway/catalog",
      upstream: "web-ssr-pool:3001",
      requests: 51400,
      errors: 12,
      avgLatencyMs: 11,
      p95LatencyMs: 19,
      circuit: "CLOSED",
      rateLimitRpm: 30000,
    },
    {
      id: "auth",
      method: "POST",
      path: "/gateway/auth/token",
      upstream: "session-cache-redis:6379",
      requests: 14960,
      errors: 51,
      avgLatencyMs: 9,
      p95LatencyMs: 15,
      circuit: "CLOSED",
      rateLimitRpm: 8000,
    },
  ],
  recentLogs: [],
  telemetryHistory: createInitialClientTelemetry(),
  lastVerification: null,
};
