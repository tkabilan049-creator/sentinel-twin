import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, FileCheck2, Search } from "lucide-react";
import type { CorrelatedIncident, IncidentRecord, NavTabId } from "../types/sentinel";

interface IncidentsViewProps {
  incidents: IncidentRecord[];
  liveIncidents: CorrelatedIncident[];
  onSelectIncident: (incidentId: string, navigateTo?: NavTabId) => void;
  onSelectLiveIncident: (incidentId: string) => void;
}

export const IncidentsView: React.FC<IncidentsViewProps> = ({
  incidents,
  liveIncidents,
  onSelectIncident,
  onSelectLiveIncident,
}) => {
  const [filterStatus, setFilterStatus] = useState<"all" | "open" | "resolved">("all");
  const [search, setSearch] = useState("");

  const filteredChaos = incidents.filter((inc) => {
    const matchesStatus =
      filterStatus === "all" ||
      (filterStatus === "open" && inc.status === "In progress") ||
      (filterStatus === "resolved" && inc.status === "Resolved");
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      inc.id.toLowerCase().includes(q) ||
      inc.title.toLowerCase().includes(q) ||
      inc.affectedServiceName.toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const filteredLive = liveIncidents.filter((inc) => {
    const matchesStatus = filterStatus === "all" || inc.status === filterStatus;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      inc.incident_id.toLowerCase().includes(q) ||
      inc.title.toLowerCase().includes(q) ||
      inc.server_id.toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {(["all", "open", "resolved"] as const).map((statusKey) => (
            <button
              key={statusKey}
              type="button"
              onClick={() => setFilterStatus(statusKey)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                filterStatus === statusKey
                  ? "border-[#3DDC97]/50 bg-[#3DDC97]/15 text-[#3DDC97]"
                  : "border-white/[0.08] bg-[#080D15] text-[#8B9BB4] hover:text-white"
              }`}
            >
              {statusKey === "all" ? "All Incidents" : statusKey === "open" ? "Open / Active" : "Resolved"}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-[#6F809B] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by ID, server, or title..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white placeholder:text-[#6F809B] focus:outline-none focus:border-[#3DDC97]/50"
          />
        </div>
      </div>

      <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-white">Correlated Live Agent Incidents</h2>
              <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-emerald-500/15 text-[#3DDC97] border border-emerald-500/30">
                LIVE AGENT TELEMETRY
              </span>
            </div>
            <p className="text-xs text-[#8B9BB4]">
              Auto-correlated host telemetry, process crashes, and file/config events stored in SQLite.
            </p>
          </div>
          <span className="text-xs font-mono text-[#3DDC97] tabular-nums">{filteredLive.length} total</span>
        </div>

        {filteredLive.length === 0 ? (
          <div className="rounded-lg border border-white/[0.06] bg-[#080D15] p-6 text-center text-xs text-[#8B9BB4]">
            No correlated live agent incidents match the current filter.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredLive.map((inc) => (
              <div
                key={inc.incident_id}
                className="rounded-xl border border-white/[0.08] bg-[#080D15] p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#3DDC97]">{inc.incident_id}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        inc.severity === "CRITICAL" || inc.severity === "HIGH"
                          ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                          : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                      }`}
                    >
                      {inc.severity}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        inc.status === "open"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-emerald-500/15 text-[#3DDC97]"
                      }`}
                    >
                      {inc.status.toUpperCase()}
                    </span>
                    <span className="font-mono text-[11px] text-[#8B9BB4]">{inc.server_id}</span>
                  </div>
                  <h3 className="text-sm font-semibold text-white">{inc.title}</h3>
                  <p className="text-xs text-[#9FB0C7]">{inc.summary}</p>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6F809B] font-mono tabular-nums pt-0.5">
                    <span>{inc.events.length} correlated events</span>
                    <span>{inc.confirmed_facts.length} confirmed facts</span>
                    <span>{inc.suspected_relationships.length} suspected links</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectLiveIncident(inc.incident_id)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12] transition-colors shrink-0"
                >
                  Open Timeline &amp; Twin
                </button>
              </div>
            ))}
          </div>
        )}
      </article>

      <article className="rounded-xl border border-white/[0.08] bg-[#0C121C] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-white">Control Plane Chaos &amp; Post-Mortem Ledger</h2>
              <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                DEMO / SIMULATED
              </span>
            </div>
            <p className="text-xs text-[#8B9BB4]">
              Synthetic gateway scenarios and historical seeded remediation records.
            </p>
          </div>
          <span className="text-xs font-mono text-[#8B9BB4] tabular-nums">{filteredChaos.length} records</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/[0.08] text-[11px] font-mono text-[#6F809B]">
                <th className="py-2.5 pr-4">ID</th>
                <th className="py-2.5 pr-4">Incident</th>
                <th className="py-2.5 pr-4">Service</th>
                <th className="py-2.5 pr-4">Severity</th>
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 pr-4">Remediation</th>
                <th className="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {filteredChaos.map((inc) => (
                <tr key={inc.id} className="hover:bg-white/[0.02]">
                  <td className="py-3 pr-4 font-mono font-semibold text-white whitespace-nowrap">{inc.id}</td>
                  <td className="py-3 pr-4">
                    <div className="font-medium text-white">{inc.title}</div>
                    <div className="text-[11px] text-[#8B9BB4] flex items-center gap-1.5 mt-0.5">
                      <Clock className="w-3 h-3" />
                      {inc.detectedAgo} ({inc.detectedAt}) · {inc.simulated ? "Simulated" : "Historical"}
                    </div>
                  </td>
                  <td className="py-3 pr-4 font-mono text-[#B8C5D9] whitespace-nowrap">
                    {inc.affectedServiceName}
                    <span className="block text-[10px] text-[#6F809B]">{inc.hostName}</span>
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        inc.severity === "SEV-1"
                          ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                          : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                      }`}
                    >
                      <AlertTriangle className="w-3 h-3" />
                      {inc.severity}
                    </span>
                  </td>
                  <td className="py-3 pr-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-medium ${
                        inc.status === "Resolved" ? "text-[#3DDC97]" : "text-amber-300"
                      }`}
                    >
                      {inc.status === "Resolved" ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <FileCheck2 className="w-3.5 h-3.5" />
                      )}
                      {inc.status}
                    </span>
                  </td>
                  <td className="py-3 pr-4 text-[#9FB0C7]">{inc.recoverySummary}</td>
                  <td className="py-3 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => onSelectIncident(inc.id, "investigation")}
                      className="px-2.5 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white text-[11px]"
                    >
                      Investigate
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectIncident(inc.id, "recovery")}
                      className="px-2.5 py-1 rounded bg-[#3DDC97]/15 hover:bg-[#3DDC97]/25 text-[#3DDC97] border border-[#3DDC97]/30 text-[11px] font-medium"
                    >
                      Recovery Lab
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
};
