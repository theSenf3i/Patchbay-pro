import { useEffect, useState } from "react";
import {
  BookOpen,
  CheckSquare,
  Files,
  GitBranch,
  Play,
  Search,
  Settings,
  // @mr-only:start
  Sparkles,
  // @mr-only:end
  Square,
  Terminal,
} from "lucide-react";
import type { BridgeConfigPublic } from "@gemini-local-bridge/shared";
import {
  DEFAULT_EXTENSION_SETTINGS,
  type ExecutionMode,
  type ExtensionSettings,
  type TabBridgeState,
} from "../shared/types.js";
import { ConfigDrawer } from "./components/ConfigDrawer.js";
import { ExecTab, MegaTurboConfirmModal } from "./components/ExecTab.js";
import { FilesTab } from "./components/FilesTab.js";
import { GitTab } from "./components/GitTab.js";
// @mr-only:start
import { RouterTab } from "./components/RouterTab.js";
// @mr-only:end
import { SearchTab } from "./components/SearchTab.js";
import { SkillsTab } from "./components/SkillsTab.js";
import { TasksTab } from "./components/TasksTab.js";
import { TerminalTab } from "./components/TerminalTab.js";
import {
  apiRequest,
  forwardToTab,
  getActiveTabState,
  getSettings,
  pairBridge,
  saveSettings,
} from "./lib/bridge-client.js";

type TabId =
  | "files"
  // @mr-only:start
  | "router"
  // @mr-only:end
  | "search"
  | "exec"
  | "tasks"
  | "skills"
  | "terminal"
  | "git";

const TABS: Array<{ id: TabId; label: string; icon: typeof Files }> = [
  { id: "files", label: "Arquivos", icon: Files },
  // @mr-only:start
  { id: "router", label: "Router", icon: Sparkles },
  // @mr-only:end
  { id: "search", label: "Busca", icon: Search },
  { id: "exec", label: "Exec", icon: Play },
  { id: "tasks", label: "Tarefas", icon: CheckSquare },
  { id: "skills", label: "Skills", icon: BookOpen },
  { id: "terminal", label: "Term", icon: Terminal },
  { id: "git", label: "Git", icon: GitBranch },
];

