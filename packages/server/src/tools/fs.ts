import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { buildUnifiedDiff, type PolicyBlockInfo } from "@gemini-local-bridge/shared";
import { captureCheckpoint } from "../checkpoints.js";
import type { BridgeConfig } from "../config.js";
import { type AccessPolicy, PolicyError, isInsideDir } from "../policy.js";
import type { BridgeStore } from "../store.js";
import { isLikelyBinaryBuffer, loadIgnoreFilter } from "./ignore.js";

export class ToolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.details = details;
  }
}

export interface ToolContext {
  config: () => BridgeConfig;
  policy: AccessPolicy;
  store: BridgeStore;
}

const IMAGE_EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_BUNDLE_FILES = 60;
const MAX_BUNDLE_BYTES = 400 * 1024;

interface DirEntryInfo {
  name: string;
  path: string;
  type: "dir" | "file";
  size?: number;
  children?: DirEntryInfo[];
}

async function listDirRecursive(
  dirPath: string,
  depth: number,
  maxDepth: number,
  ignoreFilter: Awaited<ReturnType<typeof loadIgnoreFilter>>,
  rootBase: string,
): Promise<DirEntryInfo[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const dirs: DirEntryInfo[] = [];
  const files: DirEntryInfo[] = [];

  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    const rel = path.relative(rootBase, full).replace(/\\/g, "/");
    if (ignoreFilter.shouldIgnore(rel, entry.isDirectory())) {
      continue;
    }
    if (entry.isDirectory()) {
      const node: DirEntryInfo = { name: entry.name, path: full, type: "dir" };
      if (depth < maxDepth) {
        node.children = await listDirRecursive(full, depth + 1, maxDepth, ignoreFilter, rootBase);
      }
      dirs.push(node);
    } else if (entry.isFile()) {
      let size = 0;
      try {
        size = (await fs.stat(full)).size;
      } catch {
        // ignore stat race
      }
      files.push({ name: entry.name, path: full, type: "file", size });
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return [...dirs, ...files];
}

export async function toolListDir(
  ctx: ToolContext,
  args: { path?: string; depth?: number; grantId?: string },
) {
  const cfg = ctx.config();
  const targetInput = args.path?.trim() || cfg.activeWorkspace;
  if (!targetInput) {
    throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo e nenhum caminho especificado.");
  }
  const canonical = await ctx.policy.assertAccess(targetInput, "read", args.grantId);
  const st = await fs.stat(canonical);
  if (!st.isDirectory()) {
    throw new ToolError("NOT_A_DIRECTORY", `O caminho nao e uma pasta: ${canonical}`);
  }
  const depth = Math.max(1, Math.min(3, args.depth ?? 1));
  const ignoreFilter = await loadIgnoreFilter(canonical);
  const items = await listDirRecursive(canonical, 1, depth, ignoreFilter, canonical);
  return {
    path: canonical,
    depth,
    count: items.length,
    entries: items,
  };
}

export async function toolReadFile(
  ctx: ToolContext,
  args: { path: string; startLine?: number; endLine?: number; maxChars?: number; grantId?: string },
) {
  const canonical = await ctx.policy.assertAccess(args.path, "read", args.grantId);
  const st = await fs.stat(canonical);
  if (!st.isFile()) {
    throw new ToolError("NOT_A_FILE", `O caminho nao e um arquivo regular: ${canonical}`);
  }
  const buf = await fs.readFile(canonical);
  if (isLikelyBinaryBuffer(buf)) {
    const ext = path.extname(canonical).toLowerCase();
    return {
      path: canonical,
      binary: true,
      mime: IMAGE_EXT_MIME[ext] ?? "application/octet-stream",
      bytes: buf.length,
      message: `Arquivo binario (${buf.length} bytes). Use anexo de imagem se for midia suportada.`,
    };
  }

  const text = buf.toString("utf8");
  const allLines = text.split(/\r?\n/);
  const totalLines = allLines.length;
  const startLine = Math.max(1, args.startLine ?? 1);
  const endLine = Math.min(totalLines, args.endLine ?? totalLines);
  const selected = allLines.slice(startLine - 1, endLine).join("\n");
  const maxChars = Math.max(500, Math.min(100_000, args.maxChars ?? 24_000));
  const truncated = selected.length > maxChars;
  const content = truncated ? `${selected.slice(0, maxChars)}\n... [truncado em ${maxChars} chars]` : selected;

  return {
    path: canonical,
    binary: false,
    bytes: buf.length,
    totalLines,
    startLine,
    endLine,
    truncated,
    content,
  };
}

async function atomicWriteUtf8(targetPath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.glb.${crypto.randomBytes(4).toString("hex")}`;
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, targetPath);
}

export async function toolWriteFile(
  ctx: ToolContext,
  args: {
    path: string;
    content: string;
    overwrite?: boolean;
    append?: boolean;
    dryRun?: boolean;
    turnId?: string;
    grantId?: string;
  },
) {
  const canonical = await ctx.policy.assertAccess(args.path, "write", args.grantId);
  let exists = false;
  let beforeText = "";
  try {
    const st = await fs.stat(canonical);
    if (!st.isFile()) {
      throw new ToolError("NOT_A_FILE", `Alvo existe e nao e arquivo: ${canonical}`);
    }
    exists = true;
    beforeText = await fs.readFile(canonical, "utf8");
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  if (exists && !args.overwrite && !args.append) {
    throw new ToolError(
      "FILE_EXISTS",
      `Arquivo ja existe (passe overwrite: true ou append: true): ${canonical}`,
    );
  }

  const nextText = args.append ? `${beforeText}${args.content}` : args.content;
  const diff = buildUnifiedDiff(canonical, beforeText, nextText);

  if (args.dryRun) {
    return {
      path: canonical,
      dryRun: true,
      existed: exists,
      bytes: Buffer.byteLength(nextText, "utf8"),
      diff,
    };
  }

  const cap = await captureCheckpoint({
    store: ctx.store,
    workspace: ctx.config().activeWorkspace,
    filePath: canonical,
    op: "write",
    turnId: args.turnId,
  });

  await atomicWriteUtf8(canonical, nextText);

  return {
    path: canonical,
    dryRun: false,
    existed: exists,
    bytes: Buffer.byteLength(nextText, "utf8"),
    checkpointId: cap.checkpointId ?? null,
    checkpointWarning: cap.warning ?? null,
    diff,
  };
}

export interface EditSpec {
  target: string;
  replacement: string;
  replaceAll?: boolean;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

export async function toolEditFile(
  ctx: ToolContext,
  args: {
    path: string;
    target?: string;
    replacement?: string;
    edits?: EditSpec[];
    replaceAll?: boolean;
    dryRun?: boolean;
    turnId?: string;
    grantId?: string;
  },
) {
  const canonical = await ctx.policy.assertAccess(args.path, "write", args.grantId);
  let beforeText: string;
  try {
    beforeText = await fs.readFile(canonical, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ToolError("NOT_FOUND", `Arquivo nao encontrado para edicao: ${canonical}`);
    }
    throw err;
  }

  const specs: EditSpec[] =
    args.edits && args.edits.length > 0
      ? args.edits
      : args.target !== undefined && args.replacement !== undefined
        ? [{ target: args.target, replacement: args.replacement, replaceAll: args.replaceAll }]
        : [];

  if (specs.length === 0) {
    throw new ToolError("INVALID_ARGS", "Informe target/replacement ou edits[].");
  }

  // Validate all edits first before writing anything (atomic multi-edit)
  let working = beforeText;
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    if (!spec || !spec.target) {
      throw new ToolError("INVALID_ARGS", `Edit #${i + 1} possui target vazio.`);
    }
    const matches = countOccurrences(working, spec.target);
    if (matches === 0) {
      throw new ToolError(
        "TARGET_NOT_FOUND",
        `Edit #${i + 1}: trecho target nao encontrado em ${canonical}.`,
      );
    }
    if (matches > 1 && !spec.replaceAll && !args.replaceAll) {
      throw new ToolError(
        "AMBIGUOUS_TARGET",
        `Edit #${i + 1}: target aparece ${matches} vezes; inclua mais contexto ou passe replaceAll: true.`,
      );
    }
    working =
      spec.replaceAll || args.replaceAll
        ? working.split(spec.target).join(spec.replacement)
        : working.replace(spec.target, () => spec.replacement);
  }

  const diff = buildUnifiedDiff(canonical, beforeText, working);

  if (args.dryRun) {
    return {
      path: canonical,
      dryRun: true,
      appliedEdits: specs.length,
      diff,
    };
  }

  const cap = await captureCheckpoint({
    store: ctx.store,
    workspace: ctx.config().activeWorkspace,
    filePath: canonical,
    op: "edit",
    turnId: args.turnId,
  });

  await atomicWriteUtf8(canonical, working);

  return {
    path: canonical,
    dryRun: false,
    appliedEdits: specs.length,
    checkpointId: cap.checkpointId ?? null,
    checkpointWarning: cap.warning ?? null,
    diff,
  };
}

