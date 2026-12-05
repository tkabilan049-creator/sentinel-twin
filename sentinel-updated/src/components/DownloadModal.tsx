import React, { useState } from "react";
import { Download, ExternalLink, FileArchive, X } from "lucide-react";

interface DownloadModalProps {
  open: boolean;
  onClose: () => void;
}

export const DownloadModal: React.FC<DownloadModalProps> = ({ open, onClose }) => {
  const [team, setTeam] = useState("Team Sentinel · TRIVORA 2026");
  const [members, setMembers] = useState("Arjun Mehta");
  const [url, setUrl] = useState(typeof window !== "undefined" ? window.location.origin : "https://sentinel-cloud.run.app");
  const [notes, setNotes] = useState("SENTINEL TWIN – Real-Time Server Event Intelligence System");

  if (!open) return null;

  const qs = new URLSearchParams({ team, members, url, notes }).toString();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-white/[0.1] bg-[#0C121C] p-6 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-white">Export Sentinel Cloud Bundle</h2>
            <p className="text-xs text-[#8B9BB4]">
              Download standalone archive or source ZIP package with project documentation.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#8B9BB4] hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label className="text-[#8B9BB4] block mb-1">Team / Organization</label>
            <input
              type="text"
              value={team}
              onChange={(e) => setTeam(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
            />
          </div>
          <div>
            <label className="text-[#8B9BB4] block mb-1">Members</label>
            <input
              type="text"
              value={members}
              onChange={(e) => setMembers(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
            />
          </div>
          <div>
            <label className="text-[#8B9BB4] block mb-1">Deployment URL</label>
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-white/[0.1] bg-[#080D15] text-white font-mono"
            />
          </div>
          <div>
            <label className="text-[#8B9BB4] block mb-1">Release Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-white/[0.1] bg-[#080D15] text-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2">
          <a
            href={`/api/export/source.zip?${qs}`}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-semibold bg-[#3DDC97] hover:bg-[#34C687] text-[#070B12]"
          >
            <FileArchive className="w-3.5 h-3.5" />
            Source ZIP
          </a>
          <a
            href={`/api/export/standalone.html?mode=download&${qs}`}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white"
          >
            <Download className="w-3.5 h-3.5 text-[#3DDC97]" />
            HTML File
          </a>
          <a
            href={`/api/export/standalone.html?${qs}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-medium border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-white"
          >
            <ExternalLink className="w-3.5 h-3.5 text-[#3DDC97]" />
            Preview HTML
          </a>
        </div>
      </div>
    </div>
  );
};
