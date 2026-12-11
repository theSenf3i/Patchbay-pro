import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ToolCallResponse } from "@gemini-local-bridge/shared";
import { atomicWriteJson, type BridgeConfig } from "./config.js";
import { type BridgeMcpContext, createBridgeMcpServer } from "./mcp-server.js";

export interface ExternalMcpConfigEntry {
  command: string;
  args: string[];
  enabled: boolean;
  envKeys?: string[];
}

export interface ExternalMcpRuntimeStatus extends ExternalMcpConfigEntry {
  name: string;
  connected: boolean;
  toolCount: number;
  error?: string;
}

interface ExternalFileShape {
  servers: Record<string, ExternalMcpConfigEntry>;
}

interface ConnectedExternal {
  client: Client;
  transport: StdioClientTransport;
  tools: Array<{ name: string; description: string; inputSchema: unknown }>;
}

export class McpHub {
  private internalClient: Client | null = null;
  private internalServerClose: (() => Promise<void>) | null = null;
  private externalConfig: ExternalFileShape = { servers: {} };
  private readonly externalConnected = new Map<string, ConnectedExternal>();
  private readonly externalErrors = new Map<string, string>();

  constructor(
    private readonly getConfig: () => BridgeConfig,
    private readonly ctx: BridgeMcpContext,
  ) {}

