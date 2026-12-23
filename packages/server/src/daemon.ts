import crypto from "node:crypto";
import fs from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  AccessScopeSchema,
  // @mr-only:start
  MasterRouterBundleModeSchema,
  MasterRouterResultSchema,
  MasterRouterSettingsSchema,
  // @mr-only:end
} from "@gemini-local-bridge/shared";
import { z } from "zod";
import { AuditLogger } from "./audit.js";
import { listCheckpoints, revertCheckpoint, revertTurnCheckpoints } from "./checkpoints.js";
import {
  type BridgeConfig,
  generateToken,
  getDefaultConfigDir,
  loadOrCreateConfig,
  patchConfigFields,
  saveConfig,
  toPublicConfig,
} from "./config.js";
// @mr-only:start
import {
  buildMasterRouterBundle,
  getCatalogCategories,
  getMasterRouterStatus,
  getRouterHistory,
  routeMasterQuery,
} from "./master-router.js";
// @mr-only:end
import { McpHub } from "./mcp-hub.js";
import { createBridgeMcpServer } from "./mcp-server.js";
import { AccessPolicy, PolicyError } from "./policy.js";
import { SkillsIndex } from "./skills.js";
import { BridgeStore } from "./store.js";
import { buildFileBundle } from "./tools/fs.js";
import { TerminalManager } from "./tools/terminal.js";

export interface DaemonStartOptions {
  configDir?: string;
  port?: number;
  workspace?: string;
  rotateToken?: boolean;
  resetPair?: boolean;
  quiet?: boolean;
}

export interface RunningDaemon {
  url: string;
  port: number;
  token: string;
  configDir: string;
  close: () => Promise<void>;
}

const EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/([a-p]{32})$/i;

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendError(res: ServerResponse, status: number, code: string, message: string, details?: unknown): void {
  sendJson(res, status, {
    ok: false,
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  });
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new BodyTooLargeError(`Payload excede limite de ${maxBytes} bytes.`);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BadJsonError("JSON invalido no corpo da requisicao.");
  }
}

class BodyTooLargeError extends Error {}
class BadJsonError extends Error {}

function checkOrigin(
  origin: string | undefined,
  pathname: string,
  config: BridgeConfig,
  actualPort: number,
): { allowed: boolean; extensionId?: string } {
  if (!origin) {
    // Direct non-browser client (Node test, CLI, MCP HTTP client) still gated by Bearer token
    return { allowed: true };
  }

  const extMatch = origin.match(EXTENSION_ORIGIN_RE);
  if (extMatch && extMatch[1]) {
    const extId = extMatch[1].toLowerCase();
    if (config.allowedExtensionIds.length === 0) {
      // Before pairing, allow pairing + health check from any valid Chrome extension ID
      if (pathname === "/api/pair" || pathname === "/api/health") {
        return { allowed: true, extensionId: extId };
      }
      return { allowed: false };
    }
    const isPaired = config.allowedExtensionIds.some((id) => id.toLowerCase() === extId);
    return isPaired ? { allowed: true, extensionId: extId } : { allowed: false };
  }

  // Strictly disallow null, https://, and arbitrary web origins
  void actualPort;
  return { allowed: false };
}

