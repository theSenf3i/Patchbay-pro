import { useState } from "react";
import { Paperclip, Search, Send } from "lucide-react";
import type { BridgeConfigPublic } from "@gemini-local-bridge/shared";
import type { SerializableAttachment } from "../../shared/types.js";
import { apiRequest, attachToGemini, injectTextToGemini } from "../lib/bridge-client.js";

interface GrepMatch {
  file: string;
  line: number;
  preview: string;
}

export function SearchTab({ config }: { config: BridgeConfigPublic }) {
  const [query, setQuery] = useState("");
  const [include, setInclude] = useState("");
  const [isRegex, setIsRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<GrepMatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  const runSearch = async () => {
    if (!query.trim()) return;
    setLoading(true);
    setStatusMsg("");
    const res = await apiRequest<{
      ok: boolean;
      data?: { matches: GrepMatch[]; truncated: boolean };
      error?: { message: string };
    }>("POST", "/api/tools/call", {
      tool: "grep_search",
      args: {
        query: query.trim(),
        isRegex,
        caseSensitive,
        ...(include.trim() ? { include: include.trim() } : {}),
      },
    });
    setLoading(false);
    if (res.ok && res.data.ok && res.data.data) {
      setMatches(res.data.data.matches);
      setStatusMsg(
        `${res.data.data.matches.length} ocorrencia(s)${res.data.data.truncated ? " (limite atingido)" : ""}.`,
      );
    } else {
      setStatusMsg(res.data.error?.message ?? "Erro na busca.");
    }
  };

  const attachFile = async (relPath: string) => {
    const res = await apiRequest<{
      ok: boolean;
      attachments?: SerializableAttachment[];
      inlineText?: string;
    }>("POST", "/api/files/bundle", {
      items: [{ path: relPath }],
      mode: "attach",
    });
    if (res.ok && res.data.ok) {
      await attachToGemini({
        attachments: res.data.attachments ?? [],
        inlineText: res.data.inlineText ?? "",
      });
      setStatusMsg(`Arquivo anexado: ${relPath}`);
    }
  };

  const sendSnippet = async (m: GrepMatch) => {
    const start = Math.max(1, m.line - 15);
    const end = m.line + 25;
    const res = await apiRequest<{
      ok: boolean;
      data?: { content: string };
    }>("POST", "/api/tools/call", {
      tool: "read_file",
      args: { path: m.file, startLine: start, endLine: end },
    });
    if (res.ok && res.data.ok && res.data.data) {
      await injectTextToGemini(`### ${m.file}:${start}-${end}\n\`\`\`\n${res.data.data.content}\n\`\`\``);
      setStatusMsg(`Trecho ${m.file}:${start}-${end} enviado pro prompt.`);
    }
  };

  const grouped = matches.reduce<Record<string, GrepMatch[]>>((acc, m) => {
    const arr = acc[m.file] ?? [];
    arr.push(m);
    acc[m.file] = arr;
    return acc;
  }, {});

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
        <div className="flex gap-1.5">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSearch();
            }}
            placeholder={config.activeWorkspace ? "Buscar no codigo..." : "Abra um workspace primeiro"}
            className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] text-[#e6edf3] focus:outline-none focus:border-[#38bdf8]"
          />
          <button
            type="button"
            disabled={loading || !config.activeWorkspace}
            onClick={() => void runSearch()}
            className="flex items-center gap-1 px-2.5 py-1 bg-[#0284c7] text-white rounded text-[11px] disabled:opacity-40 cursor-pointer"
          >
            <Search className="w-3 h-3" /> Buscar
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] text-[#8b949e]">
          <input
            value={include}
            onChange={(e) => setInclude(e.target.value)}
            placeholder="Filtro glob (ex: *.ts)"
            className="w-36 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-0.5 text-[11px] font-mono-code text-[#e6edf3]"
          />
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={isRegex} onChange={(e) => setIsRegex(e.target.checked)} />
              Regex
            </label>
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
              />
              Aa
            </label>
          </div>
        </div>
      </div>

      {statusMsg && <div className="text-[11px] text-[#7dd3fc] px-1">{statusMsg}</div>}

      <div className="flex-1 min-h-0 overflow-auto bg-[#13161c] border border-[#262d3a] rounded p-1.5 flex flex-col gap-2">
        {Object.keys(grouped).length === 0 ? (
          <div className="p-4 text-center text-[#8b949e]">Nenhum resultado exibido.</div>
        ) : (
          Object.entries(grouped).map(([file, list]) => (
            <div key={file} className="bg-[#1a1f28] border border-[#262d3a] rounded p-1.5 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-code text-[11px] text-[#7dd3fc] truncate">{file}</span>
                <button
                  type="button"
                  onClick={() => void attachFile(file)}
                  className="flex items-center gap-1 px-1.5 py-0.5 bg-[#0c0e12] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] hover:border-[#38bdf8] cursor-pointer shrink-0"
                >
                  <Paperclip className="w-3 h-3" /> Anexar
                </button>
              </div>
              {list.map((m, idx) => (
                <div
                  key={`${m.line}-${idx}`}
                  className="flex items-start justify-between gap-2 text-[11px] bg-[#0c0e12] rounded px-1.5 py-1"
                >
                  <div className="font-mono-code text-[10px] text-[#c9d1d9] min-w-0 break-all">
                    <span className="text-[#38bdf8] mr-1.5">L{m.line}</span>
                    {m.preview}
                  </div>
                  <button
                    type="button"
                    onClick={() => void sendSnippet(m)}
                    title="Enviar trecho para o Gemini"
                    className="p-1 text-[#8b949e] hover:text-[#7dd3fc] shrink-0 cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
