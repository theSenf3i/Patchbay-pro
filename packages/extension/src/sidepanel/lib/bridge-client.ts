import type {
  DomDiagnosticsReport,
  ExtensionSettings,
  SerializableAttachment,
  TabBridgeState,
} from "../../shared/types.js";

export interface ApiCallResult<T> {
  ok: boolean;
  status: number;
  data: T;
}

async function sendBg<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(payload) as Promise<T>;
}

export async function apiRequest<T = Record<string, unknown>>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<ApiCallResult<T>> {
  return sendBg<ApiCallResult<T>>({
    type: "API_REQUEST",
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });
}

export async function getSettings(): Promise<ExtensionSettings> {
  const res = await sendBg<{ ok: boolean; settings: ExtensionSettings }>({ type: "GET_SETTINGS" });
  return res.settings;
}

export async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const res = await sendBg<{ ok: boolean; settings: ExtensionSettings }>({
    type: "SET_SETTINGS",
    patch,
  });
  return res.settings;
}

export async function pairBridge(port: number, token: string): Promise<{
  ok: boolean;
  status?: number;
  settings?: ExtensionSettings;
  data?: unknown;
}> {
  return sendBg({ type: "PAIR", port, token });
}

export async function getActiveTabState(): Promise<TabBridgeState> {
  const res = await sendBg<{ ok: boolean; state: TabBridgeState }>({ type: "GET_ACTIVE_TAB_STATE" });
  return res.state;
}

export async function forwardToTab<T = Record<string, unknown>>(
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; data?: T; error?: string }> {
  return sendBg({ type: "FORWARD_TO_TAB", payload });
}

export async function getGeminiComposerText(): Promise<string> {
  const res = await forwardToTab<{ ok: boolean; text?: string }>({ type: "GET_COMPOSER_TEXT" });
  return res.ok && res.data?.text ? res.data.text : "";
}

export async function injectTextToGemini(
  text: string,
  mode: "append" | "prepend" | "replace" = "append",
): Promise<{ ok: boolean; error?: string }> {
  const res = await forwardToTab({ type: "INJECT_COMPOSER", text, mode });
  return { ok: res.ok, error: res.error };
}

export async function attachToGemini(input: {
  attachments?: SerializableAttachment[];
  inlineText?: string;
  prefixText?: string;
  // @mr-only:start
  stripMasterRouter?: boolean;
  // @mr-only:end
}): Promise<{ ok: boolean; error?: string; attachResult?: { ok: boolean; method: string; reason?: string } }> {
  const res = await forwardToTab<{
    ok: boolean;
    attachResult?: { ok: boolean; method: string; reason?: string };
  }>({
    type: "ATTACH_TO_GEMINI",
    attachments: input.attachments ?? [],
    inlineText: input.inlineText ?? "",
    prefixText: input.prefixText ?? "",
    // @mr-only:start
    stripMasterRouter: Boolean(input.stripMasterRouter),
    // @mr-only:end
  });
  return {
    ok: res.ok,
    error: res.error,
    attachResult: res.data?.attachResult,
  };
}

export async function runDomDiagnosticsOnTab(): Promise<{
  ok: boolean;
  report?: DomDiagnosticsReport;
  error?: string;
}> {
  const res = await forwardToTab<{ ok: boolean; report?: DomDiagnosticsReport }>({
    type: "DOM_DIAGNOSTICS",
  });
  return {
    ok: res.ok,
    report: res.data?.report,
    error: res.error,
  };
}

export function openTerminalStream(
  taskId: string,
  onData: (ev: { stream: string; text: string }) => void,
  onDone: (ev: { status: string; exitCode: number | null }) => void,
  onError: (msg: string) => void,
): () => void {
  const port = chrome.runtime.connect({ name: "terminal-stream" });
  port.onMessage.addListener((msg: { event?: string; data?: unknown; message?: string }) => {
    if (msg.event === "data") {
      onData(msg.data as { stream: string; text: string });
    } else if (msg.event === "done") {
      onDone(msg.data as { status: string; exitCode: number | null });
    } else if (msg.event === "error") {
      onError(msg.message ?? "Stream error");
    }
  });
  port.postMessage({ taskId });
  return () => {
    try {
      port.disconnect();
    } catch {
      // ignore
    }
  };
}