export async function startDaemon(options: DaemonStartOptions = {}): Promise<RunningDaemon> {
  const configDir = options.configDir ? path.resolve(options.configDir) : getDefaultConfigDir();
  let config = await loadOrCreateConfig(configDir);

  let configDirty = false;
  if (options.rotateToken) {
    config.token = generateToken();
    configDirty = true;
  }
  if (options.resetPair) {
    config.allowedExtensionIds = [];
    configDirty = true;
  }
  if (options.workspace) {
    config = patchConfigFields(config, { activeWorkspace: options.workspace });
    configDirty = true;
  }
  if (configDirty) {
    await saveConfig(configDir, config);
  }

  const store = new BridgeStore(configDir);
  const audit = new AuditLogger(configDir);
  const policy = new AccessPolicy(configDir, () => config);
  const skills = new SkillsIndex(() => config);
  const terminal = new TerminalManager(() => config, policy);
  const mcpCtx = { config: () => config, policy, store, skills, terminal };
  const mcpHub = new McpHub(() => config, mcpCtx);
  await mcpHub.start();
  const mcpStdioPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "mcp-stdio.js");

  const desiredPort = options.port !== undefined ? options.port : config.port;
  let boundPort = desiredPort;

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
    const allowedHosts = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);
    if (!hostHeader || !allowedHosts.has(hostHeader)) {
      sendError(res, 403, "HOST_FORBIDDEN", "Header Host nao autorizado.");
      return;
    }
    const urlObj = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort || 47821}`);
    const pathname = urlObj.pathname;
    const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : undefined;

    const originCheck = checkOrigin(originHeader, pathname, config, boundPort);
    if (!originCheck.allowed) {
      sendError(res, 403, "ORIGIN_FORBIDDEN", "Origin nao autorizado.");
      return;
    }

    if (originHeader) {
      res.setHeader("Access-Control-Allow-Origin", originHeader);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    }

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        service: "gemini-local-bridge",
        paired: config.allowedExtensionIds.length > 0,
      });
      return;
    }

    // Enforce Bearer token on every endpoint except /api/health
    const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const providedToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!providedToken || !timingSafeMatch(providedToken, config.token)) {
      sendError(res, 401, "UNAUTHORIZED", "Token Bearer ausente ou invalido.");
      return;
    }

    const maxBodyBytes =
      pathname === "/api/tools/call" || pathname === "/api/files/bundle"
        ? 12 * 1024 * 1024
        : 1024 * 1024;

    let body: unknown = {};
    if (method === "POST" || method === "PATCH" || method === "PUT") {
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          sendError(res, 413, "PAYLOAD_TOO_LARGE", err.message);
          return;
        }
        sendError(res, 400, "BAD_JSON", (err as Error).message);
        return;
      }
    }

    try {
      // --- Pairing ---
      if (method === "POST" && pathname === "/api/pair") {
        const parsed = z.object({ extensionId: z.string().optional() }).safeParse(body);
        const originExtId = originCheck.extensionId?.toLowerCase() ?? "";
        const bodyExtId = parsed.data?.extensionId?.toLowerCase() ?? "";
        if (!originExtId || (bodyExtId && bodyExtId !== originExtId) || !/^[a-p]{32}$/.test(originExtId)) {
          sendError(res, 400, "INVALID_EXTENSION_ID", "Pareamento exige header Origin chrome-extension:// valido correspondente.");
          return;
        }
        const extId = originExtId;
        if (config.allowedExtensionIds.length === 0) {
          config.allowedExtensionIds = [extId];
          await saveConfig(configDir, config);
        } else if (!config.allowedExtensionIds.some((id) => id.toLowerCase() === extId)) {
          sendError(res, 403, "ALREADY_PAIRED", "Bridge ja pareado com outra extensao. Use --reset-pair se quiser trocar.");
          return;
        }
        sendJson(res, 200, { ok: true, pairedExtensionId: extId, config: toPublicConfig(config, mcpStdioPath) });
        return;
      }

      // --- Config ---
      if (method === "GET" && pathname === "/api/config") {
        sendJson(res, 200, { ok: true, config: toPublicConfig(config, mcpStdioPath) });
        return;
      }

      if (method === "PATCH" && pathname === "/api/config") {
        const patchSchema = z.object({
          activeWorkspace: z.string().optional(),
          allowedRoots: z.array(z.string()).optional(),
          accessScope: AccessScopeSchema.optional(),
          skillRoots: z.array(z.string()).optional(),
          globalAgentsPath: z.string().optional(),
          // @mr-only:start
          masterRouter: MasterRouterSettingsSchema.partial().optional(),
          // @mr-only:end
        });
        const parsed = patchSchema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Configuracao invalida.", parsed.error.issues);
          return;
        }
        if (parsed.data.activeWorkspace && parsed.data.activeWorkspace.trim()) {
          const targetWs = path.resolve(parsed.data.activeWorkspace.trim());
          try {
            const st = await fs.stat(targetWs);
            if (!st.isDirectory()) {
              sendError(res, 400, "INVALID_WORKSPACE", `Workspace nao e uma pasta: ${targetWs}`);
              return;
            }
          } catch {
            sendError(res, 400, "WORKSPACE_NOT_FOUND", `Pasta nao encontrada: ${targetWs}`);
            return;
          }
        }
        config = patchConfigFields(config, parsed.data);
        await saveConfig(configDir, config);
        await skills.refresh();
        await audit.log({
          ts: new Date().toISOString(),
          source: "extension",
          tool: "config_patch",
          ok: true,
          durationMs: 0,
          args: parsed.data as Record<string, unknown>,
        });
        sendJson(res, 200, { ok: true, config: toPublicConfig(config, mcpStdioPath) });
        return;
      }

      // --- One-time override grant ---
      if (method === "POST" && pathname === "/api/grants/once") {
        const schema = z.object({
          path: z.string().min(1),
          op: z.enum(["read", "write"]).default("read"),
          allowSensitive: z.boolean().optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Dados invalidos para grant.");
          return;
        }
        const grant = await policy.issueOnceGrant(parsed.data);
        await audit.log({
          ts: new Date().toISOString(),
          source: "extension",
          tool: "grant_once",
          ok: true,
          durationMs: 0,
          args: { path: grant.canonicalPath, op: parsed.data.op, allowSensitive: Boolean(parsed.data.allowSensitive) },
        });
        sendJson(res, 200, { ok: true, ...grant });
        return;
      }

      // --- Tools (via InMemoryTransport MCP Hub) ---
      if (method === "GET" && pathname === "/api/tools") {
        const tools = await mcpHub.listTools();
        sendJson(res, 200, { ok: true, tools });
        return;
      }

      if (method === "POST" && pathname === "/api/tools/call") {
        const schema = z.object({
          tool: z.string().min(1),
          args: z.record(z.unknown()).default({}),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe tool e args.");
          return;
        }
        const t0 = Date.now();
        const result = await mcpHub.callTool(parsed.data.tool, parsed.data.args);
        await audit.log({
          ts: new Date().toISOString(),
          source: "extension",
          tool: parsed.data.tool,
          ok: result.ok,
          durationMs: Date.now() - t0,
          args: parsed.data.args,
          errorCode: result.error?.code,
        });
        sendJson(res, 200, result);
        return;
      }

      // --- Files Tree & Bundle ---
      if (method === "GET" && pathname === "/api/files/tree") {
        const dirPath = urlObj.searchParams.get("path") ?? undefined;
        const depthRaw = Number(urlObj.searchParams.get("depth") ?? "2");
        const depth = Number.isFinite(depthRaw) ? Math.max(1, Math.min(3, depthRaw)) : 2;
        const result = await mcpHub.callTool("list_dir", {
          ...(dirPath ? { path: dirPath } : {}),
          depth,
        });
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (method === "POST" && pathname === "/api/files/bundle") {
        const schema = z.object({
          items: z
            .array(
              z.object({
                path: z.string().min(1),
                startLine: z.number().int().min(1).optional(),
                endLine: z.number().int().min(1).optional(),
                grantId: z.string().optional(),
              }),
            )
            .min(1),
          mode: z.enum(["attach", "bundle-md", "inline"]).default("attach"),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe items[] para bundle.");
          return;
        }
        const bundled = await buildFileBundle({ config: () => config, policy, store }, parsed.data);
        sendJson(res, 200, { ok: true, ...bundled });
        return;
      }

      // @mr-only:start
      // --- Master Router ---
      if (method === "GET" && pathname === "/api/master-router/status") {
        const status = await getMasterRouterStatus(config);
        sendJson(res, 200, { ok: true, status });
        return;
      }

      if (method === "GET" && pathname === "/api/master-router/categories") {
        const categories = await getCatalogCategories(config);
        sendJson(res, 200, { ok: true, categories });
        return;
      }

      if (method === "POST" && pathname === "/api/master-router/route") {
        const schema = z.object({
          query: z.string().min(1),
          cwd: z.string().optional(),
          category: z.string().optional(),
          top: z.number().int().min(0).max(50).optional(),
          minScore: z.number().int().min(0).max(200).optional(),
          saveHistory: z.boolean().optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe query valida para route.");
          return;
        }
        const routed = await routeMasterQuery(config, store, parsed.data);
        sendJson(res, 200, { ok: true, ...routed });
        return;
      }

      if (method === "POST" && pathname === "/api/master-router/bundle") {
        const schema = z.object({
          result: MasterRouterResultSchema,
          selectedSkills: z.array(z.string()).optional(),
          selectedAgents: z.array(z.string()).optional(),
          mode: MasterRouterBundleModeSchema.optional(),
          includeGlobalRules: z.boolean().optional(),
          includeWorkspaceRules: z.boolean().optional(),
          includeReferences: z.array(z.string()).optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Payload invalido para bundle.", parsed.error.issues);
          return;
        }
        const bundle = await buildMasterRouterBundle(config, policy, parsed.data);
        sendJson(res, 200, { ok: true, bundle });
        return;
      }

      if (method === "GET" && pathname === "/api/master-router/history") {
        const ws = urlObj.searchParams.get("workspace") ?? config.activeWorkspace;
        const limit = Number(urlObj.searchParams.get("limit") ?? "15");
        const history = getRouterHistory(store, ws, Number.isFinite(limit) ? limit : 15);
        sendJson(res, 200, { ok: true, history });
        return;
      }
      // @mr-only:end

      // --- Skills ---
      if (method === "GET" && pathname === "/api/skills") {
        const q = urlObj.searchParams.get("query") ?? undefined;
        const list = await skills.listSkills({ query: q, limit: 300 });
        sendJson(res, 200, { ok: true, skills: list });
        return;
      }

      if (method === "POST" && pathname === "/api/skills/refresh") {
        const list = await skills.refresh();
        sendJson(res, 200, { ok: true, count: list.length, skills: list });
        return;
      }

      if (method === "GET" && pathname === "/api/skills/read") {
        const name = urlObj.searchParams.get("name") ?? undefined;
        const skillPath = urlObj.searchParams.get("path") ?? undefined;
        const resTool = await mcpHub.callTool("read_skill", {
          ...(name ? { name } : {}),
          ...(skillPath ? { path: skillPath } : {}),
        });
        sendJson(res, resTool.ok ? 200 : 404, resTool);
        return;
      }

      // --- Tasks & Checklist ---
      if (method === "GET" && pathname === "/api/tasks") {
        const ws = config.activeWorkspace || "__global__";
        sendJson(res, 200, { ok: true, tasks: store.listTasks(ws), checklist: store.getChecklist(ws) });
        return;
      }

      if (method === "POST" && pathname === "/api/tasks") {
        const schema = z.object({
          title: z.string().min(1),
          details: z.string().optional(),
          status: z.enum(["todo", "in_progress", "done"]).optional(),
          priority: z.number().int().min(1).max(5).optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe title para tarefa.");
          return;
        }
        const task = store.createTask({
          workspace: config.activeWorkspace || "__global__",
          ...parsed.data,
        });
        sendJson(res, 201, { ok: true, task });
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
      if (taskMatch && taskMatch[1]) {
        const id = decodeURIComponent(taskMatch[1]);
        if (method === "PATCH") {
          const schema = z.object({
            title: z.string().min(1).optional(),
            details: z.string().optional(),
            status: z.enum(["todo", "in_progress", "done"]).optional(),
            priority: z.number().int().min(1).max(5).optional(),
          });
          const parsed = schema.safeParse(body);
          if (!parsed.success) {
            sendError(res, 400, "VALIDATION_ERROR", "Dados invalidos para tarefa.");
            return;
          }
          const task = store.updateTask(id, parsed.data);
          if (!task) {
            sendError(res, 404, "NOT_FOUND", "Tarefa nao encontrada.");
            return;
          }
          sendJson(res, 200, { ok: true, task });
          return;
        }
        if (method === "DELETE") {
          const deleted = store.deleteTask(id);
          sendJson(res, deleted ? 200 : 404, { ok: deleted });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/checklist") {
        const schema = z.object({
          steps: z.array(
            z.object({
              title: z.string(),
              status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]),
            }),
          ),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Steps invalidos.");
          return;
        }
        const steps = store.setChecklist(config.activeWorkspace || "__global__", parsed.data.steps);
        sendJson(res, 200, { ok: true, steps });
        return;
      }

      // --- Checkpoints ---
      if (method === "GET" && pathname === "/api/checkpoints") {
        const limit = Number(urlObj.searchParams.get("limit") ?? "50");
        const items = listCheckpoints(store, config.activeWorkspace, Number.isFinite(limit) ? limit : 50);
        sendJson(res, 200, { ok: true, checkpoints: items });
        return;
      }

      const chkRevertMatch = pathname.match(/^\/api\/checkpoints\/([^/]+)\/revert$/);
      if (method === "POST" && chkRevertMatch && chkRevertMatch[1]) {
        const id = decodeURIComponent(chkRevertMatch[1]);
        const resRev = await revertCheckpoint(store, id, policy);
        sendJson(res, 200, { ok: true, ...resRev });
        return;
      }

      const turnRevertMatch = pathname.match(/^\/api\/checkpoints\/turn\/([^/]+)\/revert$/);
      if (method === "POST" && turnRevertMatch && turnRevertMatch[1]) {
        const turnId = decodeURIComponent(turnRevertMatch[1]);
        const resRev = await revertTurnCheckpoints(store, turnId, policy);
        sendJson(res, 200, { ok: true, ...resRev });
        return;
      }

      // --- Terminal & SSE ---
      if (method === "GET" && pathname === "/api/terminal") {
        sendJson(res, 200, { ok: true, tasks: terminal.listTasks() });
        return;
      }

      if (method === "POST" && pathname === "/api/terminal/run") {
        const schema = z.object({
          command: z.string().min(1),
          cwd: z.string().optional(),
          timeoutSeconds: z.number().int().min(1).max(300).optional(),
          background: z.boolean().optional(),
        });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe command.");
          return;
        }
        const t0 = Date.now();
        const out = await terminal.runCommand(parsed.data);
        await audit.log({
          ts: new Date().toISOString(),
          source: "extension",
          tool: "terminal_run",
          ok: out.exitCode === 0 || out.background,
          durationMs: Date.now() - t0,
          args: { command: parsed.data.command, cwd: out.cwd, background: Boolean(parsed.data.background) },
        });
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      const termStreamMatch = pathname.match(/^\/api\/terminal\/([^/]+)\/stream$/);
      if (method === "GET" && termStreamMatch && termStreamMatch[1]) {
        const taskId = decodeURIComponent(termStreamMatch[1]);
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        const unsub = terminal.subscribe(
          taskId,
          (ev) => {
            if (!res.writableEnded) {
              res.write(`event: data\ndata: ${JSON.stringify(ev)}\n\n`);
            }
          },
          (ev) => {
            if (!res.writableEnded) {
              res.write(`event: done\ndata: ${JSON.stringify(ev)}\n\n`);
              res.end();
            }
          },
        );
        req.on("close", () => unsub());
        return;
      }

      const termInputMatch = pathname.match(/^\/api\/terminal\/([^/]+)\/input$/);
      if (method === "POST" && termInputMatch && termInputMatch[1]) {
        const taskId = decodeURIComponent(termInputMatch[1]);
        const schema = z.object({ input: z.string() });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe input.");
          return;
        }
        sendJson(res, 200, { ok: true, ...terminal.sendInput(taskId, parsed.data.input) });
        return;
      }

      const termKillMatch = pathname.match(/^\/api\/terminal\/([^/]+)\/kill$/);
      if (method === "POST" && termKillMatch && termKillMatch[1]) {
        const taskId = decodeURIComponent(termKillMatch[1]);
        const resKill = await terminal.killTask(taskId);
        sendJson(res, 200, { ok: true, ...resKill });
        return;
      }

      // --- Git ---
      if (method === "GET" && pathname === "/api/git/status") {
        const resGit = await mcpHub.callTool("git_status", {});
        sendJson(res, resGit.ok ? 200 : 400, resGit);
        return;
      }

      if (method === "GET" && pathname === "/api/git/diff") {
        const filePath = urlObj.searchParams.get("path") ?? undefined;
        const staged = urlObj.searchParams.get("staged") === "true";
        const resGit = await mcpHub.callTool("git_diff", {
          ...(filePath ? { path: filePath } : {}),
          staged,
        });
        sendJson(res, resGit.ok ? 200 : 400, resGit);
        return;
      }

      // --- Audit ---
      if (method === "GET" && pathname === "/api/audit") {
        const limit = Number(urlObj.searchParams.get("limit") ?? "100");
        const entries = await audit.readRecent(Number.isFinite(limit) ? limit : 100);
        sendJson(res, 200, { ok: true, entries });
        return;
      }

      // --- External MCP servers ---
      if (method === "GET" && pathname === "/api/mcp/external") {
        sendJson(res, 200, { ok: true, servers: mcpHub.getExternalStatuses() });
        return;
      }

      if (method === "POST" && pathname === "/api/mcp/external/toggle") {
        const schema = z.object({ name: z.string().min(1), enabled: z.boolean() });
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, "VALIDATION_ERROR", "Informe name e enabled.");
          return;
        }
        const servers = await mcpHub.toggleExternalServer(parsed.data.name, parsed.data.enabled);
        sendJson(res, 200, { ok: true, servers });
        return;
      }

      if (method === "POST" && pathname === "/api/mcp/external/import-preview") {
        try {
          const servers = await mcpHub.importExternalMcpPreview();
          sendJson(res, 200, { ok: true, servers });
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            sendError(res, 404, "EXTERNAL_CONFIG_NOT_FOUND", "Arquivo ~/.gemini/config/mcp_config.json nao encontrado nesta maquina.");
            return;
          }
          throw err;
        }
        return;
      }

      // --- Streamable HTTP MCP Endpoint ---
      if (pathname === "/mcp") {
        if (method !== "POST") {
          sendError(res, 405, "METHOD_NOT_ALLOWED", "Use POST /mcp (modo stateless Streamable HTTP).");
          return;
        }
        const rpcBody = body as { method?: unknown; params?: { name?: unknown; arguments?: unknown } };
        const rpcMethod = typeof rpcBody?.method === "string" ? rpcBody.method : "";
        const t0 = Date.now();
        const mcpServer = createBridgeMcpServer(mcpCtx);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void transport.close();
          void mcpServer.close();
        });
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, body);
        if (rpcMethod === "tools/call") {
          const toolName = typeof rpcBody.params?.name === "string" ? rpcBody.params.name : "unknown";
          const toolArgs =
            rpcBody.params?.arguments && typeof rpcBody.params.arguments === "object"
              ? (rpcBody.params.arguments as Record<string, unknown>)
              : {};
          await audit.log({
            ts: new Date().toISOString(),
            source: "mcp-http",
            tool: toolName,
            ok: res.statusCode < 400,
            durationMs: Date.now() - t0,
            args: toolArgs,
          });
        }
        return;
      }

      sendError(res, 404, "NOT_FOUND", `Rota nao encontrada: ${method} ${pathname}`);
    } catch (err) {
      if (err instanceof PolicyError) {
        sendError(res, 403, err.code, err.message, err.details);
        return;
      }
      sendError(res, 500, "INTERNAL_ERROR", (err as Error).message);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(desiredPort, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  const url = `http://127.0.0.1:${boundPort}`;
  if (!options.quiet) {
    // @mr-only:start
    const routerStatus = await getMasterRouterStatus(config);
    // @mr-only:end
    console.log("============================================================");
    console.log("  GEMINI LOCAL BRIDGE - SERVIDOR MCP + DAEMON LOCAL");
    console.log("============================================================");
    console.log(`  URL local      : ${url}`);
    console.log(`  MCP Streamable : ${url}/mcp`);
    console.log(`  Config dir     : ${configDir}`);
    console.log(`  Workspace      : ${config.activeWorkspace || "(nenhum definido ainda)"}`);
    console.log(
      `  Extensao       : ${config.allowedExtensionIds.length > 0 ? config.allowedExtensionIds.join(", ") : "aguardando pareamento"}`,
    );
    // @mr-only:start
    console.log(
      `  /master-router : ${routerStatus.ready ? `PRONTO (${routerStatus.counts.entries} skills, ${routerStatus.counts.graphNodes} nos)` : "INDISPONIVEL (cheque scriptPath/Python)"}`,
    );
    // @mr-only:end
    console.log("------------------------------------------------------------");
    console.log(`  TOKEN PAREAMENTO: ${config.token}`);
    console.log("============================================================");
  }

  let closed = false;
  return {
    url,
    port: boundPort,
    token: config.token,
    configDir,
    close: async () => {
      if (closed) return;
      closed = true;
      await terminal.killAll();
      await mcpHub.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      store.close();
    },
  };
}

function parseCliOptions(argv: string[]): DaemonStartOptions {
  const opts: DaemonStartOptions = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1]) {
      const p = Number(argv[i + 1]);
      if (Number.isInteger(p) && p > 0) opts.port = p;
      i += 1;
    } else if (arg === "--workspace" && argv[i + 1]) {
      opts.workspace = path.resolve(argv[i + 1]!);
      i += 1;
    } else if (arg === "--rotate-token") {
      opts.rotateToken = true;
    } else if (arg === "--reset-pair") {
      opts.resetPair = true;
    } else if (arg === "--quiet") {
      opts.quiet = true;
    }
  }
  return opts;
}

const isMain = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url : false;

if (isMain) {
  const opts = parseCliOptions(process.argv.slice(2));
  startDaemon(opts)
    .then((daemon) => {
      const shutdown = () => {
        void daemon.close().then(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("Erro fatal ao iniciar daemon:", err);
      process.exit(1);
    });
}
