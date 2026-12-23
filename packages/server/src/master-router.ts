import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  type MasterRouterBundleMode,
  type MasterRouterBundleResult,
  type MasterRouterBundleStats,
  type MasterRouterResult,
  MasterRouterResultSchema,
  type MasterRouterSelection,
  type MasterRouterStatus,
} from "@gemini-local-bridge/shared";
import type { BridgeConfig } from "./config.js";
import { isInsideDir, type AccessPolicy } from "./policy.js";
import type { BridgeStore, RouterHistoryRecord } from "./store.js";

const execFileAsync = promisify(execFile);

export interface RoutedMasterPackage {
  result: MasterRouterResult;
  defaultSelection: MasterRouterSelection;
  historyId?: string;
}

async function fileStatInfo(filePath: string): Promise<{ exists: boolean; fileSizeBytes: number }> {
  if (!filePath) return { exists: false, fileSizeBytes: 0 };
  try {
    const st = await fs.stat(filePath);
    return { exists: st.isFile(), fileSizeBytes: st.isFile() ? st.size : 0 };
  } catch {
    return { exists: false, fileSizeBytes: 0 };
  }
}

function getCatalogPaths(config: BridgeConfig) {
  const guideRoot = config.masterRouter.guideRoot;
  return {
    indexPath: path.join(guideRoot, "catalogo", "CATALOGO_INDEX.json"),
    graphPath: path.join(guideRoot, "catalogo", "SKILL_GRAPH.json"),
    referencesDir: path.join(guideRoot, "master-router", "references"),
  };
}

export async function getMasterRouterStatus(config: BridgeConfig): Promise<MasterRouterStatus> {
  const { indexPath, graphPath, referencesDir } = getCatalogPaths(config);

  const [scriptStat, indexStat, graphStat, agentsStat] = await Promise.all([
    fileStatInfo(config.masterRouter.scriptPath),
    fileStatInfo(indexPath),
    fileStatInfo(graphPath),
    fileStatInfo(config.masterRouter.globalAgentsPath),
  ]);

  let pythonAvailable = false;
  let pythonVersion = "";
  try {
    const { stdout, stderr } = await execFileAsync("py", ["--version"], {
      windowsHide: true,
      timeout: 5000,
    });
    pythonAvailable = true;
    pythonVersion = (stdout || stderr || "").trim();
  } catch {
    pythonAvailable = false;
  }

  const counts = {
    entries: 0,
    agents: 0,
    mcps: 0,
    graphNodes: 0,
    graphEdges: 0,
  };

  if (indexStat.exists) {
    try {
      const idx = JSON.parse(await fs.readFile(indexPath, "utf8")) as {
        entries?: unknown[];
        agents?: unknown[];
        mcp_servers?: unknown[];
      };
      counts.entries = Array.isArray(idx.entries) ? idx.entries.length : 0;
      counts.agents = Array.isArray(idx.agents) ? idx.agents.length : 0;
      counts.mcps = Array.isArray(idx.mcp_servers) ? idx.mcp_servers.length : 0;
    } catch {
      // ignore parse failure in status probe
    }
  }

  if (graphStat.exists) {
    try {
      const grp = JSON.parse(await fs.readFile(graphPath, "utf8")) as {
        nodes?: Record<string, unknown>;
        edges?: unknown[];
      };
      counts.graphNodes = grp.nodes ? Object.keys(grp.nodes).length : 0;
      counts.graphEdges = Array.isArray(grp.edges) ? grp.edges.length : 0;
    } catch {
      // ignore
    }
  }

  const references: Array<{ name: string; path: string }> = [];
  try {
    const items = await fs.readdir(referencesDir, { withFileTypes: true });
    for (const item of items) {
      if (item.isFile() && item.name.endsWith(".md")) {
        references.push({ name: item.name, path: path.join(referencesDir, item.name) });
      }
    }
    references.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    // references dir optional
  }

  return {
    ready: pythonAvailable && scriptStat.exists && indexStat.exists && graphStat.exists,
    pythonAvailable,
    pythonVersion,
    scriptExists: scriptStat.exists,
    indexExists: indexStat.exists,
    graphExists: graphStat.exists,
    globalAgentsExists: agentsStat.exists,
    counts,
    references,
  };
}

