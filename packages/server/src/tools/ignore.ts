import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "coverage",
  ".turbo",
  ".cache",
]);

export interface IgnoreFilter {
  shouldIgnore(relPosix: string, isDir: boolean): boolean;
}

function globSegmentToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i");
}

export async function loadIgnoreFilter(rootDir: string): Promise<IgnoreFilter> {
  const dirNames = new Set<string>(DEFAULT_IGNORE_DIRS);
  const fileMatchers: RegExp[] = [];

  try {
    const raw = await fs.readFile(path.join(rootDir, ".gitignore"), "utf8");
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith("!")) continue;
      const clean = line.replace(/^\.\//, "").replace(/^\/+/, "");
      if (!clean) continue;
      if (clean.endsWith("/")) {
        const d = clean.slice(0, -1);
        if (!d.includes("/") && !d.includes("*")) {
          dirNames.add(d);
        } else {
          fileMatchers.push(globSegmentToRegex(clean.slice(0, -1)));
        }
      } else if (!clean.includes("/") && !clean.includes("*")) {
        dirNames.add(clean);
        fileMatchers.push(globSegmentToRegex(clean));
      } else {
        fileMatchers.push(globSegmentToRegex(clean));
      }
    }
  } catch {
    // No .gitignore — use defaults only
  }

  return {
    shouldIgnore(relPosix: string, isDir: boolean): boolean {
      const clean = relPosix.replace(/\\/g, "/").replace(/^\/+/, "");
      if (!clean) return false;
      const parts = clean.split("/");
      for (const part of parts) {
        if (dirNames.has(part)) return true;
      }
      const base = parts[parts.length - 1] ?? "";
      for (const rx of fileMatchers) {
        if (rx.test(base) || rx.test(clean)) return true;
      }
      void isDir;
      return false;
    },
  };
}

export function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 4096);
  for (let i = 0; i < checkLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}
