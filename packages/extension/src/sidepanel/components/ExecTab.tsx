import { useEffect, useState } from "react";
import { Play, ShieldAlert } from "lucide-react";
import {
  EXECUTION_MODE_META,
  EXECUTION_MODE_ORDER,
  MEGA_TURBO_WARNING,
  type ExecutionMode,
} from "../../shared/execution-mode.js";
import type { ExtensionSettings, TabBridgeState } from "../../shared/types.js";
import { apiRequest, forwardToTab } from "../lib/bridge-client.js";
import { DiffViewer } from "./DiffViewer.js";

export function ExecutionModeSegmented({
  mode,
  onSelect,
}: {
  mode: ExecutionMode;
  onSelect: (next: ExecutionMode) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-1">
        {EXECUTION_MODE_ORDER.map((m) => {
          const active = mode === m;
          const activeCls =
            m === "mega-turbo"
              ? "bg-[#4c0519]/70 border-[#f43f5e] text-[#fecdd3] font-semibold"
              : m === "turbo"
                ? "bg-[#1a1f28] border-[#f59e0b] text-[#fbbf24]"
                : m === "auto-approve"
                  ? "bg-[#1a1f28] border-[#10b981] text-[#6ee7b7]"
                  : "bg-[#1a1f28] border-[#38bdf8] text-[#7dd3fc]";
          return (
            <button
              key={m}
              type="button"
              onClick={() => onSelect(m)}
              className={`py-1 px-1.5 rounded border text-[11px] font-medium cursor-pointer ${
                active ? activeCls : "bg-[#0c0e12] border-[#262d3a] text-[#8b949e] hover:text-[#e6edf3]"
              }`}
            >
              {EXECUTION_MODE_META[m].label}
            </button>
          );
        })}
      </div>
      <div className="text-[10px] text-[#8b949e] leading-snug">{EXECUTION_MODE_META[mode].description}</div>
    </div>
  );
}

