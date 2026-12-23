import {
  assessCommandRisk,
  buildGemSystemPrompt,
  computeCallKey,
  extractPromptDirectives,
  formatMcpResult,
  parseMcpCallBlock,
  // @mr-only:start
  type MasterRouterBundleResult,
  type MasterRouterResult,
  type MasterRouterSelection,
  // @mr-only:end
  type PolicyBlockInfo,
} from "@gemini-local-bridge/shared";
import {
  EXECUTION_MODE_META,
  MEGA_TURBO_WARNING,
  enforceMegaTurboAcceptance,
  nextExecutionMode,
  resolveExecutionMode,
  shouldAutoExecuteTool,
} from "../shared/execution-mode.js";
import {
  DEFAULT_EXTENSION_SETTINGS,
  type ExtensionSettings,
  type QueuedMcpCall,
  type SerializableAttachment,
} from "../shared/types.js";
import {
  appendComposerText,
  attachFiles,
  clickSend,
  extractCodeBlocksFromElement,
  findComposer,
  findSendButton,
  getComposerText,
  getResponseContainers,
  isGenerating,
  prependComposerText,
  runDomDiagnostics,
  setComposerText,
} from "./gemini-adapter.js";

let settings: ExtensionSettings = { ...DEFAULT_EXTENSION_SETTINGS };
const callQueue = new Map<string, QueuedMcpCall>();
const seenCallKeys = new Set<string>();
const mountedCards = new Map<string, HTMLElement>();
let autoTurnsUsed = 0;
let isAutoRunning = false;
let autoCancelled = false;
let isInternalAutoSend = false;
let autoSendTimer: number | null = null;
let scanTimer: number | null = null;
let pendingAllowAuto = false;
// @mr-only:start
let lastRouterPreview: {
  result: MasterRouterResult;
  selection: MasterRouterSelection;
} | null = null;
// @mr-only:end

function triggerAutoSend() {
  isInternalAutoSend = true;
  try {
    clickSend();
  } finally {
    isInternalAutoSend = false;
  }
}

function mergeComposerText(opts: {
  prefixText?: string;
  inlineText?: string;
  // @mr-only:start
  stripMasterRouter?: boolean;
  // @mr-only:end
}) {
  let base = getComposerText();
  // @mr-only:start
  if (opts.stripMasterRouter) {
    base = base.replace(/(?:^|\s)\/master-router\b/gi, " ");
  }
  // @mr-only:end
  const parts = [opts.prefixText?.trim(), base.trim(), opts.inlineText?.trim()].filter(
    (p): p is string => Boolean(p && p.length > 0),
  );
  // @mr-only:start
  if (parts.length > 0 || opts.stripMasterRouter) {
    setComposerText(parts.join("\n\n"));
  }
  // @mr-only:end
  // @mr-core: if (parts.length > 0) { setComposerText(parts.join("\n\n")); }
}

// --- Background helpers ---

async function bgMessage<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(payload) as Promise<T>;
}

async function apiRequest<T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: T }> {
  return bgMessage({ type: "API_REQUEST", method, path, body });
}

async function refreshSettings() {
  const res = await bgMessage<{ ok: boolean; settings?: ExtensionSettings }>({ type: "GET_SETTINGS" });
  if (res.ok && res.settings) {
    const megaAccepted = res.settings.megaTurboAccepted === true;
    settings = {
      ...DEFAULT_EXTENSION_SETTINGS,
      ...res.settings,
      megaTurboAccepted: megaAccepted,
      executionMode: enforceMegaTurboAcceptance(resolveExecutionMode(res.settings), megaAccepted),
    };
    updateBarBadges();
  }
}

function syncQueueToBackground() {
  const calls = Array.from(callQueue.values());
  void bgMessage({ type: "SYNC_TAB_CALLS", calls, autoTurnsUsed, isAutoRunning });
  updateBarBadges();
}

// --- Shadow DOM HUD & Floating Bar (strictly createElement + textContent, zero innerHTML) ---

const hudHost = document.createElement("div");
hudHost.id = "glb-floating-hud-host";
const hudShadow = hudHost.attachShadow({ mode: "closed" });

