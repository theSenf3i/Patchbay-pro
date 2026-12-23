import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { ToolError, type ToolContext } from "./fs.js";

const execFileAsync = promisify(execFile);

const HARDENED_GIT_FLAGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.pager=cat",
  "-c",
  "diff.external=",
];

async function runGit(cwd: string, gitArgs: string[]): Promise<string> {
  try {
    const ceiling = path.dirname(cwd);
    const { stdout } = await execFileAsync("git", [...HARDENED_GIT_FLAGS, ...gitArgs], {
      cwd,
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_CEILING_DIRECTORIES: ceiling,
      },
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new ToolError("GIT_ERROR", (e.stderr || e.message || "Falha ao executar git").trim());
  }
}

export async function toolGitStatus(ctx: ToolContext, args: { cwd?: string; grantId?: string }) {
  const rootInput = args.cwd?.trim() || ctx.config().activeWorkspace;
  if (!rootInput) {
    throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo para git_status.");
  }
  const canonical = await ctx.policy.assertAccess(rootInput, "read", args.grantId);
  const out = await runGit(canonical, ["status", "--porcelain=v1", "-b"]);
  const lines = out.split(/\r?\n/).filter(Boolean);
  const branch = lines[0]?.startsWith("## ") ? lines[0].slice(3) : "unknown";
  const files = lines.slice(branch === "unknown" ? 0 : 1).map((line) => ({
    status: line.slice(0, 2).trim() || "??",
    path: line.slice(3),
  }));
  return { cwd: canonical, branch, files };
}

export async function toolGitDiff(
  ctx: ToolContext,
  args: { cwd?: string; staged?: boolean; path?: string; grantId?: string },
) {
  const rootInput = args.cwd?.trim() || ctx.config().activeWorkspace;
  if (!rootInput) {
    throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo para git_diff.");
  }
  const canonical = await ctx.policy.assertAccess(rootInput, "read", args.grantId);
  const gitArgs = ["diff", "--no-ext-diff", "--no-textconv"];
  if (args.staged) gitArgs.push("--staged");
  if (args.path?.trim()) {
    const targetPath = path.resolve(canonical, args.path.trim());
    const canonicalTarget = await ctx.policy.assertAccess(targetPath, "read");
    gitArgs.push("--", canonicalTarget);
  }
  const diffText = await runGit(canonical, gitArgs);
  const maxChars = 24_000;
  const truncated = diffText.length > maxChars;
  return {
    cwd: canonical,
    staged: Boolean(args.staged),
    truncated,
    diff: truncated ? `${diffText.slice(0, maxChars)}\n... [diff truncado em ${maxChars} chars]` : diffText,
  };
}

export async function toolGitLog(
  ctx: ToolContext,
  args: { cwd?: string; limit?: number; grantId?: string },
) {
  const rootInput = args.cwd?.trim() || ctx.config().activeWorkspace;
  if (!rootInput) {
    throw new ToolError("NO_WORKSPACE", "Nenhum workspace ativo para git_log.");
  }
  const canonical = await ctx.policy.assertAccess(rootInput, "read", args.grantId);
  const limit = Math.max(1, Math.min(50, args.limit ?? 15));
  const raw = await runGit(canonical, [
    "log",
    `--max-count=${limit}`,
    "--pretty=format:%H%x09%an%x09%ad%x09%s",
    "--date=short",
  ]);
  const commits = raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash = "", author = "", date = "", subject = ""] = line.split("\t");
      return { hash, author, date, subject };
    });
  return { cwd: canonical, commits };
}
