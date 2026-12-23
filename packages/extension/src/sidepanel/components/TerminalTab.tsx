import { useEffect, useRef, useState } from "react";
import { Play, Square, Terminal as TermIcon } from "lucide-react";
import { apiRequest, openTerminalStream } from "../lib/bridge-client.js";

interface TermTask {
  taskId: string;
  command: string;
  cwd: string;
  status: string;
  exitCode: number | null;
  outputTail: string;
}

export function TerminalTab() {
  const [command, setCommand] = useState("");
  const [background, setBackground] = useState(false);
  const [tasks, setTasks] = useState<TermTask[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [output, setOutput] = useState("");
  const [stdinLine, setStdinLine] = useState("");
  const [running, setRunning] = useState(false);
  const closeStreamRef = useRef<(() => void) | null>(null);

  const loadTasks = async () => {
    const res = await apiRequest<{ ok: boolean; tasks?: TermTask[] }>("GET", "/api/terminal");
    if (res.ok && res.data.tasks) {
      setTasks(res.data.tasks);
    }
  };

  useEffect(() => {
    void loadTasks();
    return () => {
      closeStreamRef.current?.();
    };
  }, []);

  const attachStream = (taskId: string) => {
    closeStreamRef.current?.();
    setActiveTaskId(taskId);
    setOutput("");
    closeStreamRef.current = openTerminalStream(
      taskId,
      (ev) => setOutput((prev) => prev + ev.text),
      (ev) => {
        setOutput((prev) => `${prev}\n[encerrado: ${ev.status} | exit ${ev.exitCode ?? "null"}]`);
        void loadTasks();
      },
      (msg) => setOutput((prev) => `${prev}\n[stream erro: ${msg}]`),
    );
  };

  const runCmd = async () => {
    if (!command.trim()) return;
    setRunning(true);
    const res = await apiRequest<{
      ok: boolean;
      taskId?: string;
      status?: string;
      exitCode?: number | null;
      output?: string;
      error?: { message: string };
    }>("POST", "/api/terminal/run", {
      command: command.trim(),
      background,
    });
    setRunning(false);
    await loadTasks();

    if (!res.ok || !res.data.ok) {
      setOutput(res.data.error?.message ?? "Erro ao rodar comando.");
      return;
    }

    if (res.data.taskId) {
      setActiveTaskId(res.data.taskId);
      if (background) {
        attachStream(res.data.taskId);
      } else {
        setOutput(
          `${res.data.output ?? ""}\n[exit ${res.data.exitCode ?? "null"} | ${res.data.status}]`,
        );
      }
    }
  };

  const sendStdin = async () => {
    if (!activeTaskId || !stdinLine) return;
    await apiRequest("POST", `/api/terminal/${encodeURIComponent(activeTaskId)}/input`, {
      input: `${stdinLine}\n`,
    });
    setStdinLine("");
  };

  const killTask = async (taskId: string) => {
    await apiRequest("POST", `/api/terminal/${encodeURIComponent(taskId)}/kill`, {});
    await loadTasks();
  };

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
        <div className="flex gap-1.5">
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runCmd();
            }}
            placeholder="PowerShell (ex: npm test)"
            className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px] text-[#e6edf3] focus:outline-none focus:border-[#38bdf8]"
          />
          <button
            type="button"
            disabled={running}
            onClick={() => void runCmd()}
            className="flex items-center gap-1 px-2.5 py-1 bg-[#0284c7] text-white rounded text-[11px] disabled:opacity-40 cursor-pointer"
          >
            <Play className="w-3 h-3" /> {background ? "BG" : "Rodar"}
          </button>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-[#8b949e] cursor-pointer">
          <input
            type="checkbox"
            checked={background}
            onChange={(e) => setBackground(e.target.checked)}
            className="accent-[#38bdf8]"
          />
          Executar em background com stream SSE ao vivo
        </label>
      </div>

      <pre className="flex-1 min-h-0 bg-[#080a0d] border border-[#262d3a] rounded p-2 font-mono-code text-[11px] leading-4 text-[#c9d1d9] overflow-auto whitespace-pre-wrap">
        {output || "Saida do PowerShell aparece aqui."}
      </pre>

      {activeTaskId && (
        <div className="flex gap-1.5">
          <input
            value={stdinLine}
            onChange={(e) => setStdinLine(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void sendStdin();
            }}
            placeholder="Enviar stdin para processo ativo..."
            className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px]"
          />
          <button
            type="button"
            onClick={() => void sendStdin()}
            className="px-2 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
          >
            Stdin
          </button>
        </div>
      )}

      {tasks.length > 0 && (
        <div className="bg-[#13161c] border border-[#262d3a] rounded p-1.5 max-h-32 overflow-auto flex flex-col gap-1">
          {tasks.slice(0, 8).map((t) => (
            <div key={t.taskId} className="flex items-center justify-between gap-2 text-[10px] bg-[#1a1f28] rounded px-2 py-1">
              <button
                type="button"
                onClick={() => attachStream(t.taskId)}
                className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
              >
                <TermIcon className="w-3 h-3 text-[#38bdf8] shrink-0" />
                <span className="font-mono-code text-[#e6edf3] truncate">{t.command}</span>
              </button>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[#8b949e]">{t.status}</span>
                {t.status === "running" && (
                  <button
                    type="button"
                    onClick={() => void killTask(t.taskId)}
                    title="Matar processo"
                    className="p-0.5 text-[#fda4af] hover:text-white cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