const hudStyle = document.createElement("style");
hudStyle.textContent = `
  :host { all: initial; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; }
  .wrap { position: fixed; right: 16px; bottom: 16px; z-index: 2147483640; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
  .bar { display: flex; align-items: center; gap: 6px; padding: 6px 8px; background: #0c0e12; border: 1px solid #262d3a; border-radius: 6px; box-shadow: 0 8px 24px rgba(0,0,0,.45); color: #e6edf3; font-size: 12px; }
  .btn { background: #161b22; color: #e6edf3; border: 1px solid #2b3342; border-radius: 4px; padding: 4px 8px; font-size: 11px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
  .btn:hover { background: #1e2530; border-color: #38bdf8; }
  .btn-accent { border-color: #0284c7; color: #7dd3fc; }
  .btn-auto { border-color: #10b981; color: #6ee7b7; }
  .btn-turbo { border-color: #f59e0b; color: #fbbf24; }
  .btn-mega { background: #4c0519; border-color: #f43f5e; color: #fecdd3; font-weight: 700; }
  .btn-mega:hover { background: #6b0724; border-color: #fb7185; }
  .btn-danger { border-color: #e11d48; color: #fda4af; }
  .btn:disabled { opacity: 0.4; cursor: not-allowed; }
  .badge { background: #0284c7; color: #fff; border-radius: 3px; padding: 0 5px; font-size: 10px; font-weight: 700; }
  .card { width: 360px; max-width: calc(100vw - 32px); background: #0c0e12; border: 1px solid #262d3a; border-radius: 6px; padding: 10px; color: #e6edf3; font-size: 12px; box-shadow: 0 10px 28px rgba(0,0,0,.55); }
  .card-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; font-weight: 600; color: #7dd3fc; }
  .card-sub { color: #8b949e; font-size: 11px; margin-bottom: 8px; line-height: 1.4; word-break: break-word; }
  .card-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .modal-backdrop { position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.75); display: flex; align-items: center; justify-content: center; padding: 16px; }
  .modal { width: 420px; max-width: calc(100vw - 32px); background: #0c0e12; border: 1px solid #f43f5e; border-radius: 6px; padding: 14px; color: #e6edf3; font-size: 12px; box-shadow: 0 16px 40px rgba(0,0,0,.65); display: flex; flex-direction: column; gap: 10px; }
  .modal-title { font-size: 13px; font-weight: 700; color: #fda4af; }
  .modal-list { margin: 0; padding-left: 18px; color: #c9d1d9; font-size: 11px; line-height: 1.45; display: flex; flex-direction: column; gap: 5px; }
  .modal-check { display: flex; align-items: flex-start; gap: 8px; font-size: 11px; color: #e6edf3; line-height: 1.4; cursor: pointer; background: #13161c; border: 1px solid #262d3a; border-radius: 4px; padding: 8px; }
  .hidden { display: none !important; }
`;
hudShadow.appendChild(hudStyle);

const hudWrap = document.createElement("div");
hudWrap.className = "wrap";
hudShadow.appendChild(hudWrap);

const modalSlot = document.createElement("div");
hudShadow.appendChild(modalSlot);

const toastSlot = document.createElement("div");
hudWrap.appendChild(toastSlot);

const barEl = document.createElement("div");
barEl.className = "bar";

function makeBarButton(label: string, title: string, cls = "btn"): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.title = title;
  b.textContent = label;
  return b;
}

const btnReadPaths = makeBarButton("Ler caminhos", "Extrair caminhos do prompt e anexar (Ctrl+Shift+L)");
// @mr-only:start
const btnRouter = makeBarButton("/master-router", "Rotear prompt no /master-router (Ctrl+Shift+M)", "btn btn-accent");
const btnMcpMode = makeBarButton("Modo MCP", "Inserir ou copiar protocolo MCP + /master-router");
// @mr-only:end
// @mr-core: const btnMcpMode = makeBarButton("Modo MCP", "Inserir ou copiar protocolo MCP");
const btnMode = makeBarButton("Review", EXECUTION_MODE_META["request-review"].description);
const btnPanel = makeBarButton("Painel", "Abrir Side Panel IDE");
const panelBadge = document.createElement("span");
panelBadge.className = "badge hidden";
btnPanel.appendChild(panelBadge);

const btnStopAuto = makeBarButton("Parar auto", "Parar execucao automatica", "btn btn-danger hidden");
const btnToggleBar = makeBarButton("_", "Minimizar/expandir barra");

// @mr-only:start
barEl.append(btnReadPaths, btnRouter, btnMcpMode, btnMode, btnPanel, btnStopAuto, btnToggleBar);
// @mr-only:end
// @mr-core: barEl.append(btnReadPaths, btnMcpMode, btnMode, btnPanel, btnStopAuto, btnToggleBar);
hudWrap.appendChild(barEl);

let barCollapsed = false;
btnToggleBar.addEventListener("click", () => {
  barCollapsed = !barCollapsed;
  // @mr-only:start
  for (const el of [btnReadPaths, btnRouter, btnMcpMode]) {
    el.classList.toggle("hidden", barCollapsed);
  }
  // @mr-only:end
  // @mr-core: for (const el of [btnReadPaths, btnMcpMode]) { el.classList.toggle("hidden", barCollapsed); }
  btnToggleBar.textContent = barCollapsed ? "+" : "_";
});

function updateBarBadges() {
  const pendingCount = Array.from(callQueue.values()).filter((c) => c.status === "pending").length;
  panelBadge.textContent = String(pendingCount);
  panelBadge.classList.toggle("hidden", pendingCount === 0);
  btnStopAuto.classList.toggle("hidden", !isAutoRunning && autoTurnsUsed === 0 && autoSendTimer === null);

  const mode = settings.executionMode;
  const meta = EXECUTION_MODE_META[mode];
  btnMode.textContent = meta.shortLabel;
  btnMode.title = `${meta.label}: ${meta.description} (clique para alternar)`;
  btnMode.className =
    mode === "mega-turbo"
      ? "btn btn-mega"
      : mode === "turbo"
        ? "btn btn-turbo"
        : mode === "auto-approve"
          ? "btn btn-auto"
          : "btn";
}

