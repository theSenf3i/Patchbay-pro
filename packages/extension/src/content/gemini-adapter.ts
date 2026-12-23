import { parseMcpCallBlock } from "@gemini-local-bridge/shared";
import type { DomDiagnosticsReport, SerializableAttachment } from "../shared/types.js";

const COMPOSER_SELECTORS = [
  'rich-textarea .ql-editor[contenteditable="true"]',
  'rich-textarea [contenteditable="true"]',
  'div[role="textbox"][contenteditable="true"]',
  'textarea[aria-label*="prompt" i]',
  'textarea[aria-label*="Gemini" i]',
  'textarea[aria-label*="mensagem" i]',
  '[contenteditable="true"][aria-label]',
];

const SEND_BUTTON_SELECTORS = [
  'button[aria-label*="Enviar" i]',
  'button[aria-label*="Send" i]',
  'button[data-test-id="send-button"]',
  'button.send-button',
];

const FILE_INPUT_SELECTORS = [
  'input[type="file"]',
];

const STREAMING_SELECTORS = [
  'button[aria-label*="Parar resposta" i]',
  'button[aria-label*="Stop response" i]',
  'button[aria-label*="Stop generating" i]',
  'button[aria-label*="Interromper" i]',
  '[aria-busy="true"]',
];

const RESPONSE_CONTAINER_SELECTORS = [
  "model-response",
  "response-container",
  ".model-response-text",
  '[data-message-author-role="model"]',
  "message-content",
];

const EXCLUDED_ANCESTOR_SELECTOR = "user-query, model-thoughts, .thoughts-container";

function queryFirst<T extends Element>(selectors: string[]): { el: T | null; selector: string | null } {
  for (const sel of selectors) {
    const found = document.querySelector<T>(sel);
    if (found) {
      return { el: found, selector: sel };
    }
  }
  return { el: null, selector: null };
}

export function findComposer(): HTMLElement | null {
  return queryFirst<HTMLElement>(COMPOSER_SELECTORS).el;
}

export function findSendButton(): HTMLButtonElement | null {
  return queryFirst<HTMLButtonElement>(SEND_BUTTON_SELECTORS).el;
}

export function findFileInput(): HTMLInputElement | null {
  return queryFirst<HTMLInputElement>(FILE_INPUT_SELECTORS).el;
}

export function isGenerating(): boolean {
  for (const sel of STREAMING_SELECTORS) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.offsetParent !== null) {
      return true;
    }
  }
  return false;
}

export function getResponseContainers(): Element[] {
  for (const sel of RESPONSE_CONTAINER_SELECTORS) {
    const nodes = Array.from(document.querySelectorAll(sel)).filter(
      (el) => !el.closest(EXCLUDED_ANCESTOR_SELECTOR),
    );
    const deduped = nodes.filter((el) => !nodes.some((other) => other !== el && other.contains(el)));
    if (deduped.length > 0) {
      return deduped;
    }
  }
  return [];
}

export interface ExtractedCodeBlock {
  languageHint: string;
  codeText: string;
  element: Element;
}

function detectLanguageFromClassList(el: Element | null): string {
  if (!el) return "";
  for (const cls of Array.from(el.classList)) {
    if (cls.startsWith("language-")) return cls.slice("language-".length);
    if (cls.startsWith("lang-")) return cls.slice("lang-".length);
  }
  return "";
}

export function extractCodeBlocksFromElement(container: Element): ExtractedCodeBlock[] {
  const blocks: ExtractedCodeBlock[] = [];
  const seenCodeEls = new Set<Element>();

  // 1. Angular <code-block> containers used by gemini.google.com
  const codeBlockNodes = Array.from(container.querySelectorAll("code-block"));
  for (const cb of codeBlockNodes) {
    if (cb.closest?.(EXCLUDED_ANCESTOR_SELECTOR)) continue;
    const codeEl = cb.querySelector("pre code") ?? cb.querySelector("code") ?? cb.querySelector("pre");
    if (!codeEl || seenCodeEls.has(codeEl)) continue;
    seenCodeEls.add(codeEl);

    const headerLabel =
      cb
        .querySelector(
          ".code-block-decoration.header-formatted > span, .code-block-decoration span, .header span, [data-testid='code-language']",
        )
        ?.textContent?.trim() ?? "";
    const classLang = detectLanguageFromClassList(codeEl) || detectLanguageFromClassList(cb.querySelector("pre"));
    const languageHint = (headerLabel || classLang).toLowerCase();
    const codeText = codeEl.textContent ?? "";
    blocks.push({ languageHint, codeText, element: cb });
  }

  // 2. Fallback <pre><code> / <pre> blocks not already captured
  const preNodes = Array.from(container.querySelectorAll("pre"));
  for (const pre of preNodes) {
    if (pre.closest?.(EXCLUDED_ANCESTOR_SELECTOR)) continue;
    const codeEl = pre.querySelector("code") ?? pre;
    if (seenCodeEls.has(codeEl) || seenCodeEls.has(pre)) continue;
    seenCodeEls.add(codeEl);
    const languageHint = (
      detectLanguageFromClassList(codeEl) ||
      detectLanguageFromClassList(pre) ||
      pre.getAttribute("data-language") ||
      ""
    ).toLowerCase();
    const codeText = codeEl.textContent ?? "";
    blocks.push({ languageHint, codeText, element: pre });
  }

  return blocks;
}