export function App() {
  const [tab, setTab] = useState<TabId>("files");
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const [config, setConfig] = useState<BridgeConfigPublic | null>(null);
  const [connected, setConnected] = useState(false);
  const [tabState, setTabState] = useState<TabBridgeState>({ tabId: 0, calls: [], autoTurnsUsed: 0 });
  const [configOpen, setConfigOpen] = useState(false);
  const [megaModalOpen, setMegaModalOpen] = useState(false);

  // Pairing onboarding form
  const [pairPort, setPairPort] = useState("47821");
  const [pairToken, setPairToken] = useState("");
  const [pairError, setPairError] = useState("");
  const [pairing, setPairing] = useState(false);

  const refreshConnection = async () => {
    const s = await getSettings();
    setSettings(s);
    setPairPort(String(s.port));
    setPairToken(s.token);

    if (!s.token) {
      setConnected(false);
      setConfig(null);
      return;
    }

    const res = await apiRequest<{ ok: boolean; config?: BridgeConfigPublic }>("GET", "/api/config");
    if (res.ok && res.data.ok && res.data.config) {
      setConfig(res.data.config);
      setConnected(true);
    } else {
      setConnected(false);
      setConfig(null);
    }
  };

  useEffect(() => {
    void refreshConnection();
    void getActiveTabState().then(setTabState);

    const listener = (msg: Record<string, unknown>) => {
      if (msg["type"] === "TAB_STATE_UPDATED" && msg["state"]) {
        setTabState(msg["state"] as TabBridgeState);
      } else if (msg["type"] === "SETTINGS_UPDATED" && msg["settings"]) {
        setSettings(msg["settings"] as ExtensionSettings);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const handlePairSubmit = async () => {
    setPairing(true);
    setPairError("");
    const portNum = Number(pairPort) || 47821;
    const res = await pairBridge(portNum, pairToken.trim());
    setPairing(false);
    if (res.ok) {
      await refreshConnection();
    } else {
      setPairError(
        `Nao conectou (status ${res.status ?? "offline"}). Rode start-bridge.cmd e confira o token.`,
      );
    }
  };

  const handleRequestExecutionMode = (next: ExecutionMode) => {
    if (next === "mega-turbo" && settings.executionMode !== "mega-turbo") {
      setMegaModalOpen(true);
      return;
    }
    void saveSettings({ executionMode: next }).then(setSettings);
  };

  const pendingCalls = tabState.calls.filter((c) => c.status === "pending").length;
  const workspaceBase = config?.activeWorkspace
    ? config.activeWorkspace.split(/[\\/]/).filter(Boolean).pop() || config.activeWorkspace
    : "sem workspace";

  return (
    <div className="h-screen flex flex-col bg-[#0c0e12] text-[#e6edf3] overflow-hidden">
      {/* Persistent compact header */}
      <header className="flex items-center justify-between gap-2 px-2.5 py-2 bg-[#13161c] border-b border-[#262d3a] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${connected ? "bg-[#34d399]" : "bg-[#fb7185]"}`}
            title={connected ? "Bridge conectada" : "Bridge desconectada"}
          />
          <span className="font-mono-code text-[11px] font-semibold truncate">{workspaceBase}</span>
          {config && (
            <span className="px-1.5 py-0.5 rounded bg-[#1a1f28] border border-[#262d3a] text-[10px] text-[#8b949e] shrink-0">
              {config.accessScope}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {config && (
            <select
              aria-label="Modo de execucao"
              value={settings.executionMode}
              onChange={(e) => handleRequestExecutionMode(e.target.value as ExecutionMode)}
              className={`bg-[#1a1f28] border rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer focus:outline-none ${
                settings.executionMode === "mega-turbo"
                  ? "border-[#f43f5e] text-[#fecdd3] bg-[#4c0519]/60"
                  : settings.executionMode === "turbo"
                    ? "border-[#f59e0b]/70 text-[#fbbf24]"
                    : settings.executionMode === "auto-approve"
                      ? "border-[#10b981]/70 text-[#6ee7b7]"
                      : "border-[#38bdf8]/60 text-[#7dd3fc]"
              }`}
            >
              <option value="request-review">Review</option>
              <option value="auto-approve">Auto-Approve</option>
              <option value="turbo">Turbo</option>
              <option value="mega-turbo">Mega-Turbo</option>
            </select>
          )}
          {(tabState.isAutoRunning || tabState.autoTurnsUsed > 0) && (
            <button
              type="button"
              onClick={() => void forwardToTab({ type: "STOP_AUTO_LOOP" })}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#fb7185]/60 text-[#fda4af] text-[10px] cursor-pointer"
            >
              <Square className="w-2.5 h-2.5" /> Parar
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfigOpen(true)}
            title="Configuracoes, MCP & Diagnostico DOM"
            className="p-1.5 rounded bg-[#1a1f28] border border-[#262d3a] text-[#8b949e] hover:text-white cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Onboarding pairing view when offline / unpaired */}
      {!connected || !config ? (
        <main className="flex-1 overflow-auto p-3 flex flex-col justify-center gap-3">
          <div className="bg-[#13161c] border border-[#262d3a] rounded p-3 flex flex-col gap-2.5">
            <div className="text-[13px] font-semibold text-[#e6edf3]">Conectar ao Gemini Local Bridge</div>
            <p className="text-[11px] text-[#8b949e] leading-relaxed m-0">
              1. Execute <span className="font-mono-code text-[#7dd3fc]">start-bridge.cmd</span> no seu PC.
              <br />
              2. Cole abaixo o token exibido no terminal para parear esta extensao.
            </p>
            <div className="flex gap-1.5">
              <input
                value={pairPort}
                onChange={(e) => setPairPort(e.target.value)}
                className="w-20 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1.5 font-mono-code text-[11px]"
                placeholder="47821"
              />
              <input
                type="password"
                value={pairToken}
                onChange={(e) => setPairToken(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handlePairSubmit();
                }}
                className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1.5 font-mono-code text-[11px]"
                placeholder="Token de pareamento"
              />
            </div>
            {pairError && <div className="text-[11px] text-[#fda4af]">{pairError}</div>}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pairing}
                onClick={() => void handlePairSubmit()}
                className="flex-1 py-1.5 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded text-[11px] font-medium cursor-pointer"
              >
                {pairing ? "Pareando..." : "Conectar e parear"}
              </button>
              <button
                type="button"
                onClick={() => void refreshConnection()}
                className="px-3 py-1.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          </div>
        </main>
      ) : (
        <>
          {/* Compact 8-tab strip */}
          <nav
            aria-label="Ferramentas da IDE"
            className="grid grid-cols-4 gap-1 p-1.5 bg-[#13161c] border-b border-[#262d3a] shrink-0"
          >
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`relative flex items-center justify-center gap-1 py-1 px-1.5 rounded text-[11px] border cursor-pointer ${
                    active
                      ? "bg-[#1a1f28] border-[#38bdf8] text-[#7dd3fc]"
                      : "bg-[#0c0e12] border-[#262d3a] text-[#8b949e] hover:text-[#e6edf3]"
                  }`}
                >
                  <Icon className="w-3 h-3 shrink-0" />
                  <span className="truncate">{t.label}</span>
                  {t.id === "exec" && pendingCalls > 0 && (
                    <span className="px-1 rounded bg-[#0284c7] text-white text-[9px] font-bold">
                      {pendingCalls}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Active workspace tab */}
          <main className="flex-1 min-h-0 p-2 overflow-hidden">
            {tab === "files" && <FilesTab config={config} onConfigChange={setConfig} />}
            {/* @mr-only:start */}
            {tab === "router" && <RouterTab config={config} tabState={tabState} />}
            {/* @mr-only:end */}
            {tab === "search" && <SearchTab config={config} />}
            {tab === "exec" && (
              <ExecTab
                settings={settings}
                onRequestMode={handleRequestExecutionMode}
                tabState={tabState}
              />
            )}
            {tab === "tasks" && <TasksTab config={config} />}
            {tab === "skills" && <SkillsTab config={config} />}
            {tab === "terminal" && <TerminalTab />}
            {tab === "git" && <GitTab config={config} />}
          </main>
        </>
      )}

      <ConfigDrawer
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        config={config}
        onConfigChange={setConfig}
        settings={settings}
        onSettingsChange={setSettings}
        onRequestMode={handleRequestExecutionMode}
      />
      <MegaTurboConfirmModal
        open={megaModalOpen}
        onCancel={() => setMegaModalOpen(false)}
        onConfirm={() => {
          setMegaModalOpen(false);
          void saveSettings({ executionMode: "mega-turbo", megaTurboAccepted: true }).then(setSettings);
        }}
      />
    </div>
  );
}