function openMegaTurboConfirmModal(onAccept: () => void, onBackToReview: () => void) {
  modalSlot.replaceChildren();

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");

  const title = document.createElement("div");
  title.className = "modal-title";
  title.textContent = MEGA_TURBO_WARNING.title;

  const lead = document.createElement("div");
  lead.className = "card-sub";
  lead.textContent = MEGA_TURBO_WARNING.lead;

  const list = document.createElement("ul");
  list.className = "modal-list";
  for (const itemText of MEGA_TURBO_WARNING.bullets) {
    const li = document.createElement("li");
    li.textContent = itemText;
    list.appendChild(li);
  }

  const checkLabel = document.createElement("label");
  checkLabel.className = "modal-check";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  const checkSpan = document.createElement("span");
  checkSpan.textContent = MEGA_TURBO_WARNING.checkboxLabel;
  checkLabel.append(checkbox, checkSpan);

  const actions = document.createElement("div");
  actions.className = "card-actions";

  const confirmBtn = makeBarButton(MEGA_TURBO_WARNING.confirmLabel, MEGA_TURBO_WARNING.confirmLabel, "btn btn-mega");
  confirmBtn.disabled = true;
  const reviewBtn = makeBarButton(MEGA_TURBO_WARNING.fallbackReviewLabel, MEGA_TURBO_WARNING.fallbackReviewLabel);
  const cancelBtn = makeBarButton(MEGA_TURBO_WARNING.cancelLabel, MEGA_TURBO_WARNING.cancelLabel);

  const closeModal = () => {
    document.removeEventListener("keydown", onEsc, true);
    modalSlot.replaceChildren();
  };

  const onEsc = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeModal();
    }
  };
  document.addEventListener("keydown", onEsc, true);

  checkbox.addEventListener("change", () => {
    confirmBtn.disabled = !checkbox.checked;
  });

  confirmBtn.addEventListener("click", () => {
    if (!checkbox.checked) return;
    closeModal();
    onAccept();
  });

  reviewBtn.addEventListener("click", () => {
    closeModal();
    onBackToReview();
  });

  cancelBtn.addEventListener("click", () => {
    closeModal();
  });

  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) {
      closeModal();
    }
  });

  actions.append(confirmBtn, reviewBtn, cancelBtn);
  modal.append(title, lead, list, checkLabel, actions);
  backdrop.appendChild(modal);
  modalSlot.appendChild(backdrop);
}

function showHudToast(title: string, detail: string, actions: Array<{ label: string; cls?: string; onClick: () => void }> = []) {
  toastSlot.replaceChildren();
  const card = document.createElement("div");
  card.className = "card";

  const head = document.createElement("div");
  head.className = "card-head";
  const t = document.createElement("span");
  t.textContent = title;
  const closeBtn = makeBarButton("Fechar", "Fechar aviso");
  closeBtn.addEventListener("click", () => toastSlot.replaceChildren());
  head.append(t, closeBtn);

  const sub = document.createElement("div");
  sub.className = "card-sub";
  sub.textContent = detail;

  card.append(head, sub);
  if (actions.length > 0) {
    const row = document.createElement("div");
    row.className = "card-actions";
    for (const act of actions) {
      const btn = makeBarButton(act.label, act.label, act.cls ?? "btn");
      btn.addEventListener("click", act.onClick);
      row.appendChild(btn);
    }
    card.appendChild(row);
  }
  toastSlot.appendChild(card);
}

// --- Path prompt actions ---

async function resolvePathsInComposer(grantOverrides: Map<string, string> = new Map()) {
  const text = getComposerText();
  const directives = extractPromptDirectives(text);
  if (directives.paths.length === 0) {
    showHudToast("Nenhum caminho detectado", "Digite @arquivo, pasta ou C:\\caminho\\arquivo.ts no prompt.");
    return;
  }

  const items = directives.paths.map((p) => ({
    path: p.path,
    startLine: p.startLine,
    endLine: p.endLine,
    grantId: grantOverrides.get(p.path),
  }));

  const mode = settings.injectMode === "inline" ? "inline" : "attach";
  const res = await apiRequest<{
    ok: boolean;
    attachments?: Array<SerializableAttachment & { bytes: number; sourcePath: string }>;
    inlineText?: string;
    includedFiles?: Array<{ path: string; bytes: number }>;
    skipped?: Array<{ path: string; reason: string }>;
    policyBlocks?: PolicyBlockInfo[];
    error?: { message?: string };
  }>("POST", "/api/files/bundle", { items, mode });

  if (!res.ok || !res.data.ok) {
    showHudToast("Erro ao ler caminhos", res.data.error?.message ?? `HTTP ${res.status}`);
    return;
  }

  const attachments = res.data.attachments ?? [];
  const inlineText = res.data.inlineText ?? "";
  const policyBlocks = res.data.policyBlocks ?? [];

  let attachNotice = "";
  if (attachments.length > 0) {
    const attResult = await attachFiles(attachments);
    attachNotice = attResult.ok
      ? `Anexados ${attachments.length} item(ns) (${attResult.method}).`
      : attResult.reason ?? "Anexo em fallback.";
  }
  if (inlineText.trim()) {
    appendComposerText(inlineText);
    attachNotice = `${attachNotice} Texto inline inserido.`.trim();
  }

  if (policyBlocks.length > 0) {
    const first = policyBlocks[0]!;
    const actions: Array<{ label: string; cls?: string; onClick: () => void }> = [];
    if (first.code !== "HARD_BLOCKED") {
      actions.push({
        label: "Autorizar leitura desta vez",
        cls: "btn btn-accent",
        onClick: async () => {
          const g = await apiRequest<{ ok: boolean; grantId?: string }>("POST", "/api/grants/once", {
            path: first.canonicalPath ?? first.requestedPath,
            op: "read",
            allowSensitive: first.code === "SENSITIVE_PATH",
          });
          if (g.ok && g.data.grantId) {
            grantOverrides.set(first.requestedPath, g.data.grantId);
            await resolvePathsInComposer(grantOverrides);
          }
        },
      });
      if (first.code === "OUTSIDE_WORKSPACE" && first.parentDir) {
        actions.push({
          label: "Adicionar pasta permitida",
          onClick: async () => {
            const cfgRes = await apiRequest<{ ok: boolean; config?: { allowedRoots: string[] } }>("GET", "/api/config");
            const prev = cfgRes.data.config?.allowedRoots ?? [];
            await apiRequest("PATCH", "/api/config", { allowedRoots: [...prev, first.parentDir!] });
            await resolvePathsInComposer(grantOverrides);
          },
        });
      }
    }
    showHudToast(`Bloqueio de politica (${first.code})`, `${first.message}\n${attachNotice}`, actions);
    return;
  }

  showHudToast(
    "Caminhos processados",
    `${res.data.includedFiles?.length ?? 0} arquivo(s) lido(s). ${attachNotice}`.trim(),
  );
}