export async function getCatalogCategories(
  config: BridgeConfig,
): Promise<Array<{ category: string; count: number }>> {
  const { indexPath } = getCatalogPaths(config);
  try {
    const raw = await fs.readFile(indexPath, "utf8");
    const parsed = JSON.parse(raw) as { entries?: Array<{ category?: string }> };
    const map = new Map<string, number>();
    for (const entry of parsed.entries ?? []) {
      const cat = typeof entry.category === "string" && entry.category.trim() ? entry.category.trim() : "uncategorized";
      map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => a.category.localeCompare(b.category));
  } catch {
    return [];
  }
}

export async function routeMasterQuery(
  config: BridgeConfig,
  store: BridgeStore,
  params: {
    query: string;
    cwd?: string;
    category?: string;
    top?: number;
    minScore?: number;
    saveHistory?: boolean;
  },
): Promise<RoutedMasterPackage> {
  const query = params.query.trim();
  if (!query) {
    throw new Error("A consulta para o /master-router nao pode ser vazia.");
  }

  const scriptPath = config.masterRouter.scriptPath;
  const cwd = params.cwd !== undefined ? params.cwd : config.activeWorkspace;
  const minScore = params.minScore ?? config.masterRouter.defaultMinScore;
  const top = params.top ?? config.masterRouter.defaultTop;

  const args: string[] = ["-X", "utf8", scriptPath, "--json", "--min-score", String(minScore), "--top", String(top)];
  if (cwd && cwd.trim()) {
    args.push("--cwd", cwd.trim());
  }
  if (params.category && params.category.trim()) {
    const cleanCat = params.category.trim();
    if (cleanCat.startsWith("-")) {
      throw new Error("Categoria invalida.");
    }
    args.push("--category", cleanCat);
  }
  args.push("--", query);

  let stdoutText = "";
  try {
    const { stdout } = await execFileAsync("py", args, {
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
    });
    stdoutText = stdout;
  } catch (err) {
    const e = err as { message?: string; stderr?: string };
    const detail = (e.stderr || e.message || "Falha ao executar route_lookup.py").trim();
    throw new Error(`Erro no route_lookup.py: ${detail}`);
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(stdoutText);
  } catch {
    throw new Error("Saida invalida (nao JSON) de route_lookup.py.");
  }

  const parsed = MasterRouterResultSchema.parse(rawJson);

  // Enrich with stat only (never read [card] SKILL.md bodies!)
  const [coreEnriched, domainEnriched, agentsEnriched] = await Promise.all([
    Promise.all(
      parsed.core_pipeline.map(async (item) => ({
        ...item,
        ...(await fileStatInfo(item.path)),
      })),
    ),
    Promise.all(
      parsed.domain_skills.map(async (item) => ({
        ...item,
        ...(await fileStatInfo(item.path)),
      })),
    ),
    Promise.all(
      parsed.agents.map(async (item) => ({
        ...item,
        ...(await fileStatInfo(item.path)),
      })),
    ),
  ]);

  const result: MasterRouterResult = {
    ...parsed,
    core_pipeline: coreEnriched,
    domain_skills: domainEnriched,
    agents: agentsEnriched,
  };

  const agentCap = result.tier === 1 ? 0 : result.tier === 2 ? 2 : 5;
  const defaultSelection: MasterRouterSelection = {
    skills: [
      ...result.core_pipeline.map((c) => c.name),
      ...result.domain_skills.map((d) => d.name),
    ],
    agents: result.agents.slice(0, agentCap).map((a) => a.name),
  };

  let historyId: string | undefined;
  if (params.saveHistory !== false) {
    const rec = store.saveRouterRun(cwd || "", result);
    historyId = rec.id;
  }

  return {
    result,
    defaultSelection,
    historyId,
  };
}