export function MegaTurboConfirmModal({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAccepted(false);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="glb-mega-title"
      className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-3"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-md bg-[#0c0e12] border border-[#f43f5e] rounded p-3.5 flex flex-col gap-2.5 shadow-2xl">
        <div id="glb-mega-title" className="text-[13px] font-bold text-[#fda4af]">
          {MEGA_TURBO_WARNING.title}
        </div>
        <p className="text-[11px] text-[#8b949e] leading-snug m-0">{MEGA_TURBO_WARNING.lead}</p>
        <ul className="m-0 pl-4 flex flex-col gap-1.5 text-[11px] text-[#c9d1d9] leading-snug list-disc">
          {MEGA_TURBO_WARNING.bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
        <label className="flex items-start gap-2 bg-[#13161c] border border-[#262d3a] rounded p-2 text-[11px] text-[#e6edf3] leading-snug cursor-pointer">
          <input
            type="checkbox"
            checked={accepted}
            onChange={(e) => setAccepted(e.target.checked)}
            className="mt-0.5 accent-[#f43f5e]"
          />
          <span>{MEGA_TURBO_WARNING.checkboxLabel}</span>
        </label>
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] text-[#e6edf3] cursor-pointer"
          >
            {MEGA_TURBO_WARNING.cancelLabel}
          </button>
          <button
            type="button"
            disabled={!accepted}
            onClick={onConfirm}
            className="px-2.5 py-1.5 bg-[#4c0519] border border-[#f43f5e] text-[#fecdd3] rounded text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            {MEGA_TURBO_WARNING.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface ExecTabProps {
  settings: ExtensionSettings;
  onRequestMode: (mode: ExecutionMode) => void;
  tabState: TabBridgeState;
}

export function ExecTab({ settings, onRequestMode, tabState }: ExecTabProps) {
  const [manualTool, setManualTool] = useState("list_dir");
  const [manualArgs, setManualArgs] = useState('{"depth": 2}');
  const [manualOutput, setManualOutput] = useState("");
  const [runningManual, setRunningManual] = useState(false);

  const pendingSafeCount = tabState.calls.filter((c) => c.status === "pending" && !c.highRisk).length;

  const runTabCallAction = async (callKey: string, action: "execute" | "execute-send" | "reject", grantId?: string) => {
    await forwardToTab({ type: "RUN_CALL_ACTION", callKey, action, grantId });
  };

  const runManualTool = async () => {
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(manualArgs || "{}") as Record<string, unknown>;
    } catch {
      setManualOutput("JSON de argumentos invalido.");
      return;
    }
    setRunningManual(true);
    const res = await apiRequest("POST", "/api/tools/call", {
      tool: manualTool.trim(),
      args: parsedArgs,
    });
    setRunningManual(false);
    setManualOutput(JSON.stringify(res.data, null, 2));
  };

  return (
    <div className="flex flex-col h-full gap-2 overflow-auto pr-0.5">
      <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5 text-[11px]">
        <ExecutionModeSegmented
          mode={settings.executionMode}
          onSelect={onRequestMode}
        />
        <div className="text-[10px] text-[#8b949e] flex items-center justify-between">
          <span>
            Turnos auto: {tabState.autoTurnsUsed}/{settings.maxAutoTurns}
          </span>
          {tabState.isAutoRunning && <span className="text-[#fbbf24]">Executando lote...</span>}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">
            Fila mcp-call da aba ({tabState.calls.length})
          </span>
          {pendingSafeCount >= 2 && (
            <button
              type="button"
              onClick={() => void forwardToTab({ type: "RUN_ALL_PENDING" })}
              className="px-2 py-0.5 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded text-[10px] font-medium cursor-pointer"
            >
              Executar pendentes ({pendingSafeCount})
            </button>
          )}
        </div>
        {tabState.calls.length === 0 ? (
          <div className="bg-[#13161c] border border-[#262d3a] rounded p-3 text-center text-[#8b949e]">
            Nenhum bloco mcp-call detectado na conversa atual.
          </div>
        ) : (
          tabState.calls
            .slice()
            .reverse()
            .map((c) => (
              <div key={c.callKey} className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-code text-[11px] font-semibold text-[#7dd3fc]">
                    {c.tool} ({c.id})
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] ${
                      c.status === "done"
                        ? "border-[#34d399]/50 text-[#6ee7b7]"
                        : c.status === "error" || c.highRisk
                          ? "border-[#fb7185]/60 text-[#fda4af]"
                          : "border-[#262d3a] text-[#8b949e]"
                    }`}
                  >
                    {c.status}
                  </span>
                </div>

                {c.highRisk && (
                  <div className="flex items-center gap-1.5 text-[11px] text-[#fda4af] bg-[#fb7185]/10 border border-[#fb7185]/40 rounded px-2 py-1">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>{c.riskReasons.join(" ")}</span>
                  </div>
                )}

                <pre className="font-mono-code text-[10px] bg-[#0c0e12] border border-[#1f2530] rounded p-1.5 overflow-auto max-h-24 text-[#c9d1d9]">
                  {JSON.stringify(c.args, null, 2)}
                </pre>

                {c.diffPreview && <DiffViewer patch={c.diffPreview.patch} maxHeightClass="max-h-40" />}

                {c.errorMessage && <div className="text-[11px] text-[#fbbf24]">{c.errorMessage}</div>}

                <div className="flex flex-wrap gap-1.5">
                  {(c.status === "pending" || c.status === "error") && (
                    <>
                      <button
                        type="button"
                        onClick={() => void runTabCallAction(c.callKey, "execute")}
                        className="px-2 py-1 bg-[#1a1f28] border border-[#38bdf8]/60 text-[#7dd3fc] rounded text-[11px] cursor-pointer"
                      >
                        Executar
                      </button>
                      <button
                        type="button"
                        onClick={() => void runTabCallAction(c.callKey, "execute-send")}
                        className="px-2 py-1 bg-[#0284c7] text-white rounded text-[11px] cursor-pointer"
                      >
                        Executar e enviar
                      </button>
                      <button
                        type="button"
                        onClick={() => void runTabCallAction(c.callKey, "reject")}
                        className="px-2 py-1 bg-[#1a1f28] border border-[#262d3a] text-[#8b949e] rounded text-[11px] cursor-pointer"
                      >
                        Recusar
                      </button>
                    </>
                  )}

                  {c.policyBlock && c.policyBlock.code !== "HARD_BLOCKED" && (
                    <button
                      type="button"
                      onClick={async () => {
                        const pb = c.policyBlock!;
                        const g = await apiRequest<{ ok: boolean; grantId?: string }>("POST", "/api/grants/once", {
                          path: pb.canonicalPath ?? pb.requestedPath,
                          op: pb.op,
                          allowSensitive: pb.code === "SENSITIVE_PATH",
                        });
                        if (g.ok && g.data.grantId) {
                          await runTabCallAction(c.callKey, "execute-send", g.data.grantId);
                        }
                      }}
                      className="px-2 py-1 bg-[#1a1f28] border border-[#fbbf24]/60 text-[#fbbf24] rounded text-[11px] cursor-pointer"
                    >
                      Autorizar uma vez
                    </button>
                  )}
                </div>
              </div>
            ))
        )}
      </div>

      {/* Manual MCP runner */}
      <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5 mt-1">
        <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">Testar Tool MCP Direto</div>
        <div className="flex gap-1.5">
          <input
            value={manualTool}
            onChange={(e) => setManualTool(e.target.value)}
            placeholder="nome_da_tool"
            className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px]"
          />
          <button
            type="button"
            disabled={runningManual}
            onClick={() => void runManualTool()}
            className="flex items-center gap-1 px-2.5 py-1 bg-[#1a1f28] border border-[#38bdf8]/60 text-[#7dd3fc] rounded text-[11px] cursor-pointer"
          >
            <Play className="w-3 h-3" /> Rodar
          </button>
        </div>
        <textarea
          rows={2}
          value={manualArgs}
          onChange={(e) => setManualArgs(e.target.value)}
          className="bg-[#0c0e12] border border-[#262d3a] rounded p-1.5 font-mono-code text-[11px] resize-none"
        />
        {manualOutput && (
          <pre className="bg-[#0c0e12] border border-[#1f2530] rounded p-1.5 font-mono-code text-[10px] max-h-40 overflow-auto text-[#c9d1d9]">
            {manualOutput}
          </pre>
        )}
      </div>
    </div>
  );
}
