import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { GoogleGenAI, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type FaultId = "none" | "cpu" | "ram" | "db" | "api" | "crash" | "net";
type CircuitState = "CLOSED" | "HALF-OPEN" | "OPEN";
type StrategyId = "restart" | "scale" | "rollback" | "isolate";

interface GatewayRoute {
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

interface GatewayLog {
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

interface TelemetrySample {
  ts: number;
  cpu: number;
  mem: number;
  rps: number;
  p95: number;
  errorRate: number;
}

interface ProbeCheck {
  path: string;
  status: number;
  latencyMs: number;
  ok: boolean;
}

interface VerificationResult {
  passed: boolean;
  checkedAt: string;
  probes: ProbeCheck[];
}

interface GatewayState {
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

function nowTimeStr(): string {
  return new Date().toTimeString().slice(0, 8);
}

function createInitialTelemetry(): TelemetrySample[] {
  const now = Date.now();
  const samples: TelemetrySample[] = [];
  for (let i = 0; i < 60; i++) {
    const wave = Math.sin(i * 0.25) * 3;
    samples.push({
      ts: now - (60 - i) * 2000,
      cpu: Math.round(41 + wave + (Math.random() - 0.5) * 3),
      mem: Math.round(54 + Math.cos(i * 0.18) * 2 + (Math.random() - 0.5) * 1.5),
      rps: Math.round(1480 + Math.sin(i * 0.22) * 70 + (Math.random() - 0.5) * 35),
      p95: Math.round(28 + Math.sin(i * 0.2) * 4 + (Math.random() - 0.5) * 3),
      errorRate: 0.1,
    });
  }
  return samples;
}

const gatewayState: GatewayState = {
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
  recentLogs: [
    {
      id: "log-seed-1",
      timestamp: nowTimeStr(),
      traceId: "tr_seed91a2",
      method: "POST",
      path: "/gateway/checkout",
      status: 200,
      latencyMs: 22,
      upstream: "app-server-cluster:8080",
      message: "Transaction authorized via ap-south-1a",
    },
    {
      id: "log-seed-2",
      timestamp: nowTimeStr(),
      traceId: "tr_seed48b7",
      method: "GET",
      path: "/gateway/orders",
      status: 200,
      latencyMs: 17,
      upstream: "app-server-cluster:8080",
      message: "Fetched order ledger from primary pool",
    },
    {
      id: "log-seed-3",
      timestamp: nowTimeStr(),
      traceId: "tr_seed12c9",
      method: "GET",
      path: "/gateway/catalog",
      status: 200,
      latencyMs: 11,
      upstream: "web-ssr-pool:3001",
      message: "Edge cache HIT · 240 items",
    },
  ],
  telemetryHistory: createInitialTelemetry(),
  lastVerification: null,
};

function getFaultTargets(fault: FaultId): Omit<TelemetrySample, "ts"> {
  switch (fault) {
    case "cpu":
      return { cpu: 97, mem: 72, rps: 940, p95: 1120, errorRate: 8.6 };
    case "ram":
      return { cpu: 79, mem: 95, rps: 1080, p95: 980, errorRate: 6.2 };
    case "db":
      return { cpu: 62, mem: 76, rps: 520, p95: 2380, errorRate: 24.5 };
    case "api":
      return { cpu: 74, mem: 78, rps: 1060, p95: 1460, errorRate: 11.4 };
    case "crash":
      return { cpu: 38, mem: 49, rps: 590, p95: 1850, errorRate: 19.2 };
    case "net":
      return { cpu: 44, mem: 64, rps: 470, p95: 2120, errorRate: 21.8 };
    default:
      return { cpu: 41, mem: 54, rps: 1520, p95: 28, errorRate: 0.1 };
  }
}

let lastTelemetryTick = 0;

function advanceTelemetry(force = false): void {
  const now = Date.now();
  if (!force && now - lastTelemetryTick < 1500) {
    return;
  }
  lastTelemetryTick = now;

  const target = getFaultTargets(gatewayState.fault);
  const last = gatewayState.telemetryHistory[gatewayState.telemetryHistory.length - 1] ?? {
    ts: now,
    cpu: 41,
    mem: 54,
    rps: 1480,
    p95: 28,
    errorRate: 0.1,
  };

  const nextCpu = Math.max(8, Math.min(100, Math.round(last.cpu * 0.68 + target.cpu * 0.32 + (Math.random() - 0.5) * 4)));
  const nextMem = Math.max(18, Math.min(99, Math.round(last.mem * 0.72 + target.mem * 0.28 + (Math.random() - 0.5) * 2.5)));
  const nextRps = Math.max(180, Math.round(last.rps * 0.7 + target.rps * 0.3 + (Math.random() - 0.5) * 60));
  const nextP95 = Math.max(12, Math.round(last.p95 * 0.7 + target.p95 * 0.3 + (Math.random() - 0.5) * (gatewayState.fault === "none" ? 4 : 65)));
  const nextErrorRate = Number(Math.max(0, (last.errorRate ?? 0.1) * 0.65 + target.errorRate * 0.35).toFixed(1));

  gatewayState.telemetryHistory = [
    ...gatewayState.telemetryHistory.slice(-59),
    { ts: now, cpu: nextCpu, mem: nextMem, rps: nextRps, p95: nextP95, errorRate: nextErrorRate },
  ];

  gatewayState.routes = gatewayState.routes.map((route) => {
    const impacted =
      gatewayState.fault !== "none" &&
      (route.id === "checkout" || route.id === "orders" || (gatewayState.fault === "ram" && route.id === "auth"));
    const p95 = impacted
      ? Math.max(180, Math.round(target.p95 * (route.id === "checkout" ? 1 : 0.72)))
      : Math.max(11, Math.round((route.id === "catalog" ? 16 : 28) + (Math.random() - 0.5) * 6));
    const circuit: CircuitState =
      gatewayState.fault === "none"
        ? "CLOSED"
        : impacted && (gatewayState.fault === "crash" || gatewayState.fault === "db" || gatewayState.fault === "net")
          ? "OPEN"
          : impacted
            ? "HALF-OPEN"
            : "CLOSED";

    return {
      ...route,
      avgLatencyMs: Math.round(p95 * 0.65),
      p95LatencyMs: p95,
      circuit,
    };
  });
}

function dispatchGatewayRequest(reqPath: string, method: string) {
  const normalized = reqPath === "/gateway/auth" ? "/gateway/auth/token" : reqPath;
  const route = gatewayState.routes.find((r) => r.path === normalized || r.path === reqPath) ?? gatewayState.routes[0];
  const fault = gatewayState.fault;

  let latencyMs = 12 + Math.floor(Math.random() * 18);
  let status = 200;
  let message = `${method} ${reqPath} completed cleanly`;

  const routeImpacted =
    fault !== "none" &&
    (route.id === "checkout" || route.id === "orders" || (fault === "ram" && route.id === "auth"));

  if (routeImpacted) {
    if (fault === "api") {
      latencyMs = 280 + Math.floor(Math.random() * 180);
      status = Math.random() < 0.68 ? 504 : 200;
      message = status === 504
        ? "Upstream gateway timeout after 30000ms threshold"
        : "Degraded checkout response via fallback worker";
    } else if (fault === "db") {
      latencyMs = 220 + Math.floor(Math.random() * 140);
      status = 503;
      message = "FATAL: primary PostgreSQL connection pool exhausted (500/500)";
    } else if (fault === "crash") {
      latencyMs = 25 + Math.floor(Math.random() * 20);
      status = 502;
      message = "Bad Gateway: app-server-02 exited with SIGKILL 137";
    } else if (fault === "net") {
      latencyMs = 310 + Math.floor(Math.random() * 90);
      status = 504;
      message = "EHOSTUNREACH connecting to east-west subnet 10.24.4.18:8080";
    } else if (fault === "cpu") {
      latencyMs = 190 + Math.floor(Math.random() * 110);
      status = Math.random() < 0.5 ? 503 : 200;
      message = status === 503
        ? "Worker thread pool saturated at 99% CPU, queue rejected"
        : "High latency response under CPU contention";
    } else if (fault === "ram") {
      latencyMs = 160 + Math.floor(Math.random() * 90);
      status = Math.random() < 0.45 ? 500 : 200;
      message = status === 500
        ? "Session cache eviction storm: memory allocation failed"
        : "Completed after GC pause";
    }
  }

  const traceId = `tr_${Math.random().toString(36).slice(2, 10)}`;
  const logEntry: GatewayLog = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowTimeStr(),
    traceId,
    method,
    path: reqPath,
    status,
    latencyMs,
    upstream: route.upstream,
    message,
  };

  const isError = status >= 400;
  gatewayState.totalRequests += 1;
  if (isError) {
    gatewayState.totalErrors += 1;
  }
  gatewayState.routes = gatewayState.routes.map((r) =>
    r.id === route.id
      ? { ...r, requests: r.requests + 1, errors: r.errors + (isError ? 1 : 0) }
      : r
  );
  gatewayState.recentLogs = [logEntry, ...gatewayState.recentLogs].slice(0, 20);

  return {
    status,
    latencyMs,
    traceId,
    path: reqPath,
    upstream: route.upstream,
    circuit: route.circuit,
    message,
    timestamp: new Date().toISOString(),
  };
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error("GEMINI_API_KEY is not configured in Settings > Secrets.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

// CRC32 + minimal ZIP archive builder using built-in node:zlib
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Array<{ name: string; content: Buffer | string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = typeof entry.content === "string" ? Buffer.from(entry.content, "utf8") : entry.content;
    const compressed = deflateRawSync(raw);
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function resolveStandaloneHtmlPath(): string {
  const candidates = [
    path.resolve(__dirname, "public/assets/aistudio/sentinel-cloud_0b102a60.html"),
    path.resolve(__dirname, "dist/assets/aistudio/sentinel-cloud_0b102a60.html"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

const FASTAPI_HOST = "127.0.0.1";
const FASTAPI_PORT = Number(process.env.FASTAPI_PORT || 8001);
let fastApiProc: ChildProcess | null = null;

function resolvePythonExecutable(): string {
  const explicit = (process.env.PYTHON_BIN || "").trim();
  if (explicit) {
    return explicit;
  }
  const candidates =
    process.platform === "win32"
      ? [
          path.resolve(__dirname, ".venv", "Scripts", "python.exe"),
          path.resolve(__dirname, "venv", "Scripts", "python.exe"),
          path.resolve(__dirname, ".venv", "bin", "python"),
        ]
      : [
          path.resolve(__dirname, ".venv", "bin", "python"),
          path.resolve(__dirname, "venv", "bin", "python"),
          path.resolve(__dirname, ".venv", "Scripts", "python.exe"),
        ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return process.platform === "win32" ? "python" : "python3";
}

function startFastApiBackend(): void {
  const py = resolvePythonExecutable();
  fastApiProc = spawn(
    py,
    ["-m", "uvicorn", "backend.main:app", "--host", FASTAPI_HOST, "--port", String(FASTAPI_PORT), "--log-level", "warning"],
    {
      cwd: __dirname,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  fastApiProc.stdout?.on("data", (chunk) => {
    const line = String(chunk).trim();
    if (line) console.log(`[FastAPI] ${line}`);
  });
  fastApiProc.stderr?.on("data", (chunk) => {
    const line = String(chunk).trim();
    if (line) console.error(`[FastAPI] ${line}`);
  });
  fastApiProc.on("exit", (code, signal) => {
    console.warn(`[FastAPI] exited with code=${code} signal=${signal}`);
    fastApiProc = null;
  });

  const cleanup = () => {
    if (fastApiProc && !fastApiProc.killed) {
      fastApiProc.kill("SIGTERM");
    }
  };
  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);
}

function proxyToFastApi(req: Request, res: Response, isSse = false): void {
  const targetUrl = req.originalUrl || req.url;
  const headers: Record<string, string> = {};
  if (req.headers.authorization) headers["authorization"] = String(req.headers.authorization);
  if (req.headers["x-server-id"]) headers["x-server-id"] = String(req.headers["x-server-id"]);
  if (req.headers["content-type"]) headers["content-type"] = String(req.headers["content-type"]);

  const bodyString =
    req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined && Object.keys(req.body).length > 0
      ? JSON.stringify(req.body)
      : undefined;

  if (bodyString) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(bodyString));
  } else if (req.method !== "GET" && req.method !== "HEAD") {
    headers["content-length"] = "0";
  }

  const upstreamReq = http.request(
    {
      host: FASTAPI_HOST,
      port: FASTAPI_PORT,
      path: targetUrl,
      method: req.method,
      headers,
    },
    (upstreamRes) => {
      if (isSse) {
        res.status(upstreamRes.statusCode || 200);
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders();
        upstreamRes.on("data", (chunk) => {
          res.write(chunk);
        });
        upstreamRes.on("end", () => res.end());
        return;
      }

      const chunks: Buffer[] = [];
      upstreamRes.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      upstreamRes.on("end", () => {
        const buf = Buffer.concat(chunks);
        const contentType = upstreamRes.headers["content-type"] || "application/json";
        res.status(upstreamRes.statusCode || 502).setHeader("Content-Type", contentType).send(buf);
      });
    }
  );

  upstreamReq.on("error", (err) => {
    if (!res.headersSent) {
      res.status(503).json({ error: `FastAPI backend unavailable: ${err.message}` });
    } else {
      res.end();
    }
  });

  if (isSse) {
    req.on("close", () => {
      upstreamReq.destroy();
    });
  }

  if (bodyString) {
    upstreamReq.write(bodyString);
  }
  upstreamReq.end();
}

async function startServer(): Promise<void> {
  startFastApiBackend();

  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // SSE Real-Time Event Stream proxied from FastAPI (port 8001)
  app.get("/api/stream/events", (req: Request, res: Response) => {
    proxyToFastApi(req, res, true);
  });

  const fastApiPrefixes = [
    "/api/servers",
    "/api/events",
    "/api/incidents",
    "/api/agent",
    "/api/ai",
    "/api/digital-twin",
    "/api/recovery",
    "/api/self-healing",
    "/api/settings",
    "/api/audit-logs",
    "/api/processes",
    "/api/health",
  ];
  for (const prefix of fastApiPrefixes) {
    app.all(prefix, (req: Request, res: Response) => proxyToFastApi(req, res, false));
    app.all(`${prefix}/*`, (req: Request, res: Response) => proxyToFastApi(req, res, false));
  }

  // Live API Gateway telemetry state
  app.get("/api/gateway/state", (_req: Request, res: Response) => {
    advanceTelemetry(false);
    res.json(gatewayState);
  });

  // Live API Gateway proxy routes
  app.all("/gateway/*", (req: Request, res: Response) => {
    const result = dispatchGatewayRequest(req.path, req.method);
    res.status(result.status).json(result);
  });

  // Chaos fault injection
  app.post("/api/chaos/inject", (req: Request, res: Response) => {
    const requested = String(req.body?.fault ?? "none") as FaultId;
    const validFaults: FaultId[] = ["none", "cpu", "ram", "db", "api", "crash", "net"];
    const fault: FaultId = validFaults.includes(requested) ? requested : "none";

    gatewayState.fault = fault;
    gatewayState.circuitBreaker =
      fault === "none"
        ? "CLOSED"
        : fault === "crash" || fault === "db" || fault === "net"
          ? "OPEN"
          : "HALF-OPEN";

    advanceTelemetry(true);
    if (fault !== "none") {
      dispatchGatewayRequest("/gateway/checkout", "POST");
    }

    res.json({ ok: true, state: gatewayState });
  });

  // Chaos recovery execution + live HTTP probe verification
  app.post("/api/chaos/recover", (req: Request, res: Response) => {
    const strategyId = String(req.body?.strategyId ?? "restart") as StrategyId;
    const currentFault = gatewayState.fault;

    const failsToClear =
      (currentFault === "net" && strategyId === "scale") ||
      (currentFault === "db" && strategyId === "scale");

    if (!failsToClear) {
      gatewayState.fault = "none";
      gatewayState.circuitBreaker = "CLOSED";
      if (strategyId === "scale") {
        gatewayState.appInstances = 5;
      } else if (strategyId === "restart" || strategyId === "rollback") {
        gatewayState.appInstances = 3;
      }
      advanceTelemetry(true);
    }

    const probeTargets = [
      { path: "/gateway/checkout", method: "POST" },
      { path: "/gateway/orders", method: "GET" },
      { path: "/gateway/catalog", method: "GET" },
    ];

    const probes: ProbeCheck[] = probeTargets.map((target) => {
      const response = dispatchGatewayRequest(target.path, target.method);
      return {
        path: target.path,
        status: response.status,
        latencyMs: response.latencyMs,
        ok: response.status < 400,
      };
    });

    const passed = probes.every((p) => p.ok);
    const verification: VerificationResult = {
      passed,
      checkedAt: nowTimeStr(),
      probes,
    };
    gatewayState.lastVerification = verification;

    const suggestedFallback: StrategyId | null = passed
      ? null
      : currentFault === "net"
        ? "isolate"
        : "restart";

    res.json({
      recovered: passed,
      suggestedFallback,
      verification,
    });
  });

  // Multi-agent Gemini 4 Flash root-cause investigation
  app.post("/api/sentinel/investigate", async (req: Request, res: Response) => {
    try {
      const ai = getAiClient();
      const { incident, topology, telemetry, pastIncidents } = req.body ?? {};

      const prompt = [
        "You are Sentinel Cloud's 4-agent SRE diagnostic engine (Observer, Diagnostician, Strategist & Cost Guard, Verifier).",
        "Analyze the active incident, live topology, recent telemetry samples, and past resolved incidents.",
        "Select the best strategyId from: restart, scale, rollback, isolate.",
        "",
        `Active Incident: ${JSON.stringify(incident)}`,
        `Gateway State: ${JSON.stringify({
          fault: gatewayState.fault,
          circuitBreaker: gatewayState.circuitBreaker,
          appInstances: gatewayState.appInstances,
          routes: gatewayState.routes,
          recentLogs: gatewayState.recentLogs.slice(0, 6),
        })}`,
        `Topology: ${JSON.stringify(topology)}`,
        `Recent Telemetry: ${JSON.stringify(telemetry)}`,
        `Past Incidents: ${JSON.stringify(pastIncidents)}`,
      ].join("\n");

      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: prompt,
        config: {
          systemInstruction:
            "Provide concise, accurate cloud SRE root-cause diagnostics grounded strictly in the provided telemetry, logs, and topology.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              rootCauseTitle: { type: Type.STRING },
              analysisText: { type: Type.STRING },
              confidence: { type: Type.INTEGER },
              evidence: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              recommendedStrategyId: { type: Type.STRING },
              recommendedTitle: { type: Type.STRING },
              recommendedSub: { type: Type.STRING },
              observerSignal: { type: Type.STRING },
              knowledgeMatch: { type: Type.STRING },
              costImpactNote: { type: Type.STRING },
            },
            required: [
              "rootCauseTitle",
              "analysisText",
              "confidence",
              "evidence",
              "recommendedStrategyId",
              "recommendedTitle",
              "recommendedSub",
              "observerSignal",
              "knowledgeMatch",
              "costImpactNote",
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim());
      res.json({ analysis: parsed, model: "gemini-4-hydrogen" });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Gemini investigation failed.";
      res.status(500).json({ error: message });
    }
  });

  // Sentinel Copilot chat endpoint
  app.post("/api/sentinel/chat", async (req: Request, res: Response) => {
    try {
      const ai = getAiClient();
      const { question, answerStyle = "Concise", history = [], context = {} } = req.body ?? {};
      if (!question || typeof question !== "string") {
        res.status(400).json({ error: "Question is required." });
        return;
      }

      const styleNote =
        answerStyle === "Executive"
          ? "Respond in an executive summary tone focusing on SLA impact, risk, and cost."
          : answerStyle === "Detailed"
            ? "Respond with detailed technical evidence, route paths, and exact metrics."
            : "Respond concisely in 2-4 crisp sentences grounded in live metrics.";

      const contents = [
        `Live Control Plane Context:\n${JSON.stringify({
          ...context,
          gateway: {
            fault: gatewayState.fault,
            circuitBreaker: gatewayState.circuitBreaker,
            appInstances: gatewayState.appInstances,
            totalRequests: gatewayState.totalRequests,
            totalErrors: gatewayState.totalErrors,
            routes: gatewayState.routes,
            recentLogs: gatewayState.recentLogs.slice(0, 6),
          },
        })}`,
        ...((Array.isArray(history) ? history : []).map(
          (item: { role?: string; text?: string }) =>
            `${item.role === "user" ? "Operator" : "Sentinel"}: ${item.text ?? ""}`
        )),
        `Operator Question: ${question}`,
      ].join("\n\n");

      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents,
        config: {
          systemInstruction: `You are Sentinel Copilot, an autonomous SRE assistant for Sentinel Cloud (ap-south-1). ${styleNote} Only cite metrics, logs, and routes present in the context.`,
        },
      });

      res.json({
        answer: (response.text ?? "No response generated.").trim(),
        model: "gemini-4-hydrogen",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Gemini chat request failed.";
      res.status(500).json({ error: message });
    }
  });

  // Standalone HTML export / browser tab preview
  app.get("/api/export/standalone.html", (req: Request, res: Response) => {
    const htmlPath = resolveStandaloneHtmlPath();
    if (!fs.existsSync(htmlPath)) {
      res.status(404).send("Standalone Sentinel Cloud HTML asset not found.");
      return;
    }

    let html = fs.readFileSync(htmlPath, "utf8");
    const team = typeof req.query.team === "string" ? req.query.team.trim() : "";
    if (team) {
      const safeTeam = team.replace(/[<>&"]/g, "");
      html = html.replace(/<title>.*?<\/title>/, `<title>${safeTeam} · Sentinel Cloud</title>`);
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.query.mode === "download") {
      res.setHeader("Content-Disposition", 'attachment; filename="sentinel-cloud.html"');
    }
    res.send(html);
  });

  // Source code + documentation ZIP export
  app.get("/api/export/source.zip", (req: Request, res: Response) => {
    const team = String(req.query.team ?? "Team Sentinel · TRIVORA 2026");
    const members = String(req.query.members ?? "Arjun Mehta");
    const url = String(req.query.url ?? "https://sentinel-cloud.run.app");
    const notes = String(req.query.notes ?? "Autonomous AI Operations Control Plane");

    const fileList = [
      ".gitignore",
      ".env.example",
      "package.json",
      "metadata.json",
      "index.html",
      "server.ts",
      "tsconfig.json",
      "vite.config.ts",
      "src/App.tsx",
      "src/main.tsx",
      "src/index.css",
      "src/types/sentinel.ts",
      "src/data/sentinelBaseline.ts",
      "src/components/CommandCenterView.tsx",
      "src/components/LiveServerActivityView.tsx",
      "src/components/LiveProcessIntelligenceView.tsx",
      "src/components/ApiGatewayView.tsx",
      "src/components/DigitalTwinView.tsx",
      "src/components/AiInvestigationView.tsx",
      "src/components/RecoveryLabView.tsx",
      "src/components/IncidentsView.tsx",
      "src/components/SettingsView.tsx",
      "src/components/SentinelChatDrawer.tsx",
      "src/components/DownloadModal.tsx",
      "backend/__init__.py",
      "backend/requirements.txt",
      "backend/models.py",
      "backend/database.py",
      "backend/correlation.py",
      "backend/ai_analyzer.py",
      "backend/twin_recovery.py",
      "backend/main.py",
      "agent/requirements.txt",
      "agent/sentinel_agent.py",
      "agent/sample_test_app.py",
      "scripts/setup-windows.ps1",
      "scripts/start-windows.ps1",
      "tests/test_sentinel_twin.py",
    ];

    const entries: Array<{ name: string; content: Buffer | string }> = [];
    for (const relPath of fileList) {
      const fullPath = path.resolve(__dirname, relPath);
      if (fs.existsSync(fullPath)) {
        entries.push({ name: relPath, content: fs.readFileSync(fullPath) });
      }
    }

    entries.push({
      name: "README.md",
      content: [
        `# SENTINEL TWIN – AI Operations Command Center (${team})`,
        "",
        `- **Tagline**: Test First. Fix Second.`,
        `- **Team Members**: ${members}`,
        `- **Deployment URL**: ${url}`,
        "",
        "## Overview",
        notes,
        "",
        "## Windows 10 / 11 Setup & Startup (PowerShell)",
        "1. Run initial setup (creates `.venv`, installs Python + Node deps, prepares `.env`):",
        "```powershell",
        ".\\scripts\\setup-windows.ps1",
        "```",
        "2. Edit `.env` and set `GEMINI_API_KEY` if you want live Gemini AI root-cause analysis.",
        "3. Start the UI + FastAPI backend + Windows psutil agent (with optional Application Event Log & Windows Service watching):",
        "```powershell",
        '.\\scripts\\start-windows.ps1 -WithAgent -WinEventLog -WatchService "Spooler,W32Time"',
        "```",
        "4. Launch a harmless test application in a second terminal to verify real process lifecycle streaming:",
        "```powershell",
        ".\\.venv\\Scripts\\python.exe agent\\sample_test_app.py --duration 4",
        "```",
        "",
        "## Linux / macOS Setup & Tests",
        "```bash",
        "python3 -m venv .venv",
        ".venv/bin/pip install -r backend/requirements.txt -r agent/requirements.txt",
        "npm install",
        ".venv/bin/python -m unittest discover -s tests -v",
        "npm run dev",
        "```",
        "",
        "## Telemetry Boundary",
        "- **LIVE**: Real host metrics, running processes, file/config events, Windows Services, and Windows Event Log from `agent/sentinel_agent.py` (uses `psutil`, `watchdog`, `wevtutil`).",
        "- **DEMO / SIMULATED**: API Gateway L7 route sandbox and Chaos Digital Twin topology exist for rehearsal and are explicitly badged DEMO/SIMULATED.",
      ].join("\n"),
    });

    entries.push({
      name: "ARCHITECTURE.md",
      content: [
        "# SENTINEL TWIN Architecture",
        "",
        "- **Frontend (React + Vite + Tailwind)**: Control plane UI on port 3000 subscribing to real-time SSE (`/api/stream/events`) and WebSocket (`/api/ws/processes`) streams without manual refresh.",
        "- **Express Control Plane (`server.ts`)**: Serves Vite/SPA UI, manages DEMO/SIMULATED API Gateway chaos routes (`/gateway/*`, `/api/chaos/*`), exposes Gemini copilot routes (`/api/sentinel/*`), and proxies live monitoring APIs + WebSocket upgrades to FastAPI (`127.0.0.1:8001`).",
        "- **FastAPI Backend (`backend/main.py`)**: Authenticated agent ingestion (`/api/agent/register`, `/api/agent/heartbeat`, `/api/agent/events`, `/api/agent/processes`), SQLite persistence (`backend/database.py`), incident correlation (`backend/correlation.py`), Gemini 10-point AI analyzer (`backend/ai_analyzer.py`), Digital Twin pre-checks & allowlisted `controlled_test` recovery (`backend/twin_recovery.py`).",
        "- **Python Monitoring Agent (`agent/sentinel_agent.py`)**: Cross-platform Windows 10/11 & Linux host agent collecting metadata-only CPU, RAM, disk, network, process table/tree, watched file/config events, optional Windows Services (`--watch-service`), and optional read-only Windows Application Event Log (`--win-eventlog`) with SQLite retry queue.",
      ].join("\n"),
    });

    const zipBuffer = buildZip(entries);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="sentinel-cloud-trivora-2026.zip"');
    res.send(zipBuffer);
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const PORT = 3000;
  const httpServer = http.createServer(app);

  httpServer.on("upgrade", (req, socket, head) => {
    const reqUrl = req.url || "";
    if (!reqUrl.startsWith("/ws/processes") && !reqUrl.startsWith("/api/ws/processes")) {
      return;
    }

    const upstream = net.connect(FASTAPI_PORT, FASTAPI_HOST, () => {
      const headerLines: string[] = [`${req.method || "GET"} ${reqUrl} HTTP/${req.httpVersion || "1.1"}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const val = req.rawHeaders[i + 1] ?? "";
        if (key.toLowerCase() === "host") {
          headerLines.push(`Host: ${FASTAPI_HOST}:${FASTAPI_PORT}`);
        } else {
          headerLines.push(`${key}: ${val}`);
        }
      }
      upstream.write(`${headerLines.join("\r\n")}\r\n\r\n`);
      if (head && head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(socket);
      socket.pipe(upstream);
    });

    upstream.on("error", () => {
      if (!socket.destroyed) socket.destroy();
    });
    socket.on("error", () => {
      if (!upstream.destroyed) upstream.destroy();
    });
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Sentinel Cloud control plane running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start Sentinel Cloud server:", err);
  process.exit(1);
});