export async function toolMovePath(
  ctx: ToolContext,
  args: {
    from: string;
    to: string;
    overwrite?: boolean;
    turnId?: string;
    grantId?: string;
    toGrantId?: string;
  },
) {
  const fromPath = await ctx.policy.assertAccess(args.from, "write", args.grantId);
  const toPath = await ctx.policy.assertAccess(args.to, "write", args.toGrantId ?? args.grantId);
  const hardDir = await ctx.policy.getCanonicalConfigDir();
  if (isInsideDir(hardDir, fromPath)) {
    throw new ToolError("HARD_BLOCKED", "Recusado: nao e permitido mover pasta que contem a configuracao interna do bridge.");
  }

  let destExists = false;
  try {
    await fs.stat(toPath);
    destExists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (destExists && !args.overwrite) {
    throw new ToolError("DEST_EXISTS", `Destino ja existe (passe overwrite: true): ${toPath}`);
  }

  const ws = ctx.config().activeWorkspace;
  await captureCheckpoint({ store: ctx.store, workspace: ws, filePath: fromPath, op: "move_from", turnId: args.turnId });
  if (destExists) {
    await captureCheckpoint({ store: ctx.store, workspace: ws, filePath: toPath, op: "move_to", turnId: args.turnId });
  }

  await fs.mkdir(path.dirname(toPath), { recursive: true });
  await fs.rename(fromPath, toPath);

  return { from: fromPath, to: toPath, overwritten: destExists };
}

export async function toolDeletePath(
  ctx: ToolContext,
  args: { path: string; recursive?: boolean; turnId?: string; grantId?: string },
) {
  const canonical = await ctx.policy.assertAccess(args.path, "write", args.grantId);
  const parsed = path.parse(canonical);
  if (canonical === parsed.root || canonical.replace(/[\\/]+$/, "") === parsed.root.replace(/[\\/]+$/, "")) {
    throw new ToolError("REFUSED_ROOT", "Recusado: nao e permitido apagar raiz de disco.");
  }

  const activeWs = ctx.config().activeWorkspace;
  const activeWsCanonical = activeWs ? await fs.realpath(activeWs).catch(() => path.resolve(activeWs)) : "";
  if (activeWsCanonical && isInsideDir(activeWsCanonical, canonical)) {
    throw new ToolError("REFUSED_WORKSPACE_ROOT", "Recusado: nao e permitido apagar o workspace ativo ou uma pasta ancestral dele.");
  }
  const hardDir = await ctx.policy.getCanonicalConfigDir();
  if (isInsideDir(hardDir, canonical)) {
    throw new ToolError("HARD_BLOCKED", "Recusado: nao e permitido apagar pasta que contem a configuracao interna do bridge.");
  }

  const st = await fs.stat(canonical);
  if (st.isDirectory()) {
    if (!args.recursive) {
      throw new ToolError("IS_DIRECTORY", "Alvo e pasta; passe recursive: true para remover.");
    }
    const queue = [canonical];
    while (queue.length > 0) {
      const dir = queue.shift()!;
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          queue.push(full);
        } else if (entry.isFile()) {
          await ctx.policy.assertAccess(full, "write");
        }
      }
    }
    await fs.rm(canonical, { recursive: true, force: false });
    return { path: canonical, deleted: true, kind: "dir" };
  }

  const cap = await captureCheckpoint({
    store: ctx.store,
    workspace: activeWs,
    filePath: canonical,
    op: "delete",
    turnId: args.turnId,
  });
  await fs.unlink(canonical);
  return {
    path: canonical,
    deleted: true,
    kind: "file",
    checkpointId: cap.checkpointId ?? null,
    checkpointWarning: cap.warning ?? null,
  };
}

