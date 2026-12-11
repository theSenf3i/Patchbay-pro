import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PolicyError } from "./policy.js";
import {
  ToolError,
  toolDeletePath,
  toolEditFile,
  toolListDir,
  toolMovePath,
  toolReadFile,
  toolWriteFile,
} from "./tools/fs.js";
import { toolGitDiff, toolGitLog, toolGitStatus } from "./tools/git.js";
import { toolFindFiles, toolGrepSearch } from "./tools/search.js";
import {
  type SkillToolContext,
  // @mr-only:start
  toolBundleMasterRouter,
  // @mr-only:end
  toolListSkills,
  toolReadGlobalRules,
  toolReadSkill,
  // @mr-only:start
  toolRouteSkills,
  // @mr-only:end
} from "./tools/skills.js";
import type { TerminalManager } from "./tools/terminal.js";
import {
  toolManageChecklist,
  toolManageTasks,
  toolReadArtifact,
  toolSaveArtifact,
} from "./tools/workflow.js";

export interface BridgeMcpContext extends SkillToolContext {
  terminal: TerminalManager;
}

function okResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function errorResult(err: unknown) {
  if (err instanceof PolicyError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            ok: false,
            code: err.code,
            message: err.message,
            details: err.details,
          }),
        },
      ],
    };
  }
  if (err instanceof ToolError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            ok: false,
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          }),
        },
      ],
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          ok: false,
          code: "INTERNAL_TOOL_ERROR",
          message: msg,
        }),
      },
    ],
  };
}

function wrapHandler<T>(fn: (args: T) => Promise<unknown>) {
  return async (args: T) => {
    try {
      const data = await fn(args);
      return okResult(data);
    } catch (err) {
      return errorResult(err);
    }
  };
}

