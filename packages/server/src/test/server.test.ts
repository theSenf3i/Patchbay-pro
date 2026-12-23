import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { captureCheckpoint, revertCheckpoint, revertTurnCheckpoints } from "../checkpoints.js";
import { type BridgeConfig, loadOrCreateConfig } from "../config.js";
import { startDaemon } from "../daemon.js";
// @mr-only:start
import { patchConfigFields } from "../config.js";
import { buildMasterRouterBundle, routeMasterQuery } from "../master-router.js";
// @mr-only:end
import { AccessPolicy, PolicyError } from "../policy.js";
import { BridgeStore } from "../store.js";
import { buildFileBundle, toolEditFile, toolWriteFile } from "../tools/fs.js";
import { toolGrepSearch } from "../tools/search.js";
import { TerminalManager } from "../tools/terminal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDistDir = path.resolve(__dirname, "..");

async function createFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "glb-test-"));
  const configDir = path.join(root, "cfg");
  const workspace = path.join(root, "ws");
  const outside = path.join(root, "outside");
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(outside, { recursive: true });

  const cfg: BridgeConfig = await loadOrCreateConfig(configDir);
  cfg.activeWorkspace = workspace;

  // @mr-only:start
  const fakeGuide = path.join(root, "fake-guide");
  const fakeScript = path.join(fakeGuide, "master-router", "scripts", "route_lookup.py");
  const fakeSkill = path.join(root, "fake-skill", "SKILL.md");
  await fs.mkdir(path.dirname(fakeScript), { recursive: true });
  await fs.mkdir(path.join(fakeGuide, "catalogo"), { recursive: true });
  await fs.mkdir(path.dirname(fakeSkill), { recursive: true });
  await fs.writeFile(fakeSkill, "# Fake Skill\nInstrucoes de teste.\n", "utf8");
  await fs.writeFile(
    path.join(fakeGuide, "catalogo", "CATALOGO_INDEX.json"),
    JSON.stringify({ entries: [{ name: "security-review", category: "security" }], agents: [], mcp_servers: [] }),
    "utf8",
  );
  await fs.writeFile(
    path.join(fakeGuide, "catalogo", "SKILL_GRAPH.json"),
    JSON.stringify({ nodes: {}, edges: [] }),
    "utf8",
  );
  const stubPy = [
    "import json, sys",
    "args = sys.argv[1:]",
    "query = args[-1] if args else ''",
    "skill_path = " + JSON.stringify(fakeSkill),
    "print(json.dumps({",
    "  'query': query,",
    "  'tier': 2,",
    "  'tier_reason': 'stub-test',",
    "  'council_and_team_required': False,",
    "  'matched_domains': ['security-review'],",
    "  'graphify_status': 'SEM_WORKSPACE',",
    "  'core_pipeline': [{'name': 'karpathy-guidelines', 'read_mode': 'card', 'card': 'mudanca minima', 'path': skill_path, 'score': 90}],",
    "  'domain_skills': [{'name': 'security-review', 'read_mode': 'full-read', 'card': 'validar entradas', 'path': skill_path, 'score': 95}],",
    "  'agents': [],",
    "  'mcps': []",
    "}))",
    "",
  ].join("\n");
  await fs.writeFile(fakeScript, stubPy, "utf8");
  cfg.skillRoots = [path.dirname(fakeSkill)];
  cfg.masterRouter = {
    ...cfg.masterRouter,
    guideRoot: fakeGuide,
    scriptPath: fakeScript,
    globalAgentsPath: "",
  };
  await fs.writeFile(path.join(configDir, "config.json"), JSON.stringify(cfg, null, 2), "utf8");
  // @mr-only:end

  const store = new BridgeStore(configDir);
  const policy = new AccessPolicy(configDir, () => cfg);

  return {
    root,
    configDir,
    workspace,
    outside,
    cfg,
    store,
    policy,
    cleanup: async () => {
      store.close();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

test("policy enforces workspace, traversal, junction escape, hard block on configDir, and sensitive gates", async () => {
  const fx = await createFixture();
  try {
    const insideFile = path.join(fx.workspace, "src", "app.ts");
    await fs.mkdir(path.dirname(insideFile), { recursive: true });
    await fs.writeFile(insideFile, "export const x = 1;\n", "utf8");

    const outsideSecret = path.join(fx.outside, "secret.txt");
    await fs.writeFile(outsideSecret, "nope", "utf8");

    // Inside workspace succeeds
    const resolvedInside = await fx.policy.assertAccess("src/app.ts", "read");
    assert.equal(resolvedInside.toLowerCase(), (await fs.realpath(insideFile)).toLowerCase());

    // Traversal ..\.. blocked
    await assert.rejects(
      () => fx.policy.assertAccess("..\\outside\\secret.txt", "read"),
      (err: unknown) => err instanceof PolicyError && err.code === "OUTSIDE_WORKSPACE",
    );

    // Windows junction escape blocked
    const junctionPath = path.join(fx.workspace, "linked-outside");
    await fs.symlink(fx.outside, junctionPath, "junction");
    await assert.rejects(
      () => fx.policy.assertAccess(path.join(junctionPath, "secret.txt"), "read"),
      (err: unknown) => err instanceof PolicyError && err.code === "OUTSIDE_WORKSPACE",
    );

    // Hard block on configDir even in full-local mode and no once-grant allowed
    fx.cfg.accessScope = "full-local";
    const cfgJson = path.join(fx.configDir, "config.json");
    await assert.rejects(
      () => fx.policy.assertAccess(cfgJson, "read"),
      (err: unknown) => err instanceof PolicyError && err.code === "HARD_BLOCKED",
    );
    await assert.rejects(
      () => fx.policy.issueOnceGrant({ path: cfgJson, op: "read" }),
      (err: unknown) => err instanceof PolicyError && err.code === "HARD_BLOCKED",
    );

    // Sensitive paths (.env, id_rsa) gated while .env.example allowed
    fx.cfg.accessScope = "workspace";
    const envFile = path.join(fx.workspace, ".env");
    const envExample = path.join(fx.workspace, ".env.example");
    const rsaFile = path.join(fx.workspace, "id_rsa");
    await fs.writeFile(envFile, "SECRET=123", "utf8");
    await fs.writeFile(envExample, "SECRET=example", "utf8");
    await fs.writeFile(rsaFile, "PRIVATE", "utf8");

    assert.ok(await fx.policy.assertAccess(envExample, "read"));
    await assert.rejects(
      () => fx.policy.assertAccess(envFile, "read"),
      (err: unknown) => err instanceof PolicyError && err.code === "SENSITIVE_PATH",
    );
    await assert.rejects(
      () => fx.policy.assertAccess(rsaFile, "read"),
      (err: unknown) => err instanceof PolicyError && err.code === "SENSITIVE_PATH",
    );

    // Single-use grant consumed strictly once
    const grant = await fx.policy.issueOnceGrant({ path: envFile, op: "read", allowSensitive: true });
    assert.ok(await fx.policy.assertAccess(envFile, "read", grant.grantId));
    await assert.rejects(
      () => fx.policy.assertAccess(envFile, "read", grant.grantId),
      (err: unknown) => err instanceof PolicyError && err.code === "SENSITIVE_PATH",
    );

    // Read-only skill root readable, not writable in workspace scope
    const skillDir = path.join(fx.root, "skills-ro", "sample-skill");
    await fs.mkdir(skillDir, { recursive: true });
    const skillRootFile = path.join(skillDir, "SKILL.md");
    await fs.writeFile(skillRootFile, "---\nname: sample-skill\n---\n", "utf8");
    fx.cfg.skillRoots.push(path.join(fx.root, "skills-ro"));
    assert.ok(await fx.policy.assertAccess(skillRootFile, "read"));
    await assert.rejects(
      () => fx.policy.assertAccess(skillRootFile, "write"),
      (err: unknown) => err instanceof PolicyError && err.code === "OUTSIDE_WORKSPACE",
    );
  } finally {
    await fx.cleanup();
  }
});

test("checkpoints restore overwritten files, remove newly created files, and revert turns", async () => {
  const fx = await createFixture();
  try {
    const fileA = path.join(fx.workspace, "a.txt");
    const fileB = path.join(fx.workspace, "b.txt");
    await fs.writeFile(fileA, "original-a", "utf8");

    const capA = await captureCheckpoint({
      store: fx.store,
      workspace: fx.workspace,
      filePath: fileA,
      op: "edit",
      turnId: "t1",
    });
    assert.ok(capA.checkpointId);
    await fs.writeFile(fileA, "modified-a", "utf8");

    const capB = await captureCheckpoint({
      store: fx.store,
      workspace: fx.workspace,
      filePath: fileB,
      op: "write",
      turnId: "t1",
    });
    assert.ok(capB.checkpointId);
    await fs.writeFile(fileB, "created-b", "utf8");

    // Revert whole turn
    const rev = await revertTurnCheckpoints(fx.store, "t1", fx.policy);
    assert.equal(rev.revertedIds.length, 2);
    assert.equal(await fs.readFile(fileA, "utf8"), "original-a");
    await assert.rejects(() => fs.stat(fileB));

    // Single revert also restores and refuses second revert
    const capA2 = await captureCheckpoint({
      store: fx.store,
      workspace: fx.workspace,
      filePath: fileA,
      op: "write",
      turnId: "t2",
    });
    await fs.writeFile(fileA, "v2", "utf8");
    await revertCheckpoint(fx.store, capA2.checkpointId!, fx.policy);
    assert.equal(await fs.readFile(fileA, "utf8"), "original-a");
    await assert.rejects(() => revertCheckpoint(fx.store, capA2.checkpointId!, fx.policy));
  } finally {
    await fx.cleanup();
  }
});

// @mr-only:start
test("master-router integrates with real route_lookup.py and builds 2-level bundles", async () => {
  const fx = await createFixture();
  try {
    const routed = await routeMasterQuery(fx.cfg, fx.store, {
      query: "criar autenticação segura com react e servidor mcp",
      cwd: fx.workspace,
    });
    assert.ok([1, 2, 3].includes(routed.result.tier));
    assert.ok(routed.result.core_pipeline.length > 0);
    assert.ok(routed.result.domain_skills.length > 0);
    assert.ok(routed.result.graphify_status.length > 0);
    assert.ok(routed.defaultSelection.skills.length >= routed.result.core_pipeline.length);

    // smart-attach: compact prefix with [card], attachment with [full-read]
    const smart = await buildMasterRouterBundle(fx.cfg, fx.policy, {
      result: routed.result,
      selectedSkills: routed.defaultSelection.skills,
      selectedAgents: routed.defaultSelection.agents,
      mode: "smart-attach",
      includeGlobalRules: false,
      includeWorkspaceRules: false,
    });
    assert.ok(smart.shortNotice.startsWith(`[master-router | Tier ${routed.result.tier}] Ativando:`));
    assert.ok(smart.inlinePromptPrefix.includes("SKILLS [card]"));
    assert.ok(smart.stats.cardCount >= 1);
    const hasFull = smart.stats.fullReadCount > 0 || smart.stats.agentCount > 0;
    if (hasFull) {
      assert.ok(smart.attachment);
      assert.equal(smart.attachment.filename, "master-router-pack.md");
    }

    // lazy-mcp: no attachment, lists full-read paths instead of reading bodies
    const lazy = await buildMasterRouterBundle(fx.cfg, fx.policy, {
      result: routed.result,
      selectedSkills: routed.defaultSelection.skills,
      selectedAgents: routed.defaultSelection.agents,
      mode: "lazy-mcp",
    });
    assert.equal(lazy.attachment, null);
    if (routed.result.domain_skills.some((d) => d.read_mode !== "card")) {
      assert.ok(lazy.inlinePromptPrefix.includes("SKILLS [full-read]"));
      assert.ok(lazy.stats.totalChars <= smart.stats.totalChars);
    }

    // inline: no attachment, includes full content in inlinePromptPrefix
    const inline = await buildMasterRouterBundle(fx.cfg, fx.policy, {
      result: routed.result,
      selectedSkills: routed.defaultSelection.skills,
      selectedAgents: routed.defaultSelection.agents,
      mode: "inline",
    });
    assert.equal(inline.attachment, null);
  } finally {
    await fx.cleanup();
  }
});

test("patchConfigFields derives guideRoot from custom master-router scriptPath", async () => {
  const fx = await createFixture();
  const customGuide = await fs.mkdtemp(path.join(os.tmpdir(), "glb-guide-"));
  try {
    const scriptPath = path.join(customGuide, "master-router", "scripts", "route_lookup.py");
    const catalogPath = path.join(customGuide, "catalogo", "CATALOGO_INDEX.json");
    await fs.mkdir(path.dirname(scriptPath), { recursive: true });
    await fs.mkdir(path.dirname(catalogPath), { recursive: true });
    await fs.writeFile(scriptPath, "# stub\n", "utf8");
    await fs.writeFile(catalogPath, "{}\n", "utf8");

    patchConfigFields(fx.cfg, { masterRouter: { scriptPath } });
    assert.equal(fx.cfg.masterRouter.guideRoot, customGuide);
  } finally {
    await fs.rm(customGuide, { recursive: true, force: true });
    await fx.cleanup();
  }
});
// @mr-only:end

test("fs edit dryRun/atomic multi-edit, bundle folder packing, grep binary skip, and terminal background kill", async () => {
  const fx = await createFixture();
  const terminal = new TerminalManager(() => fx.cfg, fx.policy);
  try {
    const ctx = { config: () => fx.cfg, policy: fx.policy, store: fx.store };
    const target = path.join(fx.workspace, "code.ts");
    await toolWriteFile(ctx, { path: target, content: "const a = 1;\nconst b = 2;\n" });

    // dryRun returns diff without mutating disk
    const dry = await toolEditFile(ctx, {
      path: target,
      target: "const a = 1;",
      replacement: "const a = 99;",
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.ok(dry.diff.patch.includes("+const a = 99;"));
    assert.equal(await fs.readFile(target, "utf8"), "const a = 1;\nconst b = 2;\n");

    // Atomic multi-edit failure leaves disk untouched
    await assert.rejects(() =>
      toolEditFile(ctx, {
        path: target,
        edits: [
          { target: "const a = 1;", replacement: "const a = 42;" },
          { target: "NON_EXISTENT_LINE", replacement: "x" },
        ],
      }),
    );
    assert.equal(await fs.readFile(target, "utf8"), "const a = 1;\nconst b = 2;\n");

    // Folder packing ignores node_modules & reports out-of-workspace policyBlocks
    await fs.mkdir(path.join(fx.workspace, "node_modules", "pkg"), { recursive: true });
    await fs.writeFile(path.join(fx.workspace, "node_modules", "pkg", "index.js"), "ignored", "utf8");
    await fs.writeFile(path.join(fx.workspace, "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const outFile = path.join(fx.outside, "other.txt");
    await fs.writeFile(outFile, "external", "utf8");

    const bundle = await buildFileBundle(ctx, {
      items: [{ path: fx.workspace }, { path: outFile }],
      mode: "bundle-md",
    });
    assert.equal(bundle.policyBlocks.length, 1);
    assert.equal(bundle.policyBlocks[0]?.code, "OUTSIDE_WORKSPACE");
    assert.ok(bundle.includedFiles.some((f) => f.path.endsWith("code.ts")));
    assert.ok(!bundle.includedFiles.some((f) => f.path.includes("node_modules")));

    // grep_search skips binary file and matches UTF-8 text
    const grepRes = await toolGrepSearch(ctx, { query: "const b = 2" });
    assert.equal(grepRes.count, 1);
    assert.equal(grepRes.matches[0]?.file, "code.ts");

    // run_command UTF-8 & background kill
    const cmdRes = await terminal.runCommand({ command: "Write-Output 'ola-acao-utf8'" });
    assert.equal(cmdRes.exitCode, 0);
    assert.ok(cmdRes.output.includes("ola-acao-utf8"));

    const bg = await terminal.runCommand({
      command: "Start-Sleep -Seconds 30",
      background: true,
    });
    assert.equal(bg.status, "running");
    const killRes = await terminal.killTask(bg.taskId);
    assert.equal(killRes.killed, true);
  } finally {
    await terminal.killAll();
    await fx.cleanup();
  }
});

test("MCP stdio server end-to-end executes list_dir and read_file", async () => {
  const fx = await createFixture();
  const sample = path.join(fx.workspace, "hello.txt");
  await fs.writeFile(sample, "linha1\nlinha2\n", "utf8");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(serverDistDir, "mcp-stdio.js"), "--workspace", fx.workspace],
    env: {
      ...process.env,
      GEMINI_BRIDGE_CONFIG_DIR: fx.configDir,
    },
  });
  const client = new Client({ name: "stdio-test-client", version: "0.1.0" });

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.ok(listed.tools.some((t) => t.name === "list_skills"));
    assert.ok(listed.tools.some((t) => t.name === "read_file"));
    // @mr-only:start
    assert.ok(listed.tools.some((t) => t.name === "route_skills"));
    // @mr-only:end

    const dirRes = await client.callTool({ name: "list_dir", arguments: {} });
    const dirText = (dirRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    assert.ok(dirText.includes("hello.txt"));

    const readRes = await client.callTool({ name: "read_file", arguments: { path: "hello.txt" } });
    const readText = (readRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    assert.ok(readText.includes("linha2"));

    // @mr-only:start
    const routeRes = await client.callTool({
      name: "route_skills",
      arguments: { query: "react typescript api" },
    });
    const routeText = (routeRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    const routeJson = JSON.parse(routeText) as { result: { tier: number } };
    assert.ok([1, 2, 3].includes(routeJson.result.tier));
    // @mr-only:end
  } finally {
    await client.close();
    await fx.cleanup();
  }
});

test("daemon enforces auth, Origin pinning, audit redaction, and /mcp Streamable HTTP", async () => {
  const fx = await createFixture();
  const wsFile = path.join(fx.workspace, "readme.txt");
  await fs.writeFile(wsFile, "daemon test file\n", "utf8");

  const daemon = await startDaemon({
    configDir: fx.configDir,
    port: 0,
    workspace: fx.workspace,
    quiet: true,
  });

  try {
    // 1. Health is public for local/allowed origin
    const healthRes = await fetch(`${daemon.url}/api/health`);
    assert.equal(healthRes.status, 200);

    // 2. Unauthenticated -> 401
    const noAuth = await fetch(`${daemon.url}/api/config`);
    assert.equal(noAuth.status, 401);

    // 3. Wrong bearer token -> 401
    const badAuth = await fetch(`${daemon.url}/api/config`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    assert.equal(badAuth.status, 401);

    // 4. Evil Origin -> 403
    const evilOrigin = await fetch(`${daemon.url}/api/config`, {
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: "https://evil.example",
      },
    });
    assert.equal(evilOrigin.status, 403);

    // 4b. Grep search skips sensitive files (.env) even when matching "."
    await fs.writeFile(path.join(fx.workspace, ".env"), "SECRET_KEY=top-secret-env-value\n", "utf8");
    await fs.writeFile(path.join(fx.workspace, "public.txt"), "public line hello\n", "utf8");
    const grepRes = await toolGrepSearch(
      { config: () => fx.cfg, policy: fx.policy, store: fx.store },
      { query: "SECRET_KEY" },
    );
    assert.equal(grepRes.count, 0);

    // 4c. edit_file preserves $& and $$ literally
    const dollarFile = path.join(fx.workspace, "dollar.txt");
    await fs.writeFile(dollarFile, "PLACEHOLDER\n", "utf8");
    await toolEditFile(
      { config: () => fx.cfg, policy: fx.policy, store: fx.store },
      { path: "dollar.txt", target: "PLACEHOLDER", replacement: "$& $$ $env:PATH" },
    );
    assert.equal(await fs.readFile(dollarFile, "utf8"), "$& $$ $env:PATH\n");

    // 5. Pair extension A -> 200
    const extA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const extB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const pairRes = await fetch(`${daemon.url}/api/pair`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: `chrome-extension://${extA}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ extensionId: extA }),
    });
    assert.equal(pairRes.status, 200);

    // 6. Extension B rejected after A paired -> 403
    const otherExtRes = await fetch(`${daemon.url}/api/config`, {
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: `chrome-extension://${extB}`,
      },
    });
    assert.equal(otherExtRes.status, 403);

    // 7. POST /api/tools/call runs via InMemoryTransport & redacts secrets in audit.jsonl
    const toolCallRes = await fetch(`${daemon.url}/api/tools/call`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: `chrome-extension://${extA}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tool: "read_file",
        args: { path: "readme.txt", secretToken: "super-secret-value-123" },
      }),
    });
    assert.equal(toolCallRes.status, 200);
    const toolPayload = (await toolCallRes.json()) as { ok: boolean; data: { content: string } };
    assert.equal(toolPayload.ok, true);
    assert.ok(toolPayload.data.content.includes("daemon test file"));

    const auditRaw = await fs.readFile(path.join(fx.configDir, "audit.jsonl"), "utf8");
    assert.ok(auditRaw.includes("[REDACTED]"));
    assert.ok(!auditRaw.includes("super-secret-value-123"));

    // @mr-only:start
    // 8. /api/master-router/route & /bundle
    const routeHttp = await fetch(`${daemon.url}/api/master-router/route`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: `chrome-extension://${extA}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "api backend security" }),
    });
    assert.equal(routeHttp.status, 200);
    const routedBody = (await routeHttp.json()) as { ok: boolean; result: unknown };
    assert.equal(routedBody.ok, true);

    const bundleHttp = await fetch(`${daemon.url}/api/master-router/bundle`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: `chrome-extension://${extA}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ result: routedBody.result, mode: "smart-attach" }),
    });
    assert.equal(bundleHttp.status, 200);
    // @mr-only:end

    // 9. Authenticated Streamable HTTP /mcp
    const mcpTransport = new StreamableHTTPClientTransport(new URL(`${daemon.url}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${daemon.token}`,
        },
      },
    });
    const mcpClient = new Client({ name: "http-test-client", version: "0.1.0" });
    await mcpClient.connect(mcpTransport);
    const httpTools = await mcpClient.listTools();
    assert.ok(httpTools.tools.some((t) => t.name === "list_dir"));
    // @mr-only:start
    assert.ok(httpTools.tools.some((t) => t.name === "bundle_master_router"));
    // @mr-only:end
    await mcpClient.close();
  } finally {
    await daemon.close();
    await fx.cleanup();
  }
});
