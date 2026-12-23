import { useEffect, useState } from "react";
import { Copy, RefreshCw, Send, X } from "lucide-react";
import {
  buildGemSystemPrompt,
  type AccessScope,
  type AuditEntry,
  type BridgeConfigPublic,
} from "@gemini-local-bridge/shared";
import type { DomDiagnosticsReport, ExecutionMode, ExtensionSettings } from "../../shared/types.js";
import {
  apiRequest,
  injectTextToGemini,
  pairBridge,
  runDomDiagnosticsOnTab,
  saveSettings,
} from "../lib/bridge-client.js";
import { ExecutionModeSegmented } from "./ExecTab.js";

interface ExternalMcpServer {
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
  connected: boolean;
  toolCount: number;
  envKeys?: string[];
  error?: string;
}

interface ConfigDrawerProps {
  open: boolean;
  onClose: () => void;
  config: BridgeConfigPublic | null;
  onConfigChange: (cfg: BridgeConfigPublic) => void;
  settings: ExtensionSettings;
  onSettingsChange: (s: ExtensionSettings) => void;
  onRequestMode: (mode: ExecutionMode) => void;
}

export function ConfigDrawer({
  open,
  onClose,
  config,
  onConfigChange,
  settings,
  onSettingsChange,
  onRequestMode,
}: ConfigDrawerProps) {
  const [portInput, setPortInput] = useState(String(settings.port));
  const [tokenInput, setTokenInput] = useState(settings.token);
  const [allowedRootsText, setAllowedRootsText] = useState("");
  const [skillRootsText, setSkillRootsText] = useState("");
  // @mr-only:start
  const [scriptPath, setScriptPath] = useState("");
  // @mr-only:end
  const [globalAgentsPath, setGlobalAgentsPath] = useState("");
  // @mr-only:start
  const [includeMasterInGem, setIncludeMasterInGem] = useState(true);
  // @mr-only:end
  const [externalServers, setExternalServers] = useState<ExternalMcpServer[]>([]);
  const [domReport, setDomReport] = useState<DomDiagnosticsReport | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [showAudit, setShowAudit] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  useEffect(() => {
    setPortInput(String(settings.port));
    setTokenInput(settings.token);
  }, [settings.port, settings.token]);

  useEffect(() => {
    if (!config) return;
    setAllowedRootsText(config.allowedRoots.join("\n"));
    setSkillRootsText(config.skillRoots.join("\n"));
    // @mr-only:start
    setScriptPath(config.masterRouter.scriptPath);
    // @mr-only:end
    setGlobalAgentsPath(config.globalAgentsPath);
  }, [config]);

  useEffect(() => {
    if (!open || !config) return;
    void (async () => {
      const extRes = await apiRequest<{ ok: boolean; servers?: ExternalMcpServer[] }>("GET", "/api/mcp/external");
      if (extRes.ok && extRes.data.servers) setExternalServers(extRes.data.servers);
    })();
  }, [open, config]);

  if (!open) return null;

  const handlePair = async () => {
    const p = Number(portInput) || 47821;
    const res = await pairBridge(p, tokenInput.trim());
    if (res.ok && res.settings) {
      onSettingsChange(res.settings);
      const cfgRes = await apiRequest<{ ok: boolean; config?: BridgeConfigPublic }>("GET", "/api/config");
      if (cfgRes.ok && cfgRes.data.config) onConfigChange(cfgRes.data.config);
      setStatusMsg("Pareado e conectado ao bridge local.");
    } else {
      setStatusMsg(`Falha ao parear (${res.status ?? "offline"}). Verifique se start-bridge.cmd esta rodando.`);
    }
  };

  const saveServerPaths = async () => {
    if (!config) return;
    const res = await apiRequest<{ ok: boolean; config?: BridgeConfigPublic }>("PATCH", "/api/config", {
      allowedRoots: allowedRootsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      skillRoots: skillRootsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      globalAgentsPath: globalAgentsPath.trim(),
      // @mr-only:start
      masterRouter: {
        scriptPath: scriptPath.trim(),
        globalAgentsPath: globalAgentsPath.trim(),
      },
      // @mr-only:end
    });
    if (res.ok && res.data.config) {
      onConfigChange(res.data.config);
      setStatusMsg("Caminhos do servidor atualizados.");
    }
  };

  const gemPrompt = buildGemSystemPrompt({
    workspace: config?.activeWorkspace,
    // @mr-only:start
    includeMasterRouter: includeMasterInGem,
    // @mr-only:end
    includeGlobalRulesHint: true,
  });

  const stdioSnippet = JSON.stringify(
    {
      mcpServers: {
        "gemini-local-bridge": {
          command: "node",
          args: [
            "--no-warnings",
            // @mr-only:start
            config?.mcpStdioPath || "C:\\caminho\\para\\Patchbay-pro\\packages\\server\\dist\\mcp-stdio.js",
            // @mr-only:end
            // @mr-core: config?.mcpStdioPath || "C:\\caminho\\para\\Patchbay\\packages\\server\\dist\\mcp-stdio.js",
            ...(config?.activeWorkspace ? ["--workspace", config.activeWorkspace] : []),
          ],
        },
      },
    },
    null,
    2,
  );

  const httpSnippet = JSON.stringify(
    {
      mcpServers: {
        "gemini-local-bridge": {
          url: `http://127.0.0.1:${settings.port}/mcp`,
          headers: {
            Authorization: "Bearer <SEU_TOKEN_DO_TERMINAL>",
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <div className="fixed inset-0 z-50 bg-[#0c0e12] flex flex-col">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[#262d3a] bg-[#13161c]">
        <span className="font-semibold text-[#e6edf3]">Configuracoes, MCP & Diagnostico</span>
        <button
          type="button"
          onClick={onClose}
          className="p-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[#8b949e] hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-auto p-3 flex flex-col gap-3">
        {/* Pairing */}
        <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
          <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">Conexao e Pareamento</div>
          <div className="flex gap-1.5">
            <input
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              className="w-20 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px]"
              placeholder="47821"
            />
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              className="flex-1 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px]"
              placeholder="Token exibido pelo start-bridge.cmd"
            />
            <button
              type="button"
              onClick={() => void handlePair()}
              className="px-2.5 py-1 bg-[#0284c7] text-white rounded text-[11px] cursor-pointer"
            >
              Parear
            </button>
          </div>
        </section>

        {/* Access Scope & Automation */}
        {config && (
          <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">Escopo de Acesso & Automacao</div>
            <div className="grid grid-cols-3 gap-1">
              {(["workspace", "free-read", "full-local"] as AccessScope[]).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={async () => {
                    const res = await apiRequest<{ ok: boolean; config?: BridgeConfigPublic }>("PATCH", "/api/config", {
                      accessScope: sc,
                    });
                    if (res.ok && res.data.config) onConfigChange(res.data.config);
                  }}
                  className={`py-1 rounded border text-[11px] cursor-pointer ${
                    config.accessScope === sc
                      ? "bg-[#1a1f28] border-[#38bdf8] text-[#7dd3fc]"
                      : "bg-[#0c0e12] border-[#262d3a] text-[#8b949e]"
                  }`}
                >
                  {sc}
                </button>
              ))}
            </div>

            <ExecutionModeSegmented
              mode={settings.executionMode}
              onSelect={onRequestMode}
            />

            <div className="flex items-center justify-between gap-2 text-[11px]">
              {/* @mr-only:start */}
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.autoRouteSlashOnSend}
                  onChange={(e) => void saveSettings({ autoRouteSlashOnSend: e.target.checked }).then(onSettingsChange)}
                />
                Auto-rotear /master-router no Enter
              </label>
              {/* @mr-only:end */}
              <label className="flex items-center gap-1.5 shrink-0">
                Max turnos:
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={settings.maxAutoTurns}
                  onChange={(e) => {
                    const parsed = Number(e.target.value) || 8;
                    const clamped = Math.max(1, Math.min(50, parsed));
                    void saveSettings({ maxAutoTurns: clamped }).then(onSettingsChange);
                  }}
                  className="w-12 bg-[#0c0e12] border border-[#262d3a] rounded px-1 py-0.5 text-[11px]"
                />
              </label>
            </div>
          </section>
        )}

        {/* Paths & Skills */}
        {config && (
          <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">
              {/* @mr-only:start */}
              Pastas Permitidas, Skills & /master-router
              {/* @mr-only:end */}
              {/* @mr-core: Pastas Permitidas e Skills */}
            </div>
            {/* @mr-only:start */}
            <label className="flex flex-col gap-0.5 text-[10px] text-[#8b949e]">
              Script route_lookup.py
              <input
                value={scriptPath}
                onChange={(e) => setScriptPath(e.target.value)}
                className="bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px] text-[#e6edf3]"
              />
            </label>
            {/* @mr-only:end */}
            <label className="flex flex-col gap-0.5 text-[10px] text-[#8b949e]">
              AGENTS.md global
              <input
                value={globalAgentsPath}
                onChange={(e) => setGlobalAgentsPath(e.target.value)}
                className="bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 font-mono-code text-[11px] text-[#e6edf3]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-[#8b949e]">
              Raizes extras permitidas (1 por linha)
              <textarea
                rows={2}
                value={allowedRootsText}
                onChange={(e) => setAllowedRootsText(e.target.value)}
                className="bg-[#0c0e12] border border-[#262d3a] rounded p-1.5 font-mono-code text-[11px] text-[#e6edf3]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-[#8b949e]">
              Raizes de skills (1 por linha)
              <textarea
                rows={3}
                value={skillRootsText}
                onChange={(e) => setSkillRootsText(e.target.value)}
                className="bg-[#0c0e12] border border-[#262d3a] rounded p-1.5 font-mono-code text-[11px] text-[#e6edf3]"
              />
            </label>
            <button
              type="button"
              onClick={() => void saveServerPaths()}
              className="self-start px-2.5 py-1 bg-[#1a1f28] border border-[#38bdf8]/60 text-[#7dd3fc] rounded text-[11px] cursor-pointer"
            >
              Salvar caminhos
            </button>
          </section>
        )}

        {/* Gem System Prompt */}
        <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">Prompt para Gem Fixo</span>
            {/* @mr-only:start */}
            <label className="flex items-center gap-1 text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={includeMasterInGem}
                onChange={(e) => setIncludeMasterInGem(e.target.checked)}
              />
              Incluir /master-router
            </label>
            {/* @mr-only:end */}
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(gemPrompt);
                setStatusMsg("Prompt do Gem copiado.");
              }}
              className="flex items-center gap-1 px-2.5 py-1 bg-[#0284c7] text-white rounded text-[11px] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copiar prompt do Gem
            </button>
            <button
              type="button"
              onClick={async () => {
                await injectTextToGemini(gemPrompt, "prepend");
                setStatusMsg("Protocolo inserido no chat atual.");
              }}
              className="flex items-center gap-1 px-2.5 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
            >
              <Send className="w-3 h-3" /> Inserir no chat
            </button>
          </div>
        </section>

        {/* External MCPs */}
        {config && (
          <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">Servidores MCP Externos</span>
              <button
                type="button"
                onClick={async () => {
                  const res = await apiRequest<{ ok: boolean; servers?: ExternalMcpServer[] }>(
                    "POST",
                    "/api/mcp/external/import-preview",
                    {},
                  );
                  if (res.ok && res.data.servers) {
                    setExternalServers(res.data.servers);
                    setStatusMsg("Nomes importados de mcp_config.json (desligados por padrao).");
                  }
                }}
                className="px-2 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] cursor-pointer"
              >
                Importar preview de mcp_config.json
              </button>
            </div>
            {externalServers.length === 0 ? (
              <div className="text-[11px] text-[#8b949e]">Nenhum servidor externo importado.</div>
            ) : (
              externalServers.map((srv) => (
                <div
                  key={srv.name}
                  className="flex items-center justify-between bg-[#1a1f28] border border-[#262d3a] rounded px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="font-mono-code text-[#e6edf3]">{srv.name}</div>
                    <div className="text-[10px] text-[#8b949e] truncate">
                      {srv.connected ? `${srv.toolCount} tools` : srv.error || "desconectado"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await apiRequest<{ ok: boolean; servers?: ExternalMcpServer[] }>(
                        "POST",
                        "/api/mcp/external/toggle",
                        { name: srv.name, enabled: !srv.enabled },
                      );
                      if (res.ok && res.data.servers) setExternalServers(res.data.servers);
                    }}
                    className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                      srv.enabled
                        ? "border-[#34d399]/60 text-[#6ee7b7]"
                        : "border-[#262d3a] text-[#8b949e]"
                    }`}
                  >
                    {srv.enabled ? "Ligado" : "Desligado"}
                  </button>
                </div>
              ))
            )}
          </section>
        )}

        {/* External MCP Snippets */}
        <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
          <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">Snippets MCP (para outros clientes)</div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(stdioSnippet);
                setStatusMsg("Snippet stdio copiado.");
              }}
              className="flex items-center gap-1 px-2 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copiar stdio
            </button>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(httpSnippet);
                setStatusMsg("Snippet Streamable HTTP copiado.");
              }}
              className="flex items-center gap-1 px-2 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copiar HTTP
            </button>
          </div>
        </section>

        {/* DOM Diagnostics */}
        <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">Diagnostico DOM (gemini.google.com)</span>
            <button
              type="button"
              onClick={async () => {
                const res = await runDomDiagnosticsOnTab();
                if (res.ok && res.report) {
                  setDomReport(res.report);
                } else {
                  setStatusMsg(res.error ?? "Abra uma aba do gemini.google.com.");
                }
              }}
              className="flex items-center gap-1 px-2 py-0.5 bg-[#1a1f28] border border-[#38bdf8]/60 text-[#7dd3fc] rounded text-[10px] cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /> Rodar diagnostico
            </button>
          </div>
          {domReport && (
            <div className="flex flex-col gap-1">
              <pre className="bg-[#0c0e12] border border-[#1f2530] rounded p-2 font-mono-code text-[10px] overflow-auto max-h-40 text-[#c9d1d9]">
                {JSON.stringify(domReport, null, 2)}
              </pre>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(JSON.stringify(domReport, null, 2));
                  setStatusMsg("Relatorio DOM copiado.");
                }}
                className="self-start flex items-center gap-1 px-2 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Copiar relatorio
              </button>
            </div>
          )}
        </section>

        {/* Audit Log */}
        {config && (
          <section className="bg-[#13161c] border border-[#262d3a] rounded p-2.5 flex flex-col gap-1.5">
            <button
              type="button"
              onClick={async () => {
                const next = !showAudit;
                setShowAudit(next);
                if (next) {
                  const res = await apiRequest<{ ok: boolean; entries?: AuditEntry[] }>("GET", "/api/audit?limit=50");
                  if (res.ok && res.data.entries) setAuditEntries(res.data.entries);
                }
              }}
              className="text-left text-[10px] uppercase tracking-wider text-[#8b949e] hover:text-white cursor-pointer"
            >
              {showAudit ? "Ocultar Audit Log" : "Mostrar Audit Log (ultimas 50 chamadas)"}
            </button>
            {showAudit && (
              <div className="max-h-44 overflow-auto flex flex-col gap-1">
                {auditEntries.map((a, idx) => (
                  <div
                    key={idx}
                    className="font-mono-code text-[10px] bg-[#0c0e12] border border-[#1f2530] rounded px-1.5 py-1 text-[#c9d1d9]"
                  >
                    <span className={a.ok ? "text-[#34d399]" : "text-[#fb7185]"}>{a.ok ? "OK" : a.errorCode}</span>{" "}
                    {a.tool} ({a.durationMs}ms) · {new Date(a.ts).toLocaleTimeString()}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {statusMsg && <div className="text-[11px] text-[#7dd3fc]">{statusMsg}</div>}
      </div>
    </div>
  );
}
