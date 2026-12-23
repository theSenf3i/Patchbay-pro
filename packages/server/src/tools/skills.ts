import fs from "node:fs/promises";
import path from "node:path";
// @mr-only:start
import type { MasterRouterBundleMode } from "@gemini-local-bridge/shared";
import { buildMasterRouterBundle, routeMasterQuery } from "../master-router.js";
// @mr-only:end
import type { SkillsIndex } from "../skills.js";
import { ToolError, type ToolContext } from "./fs.js";

export interface SkillToolContext extends ToolContext {
  skills: SkillsIndex;
}

export async function toolListSkills(
  ctx: SkillToolContext,
  args: { query?: string; limit?: number; refresh?: boolean },
) {
  if (args.refresh) {
    await ctx.skills.refresh();
  }
  const items = await ctx.skills.listSkills({ query: args.query, limit: args.limit });
  return { count: items.length, skills: items };
}

export async function toolReadSkill(
  ctx: SkillToolContext,
  args: { name?: string; path?: string; startLine?: number; endLine?: number; grantId?: string },
) {
  let targetPath = args.path?.trim() ?? "";
  let resolvedName = args.name?.trim() ?? "";

  if (!targetPath) {
    if (!resolvedName) {
      throw new ToolError("INVALID_ARGS", "Informe name ou path da skill.");
    }
    const found = await ctx.skills.findSkillByName(resolvedName);
    if (!found) {
      throw new ToolError("NOT_FOUND", `Skill nao encontrada: ${resolvedName}`);
    }
    targetPath = found.path;
    resolvedName = found.name;
  }

  const canonical = await ctx.policy.assertAccess(targetPath, "read", args.grantId);
  if (args.path?.trim()) {
    const cfg = ctx.config();
    const allowedDirs = [
      ...cfg.skillRoots,
      ...(cfg.activeWorkspace
        ? [path.join(cfg.activeWorkspace, ".agents", "skills"), path.join(cfg.activeWorkspace, "skills")]
        : []),
    ].filter(Boolean);
    const base = path.basename(canonical).toLowerCase();
    const inSkillRoot = allowedDirs.some((dir) => {
      const normDir = path.resolve(dir).toLowerCase();
      const normCan = path.resolve(canonical).toLowerCase();
      return normCan === normDir || normCan.startsWith(`${normDir}${path.sep}`);
    });
    if (!inSkillRoot && base !== "skill.md") {
      throw new ToolError("INVALID_SKILL_PATH", "read_skill aceita apenas arquivos dentro das raizes de skills ou SKILL.md.");
    }
  }
  const raw = await fs.readFile(canonical, "utf8");
  const lines = raw.split(/\r?\n/);
  const startLine = Math.max(1, args.startLine ?? 1);
  const endLine = Math.min(lines.length, args.endLine ?? lines.length);
  const content = lines.slice(startLine - 1, endLine).join("\n");

  const maxChars = 24_000;
  const truncated = content.length > maxChars;
  return {
    name: resolvedName || path.basename(path.dirname(canonical)),
    path: canonical,
    totalLines: lines.length,
    startLine,
    endLine,
    truncated,
    content: truncated ? `${content.slice(0, maxChars)}\n... [truncado em ${maxChars} chars]` : content,
  };
}

export async function toolReadGlobalRules(
  ctx: SkillToolContext,
  args: { includeWorkspace?: boolean },
) {
  const cfg = ctx.config();
  const sections: Array<{ source: string; path: string; content: string }> = [];

  if (cfg.globalAgentsPath) {
    try {
      const canonical = await ctx.policy.assertAccess(cfg.globalAgentsPath, "read");
      const content = await fs.readFile(canonical, "utf8");
      sections.push({ source: "global-AGENTS.md", path: canonical, content });
    } catch {
      // global rules optional
    }
  }

  if (args.includeWorkspace !== false && cfg.activeWorkspace) {
    for (const filename of ["AGENTS.md", "GEMINI.md"]) {
      const candidate = path.join(cfg.activeWorkspace, filename);
      try {
        const canonical = await ctx.policy.assertAccess(candidate, "read");
        const content = await fs.readFile(canonical, "utf8");
        sections.push({ source: `workspace-${filename}`, path: canonical, content });
      } catch {
        // optional
      }
    }
  }

  return { count: sections.length, sections };
}

// @mr-only:start
export async function toolRouteSkills(
  ctx: SkillToolContext,
  args: { query: string; cwd?: string; category?: string; top?: number; minScore?: number },
) {
  let safeCwd: string | undefined = undefined;
  if (args.cwd?.trim()) {
    safeCwd = await ctx.policy.assertAccess(args.cwd.trim(), "read");
  }
  const routed = await routeMasterQuery(ctx.config(), ctx.store, {
    query: args.query,
    cwd: safeCwd,
    category: args.category,
    top: args.top,
    minScore: args.minScore,
  });
  return routed;
}

export async function toolBundleMasterRouter(
  ctx: SkillToolContext,
  args: {
    query: string;
    cwd?: string;
    mode?: MasterRouterBundleMode;
    includeGlobalRules?: boolean;
    includeWorkspaceRules?: boolean;
  },
) {
  let safeCwd: string | undefined = undefined;
  if (args.cwd?.trim()) {
    safeCwd = await ctx.policy.assertAccess(args.cwd.trim(), "read");
  }
  const routed = await routeMasterQuery(ctx.config(), ctx.store, {
    query: args.query,
    cwd: safeCwd,
  });
  const bundle = await buildMasterRouterBundle(ctx.config(), ctx.policy, {
    result: routed.result,
    selectedSkills: routed.defaultSelection.skills,
    selectedAgents: routed.defaultSelection.agents,
    mode: args.mode,
    includeGlobalRules: args.includeGlobalRules,
    includeWorkspaceRules: args.includeWorkspaceRules,
  });
  return {
    result: routed.result,
    bundle,
  };
}
// @mr-only:end