  async start(): Promise<void> {
    const server = createBridgeMcpServer(this.ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "gemini-local-bridge-hub", version: "0.1.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    this.internalClient = client;
    this.internalServerClose = async () => {
      await client.close();
      await server.close();
    };

    await this.loadExternalConfig();
    for (const [name, entry] of Object.entries(this.externalConfig.servers)) {
      if (entry.enabled) {
        await this.connectExternal(name).catch(() => {});
      }
    }
  }

  async close(): Promise<void> {
    for (const name of Array.from(this.externalConnected.keys())) {
      await this.disconnectExternal(name).catch(() => {});
    }
    if (this.internalServerClose) {
      await this.internalServerClose();
      this.internalServerClose = null;
      this.internalClient = null;
    }
  }

  private async loadExternalConfig(): Promise<void> {
    const file = this.getConfig().externalMcpConfigPath;
    try {
      const raw = await fs.readFile(file, "utf8");
      const parsed = JSON.parse(raw) as Partial<ExternalFileShape>;
      this.externalConfig = { servers: parsed.servers ?? {} };
    } catch {
      this.externalConfig = { servers: {} };
    }
  }

  private async saveExternalConfig(): Promise<void> {
    await atomicWriteJson(this.getConfig().externalMcpConfigPath, this.externalConfig);
  }

  async listTools(): Promise<
    Array<{ name: string; description: string; inputSchema: unknown; source: string }>
  > {
    const all: Array<{ name: string; description: string; inputSchema: unknown; source: string }> = [];
    if (this.internalClient) {
      const res = await this.internalClient.listTools();
      for (const t of res.tools) {
        all.push({
          name: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema,
          source: "builtin",
        });
      }
    }
    for (const [srvName, conn] of this.externalConnected.entries()) {
      for (const t of conn.tools) {
        all.push({
          name: `${srvName}__${t.name}`,
          description: t.description,
          inputSchema: t.inputSchema,
          source: srvName,
        });
      }
    }
    return all;
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<ToolCallResponse> {
    const sepIdx = toolName.indexOf("__");
    if (sepIdx > 0) {
      const srvName = toolName.slice(0, sepIdx);
      const remoteTool = toolName.slice(sepIdx + 2);
      const ext = this.externalConnected.get(srvName);
      if (!ext) {
        return {
          ok: false,
          tool: toolName,
          error: { code: "MCP_SERVER_OFFLINE", message: `Servidor MCP externo '${srvName}' nao esta conectado.` },
        };
      }
      try {
        const res = await ext.client.callTool({ name: remoteTool, arguments: args });
        return this.unwrapMcpResult(toolName, res);
      } catch (err) {
        return {
          ok: false,
          tool: toolName,
          error: { code: "MCP_CALL_FAILED", message: (err as Error).message },
        };
      }
    }

    if (!this.internalClient) {
      return {
        ok: false,
        tool: toolName,
        error: { code: "MCP_NOT_READY", message: "Hub MCP interno nao inicializado." },
      };
    }

    try {
      const res = await this.internalClient.callTool({ name: toolName, arguments: args });
      return this.unwrapMcpResult(toolName, res);
    } catch (err) {
      return {
        ok: false,
        tool: toolName,
        error: { code: "MCP_CALL_FAILED", message: (err as Error).message },
      };
    }
  }

  private unwrapMcpResult(
    tool: string,
    res: Awaited<ReturnType<Client["callTool"]>>,
  ): ToolCallResponse {
    const firstText = Array.isArray(res.content)
      ? res.content.find((c): c is { type: "text"; text: string } => c.type === "text")?.text
      : undefined;

    let parsed: unknown = firstText ?? res;
    if (typeof firstText === "string") {
      try {
        parsed = JSON.parse(firstText);
      } catch {
        parsed = { text: firstText };
      }
    }

    if (res.isError) {
      const errObj =
        parsed && typeof parsed === "object"
          ? (parsed as { code?: string; message?: string; details?: Record<string, unknown> })
          : undefined;
      return {
        ok: false,
        tool,
        error: {
          code: errObj?.code ?? "TOOL_ERROR",
          message: errObj?.message ?? (typeof firstText === "string" ? firstText : "Erro na tool MCP"),
          ...(errObj?.details ? { details: errObj.details } : {}),
        },
      };
    }

    return {
      ok: true,
      tool,
      data: parsed,
    };
  }

  getExternalStatuses(): ExternalMcpRuntimeStatus[] {
    return Object.entries(this.externalConfig.servers).map(([name, entry]) => {
      const conn = this.externalConnected.get(name);
      return {
        name,
        ...entry,
        connected: Boolean(conn),
        toolCount: conn ? conn.tools.length : 0,
        error: this.externalErrors.get(name),
      };
    });
  }

  async toggleExternalServer(name: string, enabled: boolean): Promise<ExternalMcpRuntimeStatus[]> {
    const entry = this.externalConfig.servers[name];
    if (!entry) {
      throw new Error(`Servidor MCP externo nao encontrado: ${name}`);
    }
    entry.enabled = enabled;
    await this.saveExternalConfig();
    if (enabled) {
      await this.connectExternal(name);
    } else {
      await this.disconnectExternal(name);
    }
    return this.getExternalStatuses();
  }

  private async connectExternal(name: string): Promise<void> {
    const entry = this.externalConfig.servers[name];
    if (!entry) return;
    await this.disconnectExternal(name);
    this.externalErrors.delete(name);

    try {
      const transport = new StdioClientTransport({
        command: entry.command,
        args: entry.args,
      });
      const client = new Client({ name: `gemini-local-bridge-ext-${name}`, version: "0.1.0" });
      await client.connect(transport);
      const listed = await client.listTools();
      this.externalConnected.set(name, {
        client,
        transport,
        tools: listed.tools.map((t) => ({
          name: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema,
        })),
      });
    } catch (err) {
      this.externalErrors.set(name, (err as Error).message);
      throw err;
    }
  }

  private async disconnectExternal(name: string): Promise<void> {
    const conn = this.externalConnected.get(name);
    if (!conn) return;
    this.externalConnected.delete(name);
    try {
      await conn.client.close();
    } catch {
      // ignore
    }
  }

  async importExternalMcpPreview(): Promise<ExternalMcpRuntimeStatus[]> {
    const antigravityConfigPath = path.join(os.homedir(), ".gemini", "config", "mcp_config.json");
    const raw = await fs.readFile(antigravityConfigPath, "utf8");
    const parsed = JSON.parse(raw) as {
      mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, unknown> }>;
    };

    const servers = parsed.mcpServers ?? {};
    for (const [name, cfg] of Object.entries(servers)) {
      if (!cfg.command) continue;
      const existing = this.externalConfig.servers[name];
      this.externalConfig.servers[name] = {
        command: cfg.command,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
        enabled: existing?.enabled ?? false,
        // Never copy secret env values — only key names for visibility
        envKeys: cfg.env && typeof cfg.env === "object" ? Object.keys(cfg.env) : [],
      };
    }

    await this.saveExternalConfig();
    return this.getExternalStatuses();
  }
}
