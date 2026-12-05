import React from "react";
import { Activity, Cpu, Database, Globe, Layers, Server, ShieldAlert } from "lucide-react";
import type { CircuitState, FaultId, NodeId, TopologyNode } from "../types/sentinel";

interface DigitalTwinViewProps {
  nodes: Record<NodeId, TopologyNode>;
  selectedNodeId: NodeId;
  activeScenario: Exclude<FaultId, "none"> | null;
  circuitBreaker: CircuitState;
  onSelectNode: (nodeId: NodeId) => void;
  onRunRecovery: (nodeId: NodeId) => void;
  onInvestigateNode: (nodeId: NodeId) => void;
}

const NODE_ICONS: Record<NodeId, React.ReactNode> = {
  edge: <Globe className="w-4 h-4 text-sky-400" />,
  gateway: <Layers className="w-4 h-4 text-[#3DDC97]" />,
  web: <Server className="w-4 h-4 text-sky-300" />,
  app: <Cpu className="w-4 h-4 text-amber-300" />,
  db: <Database className="w-4 h-4 text-emerald-300" />,
};

const EDGES: Array<{ from: NodeId; to: NodeId; label: string }> = [
  { from: "edge", to: "gateway", label: "TLS L7" },
  { from: "edge", to: "web", label: "Static/SSR" },
  { from: "gateway", to: "app", label: "East-West RPC" },
  { from: "web", to: "app", label: "API Fetch" },
  { from: "app", to: "db", label: "PG Pool" },
];

export const DigitalTwinView: React.FC<DigitalTwinViewProps> = ({
  nodes,
  selectedNodeId,
  activeScenario,
  circuitBreaker,
  onSelectNode,
  onRunRecovery,
  onInvestigateNode,
}) => {
  const selectedNode = nodes[selectedNodeId] ?? nodes.app;

  const nodeCenter = (node: TopologyNode) => ({
    x: node.position.xPct + 11,
    y: node.position.yPct + 13,
  });

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-amber-200 font-medium">
          SIMULATED / DEMO DIGITAL TWIN TOPOLOGY — Modeled microservice dependency graph for safe fault blast-radius rehearsal (not physical host metrics).
        </span>
        <span className="font-mono text-[11px] text-[#8B9BB4]">
          Circuit: <strong className="text-white">{circuitBreaker}</strong> · Scenario:{" "}
          <strong className="text-white uppercase">{activeScenario ?? "nominal"}</strong>
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.55fr_1fr] gap-4 items-start">
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-base font-semibold text-white">Service Dependency Canvas</h2>
              <p className="text-xs text-[#8B9BB4] mt-0.5">Select any modeled microservice node to inspect simulated dependencies and metrics.</p>
            </div>
            <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              5 NODES · SIMULATED DEMO
            </span>
          </div>

          <div className="relative w-full h-[360px] rounded-xl border border-white/[0.07] bg-[#080D15] overflow-hidden">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
              {EDGES.map((edge) => {
                const fromNode = nodes[edge.from];
                const toNode = nodes[edge.to];
                const a = nodeCenter(fromNode);
                const b = nodeCenter(toNode);
                const degraded = fromNode.status !== "healthy" || toNode.status !== "healthy";
                return (
                  <line
                    key={`${edge.from}-${edge.to}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={degraded ? "#F43F5E" : "rgba(61, 220, 151, 0.35)"}
                    strokeWidth="0.6"
                    strokeDasharray={degraded ? "1.8 1.2" : undefined}
                  />
                );
              })}
            </svg>

            {Object.values(nodes).map((node) => {
              const isSelected = node.id === selectedNodeId;
              const borderClass =
                node.status === "critical"
                  ? "border-rose-500/60 bg-rose-500/10"
                  : node.status === "warning"
                    ? "border-amber-500/50 bg-amber-500/10"
                    : "border-white/[0.12] bg-[#0C121C]";
              const dotClass =
                node.status === "critical"
                  ? "bg-rose-400"
                  : node.status === "warning"
                    ? "bg-amber-400"
                    : "bg-[#3DDC97]";

              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => onSelectNode(node.id)}
                  style={{ left: `${node.position.xPct}%`, top: `${node.position.yPct}%`, width: "22%" }}
                  className={`absolute rounded-xl border p-3 text-left transition-all ${borderClass} ${
                    isSelected ? "ring-2 ring-[#3DDC97]" : "hover:border-white/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white truncate">
                      {NODE_ICONS[node.id]}
                      <span className="truncate">{node.name}</span>
                    </span>
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                  </div>
                  <span className="text-[11px] font-mono text-[#9FB0C7] block mt-1 truncate">{node.subtitle}</span>
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#6F809B] mt-2 tabular-nums">
                    <span>CPU {node.cpu}%</span>
                    <span>{node.latencyMs}ms</span>
                  </div>
                </button>
              );
            })}
          </div>
        </article>

        <aside className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[11px] font-medium tracking-wider text-[#8B9BB4]">SELECTED NODE</span>
              <h2 className="text-lg font-semibold text-white mt-0.5">{selectedNode.name}</h2>
            </div>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold border uppercase ${
                selectedNode.status === "critical"
                  ? "bg-rose-500/15 text-rose-300 border-rose-500/35"
                  : selectedNode.status === "warning"
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/35"
                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
              }`}
            >
              {selectedNode.status}
            </span>
          </div>

          <p className="text-xs text-[#9FB0C7] leading-relaxed">{selectedNode.description}</p>

          <div className="grid grid-cols-3 gap-2 py-3 border-y border-white/[0.07]">
            <div>
              <span className="text-[10px] text-[#6F809B] block">UPTIME</span>
              <b className="text-xs font-mono text-white tabular-nums">{selectedNode.uptime}</b>
            </div>
            <div>
              <span className="text-[10px] text-[#6F809B] block">COMPUTE</span>
              <b className="text-xs font-mono text-white">{selectedNode.vcpu}</b>
            </div>
            <div>
              <span className="text-[10px] text-[#6F809B] block">LATENCY</span>
              <b className="text-xs font-mono text-white tabular-nums">{selectedNode.latencyMs}ms</b>
            </div>
          </div>

          <div>
            <span className="text-[10px] font-medium tracking-wider text-[#6F809B] block mb-2">DEPENDENCY LINKS</span>
            <div className="space-y-1.5">
              {selectedNode.dependencies.map((dep, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between px-3 py-2 rounded-lg border border-white/[0.06] bg-[#080D15] text-xs"
                >
                  <span className="text-[#D4DFEF]">{dep.label}</span>
                  <span
                    className={`font-mono text-[11px] ${
                      selectedNode.status !== "healthy" ? "text-amber-300" : "text-[#3DDC97]"
                    }`}
                  >
                    {selectedNode.status !== "healthy" ? "impacted" : dep.statusText}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => onInvestigateNode(selectedNode.id)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.07] text-white transition-colors"
            >
              <Activity className="w-3.5 h-3.5 text-[#3DDC97]" />
              Ask AI Copilot
            </button>
            <button
              type="button"
              onClick={() => onRunRecovery(selectedNode.id)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12] transition-colors"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Test Recovery
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};