// @mr-only:start
async function applyRouterBundleToGemini(
  result: MasterRouterResult,
  selection: MasterRouterSelection,
  stripSlashCommand = true,
) {
  const res = await apiRequest<{ ok: boolean; bundle?: MasterRouterBundleResult; error?: { message?: string } }>(
    "POST",
    "/api/master-router/bundle",
    {
      result,
      selectedSkills: selection.skills,
      selectedAgents: selection.agents,
      mode: settings.routerBundleMode,
      includeGlobalRules: settings.includeGlobalRules,
      includeWorkspaceRules: settings.includeWorkspaceRules,
    },
  );

  if (!res.ok || !res.data.ok || !res.data.bundle) {
    showHudToast("Falha ao montar bundle", res.data.error?.message ?? `HTTP ${res.status}`);
    return false;
  }

  const bundle = res.data.bundle;
  mergeComposerText({
    prefixText: bundle.inlinePromptPrefix,
    stripMasterRouter: stripSlashCommand,
  });

  if (bundle.attachment) {
    const att = await attachFiles([
      {
        filename: bundle.attachment.filename,
        mime: "text/markdown",
        encoding: "utf8",
        content: bundle.attachment.content,
      },
    ]);
    showHudToast(
      "Bundle /master-router aplicado",
      `${bundle.shortNotice}\n~${bundle.stats.approxTokens} tokens | Anexo: ${att.ok ? bundle.attachment.filename : att.reason}`,
    );
  } else {
    showHudToast("Bundle /master-router aplicado", `${bundle.shortNotice}\n~${bundle.stats.approxTokens} tokens.`);
  }
  return true;
}

async function runMasterRouterFromComposer(autoApply = false): Promise<boolean> {
  const rawPrompt = getComposerText().trim();
  const directives = extractPromptDirectives(rawPrompt);
  const query = directives.masterRouter?.query || rawPrompt;
  if (!query) {
    showHudToast("Prompt vazio", "Digite sua tarefa ou /master-router <descricao> no campo do Gemini.");
    return false;
  }

  const res = await apiRequest<{
    ok: boolean;
    result?: MasterRouterResult;
    defaultSelection?: MasterRouterSelection;
    error?: { message?: string };
  }>("POST", "/api/master-router/route", { query });

  if (!res.ok || !res.data.ok || !res.data.result || !res.data.defaultSelection) {
    showHudToast("Erro no /master-router", res.data.error?.message ?? `HTTP ${res.status}`);
    return false;
  }

  lastRouterPreview = {
    result: res.data.result,
    selection: res.data.defaultSelection,
  };

  void bgMessage({
    type: "SET_ROUTER_RESULT",
    result: res.data.result,
    defaultSelection: res.data.defaultSelection,
  });

  if (autoApply) {
    return applyRouterBundleToGemini(res.data.result, res.data.defaultSelection, true);
  }

  const r = res.data.result;
  const cardCount =
    r.core_pipeline.filter((c) => c.read_mode === "card").length +
    r.domain_skills.filter((d) => d.read_mode === "card").length;
  const fullCount =
    r.core_pipeline.filter((c) => c.read_mode !== "card").length +
    r.domain_skills.filter((d) => d.read_mode !== "card").length;

  showHudToast(
    `[master-router | Tier ${r.tier}]`,
    `Dominios: ${r.matched_domains.join(", ") || "geral"} | ${cardCount} cards, ${fullCount} full-read, ${res.data.defaultSelection.agents.length} agente(s).`,
    [
      {
        label: "Aplicar pack",
        cls: "btn btn-accent",
        onClick: async () => {
          if (lastRouterPreview) {
            await applyRouterBundleToGemini(lastRouterPreview.result, lastRouterPreview.selection, true);
          }
        },
      },
      {
        label: "Personalizar no painel",
        onClick: () => {
          void bgMessage({ type: "OPEN_SIDEPANEL" });
        },
      },
    ],
  );
  return true;
}
// @mr-only:end

