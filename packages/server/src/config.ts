import crypto from "node:crypto";
// @mr-only:start
import fsSync from "node:fs";
// @mr-only:end
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AccessScopeSchema,
  type AccessScope,
  type BridgeConfigPublic,
  // @mr-only:start
  MasterRouterSettingsSchema,
  type MasterRouterSettings,
  // @mr-only:end
} from "@gemini-local-bridge/shared";
import { z } from "zod";

export const DEFAULT_PORT = 47821;

export function getDefaultConfigDir(): string {
  const envDir = process.env["GEMINI_BRIDGE_CONFIG_DIR"];
  if (envDir && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  const base = process.env["APPDATA"] || os.homedir();
  return path.join(base, "gemini-local-bridge");
}

export function getDefaultGeminiConfigRoot(): string {
  return path.join(os.homedir(), ".gemini", "config");
}

// @mr-only:start
export function createDefaultMasterRouterSettings(): MasterRouterSettings {
  const userDocs = path.join(os.homedir(), "Documents", ".AI_skills_guide");
  const docsScript = path.join(userDocs, "master-router", "scripts", "route_lookup.py");
  const configSkillsScript = path.join(
    getDefaultGeminiConfigRoot(),
    "skills",
    "master-router",
    "scripts",
    "route_lookup.py",
  );
  const useFallback = !fsSync.existsSync(docsScript) && fsSync.existsSync(configSkillsScript);
  return {
    scriptPath: useFallback ? configSkillsScript : docsScript,
    guideRoot: userDocs,
    globalAgentsPath: path.join(getDefaultGeminiConfigRoot(), "AGENTS.md"),
    defaultMinScore: 28,
    defaultTop: 0,
    defaultBundleMode: "smart-attach",
    maxCharsPerFullSkill: 16_000,
    maxTotalBundleChars: 120_000,
  };
}
// @mr-only:end

export function createDefaultSkillRoots(): string[] {
  const home = os.homedir();
  return [
    path.join(home, ".gemini", "config", "skills"),
    path.join(home, ".gemini", "config", "plugins"),
  ];
}

export const BridgeConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).default(DEFAULT_PORT),
  token: z.string().min(16),
  allowedExtensionIds: z.array(z.string()).default([]),
  activeWorkspace: z.string().default(""),
  recentWorkspaces: z.array(z.string()).default([]),
  allowedRoots: z.array(z.string()).default([]),
  accessScope: AccessScopeSchema.default("workspace"),
  skillRoots: z.array(z.string()).default(createDefaultSkillRoots()),
  globalAgentsPath: z.string().default(path.join(getDefaultGeminiConfigRoot(), "AGENTS.md")),
  // @mr-only:start
  masterRouter: MasterRouterSettingsSchema.default(createDefaultMasterRouterSettings()),
  // @mr-only:end
  externalMcpConfigPath: z.string().optional(),
});

export type BridgeConfig = z.infer<typeof BridgeConfigSchema> & {
  externalMcpConfigPath: string;
};

export function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function toPublicConfig(config: BridgeConfig, mcpStdioPath?: string): BridgeConfigPublic {
  return {
    port: config.port,
    allowedExtensionIds: [...config.allowedExtensionIds],
    activeWorkspace: config.activeWorkspace,
    recentWorkspaces: [...config.recentWorkspaces],
    allowedRoots: [...config.allowedRoots],
    accessScope: config.accessScope,
    skillRoots: [...config.skillRoots],
    globalAgentsPath: config.globalAgentsPath,
    ...(mcpStdioPath ? { mcpStdioPath } : {}),
    // @mr-only:start
    masterRouter: { ...config.masterRouter },
    // @mr-only:end
  };
}

