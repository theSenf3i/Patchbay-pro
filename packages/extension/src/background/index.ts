import { enforceMegaTurboAcceptance, resolveExecutionMode } from "../shared/execution-mode.js";
import {
  DEFAULT_EXTENSION_SETTINGS,
  type ExtensionSettings,
  type QueuedMcpCall,
  type TabBridgeState,
} from "../shared/types.js";

const SETTINGS_KEY = "glb_settings_v1";
const tabStates = new Map<number, TabBridgeState>();

async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = stored[SETTINGS_KEY] as
    | (Partial<ExtensionSettings> & { autoReadInWorkspace?: unknown; autoWriteInWorkspace?: unknown })
    | undefined;
  const megaTurboAccepted = raw?.megaTurboAccepted === true;
  return {
    port: typeof raw?.port === "number" ? raw.port : DEFAULT_EXTENSION_SETTINGS.port,
    token: typeof raw?.token === "string" ? raw.token : DEFAULT_EXTENSION_SETTINGS.token,
    paired: typeof raw?.paired === "boolean" ? raw.paired : DEFAULT_EXTENSION_SETTINGS.paired,
    executionMode: enforceMegaTurboAcceptance(resolveExecutionMode(raw), megaTurboAccepted),
    megaTurboAccepted,
    // @mr-only:start
    autoRouteSlashOnSend:
      typeof raw?.autoRouteSlashOnSend === "boolean"
        ? raw.autoRouteSlashOnSend
        : DEFAULT_EXTENSION_SETTINGS.autoRouteSlashOnSend,
    // @mr-only:end
    maxAutoTurns:
      typeof raw?.maxAutoTurns === "number" ? raw.maxAutoTurns : DEFAULT_EXTENSION_SETTINGS.maxAutoTurns,
    injectMode:
      raw?.injectMode === "attach" || raw?.injectMode === "inline"
        ? raw.injectMode
        : DEFAULT_EXTENSION_SETTINGS.injectMode,
    // @mr-only:start
    routerBundleMode:
      raw?.routerBundleMode === "smart-attach" ||
      raw?.routerBundleMode === "lazy-mcp" ||
      raw?.routerBundleMode === "inline"
        ? raw.routerBundleMode
        : DEFAULT_EXTENSION_SETTINGS.routerBundleMode,
    // @mr-only:end
    includeGlobalRules:
      typeof raw?.includeGlobalRules === "boolean"
        ? raw.includeGlobalRules
        : DEFAULT_EXTENSION_SETTINGS.includeGlobalRules,
    includeWorkspaceRules:
      typeof raw?.includeWorkspaceRules === "boolean"
        ? raw.includeWorkspaceRules
        : DEFAULT_EXTENSION_SETTINGS.includeWorkspaceRules,
  };
}

async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const megaTurboAccepted =
    typeof patch.megaTurboAccepted === "boolean"
      ? patch.megaTurboAccepted
      : current.megaTurboAccepted;
  const requestedMode = resolveExecutionMode({
    executionMode: patch.executionMode ?? current.executionMode,
  });
  const next: ExtensionSettings = {
    ...current,
    ...patch,
    megaTurboAccepted,
    executionMode: enforceMegaTurboAcceptance(requestedMode, megaTurboAccepted, current.executionMode),
  };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

function getOrCreateTabState(tabId: number): TabBridgeState {
  let state = tabStates.get(tabId);
  if (!state) {
    state = { tabId, calls: [], autoTurnsUsed: 0, isAutoRunning: false };
    tabStates.set(tabId, state);
  }
  return state;
}

async function getActiveGeminiTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const active = tabs[0];
  if (active?.id && active.url?.startsWith("https://gemini.google.com")) {
    return active.id;
  }
  const geminiTabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
  return geminiTabs[0]?.id ?? active?.id ?? null;
}

