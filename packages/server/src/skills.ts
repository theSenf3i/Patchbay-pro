import fs from "node:fs/promises";
import path from "node:path";
import type { SkillSummary } from "@gemini-local-bridge/shared";
import type { BridgeConfig } from "./config.js";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "__pycache__"]);

export function parseSkillFrontmatter(markdown: string, fallbackName: string): {
  name: string;
  description: string;
} {
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch || !fmMatch[1]) {
    return { name: fallbackName, description: "" };
  }
  const lines = fmMatch[1].split(/\r?\n/);
  let name = fallbackName;
  let description = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const nameMatch = line.match(/^name:\s*(.+?)\s*$/);
    if (nameMatch && nameMatch[1]) {
      name = nameMatch[1].replace(/^["']|["']$/g, "").trim();
      continue;
    }
    const descMatch = line.match(/^description:\s*(.*)$/);
    if (descMatch) {
      const rest = (descMatch[1] ?? "").trim();
      if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
        const collected: string[] = [];
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j] ?? "";
          if (/^[a-zA-Z0-9_-]+:\s*/.test(next)) {
            break;
          }
          collected.push(next.trim());
          i = j;
        }
        description = collected.filter(Boolean).join(" ").trim();
      } else {
        description = rest.replace(/^["']|["']$/g, "").trim();
      }
    }
  }

  return { name: name || fallbackName, description };
}

async function scanSkillDir(
  dirPath: string,
  sourceLabel: string,
  depth: number,
  maxDepth: number,
  out: SkillSummary[],
): Promise<void> {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === "skill.md") {
      const full = path.join(dirPath, entry.name);
      try {
        const raw = await fs.readFile(full, "utf8");
        const parsed = parseSkillFrontmatter(raw, path.basename(dirPath));
        out.push({
          name: parsed.name,
          description: parsed.description,
          path: full,
          source: sourceLabel,
        });
      } catch {
        // skip unreadable skill
      }
    } else if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      await scanSkillDir(path.join(dirPath, entry.name), sourceLabel, depth + 1, maxDepth, out);
    }
  }
}

export class SkillsIndex {
  private cached: SkillSummary[] | null = null;

  constructor(private readonly getConfig: () => BridgeConfig) {}

  async refresh(): Promise<SkillSummary[]> {
    const cfg = this.getConfig();
    const roots: Array<{ dir: string; label: string }> = cfg.skillRoots.map((dir) => ({
      dir,
      label: path.basename(dir) || dir,
    }));

    if (cfg.activeWorkspace) {
      roots.push(
        { dir: path.join(cfg.activeWorkspace, ".agents", "skills"), label: "workspace/.agents" },
        { dir: path.join(cfg.activeWorkspace, "skills"), label: "workspace/skills" },
      );
    }

    const found: SkillSummary[] = [];
    for (const r of roots) {
      await scanSkillDir(r.dir, r.label, 0, 4, found);
    }

    // Deduplicate by lower-cased path, then keep unique names preferring workspace/config skills first
    const byPath = new Map<string, SkillSummary>();
    for (const s of found) {
      const key = s.path.toLowerCase();
      if (!byPath.has(key)) {
        byPath.set(key, s);
      }
    }

    const sorted = Array.from(byPath.values()).sort((a, b) => a.name.localeCompare(b.name));
    this.cached = sorted;
    return sorted;
  }

  async listSkills(params?: { query?: string; limit?: number }): Promise<SkillSummary[]> {
    const all = this.cached ?? (await this.refresh());
    const q = params?.query?.trim().toLowerCase() ?? "";
    const filtered = q
      ? all.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q) ||
            s.source.toLowerCase().includes(q),
        )
      : all;
    const limit = params?.limit ?? 120;
    return filtered.slice(0, limit);
  }

  async findSkillByName(name: string): Promise<SkillSummary | null> {
    const clean = name.replace(/^\//, "").trim().toLowerCase();
    const all = this.cached ?? (await this.refresh());
    const hit = all.find((s) => s.name.toLowerCase() === clean);
    if (hit) return hit;

    // @mr-only:start
    // Fallback to CATALOGO_INDEX.json if present
    const cfg = this.getConfig();
    const indexPath = path.join(cfg.masterRouter.guideRoot, "catalogo", "CATALOGO_INDEX.json");
    try {
      const raw = await fs.readFile(indexPath, "utf8");
      const parsed = JSON.parse(raw) as {
        entries?: Array<{ name?: string; description?: string; path?: string; source?: string }>;
        agents?: Array<{ name?: string; description?: string; path?: string }>;
      };
      const entry = (parsed.entries ?? []).find((e) => e.name?.toLowerCase() === clean);
      if (entry && entry.path) {
        return {
          name: entry.name ?? clean,
          description: entry.description ?? "",
          path: entry.path,
          source: entry.source ?? "catalog",
        };
      }
      const ag = (parsed.agents ?? []).find((a) => a.name?.toLowerCase() === clean);
      if (ag && ag.path) {
        return {
          name: ag.name ?? clean,
          description: ag.description ?? "",
          path: ag.path,
          source: "agent",
        };
      }
    } catch {
      // ignore missing catalog
    }
    // @mr-only:end
    return null;
  }
}
