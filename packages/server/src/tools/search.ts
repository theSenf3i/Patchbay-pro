import fs from "node:fs/promises";
import path from "node:path";
import { PolicyError } from "../policy.js";
import { ToolError, type ToolContext } from "./fs.js";
import { isLikelyBinaryBuffer, loadIgnoreFilter } from "./ignore.js";

const MAX_REGEX_LENGTH = 500;
const MAX_GREP_MS = 5000;

function globToRegex(glob: string): RegExp {
  const clean = glob.trim().replace(/\\/g, "/").replace(/(?:\*\*\/?){2,}/g, "**/");
  const escaped = clean
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(clean.includes("/") ? `^${escaped}$` : `(^|/)${escaped}$`, "i");
}

async function collectFiles(rootDir: string, maxVisit = 8000): Promise<string[]> {
  const ignore = await loadIgnoreFilter(rootDir);
  const files: string[] = [];
  const queue = [rootDir];
  let visited = 0;

  while (queue.length > 0 && visited < maxVisit) {
    const dir = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      if (ignore.shouldIgnore(rel, entry.isDirectory())) continue;
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  }

  return files;
}

export async function toolFindFiles(
  ctx: ToolContext,
  args: { pattern?: string; cwd?: string; maxResults?: number; grantId?: string },
) {
  const rootInput = args.cwd?.trim() || ctx.config().activeWorkspace;
  if (!rootInput) {
    throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo para find_files.");
  }
  const canonicalRoot = await ctx.policy.assertAccess(rootInput, "read", args.grantId);
  const all = await collectFiles(canonicalRoot);
  const matcher = args.pattern?.trim() ? globToRegex(args.pattern.trim()) : null;
  const maxResults = Math.max(1, Math.min(500, args.maxResults ?? 100));

  const matched: string[] = [];
  for (const full of all) {
    try {
      await ctx.policy.assertAccess(full, "read");
    } catch (err) {
      if (err instanceof PolicyError) continue;
      continue;
    }
    const rel = path.relative(canonicalRoot, full).replace(/\\/g, "/");
    if (!matcher || matcher.test(rel)) {
      matched.push(rel);
      if (matched.length >= maxResults) break;
    }
  }

  return {
    root: canonicalRoot,
    count: matched.length,
    truncated: matched.length >= maxResults,
    files: matched,
  };
}

export async function toolGrepSearch(
  ctx: ToolContext,
  args: {
    query: string;
    isRegex?: boolean;
    caseSensitive?: boolean;
    include?: string;
    cwd?: string;
    maxMatches?: number;
    grantId?: string;
  },
) {
  if (!args.query) {
    throw new ToolError("INVALID_ARGS", "query nao pode ser vazia.");
  }
  if (args.isRegex && args.query.length > MAX_REGEX_LENGTH) {
    throw new ToolError("INVALID_REGEX", `Regex excede o limite de ${MAX_REGEX_LENGTH} caracteres.`);
  }
  const rootInput = args.cwd?.trim() || ctx.config().activeWorkspace;
  if (!rootInput) {
    throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo para grep_search.");
  }
  const canonicalRoot = await ctx.policy.assertAccess(rootInput, "read", args.grantId);
  const files = await collectFiles(canonicalRoot);
  const includeMatcher = args.include?.trim() ? globToRegex(args.include.trim()) : null;
  const maxMatches = Math.max(1, Math.min(300, args.maxMatches ?? 100));

  let regex: RegExp;
  try {
    const flags = args.caseSensitive ? "g" : "gi";
    regex = args.isRegex
      ? new RegExp(args.query, flags)
      : new RegExp(args.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  } catch (err) {
    throw new ToolError("INVALID_REGEX", `Regex invalida: ${(err as Error).message}`);
  }

  const matches: Array<{ file: string; line: number; preview: string }> = [];
  const deadline = Date.now() + MAX_GREP_MS;
  let timedOut = false;

  for (const full of files) {
    if (matches.length >= maxMatches) break;
    if (Date.now() > deadline) {
      timedOut = true;
      break;
    }
    const rel = path.relative(canonicalRoot, full).replace(/\\/g, "/");
    if (includeMatcher && !includeMatcher.test(rel)) continue;

    let canonicalFile: string;
    try {
      canonicalFile = await ctx.policy.assertAccess(full, "read");
    } catch (err) {
      if (err instanceof PolicyError) continue;
      continue;
    }

    let buf: Buffer;
    try {
      const st = await fs.stat(canonicalFile);
      if (st.size > 1024 * 1024) continue;
      buf = await fs.readFile(canonicalFile);
    } catch {
      continue;
    }
    if (isLikelyBinaryBuffer(buf)) continue;

    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if ((i & 63) === 0 && Date.now() > deadline) {
        timedOut = true;
        break;
      }
      const line = lines[i] ?? "";
      regex.lastIndex = 0;
      if (regex.test(line)) {
        const trimmed = line.trim();
        matches.push({
          file: rel,
          line: i + 1,
          preview: trimmed.length > 300 ? `${trimmed.slice(0, 300)}...` : trimmed,
        });
        if (matches.length >= maxMatches) break;
      }
    }
    if (timedOut) break;
  }

  return {
    root: canonicalRoot,
    query: args.query,
    count: matches.length,
    truncated: matches.length >= maxMatches || timedOut,
    matches,
  };
}
