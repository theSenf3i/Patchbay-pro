import { useEffect, useState } from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import type { BridgeConfigPublic, CheckpointSummary } from "@gemini-local-bridge/shared";
import { apiRequest } from "../lib/bridge-client.js";
import { DiffViewer } from "./DiffViewer.js";

interface GitFile {
  status: string;
  path: string;
}

export function GitTab({ config }: { config: BridgeConfigPublic }) {
  const [branch, setBranch] = useState("");
  const [files, setFiles] = useState<GitFile[]>([]);
  const [diffText, setDiffText] = useState("");
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [statusMsg, setStatusMsg] = useState("");

  const loadAll = async () => {
    const [gitRes, chkRes] = await Promise.all([
      apiRequest<{ ok: boolean; data?: { branch: string; files: GitFile[] }; error?: { message: string } }>(
        "GET",
        "/api/git/status",
      ),
      apiRequest<{ ok: boolean; checkpoints?: CheckpointSummary[] }>("GET", "/api/checkpoints"),
    ]);

    if (gitRes.ok && gitRes.data.ok && gitRes.data.data) {
      setBranch(gitRes.data.data.branch);
      setFiles(gitRes.data.data.files);
    } else {
      setBranch("");
      setFiles([]);
      setStatusMsg(gitRes.data.error?.message ?? "");
    }

    if (chkRes.ok && chkRes.data.checkpoints) {
      setCheckpoints(chkRes.data.checkpoints);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [config.activeWorkspace]);

  const loadDiff = async (filePath?: string) => {
    const res = await apiRequest<{ ok: boolean; data?: { diff: string } }>(
      "GET",
      `/api/git/diff${filePath ? `?path=${encodeURIComponent(filePath)}` : ""}`,
    );
    if (res.ok && res.data.ok && res.data.data) {
      setDiffText(res.data.data.diff || "(sem diff no working tree)");
    }
  };

  const revertCheckpoint = async (id: string) => {
    const res = await apiRequest<{ ok: boolean; error?: { message: string } }>(
      "POST",
      `/api/checkpoints/${encodeURIComponent(id)}/revert`,
      {},
    );
    if (res.ok && res.data.ok) {
      setStatusMsg(`Checkpoint ${id} restaurado.`);
      await loadAll();
    } else {
      setStatusMsg(res.data.error?.message ?? "Erro ao desfazer checkpoint.");
    }
  };

  return (
    <div className="flex flex-col h-full gap-2 overflow-auto pr-0.5">
      <div className="flex items-center justify-between bg-[#13161c] border border-[#262d3a] rounded px-2.5 py-1.5">
        <span className="font-mono-code text-[11px] text-[#7dd3fc] truncate">
          {branch ? `git: ${branch}` : "Git (workspace sem repo ou fechado)"}
        </span>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="p-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[#8b949e] hover:text-white cursor-pointer"
          title="Atualizar Git e Checkpoints"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {files.length > 0 && (
        <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">Alteracoes ({files.length})</span>
            <button
              type="button"
              onClick={() => void loadDiff()}
              className="text-[10px] text-[#7dd3fc] hover:underline cursor-pointer"
            >
              Ver diff geral
            </button>
          </div>
          {files.map((f) => (
            <button
              key={`${f.status}-${f.path}`}
              type="button"
              onClick={() => void loadDiff(f.path)}
              className="flex items-center gap-2 text-left px-1.5 py-1 rounded hover:bg-[#1a1f28] font-mono-code text-[11px] cursor-pointer"
            >
              <span className="w-5 text-[#fbbf24] shrink-0">{f.status}</span>
              <span className="truncate text-[#e6edf3]">{f.path}</span>
            </button>
          ))}
        </div>
      )}

      {diffText && <DiffViewer patch={diffText} maxHeightClass="max-h-48" />}

      {statusMsg && <div className="text-[11px] text-[#7dd3fc] px-1">{statusMsg}</div>}

      <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
        <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">
          Checkpoints automaticos ({checkpoints.length})
        </div>
        {checkpoints.length === 0 ? (
          <div className="text-[11px] text-[#8b949e]">Nenhuma edicao registrada ainda.</div>
        ) : (
          checkpoints.map((cp) => (
            <div
              key={cp.id}
              className="bg-[#1a1f28] border border-[#262d3a] rounded p-1.5 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="font-mono-code text-[11px] text-[#e6edf3] truncate">{cp.filePath}</div>
                <div className="text-[10px] text-[#8b949e]">
                  {cp.op} · {cp.existed ? `${cp.bytes} B` : "novo arquivo"} ·{" "}
                  {cp.revertedAt ? "revertido" : new Date(cp.createdAt).toLocaleTimeString()}
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(cp.revertedAt)}
                onClick={() => void revertCheckpoint(cp.id)}
                className="flex items-center gap-1 px-2 py-1 bg-[#0c0e12] border border-[#262d3a] rounded text-[10px] text-[#7dd3fc] disabled:opacity-40 cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3 h-3" /> Desfazer
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