btnReadPaths.addEventListener("click", () => void resolvePathsInComposer());
// @mr-only:start
btnRouter.addEventListener("click", () => void runMasterRouterFromComposer(false));
// @mr-only:end
btnMcpMode.addEventListener("click", async () => {
  const cfgRes = await apiRequest<{ ok: boolean; config?: { activeWorkspace: string } }>("GET", "/api/config");
  const ws = cfgRes.data.config?.activeWorkspace ?? "";
  const prompt = buildGemSystemPrompt({
    workspace: ws,
    // @mr-only:start
    includeMasterRouter: true,
    // @mr-only:end
    includeGlobalRulesHint: true,
  });
  prependComposerText(prompt);
  // @mr-only:start
  showHudToast("Protocolo MCP + /master-router inserido", "Instrucoes injetadas no campo de prompt.");
  // @mr-only:end
  // @mr-core: showHudToast("Protocolo MCP inserido", "Instrucoes injetadas no campo de prompt.");
});
btnMode.addEventListener("click", () => {
  const next = nextExecutionMode(settings.executionMode);
  if (next === "mega-turbo") {
    openMegaTurboConfirmModal(
      () => {
        settings = { ...settings, executionMode: "mega-turbo", megaTurboAccepted: true };
        updateBarBadges();
        void bgMessage({
          type: "SET_SETTINGS",
          patch: { executionMode: "mega-turbo", megaTurboAccepted: true },
        });
        const meta = EXECUTION_MODE_META["mega-turbo"];
        showHudToast(`Modo: ${meta.label}`, meta.description);
      },
      () => {
        settings = { ...settings, executionMode: "request-review" };
        updateBarBadges();
        void bgMessage({ type: "SET_SETTINGS", patch: { executionMode: "request-review" } });
        const meta = EXECUTION_MODE_META["request-review"];
        showHudToast(`Modo: ${meta.label}`, meta.description);
      },
    );
    return;
  }
  settings = { ...settings, executionMode: next };
  updateBarBadges();
  void bgMessage({ type: "SET_SETTINGS", patch: { executionMode: next } });
  const meta = EXECUTION_MODE_META[next];
  showHudToast(`Modo: ${meta.label}`, meta.description);
});
btnPanel.addEventListener("click", () => void bgMessage({ type: "OPEN_SIDEPANEL" }));
btnStopAuto.addEventListener("click", () => {
  autoCancelled = true;
  isAutoRunning = false;
  autoTurnsUsed = 0;
  if (autoSendTimer !== null) {
    clearTimeout(autoSendTimer);
    autoSendTimer = null;
  }
  syncQueueToBackground();
  showHudToast("Auto-loop interrompido", "Execucao automatica cancelada e contador zerado.");
});

// Reset auto-turn budget when user manually sends a new prompt
document.addEventListener(
  "click",
  (ev) => {
    if (isInternalAutoSend) return;
    const sendBtn = findSendButton();
    if (sendBtn && ev.target instanceof Node && sendBtn.contains(ev.target)) {
      autoTurnsUsed = 0;
      autoCancelled = false;
      syncQueueToBackground();
    }
  },
  true,
);

// Shortcuts: Ctrl+Shift+L (read paths) + Enter handler
document.addEventListener(
  "keydown",
  (ev) => {
    if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "l") {
      ev.preventDefault();
      void resolvePathsInComposer();
      return;
    }
    // @mr-only:start
    if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "m") {
      ev.preventDefault();
      void runMasterRouterFromComposer(false);
      return;
    }
    // @mr-only:end
    if (
      ev.key === "Enter" &&
      !ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.altKey
    ) {
      const comp = findComposer();
      if (!comp || (document.activeElement !== comp && !comp.contains(document.activeElement))) {
        return;
      }
      // @mr-only:start
      const txt = getComposerText().trim();
      if (settings.autoRouteSlashOnSend && /^\/master-router\b/i.test(txt)) {
        ev.preventDefault();
        ev.stopPropagation();
        void runMasterRouterFromComposer(true);
        return;
      }
      // @mr-only:end
      autoTurnsUsed = 0;
      autoCancelled = false;
      syncQueueToBackground();
    }
  },
  true,
);

// --- Inline Shadow DOM mcp-call Cards ---

