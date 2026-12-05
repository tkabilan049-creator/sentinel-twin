import React, { useEffect, useRef, useState } from "react";
import { Loader2, Send, Sparkles, X } from "lucide-react";
import type { ChatMessage } from "../types/sentinel";

interface SentinelChatDrawerProps {
  open: boolean;
  messages: ChatMessage[];
  loading: boolean;
  pendingPrompt: string;
  onClose: () => void;
  onSend: (question: string) => void;
}

const SUGGESTED_PROMPTS = [
  "Summarize current gateway health and active incidents",
  "Why does Test First. Fix Second. simulate before approving?",
  "Which live server events need administrator attention?",
];

export const SentinelChatDrawer: React.FC<SentinelChatDrawerProps> = ({
  open,
  messages,
  loading,
  pendingPrompt,
  onClose,
  onSend,
}) => {
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pendingPrompt) {
      setInput(pendingPrompt);
    }
  }, [pendingPrompt]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || loading) return;
    setInput("");
    onSend(trimmed);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-md bg-[#0B1019] border-l border-white/[0.1] h-full flex flex-col shadow-2xl">
        <header className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-[#3DDC97]/15 border border-[#3DDC97]/30 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-[#3DDC97]" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-white">Ask Sentinel Copilot</h2>
              <span className="text-[11px] font-mono text-[#8B9BB4]">Gemini 4 Flash · Grounded SRE Context</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Sentinel Copilot"
            className="p-1.5 rounded-lg text-[#8B9BB4] hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-xl p-3.5 text-xs leading-relaxed ${
                msg.role === "user"
                  ? "ml-8 bg-[#3DDC97]/15 border border-[#3DDC97]/30 text-white"
                  : msg.isError
                    ? "mr-6 bg-rose-500/10 border border-rose-500/30 text-rose-200"
                    : "mr-6 bg-[#111926] border border-white/[0.08] text-[#D4DFEF]"
              }`}
            >
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#8B9BB4] mb-1">
                {msg.role === "user" ? "Operator" : "Sentinel Copilot"}
              </div>
              <p className="whitespace-pre-wrap">{msg.text}</p>
              {msg.note && <span className="block text-[10px] font-mono text-[#6F809B] mt-2">{msg.note}</span>}
            </div>
          ))}
          {loading && (
            <div className="mr-6 rounded-xl p-3.5 bg-[#111926] border border-white/[0.08] text-xs text-[#8B9BB4] flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3DDC97]" />
              Inspecting live gateway &amp; telemetry state...
            </div>
          )}
          <div ref={endRef} />
        </div>

        <div className="px-4 py-2 border-t border-white/[0.06] flex flex-wrap gap-1.5">
          {SUGGESTED_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onSend(prompt)}
              className="px-2.5 py-1 rounded border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.07] text-[11px] text-[#9FB0C7] hover:text-white text-left"
            >
              {prompt}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="p-4 border-t border-white/[0.08] flex items-center gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about metrics, incidents, or routes..."
            className="flex-1 px-3 py-2 rounded-lg border border-white/[0.1] bg-[#080D15] text-xs text-white placeholder:text-[#6F809B] focus:outline-none focus:border-[#3DDC97]/50"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="p-2 rounded-lg bg-[#3DDC97] hover:bg-[#34C687] disabled:opacity-50 text-[#070B12]"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
