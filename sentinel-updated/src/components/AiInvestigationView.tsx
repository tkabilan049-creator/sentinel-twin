import React from "react";
import { AlertCircle, CheckCircle2, Cpu, RefreshCw, Sparkles, Terminal } from "lucide-react";
import { RECOVERY_STRATEGIES } from "../data/sentinelBaseline";
import type { IncidentRecord, StrategyId } from "../types/sentinel";

interface AiInvestigationViewProps {
  incident: IncidentRecord;
  isAnalyzing: boolean;
  analysisError: string | null;
  onRunAiAnalysis: (incidentId: string) => void;
  onSimulateRecovery: (strategyId: StrategyId) => void;
  onOpenAi: (prompt?: string) => void;
}

export const AiInvestigationView: React.FC<AiInvestigationViewProps> = ({
  incident,
  isAnalyzing,
  analysisError,
  onRunAiAnalysis,
  onSimulateRecovery,
  onOpenAi,
}) => {
  const recommended = RECOVERY_STRATEGIES[incident.analysis.recommendedStrategyId] ?? RECOVERY_STRATEGIES.restart;

  return (
    <div className="space-y-4">
      <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono text-xs font-semibold text-[#3DDC97]">{incident.id}</span>
            <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30">
              {incident.severity}
            </span>
            {incident.simulated && (
              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                DEMO / SIMULATED INCIDENT
              </span>
            )}
            <span className="text-xs text-[#8B9BB4]">
              {incident.affectedServiceName} ({incident.hostName})
            </span>
          </div>
          <h2 className="text-lg font-semibold text-white">{incident.title}</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isAnalyzing}
            onClick={() => onRunAiAnalysis(incident.id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-50 text-white transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#3DDC97] ${isAnalyzing ? "animate-spin" : ""}`} />
            {isAnalyzing ? "Running Gemini 4 Flash..." : "Run Live Gemini Analysis"}
          </button>
          <button
            type="button"
            onClick={() => onSimulateRecovery(recommended.id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12] transition-colors"
          >
            Simulate Recovery ({recommended.name})
          </button>
        </div>
      </article>

      {analysisError && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{analysisError}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[1.45fr_1fr] gap-4 items-start">
        <div className="space-y-4">
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#3DDC97]" />
                <h3 className="text-base font-semibold text-white">Root-Cause Analysis</h3>
              </div>
              <span className="font-mono text-xs text-[#3DDC97] tabular-nums">
                {incident.analysis.confidence}% confidence · {incident.analysis.source === "gemini" ? "Gemini 4 Flash" : "Engine"}
              </span>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-4 space-y-2">
              <h4 className="text-sm font-semibold text-white">{incident.analysis.rootCauseTitle}</h4>
              <p className="text-xs text-[#C8D4E6] leading-relaxed">{incident.analysis.analysisText}</p>
            </div>

            <div>
              <span className="text-[11px] font-medium tracking-wider text-[#6F809B] block mb-2">COLLECTED EVIDENCE</span>
              <ul className="space-y-1.5">
                {incident.analysis.evidence.map((ev, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs text-[#D4DFEF]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#3DDC97] shrink-0 mt-0.5" />
                    <span>{ev}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-white/[0.07]">
              <div className="rounded-lg bg-[#080D15] p-3 border border-white/[0.05]">
                <span className="text-[10px] text-[#6F809B] block">OBSERVER SIGNAL</span>
                <p className="text-xs text-[#D4DFEF] mt-1">{incident.analysis.observerSignal}</p>
              </div>
              <div className="rounded-lg bg-[#080D15] p-3 border border-white/[0.05]">
                <span className="text-[10px] text-[#6F809B] block">KNOWLEDGE MATCH</span>
                <p className="text-xs text-[#D4DFEF] mt-1">{incident.analysis.knowledgeMatch}</p>
              </div>
              <div className="rounded-lg bg-[#080D15] p-3 border border-white/[0.05]">
                <span className="text-[10px] text-[#6F809B] block">COST IMPACT NOTE</span>
                <p className="text-xs text-[#D4DFEF] mt-1">{incident.analysis.costImpactNote}</p>
              </div>
            </div>
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#3DDC97]" />
                <h3 className="text-sm font-semibold text-white">
                  {incident.simulated ? "Simulated Telemetry & Log Excerpts" : "Collected Telemetry & Log Excerpts"}
                </h3>
              </div>
              <span className="text-[11px] font-mono text-[#6F809B]">{incident.logCountLabel}</span>
            </div>
            <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-3 font-mono text-xs space-y-1.5">
              {incident.logs.map((l, idx) => (
                <div key={idx} className="flex items-start gap-2.5">
                  <span className="text-[#6F809B] tabular-nums shrink-0">{l.time}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] shrink-0 ${
                      l.level === "ERROR"
                        ? "bg-rose-500/15 text-rose-300"
                        : l.level === "WARN"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-emerald-500/15 text-emerald-300"
                    }`}
                  >
                    {l.level}
                  </span>
                  <span className="text-[#D4DFEF]">{l.message}</span>
                </div>
              ))}
            </div>
          </article>
        </div>

        <aside className="space-y-4">
          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-semibold text-white">Blast Radius Metrics</h3>
              </div>
              {incident.simulated && (
                <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  SIMULATED
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg bg-[#080D15] p-3 border border-white/[0.05]">
                <span className="text-[10px] text-[#6F809B] block">P95 LATENCY</span>
                <b className="text-lg font-mono text-white tabular-nums">{incident.metrics.p95LatencyMs}ms</b>
                <span className="text-[10px] text-amber-300 block">{incident.metrics.p95Delta}</span>
              </div>
              <div className="rounded-lg bg-[#080D15] p-3 border border-white/[0.05]">
                <span className="text-[10px] text-[#6F809B] block">ERROR RATE</span>
                <b className="text-lg font-mono text-rose-400 tabular-nums">{incident.metrics.errorRate}%</b>
                <span className="text-[10px] text-[#8B9BB4] block">{incident.metrics.errorDelta}</span>
              </div>
            </div>
            <div className="rounded-lg bg-[#080D15] p-3 border border-white/[0.05] flex items-center justify-between">
              <div>
                <span className="text-[10px] text-[#6F809B] block">THROUGHPUT</span>
                <b className="text-sm font-mono text-white tabular-nums">{incident.metrics.throughputRps} rps</b>
              </div>
              <span className="text-[11px] font-mono text-[#8B9BB4]">{incident.metrics.capacityRps}</span>
            </div>
          </article>

          <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">Agent Reasoning Timeline</h3>
            <div className="space-y-2.5">
              {incident.timeline.map((step, idx) => (
                <div key={idx} className="flex items-start gap-2.5 text-xs">
                  <span
                    className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
                      step.tone === "danger"
                        ? "bg-rose-400"
                        : step.tone === "warning"
                          ? "bg-amber-400"
                          : step.tone === "primary"
                            ? "bg-[#3DDC97]"
                            : "bg-sky-400"
                    }`}
                  />
                  <time className="font-mono text-[#6F809B] tabular-nums shrink-0">{step.time}</time>
                  <span className="text-[#D4DFEF]">{step.text}</span>
                </div>
              ))}
            </div>
          </article>

          <button
            type="button"
            onClick={() => onOpenAi(`Analyze ${incident.id} (${incident.title}) and explain why ${recommended.name} is safest.`)}
            className="w-full rounded-xl border border-[#3DDC97]/30 bg-[#3DDC97]/10 hover:bg-[#3DDC97]/15 px-4 py-3 text-xs font-semibold text-[#3DDC97] transition-colors"
          >
            Ask Sentinel Copilot about {incident.id}
          </button>
        </aside>
      </div>
    </div>
  );
};