export function getComposerText(): string {
  const comp = findComposer();
  if (!comp) return "";
  if (comp instanceof HTMLTextAreaElement || comp instanceof HTMLInputElement) {
    return comp.value;
  }
  return comp.innerText || comp.textContent || "";
}

export function setComposerText(text: string): boolean {
  const comp = findComposer();
  if (!comp) return false;
  comp.focus();

  if (comp instanceof HTMLTextAreaElement || comp instanceof HTMLInputElement) {
    comp.value = text;
    comp.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    comp.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  // Contenteditable / Quill editor used by Gemini Web
  try {
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(comp);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const ok = document.execCommand("insertText", false, text);
    if (!ok) {
      comp.textContent = text;
    }
  } catch {
    comp.textContent = text;
  }
  comp.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  return true;
}

export function prependComposerText(prefix: string): boolean {
  const current = getComposerText().trim();
  const next = current ? `${prefix}\n\n${current}` : prefix;
  return setComposerText(next);
}

export function appendComposerText(suffix: string): boolean {
  const current = getComposerText().trim();
  const next = current ? `${current}\n\n${suffix}` : suffix;
  return setComposerText(next);
}

function toFileObjects(attachments: SerializableAttachment[]): File[] {
  return attachments.map((att) => {
    if (att.encoding === "base64") {
      const binStr = atob(att.content);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) {
        bytes[i] = binStr.charCodeAt(i);
      }
      return new File([bytes], att.filename, { type: att.mime });
    }
    return new File([att.content], att.filename, { type: att.mime || "text/plain" });
  });
}

export async function attachFiles(
  attachments: SerializableAttachment[],
): Promise<{ ok: boolean; method: "file-input" | "paste" | "clipboard-fallback" | "none"; reason?: string }> {
  if (attachments.length === 0) {
    return { ok: true, method: "none" };
  }

  const files = toFileObjects(attachments);

  // Strategy 1: <input type="file"> with DataTransfer
  const input = findFileInput();
  if (input) {
    try {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, method: "file-input" };
    } catch {
      // fall through to paste
    }
  }

  // Strategy 2: Synthetic paste on composer
  const composer = findComposer();
  if (composer) {
    try {
      composer.focus();
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      composer.dispatchEvent(pasteEvent);
      return { ok: true, method: "paste" };
    } catch {
      // fall through
    }
  }

  // Strategy 3: Copy UTF-8 attachments to clipboard so user can Ctrl+V cleanly
  const textFallback = attachments
    .filter((a) => a.encoding === "utf8")
    .map((a) => `### ${a.filename}\n\`\`\`\n${a.content}\n\`\`\``)
    .join("\n\n");
  if (textFallback && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(textFallback);
      return {
        ok: false,
        method: "clipboard-fallback",
        reason: "Input de arquivo nao encontrado; conteudo copiado para a area de transferencia (Ctrl+V).",
      };
    } catch {
      // ignore
    }
  }

  return {
    ok: false,
    method: "none",
    reason: "Nao foi possivel anexar arquivos automaticamente no DOM atual.",
  };
}

export function clickSend(): boolean {
  const btn = findSendButton();
  if (!btn) return false;
  const disabled = btn.disabled || btn.getAttribute("aria-disabled") === "true";
  if (disabled) return false;
  btn.click();
  return true;
}

export function runDomDiagnostics(): DomDiagnosticsReport {
  const comp = queryFirst<HTMLElement>(COMPOSER_SELECTORS);
  const send = queryFirst<HTMLButtonElement>(SEND_BUTTON_SELECTORS);
  const fileIn = queryFirst<HTMLInputElement>(FILE_INPUT_SELECTORS);
  const stream = queryFirst<HTMLElement>(STREAMING_SELECTORS);
  const containers = getResponseContainers();
  let codeBlocksCount = 0;
  let detectedMcpCallsCount = 0;
  for (const c of containers) {
    const blocks = extractCodeBlocksFromElement(c);
    codeBlocksCount += blocks.length;
    for (const blk of blocks) {
      if (parseMcpCallBlock(blk.codeText, blk.languageHint)) {
        detectedMcpCallsCount += 1;
      }
    }
  }

  const sendDisabled = send.el
    ? Boolean(send.el.disabled || send.el.getAttribute("aria-disabled") === "true")
    : null;

  return {
    url: location.href,
    timestamp: new Date().toISOString(),
    composer: { found: Boolean(comp.el), selector: comp.selector },
    sendButton: { found: Boolean(send.el), disabled: sendDisabled, selector: send.selector },
    fileInput: { found: Boolean(fileIn.el), selector: fileIn.selector },
    streaming: { active: Boolean(stream.el && stream.el.offsetParent !== null), selector: stream.selector },
    responseContainersCount: containers.length,
    codeBlocksCount,
    detectedMcpCallsCount,
  };
}