function clipTextWithNote(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, limit)}\n\n... [truncado em ${limit} de ${text.length} chars; use read_skill com startLine/endLine se precisar do restante]`,
    truncated: true,
  };
}

export async function buildMasterRouterBundle(
  config: BridgeConfig,
  policy: AccessPolicy,
  params: {
    result: MasterRouterResult;
    selectedSkills?: string[];
    selectedAgents?: string[];
    mode?: MasterRouterBundleMode;
    includeGlobalRules?: boolean;
    includeWorkspaceRules?: boolean;
    includeReferences?: string[];
  },
): Promise<MasterRouterBundleResult> {
  const mode: MasterRouterBundleMode = params.mode ?? config.masterRouter.defaultBundleMode;
  const res = params.result;

  const selectedSkillSet = params.selectedSkills
    ? new Set(params.selectedSkills.map((s) => s.toLowerCase()))
    : new Set([
        ...res.core_pipeline.map((c) => c.name.toLowerCase()),
        ...res.domain_skills.map((d) => d.name.toLowerCase()),
      ]);

  const defaultAgentCap = res.tier === 1 ? 0 : res.tier === 2 ? 2 : 5;
  const selectedAgentSet = params.selectedAgents
    ? new Set(params.selectedAgents.map((a) => a.toLowerCase()))
    : new Set(res.agents.slice(0, defaultAgentCap).map((a) => a.name.toLowerCase()));

  const chosenCore = res.core_pipeline.filter((c) => selectedSkillSet.has(c.name.toLowerCase()));
  const chosenDomain = res.domain_skills.filter((d) => selectedSkillSet.has(d.name.toLowerCase()));
  const chosenAgents = res.agents.filter((a) => selectedAgentSet.has(a.name.toLowerCase()));

  const allChosenNames = [...chosenCore.map((c) => `/${c.name}`), ...chosenDomain.map((d) => `/${d.name}`)];
  const shortNotice = `[master-router | Tier ${res.tier}] Ativando: ${allChosenNames.join(", ") || "(nenhuma skill selecionada)"}`;

  const cardItems: Array<{ kind: "core" | "domain"; name: string; card: string; meta: string }> = [];
  const fullItems: Array<{ kind: "core" | "domain"; name: string; path: string; meta: string }> = [];

  for (const c of chosenCore) {
    if (c.read_mode === "card") {
      cardItems.push({ kind: "core", name: c.name, card: c.card, meta: "core|card" });
    } else {
      fullItems.push({ kind: "core", name: c.name, path: c.path, meta: "core|full-read" });
    }
  }
  for (const d of chosenDomain) {
    const via = d.via_graph ? ` via:${d.via_graph}` : "";
    if (d.read_mode === "card") {
      cardItems.push({ kind: "domain", name: d.name, card: d.card, meta: `${d.score}|card${via}` });
    } else {
      fullItems.push({ kind: "domain", name: d.name, path: d.path, meta: `${d.score}|full-read${via}` });
    }
  }

  const perItem: MasterRouterBundleStats["perItem"] = [];
  const truncatedFiles: string[] = [];

  const headerLines: string[] = [
    shortNotice,
    `Escopo: Tier ${res.tier} (${res.tier_reason}) | Council+Team: ${res.council_and_team_required ? "SIM" : "NAO"} | Dominios: ${res.matched_domains.join(", ") || "geral"}`,
    `Graphify: ${res.graphify_status || "N/A"} (REGRA: nunca rode /graphify sozinho)`,
  ];

  if (cardItems.length > 0) {
    headerLines.push("", "SKILLS [card] (aplicar direto pelo micro-card, NAO chamar read_skill):");
    for (const item of cardItems) {
      const line = `- /${item.name} [${item.meta}]: ${item.card}`;
      headerLines.push(line);
      perItem.push({ name: item.name, kind: item.kind, readMode: "card", chars: line.length });
    }
  }

  const fullSections: string[] = [];
  let totalBundleBudget = config.masterRouter.maxTotalBundleChars;
  const perFileMax = config.masterRouter.maxCharsPerFullSkill;

  const readBounded = async (
    label: string,
    kind: MasterRouterBundleStats["perItem"][number]["kind"],
    filePath: string,
    heading: string,
  ) => {
    if (totalBundleBudget <= 200) {
      truncatedFiles.push(`${label} (limite total do bundle atingido)`);
      return;
    }
    const canonical = await policy.assertAccess(filePath, "read");
    const raw = await fs.readFile(canonical, "utf8");
    const allowed = Math.min(perFileMax, totalBundleBudget);
    const clipped = clipTextWithNote(raw, allowed);
    if (clipped.truncated) {
      truncatedFiles.push(label);
    }
    const section = `${heading}\nPath: ${canonical}\n\n${clipped.text}`;
    fullSections.push(section);
    totalBundleBudget = Math.max(0, totalBundleBudget - section.length);
    perItem.push({ name: label, kind, readMode: "full-read", chars: section.length });
  };

  if (mode === "lazy-mcp") {
    if (fullItems.length > 0) {
      headerLines.push("", "SKILLS [full-read] (leia sob demanda via read_skill antes de editar):");
      for (const item of fullItems) {
        const line = `- /${item.name} [${item.meta}] -> ${item.path}`;
        headerLines.push(line);
        perItem.push({ name: item.name, kind: item.kind, readMode: "full-read(path)", chars: line.length });
      }
    }
    if (chosenAgents.length > 0) {
      headerLines.push("", "AGENTES RECOMENDADOS (leia via read_skill se precisar da persona):");
      for (const ag of chosenAgents) {
        const line = `- ${ag.name} [${ag.score}] -> ${ag.path}`;
        headerLines.push(line);
        perItem.push({ name: ag.name, kind: "agent", readMode: "path", chars: line.length });
      }
    }
  } else {
    for (const item of fullItems) {
      try {
        await readBounded(item.name, item.kind, item.path, `## Skill /${item.name} [${item.meta}]`);
      } catch (err) {
        fullSections.push(`## Skill /${item.name}\n[Indisponivel: ${(err as Error).message}]`);
      }
    }
    for (const ag of chosenAgents) {
      try {
        await readBounded(ag.name, "agent", ag.path, `## Agent ${ag.name} [score ${ag.score}]`);
      } catch (err) {
        fullSections.push(`## Agent ${ag.name}\n[Indisponivel: ${(err as Error).message}]`);
      }
    }
  }

  if (params.includeGlobalRules && config.masterRouter.globalAgentsPath) {
    try {
      await readBounded(
        "AGENTS.md (global)",
        "rules",
        config.masterRouter.globalAgentsPath,
        "## Regras Globais (AGENTS.md)",
      );
    } catch {
      // optional global rules
    }
  }

  if (params.includeWorkspaceRules && config.activeWorkspace) {
    for (const fname of ["AGENTS.md", "GEMINI.md"]) {
      const candidate = path.join(config.activeWorkspace, fname);
      try {
        const st = await fs.stat(candidate);
        if (st.isFile()) {
          await readBounded(`${fname} (workspace)`, "rules", candidate, `## Regras do Workspace (${fname})`);
        }
      } catch {
        // skip missing
      }
    }
  }

  if (params.includeReferences && params.includeReferences.length > 0) {
    const { referencesDir } = getCatalogPaths(config);
    for (const refName of params.includeReferences) {
      const cleanName = path.basename(refName);
      const refPath = path.resolve(referencesDir, cleanName);
      if (!isInsideDir(refPath, referencesDir)) {
        continue;
      }
      try {
        await readBounded(cleanName, "reference", refPath, `## Master-Router Reference: ${cleanName}`);
      } catch {
        // skip unreadable
      }
    }
  }

  const headerText = headerLines.join("\n");
  const fullBody = fullSections.join("\n\n---\n\n");

  let inlinePromptPrefix = headerText;
  let attachment: MasterRouterBundleResult["attachment"] = null;

  if (mode === "smart-attach") {
    if (fullBody.trim()) {
      const packContent = `# Master Router Pack\n\nQuery: ${res.query}\n${shortNotice}\n\n${fullBody}\n`;
      attachment = {
        filename: "master-router-pack.md",
        content: packContent,
        bytes: Buffer.byteLength(packContent, "utf8"),
      };
      const manifestNames = [
        ...fullItems.map((f) => `/${f.name}`),
        ...chosenAgents.map((a) => `agent:${a.name}`),
      ];
      inlinePromptPrefix = `${headerText}\n\n[Anexo master-router-pack.md incluido com full-read/agentes: ${manifestNames.join(", ") || "regras/referencias"}]`;
    }
  } else if (mode === "inline") {
    inlinePromptPrefix = fullBody.trim() ? `${headerText}\n\n${fullBody}` : headerText;
  }

  const totalChars = inlinePromptPrefix.length + (attachment?.content.length ?? 0);
  return {
    inlinePromptPrefix,
    shortNotice,
    attachment,
    stats: {
      totalChars,
      approxTokens: Math.ceil(totalChars / 4),
      cardCount: cardItems.length,
      fullReadCount: fullItems.length,
      agentCount: chosenAgents.length,
      truncatedFiles,
      perItem,
    },
  };
}

export function getRouterHistory(
  store: BridgeStore,
  workspace: string,
  limit = 15,
): RouterHistoryRecord[] {
  return store.listRouterHistory(workspace, limit);
}