export function createBridgeMcpServer(ctx: BridgeMcpContext): McpServer {
  const server = new McpServer({
    name: "gemini-local-bridge",
    version: "0.1.0",
  });

  server.registerTool(
    "list_dir",
    {
      description: "List files and directories inside a path (defaults to active workspace), respecting .gitignore.",
      inputSchema: {
        path: z.string().optional(),
        depth: z.number().int().min(1).max(3).optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolListDir(ctx, args)),
  );

  server.registerTool(
    "read_file",
    {
      description: "Read a UTF-8 file with optional startLine/endLine and maxChars truncation.",
      inputSchema: {
        path: z.string(),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
        maxChars: z.number().int().min(500).max(100000).optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolReadFile(ctx, args)),
  );

  server.registerTool(
    "write_file",
    {
      description: "Create, overwrite, or append a file with automatic checkpoint and unified diff.",
      inputSchema: {
        path: z.string(),
        content: z.string(),
        overwrite: z.boolean().optional(),
        append: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        turnId: z.string().optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolWriteFile(ctx, args)),
  );

  server.registerTool(
    "edit_file",
    {
      description: "Apply exact target/replacement or atomic edits[] to a file with checkpoint and unified diff.",
      inputSchema: {
        path: z.string(),
        target: z.string().optional(),
        replacement: z.string().optional(),
        edits: z
          .array(
            z.object({
              target: z.string(),
              replacement: z.string(),
              replaceAll: z.boolean().optional(),
            }),
          )
          .optional(),
        replaceAll: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        turnId: z.string().optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolEditFile(ctx, args)),
  );

  server.registerTool(
    "move_path",
    {
      description: "Move or rename a file or directory inside allowed paths.",
      inputSchema: {
        from: z.string(),
        to: z.string(),
        overwrite: z.boolean().optional(),
        turnId: z.string().optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolMovePath(ctx, args)),
  );

  server.registerTool(
    "delete_path",
    {
      description: "Delete a file (captured to checkpoint) or directory (requires recursive: true).",
      inputSchema: {
        path: z.string(),
        recursive: z.boolean().optional(),
        turnId: z.string().optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolDeletePath(ctx, args)),
  );

  server.registerTool(
    "find_files",
    {
      description: "Find files matching an optional glob pattern inside workspace or cwd.",
      inputSchema: {
        pattern: z.string().optional(),
        cwd: z.string().optional(),
        maxResults: z.number().int().min(1).max(500).optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolFindFiles(ctx, args)),
  );

  server.registerTool(
    "grep_search",
    {
      description: "Search text or regex matches across files respecting .gitignore and skipping binaries.",
      inputSchema: {
        query: z.string(),
        isRegex: z.boolean().optional(),
        caseSensitive: z.boolean().optional(),
        include: z.string().optional(),
        cwd: z.string().optional(),
        maxMatches: z.number().int().min(1).max(300).optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolGrepSearch(ctx, args)),
  );

  server.registerTool(
    "run_command",
    {
      description: "Run a PowerShell command in workspace or cwd, optionally in background.",
      inputSchema: {
        command: z.string(),
        cwd: z.string().optional(),
        timeoutSeconds: z.number().int().min(1).max(300).optional(),
        background: z.boolean().optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => ctx.terminal.runCommand(args)),
  );

  server.registerTool(
    "list_tasks",
    {
      description: "List active and recent terminal command tasks.",
      inputSchema: {},
    },
    wrapHandler(async () => ({ tasks: ctx.terminal.listTasks() })),
  );

  server.registerTool(
    "task_status",
    {
      description: "Get status and output tail of a terminal task.",
      inputSchema: { taskId: z.string() },
    },
    wrapHandler(async (args) => ctx.terminal.getTaskStatus(args.taskId)),
  );

  server.registerTool(
    "send_input",
    {
      description: "Send stdin text to a running background terminal task.",
      inputSchema: { taskId: z.string(), input: z.string() },
    },
    wrapHandler(async (args) => ctx.terminal.sendInput(args.taskId, args.input)),
  );

  server.registerTool(
    "kill_task",
    {
      description: "Terminate a running terminal task and its child process tree.",
      inputSchema: { taskId: z.string() },
    },
    wrapHandler((args) => ctx.terminal.killTask(args.taskId)),
  );

  server.registerTool(
    "git_status",
    {
      description: "Show git branch and porcelain status for workspace or cwd.",
      inputSchema: { cwd: z.string().optional(), grantId: z.string().optional() },
    },
    wrapHandler((args) => toolGitStatus(ctx, args)),
  );

  server.registerTool(
    "git_diff",
    {
      description: "Show git diff (working tree or staged).",
      inputSchema: {
        cwd: z.string().optional(),
        staged: z.boolean().optional(),
        path: z.string().optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolGitDiff(ctx, args)),
  );

  server.registerTool(
    "git_log",
    {
      description: "Show recent git commits.",
      inputSchema: {
        cwd: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolGitLog(ctx, args)),
  );

  server.registerTool(
    "manage_checklist",
    {
      description: "Get or update the live session plan checklist steps.",
      inputSchema: {
        action: z.enum(["get", "set", "update"]),
        steps: z
          .array(
            z.object({
              title: z.string(),
              status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]),
            }),
          )
          .optional(),
      },
    },
    wrapHandler((args) => toolManageChecklist(ctx, args)),
  );

  server.registerTool(
    "manage_tasks",
    {
      description: "List, create, update, or delete persistent workspace tasks (todo/in_progress/done).",
      inputSchema: {
        action: z.enum(["list", "create", "update", "delete"]),
        id: z.string().optional(),
        title: z.string().optional(),
        details: z.string().optional(),
        status: z.enum(["todo", "in_progress", "done"]).optional(),
        priority: z.number().int().min(1).max(5).optional(),
      },
    },
    wrapHandler((args) => toolManageTasks(ctx, args)),
  );

  server.registerTool(
    "save_artifact",
    {
      description: "Save a named markdown/text artifact in the workspace store.",
      inputSchema: { name: z.string(), content: z.string() },
    },
    wrapHandler((args) => toolSaveArtifact(ctx, args)),
  );

  server.registerTool(
    "read_artifact",
    {
      description: "List artifacts (when name omitted) or read a named artifact.",
      inputSchema: { name: z.string().optional() },
    },
    wrapHandler((args) => toolReadArtifact(ctx, args)),
  );

  server.registerTool(
    "list_skills",
    {
      description: "List indexed SKILL.md entries (names and descriptions only) across configured skill roots.",
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
        refresh: z.boolean().optional(),
      },
    },
    wrapHandler((args) => toolListSkills(ctx, args)),
  );

  server.registerTool(
    "read_skill",
    {
      description: "Read a SKILL.md or agent playbook by name or allowlisted path.",
      inputSchema: {
        name: z.string().optional(),
        path: z.string().optional(),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
        grantId: z.string().optional(),
      },
    },
    wrapHandler((args) => toolReadSkill(ctx, args)),
  );

  server.registerTool(
    "read_global_rules",
    {
      description: "Read global AGENTS.md and optional workspace AGENTS.md/GEMINI.md.",
      inputSchema: { includeWorkspace: z.boolean().optional() },
    },
    wrapHandler((args) => toolReadGlobalRules(ctx, args)),
  );

  // @mr-only:start
  server.registerTool(
    "route_skills",
    {
      description: "Run /master-router graph lookup (route_lookup.py) to classify Tier, domains, [card] micro-rules, and [full-read] paths.",
      inputSchema: {
        query: z.string(),
        cwd: z.string().optional(),
        category: z.string().optional(),
        top: z.number().int().min(0).max(50).optional(),
        minScore: z.number().int().min(0).max(200).optional(),
      },
    },
    wrapHandler((args) => toolRouteSkills(ctx, args)),
  );

  server.registerTool(
    "bundle_master_router",
    {
      description: "Run /master-router and package a 2-level token-economy bundle (smart-attach, lazy-mcp, or inline).",
      inputSchema: {
        query: z.string(),
        cwd: z.string().optional(),
        mode: z.enum(["smart-attach", "lazy-mcp", "inline"]).optional(),
        includeGlobalRules: z.boolean().optional(),
        includeWorkspaceRules: z.boolean().optional(),
      },
    },
    wrapHandler((args) => toolBundleMasterRouter(ctx, args)),
  );
  // @mr-only:end

  return server;
}
