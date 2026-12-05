import React from "react";
import { RotateCcw, ShieldCheck, Sliders, Sparkles } from "lucide-react";
import type { SentinelSettings } from "../types/sentinel";

interface SettingsViewProps {
  settings: SentinelSettings;
  policyUpdatedAt?: string | null;
  onUpdateSettings: (next: Partial<SentinelSettings>) => void;
  onResetSettings: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  policyUpdatedAt,
  onUpdateSettings,
  onResetSettings,
}) => {
  return (
    <div className="space-y-4 max-w-4xl">
      <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Sliders className="w-4 h-4 text-[#3DDC97]" />
            <div>
              <h2 className="text-base font-semibold text-white">Telemetry Anomaly Thresholds</h2>
              <p className="text-xs text-[#8B9BB4]">
                Thresholds used by Command Center health indicators and alert evaluation.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onResetSettings}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#3DDC97]" />
            Reset Defaults
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-4 space-y-2">
            <div className="flex justify-between text-xs">
              <span className="text-[#8B9BB4]">CPU Alert Threshold</span>
              <span className="font-mono font-semibold text-white tabular-nums">{settings.cpuThreshold}%</span>
            </div>
            <input
              type="range"
              min={50}
              max={98}
              value={settings.cpuThreshold}
              onChange={(e) => onUpdateSettings({ cpuThreshold: Number(e.target.value) })}
              className="w-full accent-[#3DDC97]"
            />
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-4 space-y-2">
            <div className="flex justify-between text-xs">
              <span className="text-[#8B9BB4]">Memory Alert Threshold</span>
              <span className="font-mono font-semibold text-white tabular-nums">{settings.memThreshold}%</span>
            </div>
            <input
              type="range"
              min={55}
              max={98}
              value={settings.memThreshold}
              onChange={(e) => onUpdateSettings({ memThreshold: Number(e.target.value) })}
              className="w-full accent-[#3DDC97]"
            />
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-4 space-y-2">
            <div className="flex justify-between text-xs">
              <span className="text-[#8B9BB4]">Error Rate Threshold</span>
              <span className="font-mono font-semibold text-white tabular-nums">{settings.errThreshold}%</span>
            </div>
            <input
              type="range"
              min={1}
              max={25}
              value={settings.errThreshold}
              onChange={(e) => onUpdateSettings({ errThreshold: Number(e.target.value) })}
              className="w-full accent-[#3DDC97]"
            />
          </div>
        </div>
      </article>

      <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Sparkles className="w-4 h-4 text-[#3DDC97]" />
          <div>
            <h2 className="text-base font-semibold text-white">Gemini AI &amp; Human-in-the-Loop Policy</h2>
            <p className="text-xs text-[#8B9BB4]">
              Configure response verbosity and mandatory administrator approval safeguards.
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-xs font-medium text-[#D4DFEF] block">Copilot Response Style</label>
          <div className="grid grid-cols-3 gap-2.5">
            {(["Concise", "Detailed", "Executive"] as const).map((style) => (
              <button
                key={style}
                type="button"
                onClick={() => onUpdateSettings({ answerStyle: style })}
                className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors ${
                  settings.answerStyle === style
                    ? "border-[#3DDC97]/60 bg-[#3DDC97]/15 text-[#3DDC97]"
                    : "border-white/[0.08] bg-[#080D15] text-[#8B9BB4] hover:text-white"
                }`}
              >
                {style}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5 pt-2">
          <label className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-[#080D15] p-3.5 cursor-pointer">
            <div>
              <span className="text-xs font-semibold text-white block">Automatic Gemini Root-Cause Analysis</span>
              <span className="text-[11px] text-[#8B9BB4]">
                Automatically analyze newly detected chaos and live server events using Gemini 4 Flash.
              </span>
            </div>
            <input
              type="checkbox"
              checked={settings.autoInvestigate}
              onChange={(e) => onUpdateSettings({ autoInvestigate: e.target.checked })}
              className="w-4 h-4 accent-[#3DDC97]"
            />
          </label>

          <label className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-[#080D15] p-3.5 cursor-pointer">
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-3.5 h-3.5 text-[#3DDC97]" />
                <span className="text-xs font-semibold text-white">Require Explicit Human Approval</span>
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-[#B8C5D9]">
                  {settings.autoHealLowRisk ? "LOW-RISK AUTO-HEAL ON" : "STRICT APPROVAL MODE"}
                </span>
              </div>
              <span className="text-[11px] text-[#8B9BB4] block mt-0.5">
                When checked, all remediation actions require administrator approval. Unchecking permits Digital Twin–verified LOW-risk self-healing strictly inside controlled_test (MEDIUM/HIGH risks still require approval).
              </span>
            </div>
            <input
              type="checkbox"
              checked={!settings.autoHealLowRisk}
              onChange={(e) => onUpdateSettings({ autoHealLowRisk: !e.target.checked })}
              className="w-4 h-4 accent-[#3DDC97]"
            />
          </label>
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono text-[#6F809B] pt-1">
          <span>Policy persists in backend SQLite (control_policy)</span>
          {policyUpdatedAt && (
            <span className="text-[#3DDC97]">
              Synced {new Date(policyUpdatedAt).toLocaleTimeString([], { hour12: false })}
            </span>
          )}
        </div>
      </article>
    </div>
  );
};
