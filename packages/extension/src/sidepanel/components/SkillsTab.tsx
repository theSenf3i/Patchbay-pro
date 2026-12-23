import { useEffect, useState } from "react";
import { Eye, Paperclip, RefreshCw, Send } from "lucide-react";
import type { BridgeConfigPublic, SkillSummary } from "@gemini-local-bridge/shared";
import type { SerializableAttachment } from "../../shared/types.js";
import { apiRequest, attachToGemini, injectTextToGemini } from "../lib/bridge-client.js";

export function SkillsTab({ config }: { config: BridgeConfigPublic }) {
  const [query, setQuery] = useState("");
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<{ name: string; content: string } | null>(null);
  const [statusMsg, setStatusMsg] = useState("");

  const loadSkills = async (refresh = false) => {
    setLoading(true);
    const res = refresh
      ? await apiRequest<{ ok: boolean; skills?: SkillSummary[] }>("POST", "/api/skills/refresh")
      : await apiRequest<{ ok: boolean; skills?: SkillSummary[] }>(
          "GET",
          `/api/skills${query.trim() ? `?query=${encodeURIComponent(query.trim())}` : ""}`,
        );
    setLoading(false);
    if (res.ok && res.data.ok) {
      setSkills(res.data.skills ?? []);
    }
  };

  useEffect(() => {
    void loadSkills(false);
  }, [config.activeWorkspace]);

  const readSkillContent = async (skill: SkillSummary) => {
    const res = await apiRequest<{ ok: boolean; data?: { content: string } }>(
      "GET",
      `/api/skills/read?path=${encodeURIComponent(skill.path)}`,
    );
    if (res.ok && res.data.ok && res.data.data) {
      return res.data.data.content;
    }
    return null;
  };

  const attachSkill = async (skill: SkillSummary) => {
    const content = await readSkillContent(skill);
    if (!content) return;
    const att: SerializableAttachment = {
      filename: `${skill.name}.SKILL.md`,
      mime: "text/markdown",
      encoding: "utf8",
      content,
    };
    const push = await attachToGemini({ attachments: [att] });
    setStatusMsg(push.ok ? `Skill anexada: /${skill.name}` : push.error ?? "Falha ao anexar.");
  };

  const inlineSkill = async (skill: SkillSummary) => {
    const content = await readSkillContent(skill);
    if (!content) return;
    await injectTextToGemini(`## Skill /${skill.name}\n${content}`, "prepend");
    setStatusMsg(`Skill inserida inline: /${skill.name}`);
  };

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="flex gap-1.5 bg-[#13161c] border border-[#262d3a] rounded p-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void loadSkills(false);
          }}
          placeholder="Buscar skill por nome ou descricao..."
          className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] text-[#e6edf3] focus:outline-none focus:border-[#38bdf8]"
        />
        <button
          type="button"
          onClick={() => void loadSkills(false)}
          className="px-2.5 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
        >
          Filtrar
        </button>
        <button
          type="button"
          onClick={() => void loadSkills(true)}
          title="Reescanear pastas de skills"
          className="p-1.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[#8b949e] hover:text-white cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {statusMsg && <div className="text-[11px] text-[#7dd3fc] px-1">{statusMsg}</div>}

      <div className="flex-1 min-h-0 overflow-auto bg-[#13161c] border border-[#262d3a] rounded p-1.5 flex flex-col gap-1.5">
        {skills.length === 0 ? (
          <div className="p-4 text-center text-[#8b949e]">Nenhuma skill encontrada nas raizes configuradas.</div>
        ) : (
          skills.map((s) => (
            <div key={s.path} className="bg-[#1a1f28] border border-[#262d3a] rounded p-2 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-code text-[11px] text-[#7dd3fc] truncate">/{s.name}</span>
                <span className="px-1.5 py-0.5 rounded bg-[#0c0e12] border border-[#262d3a] text-[10px] text-[#8b949e] shrink-0">
                  {s.source}
                </span>
              </div>
              {s.description && <p className="text-[10px] text-[#8b949e] m-0 line-clamp-2">{s.description}</p>}
              <div className="flex items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={async () => {
                    const c = await readSkillContent(s);
                    if (c) setPreview({ name: s.name, content: c });
                  }}
                  className="flex items-center gap-1 px-1.5 py-0.5 bg-[#0c0e12] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] cursor-pointer"
                >
                  <Eye className="w-3 h-3" /> Ler
                </button>
                <button
                  type="button"
                  onClick={() => void attachSkill(s)}
                  className="flex items-center gap-1 px-1.5 py-0.5 bg-[#0c0e12] border border-[#38bdf8]/50 rounded text-[10px] text-[#7dd3fc] cursor-pointer"
                >
                  <Paperclip className="w-3 h-3" /> Anexar
                </button>
                <button
                  type="button"
                  onClick={() => void inlineSkill(s)}
                  className="flex items-center gap-1 px-1.5 py-0.5 bg-[#0c0e12] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] cursor-pointer"
                >
                  <Send className="w-3 h-3" /> Inline
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {preview && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3">
          <div className="w-full max-w-lg max-h-[85vh] bg-[#13161c] border border-[#262d3a] rounded flex flex-col">
            <div className="flex items-center justify-between px-3 py-2 border-b border-[#262d3a]">
              <span className="font-mono-code text-[12px] text-[#7dd3fc]">/{preview.name}</span>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="px-2 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
              >
                Fechar
              </button>
            </div>
            <pre className="p-3 overflow-auto font-mono-code text-[11px] leading-4 text-[#c9d1d9] whitespace-pre-wrap">
              {preview.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
