import React from "react";
import { AlertTriangle, CheckCircle2, Play, ShieldCheck, Sparkles, XCircle } from "lucide-react";
import { RECOVERY_STRATEGIES } from "../data/sentinelBaseline";
import type { IncidentRecord, StrategyId, VerificationResult } from "../types/sentinel";

interface RecoveryLabViewProps {
  incident: IncidentRecord;
  selectedStrategyId: StrategyId;
  executionProgress: number | null;
  lastVerification: VerificationResult | null;
  suggestedFallback: StrategyId | null;
  onSelectStrategy: (strategyId: StrategyId) => void;
  onRequestApproval: () => void;
}

export const RecoveryLabView: React.FC<RecoveryLabViewProps> = ({
  incident,
  selectedStrategyId,
  executionProgress,
  lastVerification,
  suggestedFallback,
  onSelectStrategy,
  onRequestApproval,
}) => {
  const strategy = RECOVERY_STRATEGIES[selectedStrategyId] ?? RECOVERY_STRATEGIES.restart;
  const isExecuting = executionProgress !== null;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-xs">
          <ShieldCheck className="w-4 h-4 text-[#3DDC97] shrink-0" />
          <span className="text-[#D4DFEF]">
            <strong className="text-white">Test First. Fix Second.</strong> Select a strategy, verify estimated cost &amp; impact, and execute sandbox gateway probe verification after human approval.
          </span>
        </div>
        <div className="flex items-center gap-2">
          {incident.simulated && (
            <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              DEMO / SIMULATED LAB
            </span>
          )}
          <span className="font-mono text-xs text-[#3DDC97]">{incident.id} · {incident.status}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-4 items-start">
        <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
          <h2 className="text-base font-semibold text-white">Candidate Remediation Strategies</h2>
          <p className="text-xs text-[#8B9BB4]">
            Compare projected RTO, traffic impact, compute delta, and operational risk before running probes.
          </p>

          <div className="space-y-2.5 pt-1">
            {(Object.values(RECOVERY_STRATEGIES) as Array<(typeof RECOVERY_STRATEGIES)[StrategyId]>).map((item) => {
              const selected = item.id === selectedStrategyId;
              const isAiRecommended = incident.analysis.recommendedStrategyId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={isExecuting}
                  onClick={() => onSelectStrategy(item.id)}
                  className={`w-full rounded-xl border p-4 text-left transition-colors ${
                    selected
                      ? "border-[#3DDC97]/60 bg-[#3DDC97]/[0.07]"
                      : "border-white/[0.08] bg-[#080D15] hover:border-white/20"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">{item.name}</span>
                      {isAiRecommended && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-[#3DDC97]/15 text-[#3DDC97] border border-[#3DDC97]/30">
                          <Sparkles className="w-3 h-3" />
                          AI Recommended
                        </span>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        item.risk === "High"
                          ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                          : item.risk === "Medium"
                            ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                            : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                      }`}
                    >
                      {item.risk} Risk
                    </span>
                  </div>

                  <p className="text-xs text-[#9FB0C7] mt-1.5">{item.description}</p>

                  <div className="grid grid-cols-4 gap-2 mt-3 pt-2.5 border-t border-white/[0.06] text-[11px] font-mono tabular-nums">
                    <div>
                      <span className="text-[#6F809B] block text-[10px]">EST. RTO</span>
                      <span className="text-white">{item.rtoLabel}</span>
                    </div>
                    <div>
                      <span className="text-[#6F809B] block text-[10px]">IMPACT</span>
                      <span className="text-white">{item.impactPct}</span>
                    </div>
                    <div>
                      <span className="text-[#6F809B] block text-[10px]">COST DELTA</span>
                      <span className="text-white">{item.costDelta}</span>
                    </div>
                    <div>
                      <span className="text-[#6F809B] block text-[10px]">CONFIDENCE</span>
                      <span className="text-[#3DDC97]">{item.confidence}%</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </article>

        <aside className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-4">
          <div>
            <span className="text-[11px] font-medium tracking-wider text-[#3DDC97]">SIMULATION &amp; VERIFICATION PLAN</span>
            <h2 className="text-base font-semibold text-white mt-1">{strategy.summaryHeadline}</h2>
            <p className="text-xs text-[#9FB0C7] mt-1 leading-relaxed">{strategy.summaryBody}</p>
          </div>

          <ul className="space-y-1.5">
            {strategy.whyWins.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-2 text-xs text-[#D4DFEF]">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#3DDC97] mt-0.5 shrink-0" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>

          {isExecuting && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono text-[#3DDC97]">
                <span>Executing {strategy.name.toLowerCase()} &amp; running HTTP probes...</span>
                <span className="tabular-nums">{executionProgress}%</span>
              </div>
              <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full bg-[#3DDC97] transition-all duration-150"
                  style={{ width: `${executionProgress}%` }}
                />
              </div>
            </div>
          )}

          {lastVerification && !isExecuting && (
            <div
              className={`rounded-lg border p-3.5 space-y-2 ${
                lastVerification.passed
                  ? "border-emerald-500/30 bg-emerald-500/[0.06]"
                  : "border-rose-500/35 bg-rose-500/[0.08]"
              }`}
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span
                  className={`inline-flex items-center gap-1.5 ${
                    lastVerification.passed ? "text-[#3DDC97]" : "text-rose-300"
                  }`}
                >
                  {lastVerification.passed ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" />
                  )}
                  {lastVerification.passed ? "Post-Recovery Probes Passed" : "Verification Failed — Fault Persists"}
                </span>
                <span className="font-mono text-[10px] text-[#8B9BB4] tabular-nums">{lastVerification.checkedAt}</span>
              </div>
              <div className="space-y-1 font-mono text-[11px]">
                {lastVerification.probes.map((probe, idx) => (
                  <div key={idx} className="flex items-center justify-between">
                    <span className="text-[#D4DFEF]">{probe.path}</span>
                    <span className={probe.ok ? "text-[#3DDC97]" : "text-rose-400"}>
                      HTTP {probe.status} · {probe.latencyMs}ms
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {suggestedFallback && !isExecuting && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Recommended alternative: {RECOVERY_STRATEGIES[suggestedFallback].name}</span>
              </div>
              <button
                type="button"
                onClick={() => onSelectStrategy(suggestedFallback)}
                className="px-2.5 py-1 rounded bg-amber-400/20 hover:bg-amber-400/30 text-amber-100 font-semibold shrink-0"
              >
                Switch
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={isExecuting}
            onClick={onRequestApproval}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] disabled:opacity-50 text-[#070B12] transition-colors"
          >
            <Play className="w-3.5 h-3.5" />
            Approve &amp; Execute {strategy.name}
          </button>
        </aside>
      </div>
    </div>
  );
};
