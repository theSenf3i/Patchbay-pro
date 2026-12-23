// @vitest-environment node
import { describe, expect, it } from "vitest";
// @mr-only:start
import { parseMcpCallBlock, type MasterRouterResult } from "@gemini-local-bridge/shared";
import {
  buildDefaultRouterSelection,
  selectAllRouterSkills,
  selectCardSkillsOnly,
  selectFullReadSkillsOnly,
  toggleItemInList,
} from "../sidepanel/lib/router-selection.js";
// @mr-only:end
// @mr-core: import { parseMcpCallBlock } from "@gemini-local-bridge/shared";
import { extractCodeBlocksFromElement } from "../content/gemini-adapter.js";
import {
  MEGA_TURBO_WARNING,
  enforceMegaTurboAcceptance,
  nextExecutionMode,
  resolveExecutionMode,
  shouldAutoExecuteTool,
} from "../shared/execution-mode.js";

// @mr-only:start
function makeSampleResult(tier: 1 | 2 | 3): MasterRouterResult {
  return {
    query: "criar api segura com react",
    tier,
    tier_reason: "escopo teste",
    council_and_team_required: tier === 3,
    matched_domains: ["backend-data"],
    graphify_status: "SEM_WORKSPACE",
    core_pipeline: [
      { name: "karpathy-guidelines", source: "builtin", path: "C:\\s\\k.md", read_mode: "card", card: "keep minimal" },
    ],
    domain_skills: [
      {
        name: "backend-patterns",
        score: 90,
        source: "ecc",
        kind: "skill",
        category: "backend",
        path: "C:\\s\\bp.md",
        read_mode: "full",
        card: "",
        via_graph: "",
      },
      {
        name: "antislop",
        score: 70,
        source: "antislop",
        kind: "skill",
        category: "ui",
        path: "C:\\s\\as.md",
        read_mode: "card",
        card: "no slop",
        via_graph: "",
      },
    ],
    agents: [
      { name: "architect", score: 80, path: "C:\\a\\1.md" },
      { name: "security-reviewer", score: 75, path: "C:\\a\\2.md" },
      { name: "code-reviewer", score: 70, path: "C:\\a\\3.md" },
      { name: "a11y-architect", score: 60, path: "C:\\a\\4.md" },
      { name: "build-error-resolver", score: 50, path: "C:\\a\\5.md" },
    ],
    mcps: [],
  };
}

describe("router-selection helpers", () => {
  it("respects Tier agent caps (0 for T1, 2 for T2, 5 for T3) and keeps all skills checked", () => {
    const t1 = buildDefaultRouterSelection(makeSampleResult(1));
    expect(t1.agents).toEqual([]);
    expect(t1.skills).toEqual(["karpathy-guidelines", "backend-patterns", "antislop"]);

    const t2 = buildDefaultRouterSelection(makeSampleResult(2));
    expect(t2.agents).toEqual(["architect", "security-reviewer"]);

    const t3 = buildDefaultRouterSelection(makeSampleResult(3));
    expect(t3.agents.length).toBe(5);
  });

  it("filters card vs full-read vs all skills and toggles items cleanly", () => {
    const res = makeSampleResult(2);
    expect(selectAllRouterSkills(res)).toEqual(["karpathy-guidelines", "backend-patterns", "antislop"]);
    expect(selectCardSkillsOnly(res)).toEqual(["karpathy-guidelines", "antislop"]);
    expect(selectFullReadSkillsOnly(res)).toEqual(["backend-patterns"]);

    expect(toggleItemInList(["a", "b"], "b")).toEqual(["a"]);
    expect(toggleItemInList(["a"], "c")).toEqual(["a", "c"]);
  });
});
// @mr-only:end

describe("gemini-adapter code block extraction", () => {

  it("extractCodeBlocksFromElement reads Angular <code-block> and standalone <pre> without duplicating", () => {
    const sharedCodeEl = {
      classList: ["language-mcp-call"],
      textContent: '{"protocol":"glb-mcp-v1","tool":"list_dir","args":{}}',
      getAttribute: () => null,
    };
    const headerSpan = { textContent: "mcp-call" };
    const cbEl = {
      querySelector: (sel: string) => {
        if (sel === "pre code") return sharedCodeEl;
        if (sel.includes("code-block-decoration")) return headerSpan;
        return null;
      },
      classList: [],
    };
    const standalonePre = {
      classList: ["language-json"],
      textContent: '{"protocol":"glb-mcp-v1","tool":"git_status","args":{}}',
      querySelector: () => null,
      getAttribute: () => null,
    };
    const container = {
      querySelectorAll: (sel: string) => {
        if (sel === "code-block") return [cbEl];
        if (sel === "pre") return [standalonePre];
        return [];
      },
    } as unknown as Element;

    const extracted = extractCodeBlocksFromElement(container);
    expect(extracted.length).toBe(2);
    expect(extracted[0]?.languageHint).toBe("mcp-call");
    expect(extracted[1]?.languageHint).toBe("json");
  });

  it("extractCodeBlocksFromElement parses Gemini Web 'Code snippet' blocks and excludes user-query / model-thoughts", () => {
    const validCodeEl = {
      classList: ["code-container", "formatted"],
      textContent: '{"protocol":"glb-mcp-v1","id":"c1","tool":"read_global_rules","args":{"includeWorkspace":true}}',
      getAttribute: () => null,
    };
    const thoughtsCodeEl = {
      classList: ["code-container"],
      textContent: '{"protocol":"glb-mcp-v1","id":"c_thought","tool":"list_dir","args":{}}',
      getAttribute: () => null,
    };
    const validCb = {
      closest: () => null,
      querySelector: (sel: string) => {
        if (sel === "pre code") return validCodeEl;
        if (sel.includes("code-block-decoration")) return { textContent: "Code snippet" };
        return null;
      },
      classList: [],
    };
    const thoughtsCb = {
      closest: (sel: string) => (sel.includes("model-thoughts") ? ({} as Element) : null),
      querySelector: (sel: string) => {
        if (sel === "pre code") return thoughtsCodeEl;
        if (sel.includes("code-block-decoration")) return { textContent: "Code snippet" };
        return null;
      },
      classList: [],
    };
    const userPre = {
      closest: (sel: string) => (sel.includes("user-query") ? ({} as Element) : null),
      classList: [],
      textContent: '{"protocol":"glb-mcp-v1","id":"c_user","tool":"read_file","args":{"path":"x"}}',
      querySelector: () => null,
      getAttribute: () => null,
    };
    const container = {
      querySelectorAll: (sel: string) => {
        if (sel === "code-block") return [validCb, thoughtsCb];
        if (sel === "pre") return [userPre];
        return [];
      },
    } as unknown as Element;

    const extracted = extractCodeBlocksFromElement(container);
    expect(extracted.length).toBe(1);
    expect(extracted[0]?.languageHint).toBe("code snippet");
    const parsed = parseMcpCallBlock(extracted[0]!.codeText, extracted[0]!.languageHint);
    expect(parsed?.tool).toBe("read_global_rules");
    expect(parsed?.id).toBe("c1");
  });
});