function broadcastToSidepanel(message: Record<string, unknown>) {
  chrome.runtime.sendMessage(message).catch(() => {
    // Side panel might be closed; ignore cleanly
  });
}

async function callDaemonApi(
  method: string,
  path: string,
  body?: unknown,
  overrideSettings?: { port?: number; token?: string },
): Promise<{ status: number; data: unknown }> {
  const settings = await loadSettings();
  const port = overrideSettings?.port ?? settings.port;
  const token = overrideSettings?.token ?? settings.token;
  const base = `http://127.0.0.1:${port}`;
  if (!path.startsWith("/api/") || path.includes("://") || path.includes("\\")) {
    throw new Error("Caminho de API invalido.");
  }
  const parsedUrl = new URL(path, base);
  if (parsedUrl.origin !== base) {
    throw new Error("Origem de API invalida.");
  }
  const url = parsedUrl.toString();

  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, data: parsed };
}

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStates.delete(tabId);
});

const CONTENT_SCRIPT_ALLOWED_API: Array<{ method: string; prefix: string }> = [
  { method: "GET", prefix: "/api/health" },
  { method: "GET", prefix: "/api/config" },
  { method: "POST", prefix: "/api/tools/call" },
  { method: "POST", prefix: "/api/files/bundle" },
  { method: "POST", prefix: "/api/grants/once" },
  // @mr-only:start
  { method: "POST", prefix: "/api/master-router/route" },
  { method: "POST", prefix: "/api/master-router/bundle" },
  // @mr-only:end
];

chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    return;
  }
  const isContentScript = Boolean(sender.tab);
  const type = String(msg["type"] ?? "");

  (async () => {
    switch (type) {
      case "GET_SETTINGS": {
        const settings = await loadSettings();
        const safeSettings = isContentScript ? { ...settings, token: "" } : settings;
        sendResponse({ ok: true, settings: safeSettings });
        return;
      }

      case "SET_SETTINGS": {
        if (isContentScript) {
          sendResponse({ ok: false, error: "SET_SETTINGS restrito ao Side Panel." });
          return;
        }
        const patch = (msg["patch"] ?? {}) as Partial<ExtensionSettings>;
        const settings = await saveSettings(patch);
        sendResponse({ ok: true, settings });
        broadcastToSidepanel({ type: "SETTINGS_UPDATED", settings });
        return;
      }

      case "PAIR": {
        if (isContentScript) {
          sendResponse({ ok: false, error: "PAIR restrito ao Side Panel." });
          return;
        }
        const port = Number(msg["port"] ?? 47821);
        const token = String(msg["token"] ?? "").trim();
        const extId = chrome.runtime.id;
        const result = await callDaemonApi(
          "POST",
          "/api/pair",
          { extensionId: extId },
          { port, token },
        );
        if (result.status === 200) {
          const settings = await saveSettings({ port, token, paired: true });
          sendResponse({ ok: true, settings, data: result.data });
          broadcastToSidepanel({ type: "SETTINGS_UPDATED", settings });
        } else {
          sendResponse({ ok: false, status: result.status, data: result.data });
        }
        return;
      }

      case "API_REQUEST": {
        const method = String(msg["method"] ?? "GET").toUpperCase();
        const apiPath = String(msg["path"] ?? "/api/health");
        if (isContentScript) {
          const allowed = CONTENT_SCRIPT_ALLOWED_API.some(
            (rule) => rule.method === method && (apiPath === rule.prefix || apiPath.startsWith(`${rule.prefix}?`)),
          );
          if (!allowed) {
            sendResponse({ ok: false, status: 403, data: { error: { code: "FORBIDDEN_FROM_TAB", message: "Rota nao permitida a partir da aba." } } });
            return;
          }
        }
        const body = msg["body"];
        const res = await callDaemonApi(method, apiPath, body);
        sendResponse({ ok: res.status >= 200 && res.status < 300, status: res.status, data: res.data });
        return;
      }

      case "OPEN_SIDEPANEL": {
        const tabId = sender.tab?.id ?? (await getActiveGeminiTabId());
        if (tabId !== null) {
          await chrome.sidePanel.open({ tabId });
        }
        sendResponse({ ok: true });
        return;
      }

      case "SYNC_TAB_CALLS": {
        const tabId = sender.tab?.id;
        if (tabId !== undefined) {
          const state = getOrCreateTabState(tabId);
          state.calls = (msg["calls"] as QueuedMcpCall[]) ?? [];
          if (typeof msg["autoTurnsUsed"] === "number") {
            state.autoTurnsUsed = msg["autoTurnsUsed"];
          }
          if (typeof msg["isAutoRunning"] === "boolean") {
            state.isAutoRunning = msg["isAutoRunning"];
          }
          broadcastToSidepanel({ type: "TAB_STATE_UPDATED", state });
        }
        sendResponse({ ok: true });
        return;
      }

      // @mr-only:start
      case "SET_ROUTER_RESULT": {
        const tabId = sender.tab?.id ?? (await getActiveGeminiTabId()) ?? 0;
        const state = getOrCreateTabState(tabId);
        state.lastRouterRun = {
          result: msg["result"] as NonNullable<TabBridgeState["lastRouterRun"]>["result"],
          defaultSelection: msg["defaultSelection"] as NonNullable<TabBridgeState["lastRouterRun"]>["defaultSelection"],
          updatedAt: Date.now(),
        };
        broadcastToSidepanel({ type: "TAB_STATE_UPDATED", state });
        sendResponse({ ok: true });
        return;
      }
      // @mr-only:end

      case "GET_ACTIVE_TAB_STATE": {
        const tabId = (await getActiveGeminiTabId()) ?? 0;
        const state = getOrCreateTabState(tabId);
        sendResponse({ ok: true, state });
        return;
      }

      case "FORWARD_TO_TAB": {
        const tabId = (await getActiveGeminiTabId());
        if (tabId === null) {
          sendResponse({ ok: false, error: "Nenhuma aba do gemini.google.com encontrada." });
          return;
        }
        const payload = msg["payload"] as Record<string, unknown>;
        try {
          const tabRes = await chrome.tabs.sendMessage(tabId, payload);
          sendResponse({ ok: true, data: tabRes });
        } catch (err) {
          sendResponse({
            ok: false,
            error: `Nao foi possivel falar com a aba do Gemini (${(err as Error).message}). Recarregue a aba do Gemini.`,
          });
        }
        return;
      }

      default:
        sendResponse({ ok: false, error: `Unknown message type: ${type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: (err as Error).message });
  });

  return true;
});

// SSE Terminal streaming over chrome.runtime.connect port (never exposes token in URL)
chrome.runtime.onConnect.addListener((port) => {
  if (port.sender?.id !== chrome.runtime.id || port.sender?.tab) {
    port.disconnect();
    return;
  }
  if (port.name !== "terminal-stream") return;
  const controller = new AbortController();

  port.onDisconnect.addListener(() => {
    controller.abort();
  });

  port.onMessage.addListener((msg: { taskId?: string }) => {
    if (!msg.taskId) return;
    (async () => {
      const settings = await loadSettings();
      const url = `http://127.0.0.1:${settings.port}/api/terminal/${encodeURIComponent(msg.taskId!)}/stream`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${settings.token}` },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        port.postMessage({ event: "error", message: `HTTP ${res.status}` });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let evName = "data";
          let dataStr = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
          }
          if (dataStr) {
            try {
              port.postMessage({ event: evName, data: JSON.parse(dataStr) });
            } catch {
              port.postMessage({ event: evName, data: dataStr });
            }
          }
        }
      }
    })().catch((err) => {
      if ((err as Error).name !== "AbortError") {
        port.postMessage({ event: "error", message: (err as Error).message });
      }
    });
  });
});