export interface BundleAttachment {
  filename: string;
  mime: string;
  encoding: "utf8" | "base64";
  content: string;
  bytes: number;
  sourcePath: string;
}

export interface BundleBuildOutput {
  attachments: BundleAttachment[];
  inlineText: string;
  includedFiles: Array<{ path: string; bytes: number }>;
  skipped: Array<{ path: string; reason: string }>;
  policyBlocks: PolicyBlockInfo[];
}

export async function buildFileBundle(
  ctx: ToolContext,
  input: {
    items: Array<{ path: string; startLine?: number; endLine?: number; grantId?: string }>;
    mode: "attach" | "bundle-md" | "inline";
  },
): Promise<BundleBuildOutput> {
  const attachments: BundleAttachment[] = [];
  const inlineParts: string[] = [];
  const includedFiles: Array<{ path: string; bytes: number }> = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const policyBlocks: PolicyBlockInfo[] = [];

  const textEntries: Array<{ relOrPath: string; content: string; bytes: number }> = [];
  let totalTextBytes = 0;

  const collectTextFile = async (
    canonical: string,
    label: string,
    startLine?: number,
    endLine?: number,
  ) => {
    if (includedFiles.length >= MAX_BUNDLE_FILES) {
      skipped.push({ path: canonical, reason: `Limite de ${MAX_BUNDLE_FILES} arquivos atingido` });
      return;
    }
    const ext = path.extname(canonical).toLowerCase();
    const imgMime = IMAGE_EXT_MIME[ext];
    const buf = await fs.readFile(canonical);

    if (imgMime) {
      if (buf.length > MAX_IMAGE_BYTES) {
        skipped.push({ path: canonical, reason: "Imagem maior que 8 MB" });
        return;
      }
      attachments.push({
        filename: path.basename(canonical),
        mime: imgMime,
        encoding: "base64",
        content: buf.toString("base64"),
        bytes: buf.length,
        sourcePath: canonical,
      });
      includedFiles.push({ path: canonical, bytes: buf.length });
      return;
    }

    if (isLikelyBinaryBuffer(buf)) {
      skipped.push({ path: canonical, reason: "Arquivo binario ignorado" });
      return;
    }

    let text = buf.toString("utf8");
    if (startLine !== undefined || endLine !== undefined) {
      const lines = text.split(/\r?\n/);
      const s = Math.max(1, startLine ?? 1);
      const e = Math.min(lines.length, endLine ?? lines.length);
      text = lines.slice(s - 1, e).join("\n");
    }

    const bytes = Buffer.byteLength(text, "utf8");
    if (totalTextBytes + bytes > MAX_BUNDLE_BYTES) {
      skipped.push({ path: canonical, reason: "Orcamento de 400 KB do pacote excedido" });
      return;
    }

    totalTextBytes += bytes;
    includedFiles.push({ path: canonical, bytes });
    textEntries.push({ relOrPath: label, content: text, bytes });
  };

  const walkFolder = async (dirCanonical: string) => {
    const ignoreFilter = await loadIgnoreFilter(dirCanonical);
    const queue = [dirCanonical];
    while (queue.length > 0 && includedFiles.length < MAX_BUNDLE_FILES) {
      const current = queue.shift()!;
      const entries = await fs.readdir(current, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        const rel = path.relative(dirCanonical, full).replace(/\\/g, "/");
        if (ignoreFilter.shouldIgnore(rel, entry.isDirectory())) continue;
        if (entry.isDirectory()) {
          queue.push(full);
        } else if (entry.isFile()) {
          // Enforce per-file policy (e.g. .env inside folder)
          try {
            const safeFile = await ctx.policy.assertAccess(full, "read");
            await collectTextFile(safeFile, `${path.basename(dirCanonical)}/${rel}`);
          } catch (err) {
            if (err instanceof PolicyError) {
              skipped.push({ path: full, reason: err.code });
            }
          }
        }
      }
    }
  };

  for (const item of input.items) {
    let canonical: string;
    try {
      canonical = await ctx.policy.assertAccess(item.path, "read", item.grantId);
    } catch (err) {
      if (err instanceof PolicyError) {
        policyBlocks.push(err.details);
      } else {
        skipped.push({ path: item.path, reason: (err as Error).message });
      }
      continue;
    }

    try {
      const st = await fs.stat(canonical);
      if (st.isDirectory()) {
        await walkFolder(canonical);
      } else if (st.isFile()) {
        const ws = ctx.config().activeWorkspace;
        const label =
          ws && isInsideDir(canonical, ws)
            ? path.relative(ws, canonical).replace(/\\/g, "/")
            : canonical;
        const rangeSuffix =
          item.startLine !== undefined
            ? `:${item.startLine}${item.endLine ? `-${item.endLine}` : ""}`
            : "";
        await collectTextFile(canonical, `${label}${rangeSuffix}`, item.startLine, item.endLine);
      }
    } catch (err) {
      skipped.push({ path: canonical, reason: (err as Error).message });
    }
  }

  if (textEntries.length > 0) {
    const shouldPackMarkdown =
      input.mode === "bundle-md" || (input.mode === "attach" && textEntries.length > 3);

    if (input.mode === "inline") {
      for (const entry of textEntries) {
        const ext = path.extname(entry.relOrPath.split(":")[0] ?? "").replace(/^\./, "");
        inlineParts.push(`### ${entry.relOrPath}\n\`\`\`${ext}\n${entry.content}\n\`\`\``);
      }
    } else if (shouldPackMarkdown) {
      const manifest = textEntries.map((e) => `- ${e.relOrPath} (${e.bytes} B)`).join("\n");
      const skipSection =
        skipped.length > 0
          ? `\n\n## Ignorados\n${skipped.map((s) => `- ${s.path}: ${s.reason}`).join("\n")}`
          : "";
      const body = textEntries
        .map((e) => {
          const ext = path.extname(e.relOrPath.split(":")[0] ?? "").replace(/^\./, "");
          return `## ${e.relOrPath}\n\n\`\`\`${ext}\n${e.content}\n\`\`\``;
        })
        .join("\n\n");
      const md = `# Contexto Local (${textEntries.length} arquivos)\n\n## Arquivos incluidos\n${manifest}${skipSection}\n\n${body}\n`;
      attachments.push({
        filename: `context-bundle-${textEntries.length}-files.md`,
        mime: "text/markdown",
        encoding: "utf8",
        content: md,
        bytes: Buffer.byteLength(md, "utf8"),
        sourcePath: "bundle",
      });
    } else {
      for (const entry of textEntries) {
        const safeName = path.basename(entry.relOrPath.split(":")[0] ?? "file.txt");
        attachments.push({
          filename: safeName,
          mime: "text/plain",
          encoding: "utf8",
          content: entry.content,
          bytes: entry.bytes,
          sourcePath: entry.relOrPath,
        });
      }
    }
  }

  return {
    attachments,
    inlineText: inlineParts.join("\n\n"),
    includedFiles,
    skipped,
    policyBlocks,
  };
}