function buildCallCardShadow(callKey: string): HTMLElement {
  const host = document.createElement("div");
  host.setAttribute("data-glb-call-key", callKey);
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    :host { display: block; margin: 8px 0; font-family: ui-sans-serif, system-ui, sans-serif; }
    .box { background: #0c0e12; border: 1px solid #262d3a; border-radius: 6px; padding: 10px 12px; color: #e6edf3; font-size: 12px; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
    .title { font-weight: 600; color: #38bdf8; font-family: ui-monospace, monospace; }
    .pill { font-size: 10px; padding: 1px 6px; border-radius: 3px; border: 1px solid #2b3342; color: #8b949e; }
    .pill-risk { border-color: #e11d48; color: #fda4af; }
    .pill-done { border-color: #10b981; color: #6ee7b7; }
    .pill-err { border-color: #f43f5e; color: #fda4af; }
    .args { background: #13161c; border: 1px solid #1f2530; border-radius: 4px; padding: 6px 8px; font-family: ui-monospace, monospace; font-size: 11px; color: #c9d1d9; white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; margin-bottom: 8px; }
    .diff { background: #0f1318; border: 1px solid #1f2530; border-radius: 4px; padding: 6px 8px; font-family: ui-monospace, monospace; font-size: 11px; white-space: pre; overflow: auto; max-height: 180px; margin-bottom: 8px; color: #c9d1d9; }
    .msg { font-size: 11px; color: #fbbf24; margin-bottom: 8px; white-space: pre-wrap; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; }
    button { background: #161b22; color: #e6edf3; border: 1px solid #2b3342; border-radius: 4px; padding: 4px 8px; font-size: 11px; cursor: pointer; }
    button:hover { border-color: #38bdf8; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .primary { border-color: #0284c7; color: #7dd3fc; }
  `;
  shadow.appendChild(style);

  const box = document.createElement("div");
  box.className = "box";
  shadow.appendChild(box);
  renderCallCardContents(callKey, box);
  return host;
}

function renderCallCardContents(callKey: string, box: HTMLElement) {
  const item = callQueue.get(callKey);
  if (!item) return;
  box.replaceChildren();

  const head = document.createElement("div");
  head.className = "head";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = `MCP: ${item.tool} (${item.id})`;

  const statusPill = document.createElement("span");
  statusPill.className =
    item.status === "done"
      ? "pill pill-done"
      : item.status === "error" || item.highRisk
        ? "pill pill-err"
        : "pill";
  statusPill.textContent = item.highRisk ? `RISCO ALTO | ${item.status}` : item.status;
  head.append(title, statusPill);
  box.appendChild(head);

  const argsPre = document.createElement("pre");
  argsPre.className = "args";
  argsPre.textContent = JSON.stringify(item.args, null, 2);
  box.appendChild(argsPre);

  if (item.riskReasons.length > 0) {
    const warn = document.createElement("div");
    warn.className = "msg";
    warn.textContent = `Alerta de risco: ${item.riskReasons.join(" ")}`;
    box.appendChild(warn);
  }

  if (item.diffPreview) {
    const diffPre = document.createElement("pre");
    diffPre.className = "diff";
    diffPre.textContent = item.diffPreview.patch;
    box.appendChild(diffPre);
  }

  if (item.errorMessage) {
    const errDiv = document.createElement("div");
    errDiv.className = "msg";
    errDiv.textContent = item.errorMessage;
    box.appendChild(errDiv);
  }

  const actions = document.createElement("div");
  actions.className = "actions";

  const makeBtn = (label: string, cls: string, disabled: boolean, handler: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.disabled = disabled;
    b.textContent = label;
    b.addEventListener("click", handler);
    return b;
  };

  if (item.status === "pending" || item.status === "error") {
    actions.appendChild(
      makeBtn("Executar", "primary", false, () => {
        void executeCall(callKey, false);
      }),
    );
    actions.appendChild(
      makeBtn("Executar e enviar", "primary", false, () => {
        void executeCall(callKey, true);
      }),
    );
    actions.appendChild(
      makeBtn("Recusar", "", false, () => {
        item.status = "rejected";
        item.updatedAt = Date.now();
        refreshCardElement(callKey);
        syncQueueToBackground();
      }),
    );
  }

  if (item.policyBlock && item.policyBlock.code !== "HARD_BLOCKED") {
    const pb = item.policyBlock;
    actions.appendChild(
      makeBtn("Autorizar uma vez", "primary", false, async () => {
        const g = await apiRequest<{ ok: boolean; grantId?: string }>("POST", "/api/grants/once", {
          path: pb.canonicalPath ?? pb.requestedPath,
          op: pb.op,
          allowSensitive: pb.code === "SENSITIVE_PATH",
        });
        if (g.ok && g.data.grantId) {
          await executeCall(callKey, true, g.data.grantId);
        }
      }),
    );
    if (pb.code === "OUTSIDE_WORKSPACE" && pb.parentDir) {
      actions.appendChild(
        makeBtn("Adicionar pasta", "", false, async () => {
          const cfgRes = await apiRequest<{ ok: boolean; config?: { allowedRoots: string[] } }>("GET", "/api/config");
          const prev = cfgRes.data.config?.allowedRoots ?? [];
          await apiRequest("PATCH", "/api/config", { allowedRoots: [...prev, pb.parentDir!] });
          await executeCall(callKey, true);
        }),
      );
    }
  }

  if (item.resultText) {
    actions.appendChild(
      makeBtn("Copiar resultado", "", false, async () => {
        await navigator.clipboard.writeText(item.resultText!);
      }),
    );
    actions.appendChild(
      makeBtn("Inserir no chat", "", false, () => {
        appendComposerText(item.resultText!);
      }),
    );
  }

  box.appendChild(actions);
}

function refreshCardElement(callKey: string) {
  const host = mountedCards.get(callKey);
  if (!host?.shadowRoot) return;
  const box = host.shadowRoot.querySelector<HTMLElement>(".box");
  if (box) renderCallCardContents(callKey, box);
}

async function executeCall(callKey: string, sendToChat: boolean, grantId?: string) {
  const item = callQueue.get(callKey);
  if (!item) return;
  item.status = "running";
  item.errorMessage = undefined;
  item.policyBlock = undefined;
  item.updatedAt = Date.now();
  refreshCardElement(callKey);
  syncQueueToBackground();

  const argsWithGrant = grantId ? { ...item.args, grantId } : item.args;
  const res = await apiRequest<{
    ok: boolean;
    data?: unknown;
    error?: { code?: string; message?: string; details?: PolicyBlockInfo };
  }>("POST", "/api/tools/call", { tool: item.tool, args: argsWithGrant });

  if (!res.ok) {
    item.status = "error";
    item.errorMessage = `Falha na bridge HTTP (${res.status})`;
    item.updatedAt = Date.now();
    refreshCardElement(callKey);
    syncQueueToBackground();
    return;
  }

  if (!res.data.ok) {
    item.status = "error";
    item.errorMessage = res.data.error?.message ?? "Erro ao executar tool MCP";
    if (
      res.data.error?.details &&
      (res.data.error.code === "OUTSIDE_WORKSPACE" ||
        res.data.error.code === "SENSITIVE_PATH" ||
        res.data.error.code === "HARD_BLOCKED")
    ) {
      item.policyBlock = res.data.error.details;
    }
    item.resultText = formatMcpResult({
      id: item.id,
      tool: item.tool,
      ok: false,
      error: res.data.error,
    });
    item.updatedAt = Date.now();
    refreshCardElement(callKey);
    syncQueueToBackground();
    return;
  }

  item.status = "done";
  item.resultText = formatMcpResult({
    id: item.id,
    tool: item.tool,
    ok: true,
    data: res.data.data,
  });
  item.updatedAt = Date.now();
  refreshCardElement(callKey);
  syncQueueToBackground();

  if (sendToChat && item.resultText) {
    appendComposerText(item.resultText);
    if (!isGenerating()) {
      clickSend();
    }
  }
}

async function fetchDryRunPreview(callKey: string) {
  const item = callQueue.get(callKey);
  if (!item || (item.tool !== "write_file" && item.tool !== "edit_file")) return;
  const res = await apiRequest<{
    ok: boolean;
    data?: { diff?: { patch: string; added: number; removed: number } };
  }>("POST", "/api/tools/call", {
    tool: item.tool,
    args: { ...item.args, dryRun: true },
  });
  if (res.ok && res.data.ok && res.data.data?.diff) {
    item.diffPreview = res.data.data.diff;
    refreshCardElement(callKey);
    syncQueueToBackground();
  }
}

async function runBatchAndSend(keys: string[], countTowardAutoLimit: boolean) {
  if (keys.length === 0) return;
  autoCancelled = false;
  isAutoRunning = true;
  syncQueueToBackground();

  const collectedResults: string[] = [];
  let hadPolicyBlock = false;
  try {
    for (const k of keys) {
      if (autoCancelled) break;
      await executeCall(k, false);
      const finished = callQueue.get(k);
      if (finished?.policyBlock) {
        hadPolicyBlock = true;
      } else if (finished?.resultText) {
        collectedResults.push(finished.resultText);
      }
    }
  } finally {
    isAutoRunning = false;
    syncQueueToBackground();
  }

  if (
    !autoCancelled &&
    !hadPolicyBlock &&
    collectedResults.length > 0 &&
    (!countTowardAutoLimit || autoTurnsUsed < settings.maxAutoTurns)
  ) {
    if (countTowardAutoLimit) {
      autoTurnsUsed += 1;
    }
    appendComposerText(collectedResults.join("\n\n"));
    syncQueueToBackground();
    autoSendTimer = window.setTimeout(() => {
      autoSendTimer = null;
      if (!autoCancelled && !isGenerating()) {
        triggerAutoSend();
      }
      updateBarBadges();
    }, 350);
  }
}

let lastKnownPathname = location.pathname;
let initialHydrationDone = false;

async function scanResponsesForMcpCalls(allowAutoExecute = true) {
  if (/^\/(?:u\/\d+\/)?share(?:\/|$)/i.test(location.pathname)) {
    return;
  }
  if (location.pathname !== lastKnownPathname) {
    lastKnownPathname = location.pathname;
    initialHydrationDone = false;
    allowAutoExecute = false;
  }
  if (isGenerating()) {
    scheduleScan(800, allowAutoExecute);
    return;
  }
  const effectiveAllowAuto = initialHydrationDone && allowAutoExecute;

  const containers = getResponseContainers();
  const newlyDetectedAutoKeys: string[] = [];

  for (let cIdx = 0; cIdx < containers.length; cIdx += 1) {
    const container = containers[cIdx]!;
    const blocks = extractCodeBlocksFromElement(container);

    for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
      const blk = blocks[bIdx]!;
      if (blk.element.hasAttribute("data-glb-bound")) continue;

      const parsed = parseMcpCallBlock(blk.codeText, blk.languageHint);
      if (!parsed) continue;

      const msgSig = `resp-${cIdx}-blk-${bIdx}`;
      const callKey = computeCallKey(msgSig, parsed);
      if (seenCallKeys.has(callKey)) continue;
      seenCallKeys.add(callKey);
      blk.element.setAttribute("data-glb-bound", callKey);

      const cmdStr = parsed.tool === "run_command" ? String(parsed.args["command"] ?? "") : "";
      const risk = cmdStr ? assessCommandRisk(cmdStr) : { highRisk: false, reasons: [] };

      const item: QueuedMcpCall = {
        callKey,
        id: parsed.id,
        tool: parsed.tool,
        args: parsed.args,
        status: "pending",
        highRisk: risk.highRisk,
        riskReasons: risk.reasons,
        updatedAt: Date.now(),
      };

      callQueue.set(callKey, item);
      const cardEl = buildCallCardShadow(callKey);
      mountedCards.set(callKey, cardEl);
      blk.element.insertAdjacentElement("afterend", cardEl);

      if (parsed.tool === "write_file" || parsed.tool === "edit_file") {
        void fetchDryRunPreview(callKey);
      }

      if (
        shouldAutoExecuteTool({
          mode: settings.executionMode,
          tool: parsed.tool,
          command: cmdStr,
          highRisk: risk.highRisk,
          allowAutoExecute: effectiveAllowAuto,
          autoTurnsUsed,
          maxAutoTurns: settings.maxAutoTurns,
        })
      ) {
        newlyDetectedAutoKeys.push(callKey);
      }
    }
  }

  if (newlyDetectedAutoKeys.length > 0) {
    await runBatchAndSend(newlyDetectedAutoKeys, true);
  } else if (callQueue.size > 0) {
    syncQueueToBackground();
  }
  initialHydrationDone = true;
}

function scheduleScan(delayMs = 800, allowAutoExecute = true) {
  pendingAllowAuto = initialHydrationDone ? pendingAllowAuto || allowAutoExecute : false;
  if (scanTimer !== null) {
    clearTimeout(scanTimer);
  }
  scanTimer = window.setTimeout(() => {
    const allow = pendingAllowAuto;
    pendingAllowAuto = false;
    scanTimer = null;
    void scanResponsesForMcpCalls(allow);
  }, delayMs);
}

// Listen to commands from Side Panel (via background FORWARD_TO_TAB)
chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, _sender, sendResponse) => {
  const type = String(msg["type"] ?? "");
  (async () => {
    switch (type) {
      case "GET_COMPOSER_TEXT":
        sendResponse({ ok: true, text: getComposerText() });
        return;

      case "INJECT_COMPOSER": {
        const text = String(msg["text"] ?? "");
        const mode = String(msg["mode"] ?? "append");
        const ok =
          mode === "replace"
            ? setComposerText(text)
            : mode === "prepend"
              ? prependComposerText(text)
              : appendComposerText(text);
        sendResponse({ ok });
        return;
      }

      case "ATTACH_TO_GEMINI": {
        const attachments = (msg["attachments"] as SerializableAttachment[]) ?? [];
        const inlineText = typeof msg["inlineText"] === "string" ? msg["inlineText"] : "";
        const prefixText = typeof msg["prefixText"] === "string" ? msg["prefixText"] : "";
        // @mr-only:start
        const stripMasterRouter = Boolean(msg["stripMasterRouter"]);
        mergeComposerText({ prefixText, inlineText, stripMasterRouter });
        // @mr-only:end
        // @mr-core: mergeComposerText({ prefixText, inlineText });
        const attRes = await attachFiles(attachments);
        sendResponse({ ok: true, attachResult: attRes });
        return;
      }

      case "RUN_CALL_ACTION": {
        const callKey = String(msg["callKey"] ?? "");
        const action = String(msg["action"] ?? "");
        const grantId = typeof msg["grantId"] === "string" ? msg["grantId"] : undefined;
        if (action === "execute") {
          await executeCall(callKey, false, grantId);
        } else if (action === "execute-send") {
          await executeCall(callKey, true, grantId);
        } else if (action === "reject") {
          const item = callQueue.get(callKey);
          if (item) {
            item.status = "rejected";
            item.updatedAt = Date.now();
            refreshCardElement(callKey);
            syncQueueToBackground();
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case "RUN_ALL_PENDING": {
        const keys = Array.from(callQueue.values())
          .filter((c) => c.status === "pending" && !c.highRisk)
          .map((c) => c.callKey);
        await runBatchAndSend(keys, false);
        sendResponse({ ok: true, count: keys.length });
        return;
      }

      case "STOP_AUTO_LOOP":
        autoCancelled = true;
        isAutoRunning = false;
        autoTurnsUsed = 0;
        if (autoSendTimer !== null) {
          clearTimeout(autoSendTimer);
          autoSendTimer = null;
        }
        syncQueueToBackground();
        sendResponse({ ok: true });
        return;

      case "DOM_DIAGNOSTICS":
        sendResponse({ ok: true, report: runDomDiagnostics() });
        return;

      default:
        sendResponse({ ok: false, error: `Unknown tab command: ${type}` });
    }
  })().catch((err) => sendResponse({ ok: false, error: (err as Error).message }));
  return true;
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes["glb_settings_v1"]?.newValue) {
    const raw = changes["glb_settings_v1"].newValue as Partial<ExtensionSettings>;
    const megaAccepted = raw.megaTurboAccepted === true;
    settings = {
      ...DEFAULT_EXTENSION_SETTINGS,
      ...raw,
      megaTurboAccepted: megaAccepted,
      executionMode: enforceMegaTurboAcceptance(resolveExecutionMode(raw), megaAccepted),
    };
    updateBarBadges();
  }
});

// Mount floating HUD & MutationObserver
function init() {
  if (!document.getElementById(hudHost.id)) {
    document.documentElement.appendChild(hudHost);
  }
  void refreshSettings();
  scheduleScan(600, false);

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.target instanceof Element && m.target.closest("#glb-floating-hud-host")) {
        continue;
      }
      scheduleScan(800, true);
      break;
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
