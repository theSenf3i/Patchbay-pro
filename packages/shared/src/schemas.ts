import { z } from "zod";

export const AccessScopeSchema = z.enum(["workspace", "free-read", "full-local"]);
export type AccessScope = z.infer<typeof AccessScopeSchema>;

export const ToolNameSchema = z.enum([
  "list_dir",
  "read_file",
  "write_file",
  "edit_file",
  "move_path",
  "delete_path",
  "find_files",
  "grep_search",
  "run_command",
  "list_tasks",
  "task_status",
  "send_input",
  "kill_task",
  "git_status",
  "git_diff",
  "git_log",
  "manage_checklist",
  "manage_tasks",
  "save_artifact",
  "read_artifact",
  "list_skills",
  "read_skill",
  "read_global_rules",
  // @mr-only:start
  "route_skills",
  "bundle_master_router",
  // @mr-only:end
]);
export type ToolName = z.infer<typeof ToolNameSchema>;

export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set<ToolName>([
  "list_dir",
  "read_file",
  "find_files",
  "grep_search",
  "list_tasks",
  "task_status",
  "git_status",
  "git_diff",
  "git_log",
  "list_skills",
  "read_skill",
  "read_global_rules",
  // @mr-only:start
  "route_skills",
  "bundle_master_router",
  // @mr-only:end
]);

// @mr-only:start
export const MasterRouterReadModeSchema = z.enum(["card", "full", "full-read"]);
export type MasterRouterReadMode = z.infer<typeof MasterRouterReadModeSchema>;

export const MasterRouterCoreItemSchema = z.object({
  name: z.string(),
  source: z.string().default(""),
  path: z.string(),
  read_mode: z.string().default("card"),
  card: z.string().default(""),
  exists: z.boolean().optional(),
  fileSizeBytes: z.number().optional(),
});
export type MasterRouterCoreItem = z.infer<typeof MasterRouterCoreItemSchema>;

export const MasterRouterDomainItemSchema = z.object({
  name: z.string(),
  score: z.number(),
  source: z.string().default(""),
  kind: z.string().default("skill"),
  category: z.string().default(""),
  path: z.string(),
  read_mode: z.string().default("full"),
  card: z.string().default(""),
  via_graph: z.string().default(""),
  exists: z.boolean().optional(),
  fileSizeBytes: z.number().optional(),
});
export type MasterRouterDomainItem = z.infer<typeof MasterRouterDomainItemSchema>;

export const MasterRouterAgentItemSchema = z.object({
  name: z.string(),
  score: z.number(),
  path: z.string(),
  exists: z.boolean().optional(),
  fileSizeBytes: z.number().optional(),
});
export type MasterRouterAgentItem = z.infer<typeof MasterRouterAgentItemSchema>;

export const MasterRouterMcpItemSchema = z.object({
  name: z.string(),
  transport: z.string().default(""),
  target: z.string().default(""),
  status: z.string().optional(),
});
export type MasterRouterMcpItem = z.infer<typeof MasterRouterMcpItemSchema>;

export const MasterRouterResultSchema = z.object({
  query: z.string(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  tier_reason: z.string(),
  council_and_team_required: z.boolean(),
  matched_domains: z.array(z.string()),
  graphify_status: z.string().default(""),
  core_pipeline: z.array(MasterRouterCoreItemSchema),
  domain_skills: z.array(MasterRouterDomainItemSchema),
  agents: z.array(MasterRouterAgentItemSchema),
  mcps: z.array(MasterRouterMcpItemSchema),
});
export type MasterRouterResult = z.infer<typeof MasterRouterResultSchema>;

export const MasterRouterBundleModeSchema = z.enum(["smart-attach", "lazy-mcp", "inline"]);
export type MasterRouterBundleMode = z.infer<typeof MasterRouterBundleModeSchema>;

export interface MasterRouterSelection {
  skills: string[];
  agents: string[];
}

export interface MasterRouterBundleStats {
  totalChars: number;
  approxTokens: number;
  cardCount: number;
  fullReadCount: number;
  agentCount: number;
  truncatedFiles: string[];
  perItem: Array<{
    name: string;
    kind: "core" | "domain" | "agent" | "rules" | "reference";
    readMode: string;
    chars: number;
  }>;
}

export interface MasterRouterBundleResult {
  inlinePromptPrefix: string;
  shortNotice: string;
  attachment: {
    filename: string;
    content: string;
    bytes: number;
  } | null;
  stats: MasterRouterBundleStats;
}

export const MasterRouterSettingsSchema = z.object({
  scriptPath: z.string(),
  guideRoot: z.string(),
  globalAgentsPath: z.string(),
  defaultMinScore: z.number().int().min(0).max(200),
  defaultTop: z.number().int().min(0).max(50),
  defaultBundleMode: MasterRouterBundleModeSchema,
  maxCharsPerFullSkill: z.number().int().min(1000).max(100000),
  maxTotalBundleChars: z.number().int().min(5000).max(500000),
});
export type MasterRouterSettings = z.infer<typeof MasterRouterSettingsSchema>;
// @mr-only:end

export const BridgeConfigPublicSchema = z.object({
  port: z.number().int().min(1024).max(65535),
  allowedExtensionIds: z.array(z.string()),
  activeWorkspace: z.string(),
  recentWorkspaces: z.array(z.string()),
  allowedRoots: z.array(z.string()),
  accessScope: AccessScopeSchema,
  skillRoots: z.array(z.string()),
  globalAgentsPath: z.string(),
  mcpStdioPath: z.string().optional(),
  // @mr-only:start
  masterRouter: MasterRouterSettingsSchema,
  // @mr-only:end
});
export type BridgeConfigPublic = z.infer<typeof BridgeConfigPublicSchema>;

export interface PolicyBlockInfo {
  requestedPath: string;
  canonicalPath?: string;
  parentDir?: string;
  code: "HARD_BLOCKED" | "OUTSIDE_WORKSPACE" | "SENSITIVE_PATH" | "NO_WORKSPACE" | "INVALID_PATH";
  message: string;
  op: "read" | "write";
}

export interface ToolCallResponse {
  ok: boolean;
  tool: string;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface CheckpointSummary {
  id: string;
  turnId: string;
  workspace: string;
  filePath: string;
  op: string;
  existed: boolean;
  bytes: number;
  createdAt: string;
  revertedAt: string | null;
}

export type TaskStatus = "todo" | "in_progress" | "done";

export interface TaskItem {
  id: string;
  workspace: string;
  title: string;
  details: string;
  status: TaskStatus;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChecklistItem {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

export interface AuditEntry {
  ts: string;
  source: "extension" | "mcp-http" | "mcp-stdio";
  tool: string;
  ok: boolean;
  durationMs: number;
  args: Record<string, unknown>;
  errorCode?: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
  source: string;
}

// @mr-only:start
export interface MasterRouterStatus {
  ready: boolean;
  pythonAvailable: boolean;
  pythonVersion: string;
  scriptExists: boolean;
  indexExists: boolean;
  graphExists: boolean;
  globalAgentsExists: boolean;
  counts: {
    entries: number;
    agents: number;
    mcps: number;
    graphNodes: number;
    graphEdges: number;
  };
  references: Array<{ name: string; path: string }>;
}
// @mr-only:end