export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(6).toString("hex")}`;
  const serialized = JSON.stringify(data, null, 2);
  await fs.writeFile(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
  await fs.rename(tmpPath, filePath);
}

export async function loadOrCreateConfig(configDir: string): Promise<BridgeConfig> {
  await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  const configPath = path.join(configDir, "config.json");
  const defaultExtPath = path.join(configDir, "mcp-servers.json");

  try {
    const raw = await fs.readFile(configPath, "utf8");
    const parsedJson = JSON.parse(raw) as Record<string, unknown>;
    const parsed = BridgeConfigSchema.parse(parsedJson);
    let globalAgentsPath = parsed.globalAgentsPath;
    // @mr-only:start
    if (typeof parsedJson["globalAgentsPath"] !== "string" && parsed.masterRouter.globalAgentsPath) {
      globalAgentsPath = parsed.masterRouter.globalAgentsPath;
    }
    // @mr-only:end
    return {
      ...parsed,
      globalAgentsPath,
      externalMcpConfigPath: parsed.externalMcpConfigPath || defaultExtPath,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      // If config is malformed, preserve backup before regenerating
      try {
        await fs.copyFile(configPath, `${configPath}.corrupt.${Date.now()}`);
      } catch {
        // ignore backup failure
      }
    }
    const fresh: BridgeConfig = {
      port: DEFAULT_PORT,
      token: generateToken(),
      allowedExtensionIds: [],
      activeWorkspace: "",
      recentWorkspaces: [],
      allowedRoots: [],
      accessScope: "workspace",
      skillRoots: createDefaultSkillRoots(),
      globalAgentsPath: path.join(getDefaultGeminiConfigRoot(), "AGENTS.md"),
      // @mr-only:start
      masterRouter: createDefaultMasterRouterSettings(),
      // @mr-only:end
      externalMcpConfigPath: defaultExtPath,
    };
    await atomicWriteJson(configPath, fresh);
    return fresh;
  }
}

export async function saveConfig(configDir: string, config: BridgeConfig): Promise<void> {
  const configPath = path.join(configDir, "config.json");
  await atomicWriteJson(configPath, config);
}

export function addRecentWorkspace(config: BridgeConfig, workspace: string): void {
  const normalized = path.resolve(workspace);
  config.activeWorkspace = normalized;
  const deduped = config.recentWorkspaces.filter(
    (w) => w.toLowerCase() !== normalized.toLowerCase(),
  );
  config.recentWorkspaces = [normalized, ...deduped].slice(0, 10);
}

export function patchConfigFields(
  config: BridgeConfig,
  patch: {
    activeWorkspace?: string;
    allowedRoots?: string[];
    accessScope?: AccessScope;
    skillRoots?: string[];
    globalAgentsPath?: string;
    // @mr-only:start
    masterRouter?: Partial<MasterRouterSettings>;
    // @mr-only:end
    port?: number;
  },
): BridgeConfig {
  if (patch.port !== undefined) {
    config.port = patch.port;
  }
  if (patch.activeWorkspace !== undefined) {
    if (patch.activeWorkspace.trim() === "") {
      config.activeWorkspace = "";
    } else {
      addRecentWorkspace(config, patch.activeWorkspace);
    }
  }
  if (patch.allowedRoots !== undefined) {
    const clean = Array.from(
      new Set(patch.allowedRoots.map((r) => r.trim()).filter(Boolean).map((r) => path.resolve(r))),
    );
    config.allowedRoots = clean;
  }
  if (patch.accessScope !== undefined) {
    config.accessScope = patch.accessScope;
  }
  if (patch.skillRoots !== undefined) {
    config.skillRoots = Array.from(
      new Set(patch.skillRoots.map((r) => r.trim()).filter(Boolean).map((r) => path.resolve(r))),
    );
  }
  if (patch.globalAgentsPath !== undefined) {
    config.globalAgentsPath = patch.globalAgentsPath.trim();
    // @mr-only:start
    config.masterRouter = {
      ...config.masterRouter,
      globalAgentsPath: config.globalAgentsPath,
    };
    // @mr-only:end
  }
  // @mr-only:start
  if (patch.masterRouter !== undefined) {
    const nextMaster = { ...patch.masterRouter };
    if (nextMaster.scriptPath !== undefined) {
      const resolvedScript = path.resolve(nextMaster.scriptPath.trim());
      if (path.basename(resolvedScript).toLowerCase() !== "route_lookup.py") {
        throw new Error("masterRouter.scriptPath deve apontar para um arquivo chamado route_lookup.py.");
      }
      nextMaster.scriptPath = resolvedScript;
      if (nextMaster.guideRoot === undefined) {
        const candidateRoot = path.resolve(path.dirname(resolvedScript), "..", "..");
        if (fsSync.existsSync(path.join(candidateRoot, "catalogo", "CATALOGO_INDEX.json"))) {
          nextMaster.guideRoot = candidateRoot;
        }
      }
    }
    config.masterRouter = MasterRouterSettingsSchema.parse({
      ...config.masterRouter,
      ...nextMaster,
    });
    if (patch.masterRouter.globalAgentsPath !== undefined) {
      config.globalAgentsPath = config.masterRouter.globalAgentsPath;
    }
  }
  // @mr-only:end
  return config;
}
