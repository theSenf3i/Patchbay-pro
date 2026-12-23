import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileCode2, Folder, FolderOpen, Paperclip, RefreshCw, Save } from "lucide-react";
import type { BridgeConfigPublic } from "@gemini-local-bridge/shared";
import type { SerializableAttachment } from "../../shared/types.js";
import { apiRequest, attachToGemini } from "../lib/bridge-client.js";

interface TreeEntry {
  name: string;
  path: string;
  type: "dir" | "file";
  size?: number;
  children?: TreeEntry[];
}

interface FilesTabProps {
  config: BridgeConfigPublic;
  onConfigChange: (cfg: BridgeConfigPublic) => void;
}

export function FilesTab({ config, onConfigChange }: FilesTabProps) {
  const [wsInput, setWsInput] = useState(config.activeWorkspace);
  const [filter, setFilter] = useState("");
  const [entries, setEntries] = useState<TreeEntry[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [childrenCache, setChildrenCache] = useState<Record<string, TreeEntry[]>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [viewer, setViewer] = useState<{ path: string; content: string; original: string; saving: boolean } | null>(
    null,
  );

  useEffect(() => {
    setWsInput(config.activeWorkspace);
  }, [config.activeWorkspace]);

  const loadRootTree = async (targetWs = config.activeWorkspace) => {
    if (!targetWs) {
      setEntries([]);
      return;
    }
    setLoading(true);
    setStatusMsg("");
    const res = await apiRequest<{ ok: boolean; data?: { entries: TreeEntry[] }; error?: { message: string } }>(
      "GET",
      `/api/files/tree?path=${encodeURIComponent(targetWs)}&depth=1`,
    );
    setLoading(false);
    if (res.ok && res.data.ok && res.data.data) {
      setEntries(res.data.data.entries);
    } else {
      setStatusMsg(res.data.error?.message ?? "Falha ao listar workspace.");
    }
  };

  useEffect(() => {
    void loadRootTree(config.activeWorkspace);
  }, [config.activeWorkspace]);

  const applyWorkspace = async (nextWs: string) => {
    const trimmed = nextWs.trim();
    if (!trimmed) return;
    const res = await apiRequest<{ ok: boolean; config?: BridgeConfigPublic; error?: { message: string } }>(
      "PATCH",
      "/api/config",
      { activeWorkspace: trimmed },
    );
    if (res.ok && res.data.config) {
      onConfigChange(res.data.config);
      setSelected(new Set());
      setExpanded(new Set());
      setChildrenCache({});
      setStatusMsg(`Workspace ativo: ${res.data.config.activeWorkspace}`);
    } else {
      setStatusMsg(res.data.error?.message ?? "Pasta invalida.");
    }
  };

  const toggleDir = async (dirPath: string) => {
    const next = new Set(expanded);
    if (next.has(dirPath)) {
      next.delete(dirPath);
      setExpanded(next);
      return;
    }
    next.add(dirPath);
    setExpanded(next);
    if (!childrenCache[dirPath]) {
      const res = await apiRequest<{ ok: boolean; data?: { entries: TreeEntry[] } }>(
        "GET",
        `/api/files/tree?path=${encodeURIComponent(dirPath)}&depth=1`,
      );
      if (res.ok && res.data.ok && res.data.data) {
        setChildrenCache((prev) => ({ ...prev, [dirPath]: res.data.data!.entries }));
      }
    }
  };

  const toggleSelect = (p: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const openFile = async (filePath: string) => {
    const res = await apiRequest<{
      ok: boolean;
      data?: { content?: string; binary?: boolean; message?: string };
      error?: { message: string };
    }>("POST", "/api/tools/call", {
      tool: "read_file",
      args: { path: filePath, maxChars: 60000 },
    });
    if (res.ok && res.data.ok && res.data.data) {
      if (res.data.data.binary) {
        setStatusMsg(res.data.data.message ?? "Arquivo binario.");
        return;
      }
      const txt = res.data.data.content ?? "";
      setViewer({ path: filePath, content: txt, original: txt, saving: false });
    } else {
      setStatusMsg(res.data.error?.message ?? "Nao foi possivel abrir o arquivo.");
    }
  };

  const saveViewedFile = async () => {
    if (!viewer) return;
    setViewer({ ...viewer, saving: true });
    const res = await apiRequest<{ ok: boolean; error?: { message: string } }>("POST", "/api/tools/call", {
      tool: "write_file",
      args: { path: viewer.path, content: viewer.content, overwrite: true },
    });
    if (res.ok && res.data.ok) {
      setViewer({ ...viewer, original: viewer.content, saving: false });
      setStatusMsg(`Salvo com checkpoint: ${viewer.path}`);
    } else {
      setViewer({ ...viewer, saving: false });
      setStatusMsg(res.data.error?.message ?? "Erro ao salvar arquivo.");
    }
  };

  const sendSelection = async (mode: "attach" | "bundle-md" | "inline") => {
    const paths = Array.from(selected);
    if (paths.length === 0) return;
    setStatusMsg("Preparando envio...");
    const res = await apiRequest<{
      ok: boolean;
      attachments?: SerializableAttachment[];
      inlineText?: string;
      includedFiles?: Array<{ path: string }>;
      policyBlocks?: Array<{ message: string }>;
    }>("POST", "/api/files/bundle", {
      items: paths.map((p) => ({ path: p })),
      mode,
    });
    if (!res.ok || !res.data.ok) {
      setStatusMsg("Erro ao empacotar selecao.");
      return;
    }
    const push = await attachToGemini({
      attachments: res.data.attachments ?? [],
      inlineText: res.data.inlineText ?? "",
    });
    const blockedNote =
      res.data.policyBlocks && res.data.policyBlocks.length > 0
        ? ` | Bloqueado: ${res.data.policyBlocks[0]?.message}`
        : "";
    setStatusMsg(
      push.ok
        ? `Enviado (${res.data.includedFiles?.length ?? 0} arquivo(s)) via ${push.attachResult?.method ?? "inline"}.${blockedNote}`
        : push.error ?? "Erro ao enviar para aba do Gemini.",
    );
  };

  const filterLower = filter.trim().toLowerCase();

  const renderNode = (node: TreeEntry, depth: number) => {
    const isDir = node.type === "dir";
    const isOpen = expanded.has(node.path);
    const kids = childrenCache[node.path] ?? node.children ?? [];
    const matchesFilter = !filterLower || node.name.toLowerCase().includes(filterLower);
    if (!matchesFilter && !isDir) return null;

    return (
      <div key={node.path}>
        <div
          className="flex items-center gap-1.5 py-1 px-1.5 rounded hover:bg-[#1a1f28] group"
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
        >
          <input
            type="checkbox"
            checked={selected.has(node.path)}
            onChange={() => toggleSelect(node.path)}
            className="accent-[#38bdf8] cursor-pointer"
            aria-label={`Selecionar ${node.name}`}
          />
          {isDir ? (
            <button
              type="button"
              onClick={() => void toggleDir(node.path)}
              className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-[#e6edf3] cursor-pointer"
            >
              {isOpen ? <ChevronDown className="w-3.5 h-3.5 text-[#8b949e] shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-[#8b949e] shrink-0" />}
              {isOpen ? <FolderOpen className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" /> : <Folder className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />}
              <span className="truncate">{node.name}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void openFile(node.path)}
              className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-[#c9d1d9] hover:text-white cursor-pointer"
            >
              <span className="w-3.5 shrink-0" />
              <FileCode2 className="w-3.5 h-3.5 text-[#8b949e] shrink-0" />
              <span className="truncate font-mono-code text-[11px]">{node.name}</span>
            </button>
          )}
        </div>
        {isDir && isOpen && kids.map((k) => renderNode(k, depth + 1))}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="flex flex-col gap-1.5 bg-[#13161c] border border-[#262d3a] rounded p-2">
        <div className="flex gap-1.5">
          <input
            value={wsInput}
            onChange={(e) => setWsInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void applyWorkspace(wsInput);
            }}
            placeholder="C:\caminho\do\projeto"
            className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] font-mono-code text-[#e6edf3] focus:outline-none focus:border-[#38bdf8]"
          />
          <button
            type="button"
            onClick={() => void applyWorkspace(wsInput)}
            className="px-2.5 py-1 bg-[#1a1f28] border border-[#38bdf8]/50 text-[#7dd3fc] rounded text-[11px] font-medium hover:bg-[#1e2633] cursor-pointer"
          >
            Abrir
          </button>
          <button
            type="button"
            onClick={() => void loadRootTree()}
            title="Atualizar arvore"
            className="p-1.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[#8b949e] hover:text-white cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {config.recentWorkspaces.length > 0 && (
          <select
            value={config.activeWorkspace}
            onChange={(e) => void applyWorkspace(e.target.value)}
            aria-label="Workspaces recentes"
            className="bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] font-mono-code text-[#8b949e]"
          >
            {config.recentWorkspaces.map((ws) => (
              <option key={ws} value={ws}>
                {ws}
              </option>
            ))}
          </select>
        )}

        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filtrar arquivos por nome..."
          className="bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] text-[#e6edf3] focus:outline-none focus:border-[#38bdf8]"
        />
      </div>

      {viewer ? (
        <div className="flex flex-col flex-1 min-h-0 bg-[#13161c] border border-[#262d3a] rounded p-2 gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-code text-[11px] text-[#7dd3fc] truncate">{viewer.path}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={viewer.saving || viewer.content === viewer.original}
                onClick={() => void saveViewedFile()}
                className="flex items-center gap-1 px-2 py-1 bg-[#1a1f28] border border-[#34d399]/50 text-[#6ee7b7] rounded text-[11px] disabled:opacity-40 cursor-pointer"
              >
                <Save className="w-3 h-3" /> Salvar
              </button>
              <button
                type="button"
                onClick={() => setViewer(null)}
                className="px-2 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] text-[#8b949e] hover:text-white cursor-pointer"
              >
                Voltar
              </button>
            </div>
          </div>
          <textarea
            value={viewer.content}
            onChange={(e) => setViewer({ ...viewer, content: e.target.value })}
            spellCheck={false}
            className="flex-1 min-h-0 w-full bg-[#0c0e12] border border-[#262d3a] rounded p-2 font-mono-code text-[11px] leading-4 text-[#e6edf3] resize-none focus:outline-none focus:border-[#38bdf8]"
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto bg-[#13161c] border border-[#262d3a] rounded p-1.5">
          {!config.activeWorkspace ? (
            <div className="p-4 text-center text-[#8b949e]">
              Informe acima a pasta do seu projeto para navegar e anexar arquivos direto no Gemini.
            </div>
          ) : entries.length === 0 && !loading ? (
            <div className="p-4 text-center text-[#8b949e]">Pasta vazia ou filtrada.</div>
          ) : (
            entries.map((entry) => renderNode(entry, 0))
          )}
        </div>
      )}

      {statusMsg && <div className="text-[11px] text-[#7dd3fc] px-1 truncate">{statusMsg}</div>}

      <div className="flex items-center justify-between gap-2 bg-[#13161c] border border-[#262d3a] rounded px-2.5 py-2">
        <span className="text-[11px] text-[#8b949e]">{selected.size} selecionado(s)</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => void sendSelection("attach")}
            className="flex items-center gap-1 px-2 py-1 bg-[#1a1f28] border border-[#38bdf8]/60 text-[#7dd3fc] rounded text-[11px] disabled:opacity-40 cursor-pointer"
          >
            <Paperclip className="w-3 h-3" /> Anexar
          </button>
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => void sendSelection("bundle-md")}
            className="px-2 py-1 bg-[#1a1f28] border border-[#262d3a] text-[#e6edf3] rounded text-[11px] disabled:opacity-40 cursor-pointer"
          >
            Unir .md
          </button>
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => void sendSelection("inline")}
            className="px-2 py-1 bg-[#1a1f28] border border-[#262d3a] text-[#e6edf3] rounded text-[11px] disabled:opacity-40 cursor-pointer"
          >
            Inline
          </button>
        </div>
      </div>
    </div>
  );
}
