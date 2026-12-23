import { useEffect, useState } from "react";
import { Plus, Send, Trash2 } from "lucide-react";
import type { BridgeConfigPublic, ChecklistItem, TaskItem, TaskStatus } from "@gemini-local-bridge/shared";
import { apiRequest, injectTextToGemini } from "../lib/bridge-client.js";

export function TasksTab({ config }: { config: BridgeConfigPublic }) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");

  const loadTasks = async () => {
    const res = await apiRequest<{ ok: boolean; tasks?: TaskItem[]; checklist?: ChecklistItem[] }>(
      "GET",
      "/api/tasks",
    );
    if (res.ok && res.data.ok) {
      setTasks(res.data.tasks ?? []);
      setChecklist(res.data.checklist ?? []);
    }
  };

  useEffect(() => {
    void loadTasks();
  }, [config.activeWorkspace]);

  const addTask = async () => {
    if (!title.trim()) return;
    await apiRequest("POST", "/api/tasks", { title: title.trim(), details: details.trim() });
    setTitle("");
    setDetails("");
    await loadTasks();
  };

  const cycleStatus = async (task: TaskItem) => {
    const next: TaskStatus =
      task.status === "todo" ? "in_progress" : task.status === "in_progress" ? "done" : "todo";
    await apiRequest("PATCH", `/api/tasks/${encodeURIComponent(task.id)}`, { status: next });
    await loadTasks();
  };

  const removeTask = async (id: string) => {
    await apiRequest("DELETE", `/api/tasks/${encodeURIComponent(id)}`);
    await loadTasks();
  };

  const statusBadge = (s: TaskStatus) =>
    s === "done"
      ? "border-[#34d399]/60 text-[#6ee7b7]"
      : s === "in_progress"
        ? "border-[#38bdf8]/60 text-[#7dd3fc]"
        : "border-[#262d3a] text-[#8b949e]";

  return (
    <div className="flex flex-col h-full gap-2 overflow-auto pr-0.5">
      {checklist.length > 0 && (
        <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1">
          <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">Checklist da Sessao</div>
          {checklist.map((step, i) => (
            <div key={i} className="flex items-center justify-between text-[11px] bg-[#1a1f28] rounded px-2 py-1">
              <span className="text-[#e6edf3]">{step.title}</span>
              <span className="font-mono-code text-[10px] text-[#7dd3fc]">{step.status}</span>
            </div>
          ))}
        </div>
      )}

      <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void addTask();
          }}
          placeholder="Nova tarefa do workspace..."
          className="bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] text-[#e6edf3] focus:outline-none focus:border-[#38bdf8]"
        />
        <div className="flex gap-1.5">
          <input
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="Detalhes opcionais..."
            className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] text-[#8b949e]"
          />
          <button
            type="button"
            onClick={() => void addTask()}
            className="flex items-center gap-1 px-2.5 py-1 bg-[#0284c7] text-white rounded text-[11px] cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Criar
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto bg-[#13161c] border border-[#262d3a] rounded p-1.5 flex flex-col gap-1.5">
        {tasks.length === 0 ? (
          <div className="p-4 text-center text-[#8b949e]">Nenhuma tarefa salva para este workspace.</div>
        ) : (
          tasks.map((t) => (
            <div key={t.id} className="bg-[#1a1f28] border border-[#262d3a] rounded p-2 flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => void cycleStatus(t)}
                  className={`px-1.5 py-0.5 rounded border text-[10px] cursor-pointer ${statusBadge(t.status)}`}
                >
                  {t.status}
                </button>
                <span className="flex-1 text-[11px] font-medium text-[#e6edf3] truncate">{t.title}</span>
                <button
                  type="button"
                  onClick={() => void injectTextToGemini(`Tarefa: ${t.title}${t.details ? `\nDetalhes: ${t.details}` : ""}`)}
                  title="Enviar pro Gemini"
                  className="p-1 text-[#8b949e] hover:text-[#7dd3fc] cursor-pointer"
                >
                  <Send className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void removeTask(t.id)}
                  title="Remover tarefa"
                  className="p-1 text-[#8b949e] hover:text-[#fda4af] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
              {t.details && <div className="text-[11px] text-[#8b949e]">{t.details}</div>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