describe("execution-mode helpers", () => {
  it("resolves explicit modes, migrates legacy autoWriteInWorkspace, and cycles cleanly", () => {
    expect(resolveExecutionMode(undefined)).toBe("request-review");
    expect(resolveExecutionMode({ autoWriteInWorkspace: true })).toBe("auto-approve");
    expect(resolveExecutionMode({ executionMode: "turbo" })).toBe("turbo");
    expect(resolveExecutionMode({ executionMode: "mega-turbo" })).toBe("mega-turbo");
    expect(resolveExecutionMode({ executionMode: "invalid" })).toBe("request-review");

    expect(enforceMegaTurboAcceptance("mega-turbo", false, "turbo")).toBe("turbo");
    expect(enforceMegaTurboAcceptance("mega-turbo", false, "mega-turbo")).toBe("request-review");
    expect(enforceMegaTurboAcceptance("mega-turbo", true, "turbo")).toBe("mega-turbo");

    expect(nextExecutionMode("request-review")).toBe("auto-approve");
    expect(nextExecutionMode("auto-approve")).toBe("turbo");
    expect(nextExecutionMode("turbo")).toBe("mega-turbo");
    expect(nextExecutionMode("mega-turbo")).toBe("request-review");
  });

  it("enforces Request Review, Auto-Approve, Turbo, and Mega-Turbo tool policies", () => {
    const base = { highRisk: false, allowAutoExecute: true, autoTurnsUsed: 0, maxAutoTurns: 8 };

    // Request Review: read-only only
    expect(shouldAutoExecuteTool({ ...base, mode: "request-review", tool: "read_file" })).toBe(true);
    // @mr-only:start
    expect(shouldAutoExecuteTool({ ...base, mode: "request-review", tool: "route_skills" })).toBe(true);
    // @mr-only:end
    // @mr-core: expect(shouldAutoExecuteTool({ ...base, mode: "request-review", tool: "list_skills" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "request-review", tool: "write_file" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "request-review", tool: "run_command" })).toBe(false);

    // Auto-Approve: read + workspace writes (delete_path requires review), no terminal
    expect(shouldAutoExecuteTool({ ...base, mode: "auto-approve", tool: "read_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "auto-approve", tool: "write_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "auto-approve", tool: "edit_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "auto-approve", tool: "delete_path" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "auto-approve", tool: "run_command" })).toBe(false);

    // Turbo: read + workspace writes (except delete_path) + allowlisted safe commands only
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "read_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "write_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "delete_path" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "run_command", command: "npm test" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "run_command", command: "Get-Content .env" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "run_command" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "send_input" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "kill_task" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "run_command", command: "npm test", highRisk: true })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "ext__do_thing" })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "read_file", allowAutoExecute: false })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "turbo", tool: "write_file", autoTurnsUsed: 8 })).toBe(false);

    // Mega-Turbo: allows highRisk and external MCP, still respects reload/turn limits
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "read_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "write_file" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "run_command" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "run_command", highRisk: true })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "ext__do_thing" })).toBe(true);
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "read_file", allowAutoExecute: false })).toBe(false);
    expect(shouldAutoExecuteTool({ ...base, mode: "mega-turbo", tool: "write_file", autoTurnsUsed: 8 })).toBe(false);
  });

  it("provides non-empty security disclaimer copy for Mega-Turbo", () => {
    expect(MEGA_TURBO_WARNING.title.length).toBeGreaterThan(0);
    expect(MEGA_TURBO_WARNING.bullets.length).toBeGreaterThanOrEqual(3);
    expect(MEGA_TURBO_WARNING.checkboxLabel.length).toBeGreaterThan(0);
    expect(MEGA_TURBO_WARNING.confirmLabel.length).toBeGreaterThan(0);
  });
});
