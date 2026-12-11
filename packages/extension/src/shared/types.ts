import type {
  // @mr-only:start
  MasterRouterBundleMode,
  MasterRouterResult,
  MasterRouterSelection,
  // @mr-only:end
  PolicyBlockInfo,
} from "@gemini-local-bridge/shared";
import type { ExecutionMode } from "./execution-mode.js";

export type { ExecutionMode };

export interface ExtensionSettings {
  port: number;
  token: string;
  paired: boolean;
  executionMode: ExecutionMode;
  megaTurboAccepted: boolean;
  // @mr-only:start
  autoRouteSlashOnSend: boolean;
  // @mr-only:end
  maxAutoTurns: number;
  injectMode: "attach" | "inline";
  // @mr-only:start
  routerBundleMode: MasterRouterBundleMode;
  // @mr-only:end
  includeGlobalRules: boolean;
  includeWorkspaceRules: boolean;
}

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  port: 47821,
  token: "",
  paired: false,
  executionMode: "request-review",
  megaTurboAccepted: false,
  // @mr-only:start
  autoRouteSlashOnSend: true,
  // @mr-only:end
  maxAutoTurns: 8,
  injectMode: "attach",
  // @mr-only:start
  routerBundleMode: "smart-attach",
  // @mr-only:end
  includeGlobalRules: false,
  includeWorkspaceRules: false,
};

export interface QueuedMcpCall {
  callKey: string;
  id: string;
  tool: string;
  args: Record<string, unknown>;
  status: "pending" | "running" | "done" | "error" | "rejected";
  highRisk: boolean;
  riskReasons: string[];
  diffPreview?: {
    patch: string;
    added: number;
    removed: number;
  };
  policyBlock?: PolicyBlockInfo;
  resultText?: string;
  errorMessage?: string;
  updatedAt: number;
}

export interface TabBridgeState {
  tabId: number;
  calls: QueuedMcpCall[];
  autoTurnsUsed: number;
  isAutoRunning?: boolean;
  // @mr-only:start
  lastRouterRun?: {
    result: MasterRouterResult;
    defaultSelection: MasterRouterSelection;
    updatedAt: number;
  };
  // @mr-only:end
}

export interface SerializableAttachment {
  filename: string;
  mime: string;
  encoding: "utf8" | "base64";
  content: string;
}

export interface DomDiagnosticsReport {
  url: string;
  timestamp: string;
  composer: { found: boolean; selector: string | null };
  sendButton: { found: boolean; disabled: boolean | null; selector: string | null };
  fileInput: { found: boolean; selector: string | null };
  streaming: { active: boolean; selector: string | null };
  responseContainersCount: number;
  codeBlocksCount: number;
  detectedMcpCallsCount: number;
}
