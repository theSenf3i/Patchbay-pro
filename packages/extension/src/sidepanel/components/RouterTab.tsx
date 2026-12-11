import { useEffect, useMemo, useState } from "react";
import { Copy, Eye, History, Play, Send, SlidersHorizontal, Sparkles } from "lucide-react";
import type {
  BridgeConfigPublic,
  MasterRouterBundleMode,
  MasterRouterBundleResult,
  MasterRouterResult,
  MasterRouterStatus,
} from "@gemini-local-bridge/shared";
import type { TabBridgeState } from "../../shared/types.js";
import {
  apiRequest,
  attachToGemini,
  getGeminiComposerText,
} from "../lib/bridge-client.js";
import {
  buildDefaultRouterSelection,
  selectAllRouterSkills,
  selectCardSkillsOnly,
  selectFullReadSkillsOnly,
  toggleItemInList,
} from "../lib/router-selection.js";

interface RouterTabProps {
  config: BridgeConfigPublic;
  tabState: TabBridgeState;
}

interface RouterHistoryRow {
  id: string;
  query: string;
  tier: number;
  matchedDomains: string[];
  result: MasterRouterResult;
  createdAt: string;
}

export function RouterTab({ config, tabState }: RouterTabProps) {
  const [status, setStatus] = useState<MasterRouterStatus | null>(null);
  const [categories, setCategories] = useState<Array<{ category: string; count: number }>>([]);
  const [query, setQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [category, setCategory] = useState("");
  const [minScore, setMinScore] = useState(config.masterRouter.defaultMinScore);
  const [topN, setTopN] = useState(config.masterRouter.defaultTop);

  const [result, setResult] = useState<MasterRouterResult | null>(tabState.lastRouterRun?.result ?? null);
  const [selectedSkills, setSelectedSkills] = useState<string[]>(
    tabState.lastRouterRun?.defaultSelection.skills ?? [],
  );
  const [selectedAgents, setSelectedAgents] = useState<string[]>(
    tabState.lastRouterRun?.defaultSelection.agents ?? [],
  );

  const [bundleMode, setBundleMode] = useState<MasterRouterBundleMode>(config.masterRouter.defaultBundleMode);
  const [includeGlobalRules, setIncludeGlobalRules] = useState(false);
  const [includeWorkspaceRules, setIncludeWorkspaceRules] = useState(true);
  const [selectedRefs, setSelectedRefs] = useState<string[]>([]);
  const [bundlePreview, setBundlePreview] = useState<MasterRouterBundleResult | null>(null);

  const [history, setHistory] = useState<RouterHistoryRow[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [skillPreview, setSkillPreview] = useState<{ title: string; content: string } | null>(null);

  useEffect(() => {
    void (async () => {
      const [stRes, catRes, histRes] = await Promise.all([
        apiRequest<{ ok: boolean; status?: MasterRouterStatus }>("GET", "/api/master-router/status"),
        apiRequest<{ ok: boolean; categories?: Array<{ category: string; count: number }> }>(
          "GET",
          "/api/master-router/categories",
        ),
        apiRequest<{ ok: boolean; history?: RouterHistoryRow[] }>("GET", "/api/master-router/history"),
      ]);
      if (stRes.ok && stRes.data.status) setStatus(stRes.data.status);
      if (catRes.ok && catRes.data.categories) setCategories(catRes.data.categories);
      if (histRes.ok && histRes.data.history) setHistory(histRes.data.history);
    })();
  }, [config.activeWorkspace]);

  // Sync incoming route runs triggered via Ctrl+Shift+M from content script
  useEffect(() => {
    if (tabState.lastRouterRun) {
      setResult(tabState.lastRouterRun.result);
      setQuery(tabState.lastRouterRun.result.query);
      setSelectedSkills(tabState.lastRouterRun.defaultSelection.skills);
      setSelectedAgents(tabState.lastRouterRun.defaultSelection.agents);
    }
  }, [tabState.lastRouterRun?.updatedAt]);

  // Live bundle meter recomputation
  useEffect(() => {
    if (!result) {
      setBundlePreview(null);
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        const res = await apiRequest<{ ok: boolean; bundle?: MasterRouterBundleResult }>(
          "POST",
          "/api/master-router/bundle",
          {
            result,
            selectedSkills,
            selectedAgents,
            mode: bundleMode,
            includeGlobalRules,
            includeWorkspaceRules,
            includeReferences: selectedRefs,
          },
        );
        if (res.ok && res.data.bundle) {
          setBundlePreview(res.data.bundle);
        }
      })();
    }, 150);
    return () => clearTimeout(timer);
  }, [result, selectedSkills, selectedAgents, bundleMode, includeGlobalRules, includeWorkspaceRules, selectedRefs]);

  const handlePullFromGemini = async () => {
    const txt = await getGeminiComposerText();
    if (!txt.trim()) {
      setFeedback("Campo do Gemini vazio ou aba nao encontrada.");
      return;
    }
    setQuery(txt.replace(/(?:^|\s)\/master-router\b/gi, " ").trim());
    setFeedback("Prompt puxado do Gemini.");
  };

  const handleRoute = async () => {
    if (!query.trim()) {
      setFeedback("Escreva uma descricao ou puxe do Gemini.");
      return;
    }
    setLoading(true);
    setFeedback("");
    const res = await apiRequest<{
      ok: boolean;
      result?: MasterRouterResult;
      defaultSelection?: { skills: string[]; agents: string[] };
      error?: { message: string };
    }>("POST", "/api/master-router/route", {
      query: query.trim(),
      ...(category ? { category } : {}),
      minScore,
      top: topN,
    });
    setLoading(false);

    if (!res.ok || !res.data.ok || !res.data.result || !res.data.defaultSelection) {
      setFeedback(res.data.error?.message ?? "Falha ao executar /master-router.");
      return;
    }

    setResult(res.data.result);
    setSelectedSkills(res.data.defaultSelection.skills);
    setSelectedAgents(res.data.defaultSelection.agents);

    const histRes = await apiRequest<{ ok: boolean; history?: RouterHistoryRow[] }>(
      "GET",
      "/api/master-router/history",
    );
    if (histRes.ok && histRes.data.history) setHistory(histRes.data.history);
  };

  const inspectSkillFile = async (title: string, filePath: string) => {
    const res = await apiRequest<{ ok: boolean; data?: { content?: string }; error?: { message: string } }>(
      "GET",
      `/api/skills/read?path=${encodeURIComponent(filePath)}`,
    );
    if (res.ok && res.data.ok && res.data.data?.content) {
      setSkillPreview({ title, content: res.data.data.content });
    } else {
      setFeedback(res.data.error?.message ?? "Nao foi possivel ler arquivo.");
    }
  };

  const handleApplyToGemini = async () => {
    if (!bundlePreview) return;
    const res = await attachToGemini({
      prefixText: bundlePreview.inlinePromptPrefix,
      stripMasterRouter: true,
      attachments: bundlePreview.attachment
        ? [
            {
              filename: bundlePreview.attachment.filename,
              mime: "text/markdown",
              encoding: "utf8",
              content: bundlePreview.attachment.content,
            },
          ]
        : [],
    });
    setFeedback(
      res.ok
        ? `Bundle aplicado no Gemini (${bundlePreview.stats.approxTokens} tokens est.).`
        : res.error ?? "Falha ao enviar para aba do Gemini.",
    );
  };

  const tierBadgeClass = useMemo(() => {
    if (!result) return "";
    if (result.tier === 3) return "border-[#fb7185]/60 text-[#fda4af] bg-[#fb7185]/10";
    if (result.tier === 2) return "border-[#38bdf8]/60 text-[#7dd3fc] bg-[#38bdf8]/10";
    return "border-[#34d399]/60 text-[#6ee7b7] bg-[#34d399]/10";
  }, [result]);

  return (
    <div className="flex flex-col h-full gap-2 overflow-auto pr-0.5">
      {/* Status bar */}
      <div className="flex items-center justify-between gap-2 bg-[#13161c] border border-[#262d3a] rounded px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
          <span className="font-semibold text-[#e6edf3]">/master-router</span>
          <span className="text-[10px] text-[#8b949e] truncate">
            {status?.ready
              ? `${status.counts.entries} skills · ${status.counts.graphNodes} nos`
              : "Verifique script/Python em Config"}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className="p-1 rounded border border-[#262d3a] bg-[#1a1f28] text-[#8b949e] hover:text-white cursor-pointer"
            title="Filtros do grafo"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="p-1 rounded border border-[#262d3a] bg-[#1a1f28] text-[#8b949e] hover:text-white cursor-pointer"
            title="Historico recente"
          >
            <History className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Input box */}
      <div className="flex flex-col gap-1.5 bg-[#13161c] border border-[#262d3a] rounded p-2">
        <textarea
          rows={3}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Descreva a tarefa em PT-BR ou EN (ex: criar autenticacao segura com react e servidor mcp)..."
          className="w-full bg-[#0c0e12] border border-[#262d3a] rounded p-2 text-[11px] text-[#e6edf3] resize-none focus:outline-none focus:border-[#38bdf8]"
        />
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void handlePullFromGemini()}
            className="px-2 py-1 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] text-[#c9d1d9] hover:border-[#38bdf8] cursor-pointer"
          >
            Puxar do Gemini
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleRoute()}
            className="flex items-center gap-1 px-3 py-1 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded text-[11px] font-medium disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-3 h-3" /> {loading ? "Roteando..." : "Rotear"}
          </button>
        </div>

        {showFilters && (
          <div className="grid grid-cols-3 gap-1.5 pt-1.5 border-t border-[#262d3a]">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="col-span-3 bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1 text-[11px] text-[#e6edf3]"
            >
              <option value="">Todas as categorias</option>
              {categories.map((c) => (
                <option key={c.category} value={c.category}>
                  {c.category} ({c.count})
                </option>
              ))}
            </select>
            <label className="flex flex-col gap-0.5 text-[10px] text-[#8b949e]">
              min-score
              <input
                type="number"
                value={minScore}
                onChange={(e) => setMinScore(Number(e.target.value))}
                className="bg-[#0c0e12] border border-[#262d3a] rounded px-1.5 py-0.5 text-[11px] text-[#e6edf3]"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] text-[#8b949e]">
              top (0=tudo)
              <input
                type="number"
                value={topN}
                onChange={(e) => setTopN(Number(e.target.value))}
                className="bg-[#0c0e12] border border-[#262d3a] rounded px-1.5 py-0.5 text-[11px] text-[#e6edf3]"
              />
            </label>
          </div>
        )}
      </div>

      {/* History drawer */}
      {showHistory && history.length > 0 && (
        <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1 max-h-40 overflow-auto">
          <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">Ultimas execucoes</div>
          {history.map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => {
                setResult(h.result);
                setQuery(h.query);
                const def = buildDefaultRouterSelection(h.result);
                setSelectedSkills(def.skills);
                setSelectedAgents(def.agents);
                setShowHistory(false);
              }}
              className="text-left px-2 py-1 rounded bg-[#1a1f28] hover:border-[#38bdf8] border border-transparent text-[11px] flex items-center justify-between gap-2 cursor-pointer"
            >
              <span className="truncate text-[#e6edf3]">{h.query}</span>
              <span className="text-[10px] text-[#7dd3fc] shrink-0">T{h.tier}</span>
            </button>
          ))}
        </div>
      )}

      {/* Results */}
      {result && (
        <>
          <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${tierBadgeClass}`}>
                TIER {result.tier}
              </span>
              <span className="text-[11px] text-[#8b949e]">{result.tier_reason}</span>
              {result.council_and_team_required && (
                <span className="px-1.5 py-0.5 rounded border border-[#fbbf24]/50 text-[#fbbf24] text-[10px]">
                  COUNCIL+TEAM
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {(result.matched_domains.length > 0 ? result.matched_domains : ["geral"]).map((d) => (
                <span
                  key={d}
                  className="px-1.5 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9]"
                >
                  {d}
                </span>
              ))}
            </div>
            <div className="text-[10px] text-[#8b949e] font-mono-code bg-[#0c0e12] border border-[#1f2530] rounded px-2 py-1">
              {result.graphify_status}
            </div>
          </div>

          {/* Core pipeline */}
          <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1">
            <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">
              Core Pipeline ({result.core_pipeline.length})
            </div>
            {result.core_pipeline.map((c) => (
              <div key={c.name} className="bg-[#1a1f28] border border-[#262d3a] rounded p-1.5 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-1.5">
                  <label className="flex items-center gap-1.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedSkills.includes(c.name)}
                      onChange={() => setSelectedSkills((prev) => toggleItemInList(prev, c.name))}
                      className="accent-[#38bdf8]"
                    />
                    <span className="font-mono-code text-[11px] text-[#e6edf3] truncate">/{c.name}</span>
                  </label>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="px-1 py-0.5 rounded bg-[#0c0e12] border border-[#262d3a] text-[10px] text-[#34d399]">
                      {c.read_mode}
                    </span>
                    <button
                      type="button"
                      onClick={() => void inspectSkillFile(`/${c.name}`, c.path)}
                      title="Ver SKILL.md"
                      className="p-0.5 text-[#8b949e] hover:text-white cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {c.card && <p className="text-[10px] text-[#8b949e] leading-snug m-0">{c.card}</p>}
              </div>
            ))}
          </div>

          {/* Domain skills */}
          <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">
                Domain Skills ({result.domain_skills.length})
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setSelectedSkills(selectAllRouterSkills(result))}
                  className="px-1.5 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] cursor-pointer"
                >
                  Todas
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedSkills(selectCardSkillsOnly(result))}
                  className="px-1.5 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] cursor-pointer"
                >
                  So [card]
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedSkills(selectFullReadSkillsOnly(result))}
                  className="px-1.5 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] text-[#c9d1d9] cursor-pointer"
                >
                  So [full-read]
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedSkills([])}
                  className="px-1.5 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[10px] text-[#8b949e] cursor-pointer"
                >
                  Limpar
                </button>
              </div>
            </div>

            {result.domain_skills.map((d) => (
              <div key={d.name} className="bg-[#1a1f28] border border-[#262d3a] rounded p-1.5 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-1.5">
                  <label className="flex items-center gap-1.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedSkills.includes(d.name)}
                      onChange={() => setSelectedSkills((prev) => toggleItemInList(prev, d.name))}
                      className="accent-[#38bdf8]"
                    />
                    <span className="font-mono-code text-[11px] text-[#e6edf3] truncate">/{d.name}</span>
                  </label>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="font-mono-code text-[10px] text-[#7dd3fc]">{d.score}</span>
                    <span
                      className={`px-1 py-0.5 rounded bg-[#0c0e12] border border-[#262d3a] text-[10px] ${
                        d.read_mode === "card" ? "text-[#34d399]" : "text-[#fbbf24]"
                      }`}
                    >
                      {d.read_mode}
                    </span>
                    {d.via_graph && (
                      <span className="px-1 py-0.5 rounded bg-[#0c0e12] border border-[#262d3a] text-[10px] text-[#8b949e]">
                        {d.via_graph}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void inspectSkillFile(`/${d.name}`, d.path)}
                      title="Ver SKILL.md"
                      className="p-0.5 text-[#8b949e] hover:text-white cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {d.card && <p className="text-[10px] text-[#8b949e] leading-snug m-0">{d.card}</p>}
              </div>
            ))}
          </div>

          {/* Agents */}
          {result.agents.length > 0 && (
            <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-1">
              <div className="text-[10px] uppercase tracking-wider text-[#8b949e]">
                Agents ({result.agents.length})
              </div>
              {result.agents.map((ag) => (
                <div
                  key={ag.name}
                  className="flex items-center justify-between gap-2 bg-[#1a1f28] border border-[#262d3a] rounded px-2 py-1"
                >
                  <label className="flex items-center gap-1.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedAgents.includes(ag.name)}
                      onChange={() => setSelectedAgents((prev) => toggleItemInList(prev, ag.name))}
                      className="accent-[#38bdf8]"
                    />
                    <span className="font-mono-code text-[11px] text-[#e6edf3] truncate">{ag.name}</span>
                  </label>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono-code text-[10px] text-[#7dd3fc]">{ag.score}</span>
                    <button
                      type="button"
                      onClick={() => void inspectSkillFile(ag.name, ag.path)}
                      title="Ver agent playbook"
                      className="p-0.5 text-[#8b949e] hover:text-white cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Bundle Options & Cost Meter */}
          <div className="bg-[#13161c] border border-[#262d3a] rounded p-2 flex flex-col gap-2">
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "smart-attach", label: "Anexar .md" },
                  { id: "lazy-mcp", label: "Lazy MCP" },
                  { id: "inline", label: "Inline" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setBundleMode(m.id)}
                  className={`py-1 rounded border text-[11px] cursor-pointer ${
                    bundleMode === m.id
                      ? "bg-[#1a1f28] border-[#38bdf8] text-[#7dd3fc]"
                      : "bg-[#0c0e12] border-[#262d3a] text-[#8b949e]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-3 text-[11px] text-[#c9d1d9]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeGlobalRules}
                  onChange={(e) => setIncludeGlobalRules(e.target.checked)}
                  className="accent-[#38bdf8]"
                />
                AGENTS.md global
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWorkspaceRules}
                  onChange={(e) => setIncludeWorkspaceRules(e.target.checked)}
                  className="accent-[#38bdf8]"
                />
                Regras do workspace
              </label>
            </div>

            {status && status.references.length > 0 && (
              <div className="flex flex-wrap gap-2 text-[10px] text-[#8b949e]">
                {status.references.map((ref) => (
                  <label key={ref.name} className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedRefs.includes(ref.name)}
                      onChange={() => setSelectedRefs((prev) => toggleItemInList(prev, ref.name))}
                      className="accent-[#38bdf8]"
                    />
                    {ref.name}
                  </label>
                ))}
              </div>
            )}

            {bundlePreview && (
              <div className="text-[11px] font-mono-code bg-[#0c0e12] border border-[#262d3a] rounded px-2 py-1.5 text-[#c9d1d9]">
                {bundlePreview.stats.totalChars} chars · ~{bundlePreview.stats.approxTokens} tokens |{" "}
                {bundlePreview.stats.cardCount} card · {bundlePreview.stats.fullReadCount} full ·{" "}
                {bundlePreview.stats.agentCount} agent(s)
                {bundlePreview.stats.truncatedFiles.length > 0 && (
                  <div className="text-[#fbbf24] mt-0.5">
                    Truncados: {bundlePreview.stats.truncatedFiles.join(", ")}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={!bundlePreview}
                onClick={() => void handleApplyToGemini()}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-[#0284c7] hover:bg-[#0369a1] text-white rounded text-[11px] font-medium disabled:opacity-40 cursor-pointer"
              >
                <Send className="w-3 h-3" /> Aplicar no Gemini
              </button>
              <button
                type="button"
                disabled={!bundlePreview}
                onClick={async () => {
                  if (!bundlePreview) return;
                  await navigator.clipboard.writeText(bundlePreview.shortNotice);
                  setFeedback("Aviso curto copiado.");
                }}
                className="flex items-center gap-1 px-2 py-1.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] text-[#e6edf3] cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Aviso curto
              </button>
              <button
                type="button"
                disabled={!bundlePreview}
                onClick={async () => {
                  if (!bundlePreview) return;
                  const full = bundlePreview.attachment
                    ? `${bundlePreview.inlinePromptPrefix}\n\n${bundlePreview.attachment.content}`
                    : bundlePreview.inlinePromptPrefix;
                  await navigator.clipboard.writeText(full);
                  setFeedback("Bundle completo copiado.");
                }}
                className="flex items-center gap-1 px-2 py-1.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] text-[#e6edf3] cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Copiar bundle
              </button>
            </div>
          </div>
        </>
      )}

      {feedback && <div className="text-[11px] text-[#7dd3fc] px-1">{feedback}</div>}

      {/* Modal preview for SKILL.md / agent md */}
      {skillPreview && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3">
          <div className="w-full max-w-lg max-h-[85vh] bg-[#13161c] border border-[#262d3a] rounded flex flex-col">
            <div className="flex items-center justify-between px-3 py-2 border-b border-[#262d3a]">
              <span className="font-mono-code text-[12px] text-[#7dd3fc]">{skillPreview.title}</span>
              <button
                type="button"
                onClick={() => setSkillPreview(null)}
                className="px-2 py-0.5 bg-[#1a1f28] border border-[#262d3a] rounded text-[11px] cursor-pointer"
              >
                Fechar
              </button>
            </div>
            <pre className="p-3 overflow-auto font-mono-code text-[11px] leading-4 text-[#c9d1d9] whitespace-pre-wrap">
              {skillPreview.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
