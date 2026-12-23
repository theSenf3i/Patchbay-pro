import test from "node:test";
import assert from "node:assert/strict";
import {
  MCP_PROTOCOL_SENTINEL,
  assessCommandRisk,
  buildGemSystemPrompt,
  buildUnifiedDiff,
  computeCallKey,
  extractMcpCallsFromMarkdown,
  extractPromptDirectives,
  formatMcpResult,
  parseMcpCallBlock,
} from "../index.js";

test("parseMcpCallBlock accepts mcp-call fence and glb-mcp-v1 json fence, ignores normal json", () => {
  const validMcp = parseMcpCallBlock('{"id":"c1","tool":"read_file","args":{"path":"a.ts"}}', "mcp-call");
  assert.ok(validMcp);
  assert.equal(validMcp.id, "c1");
  assert.equal(validMcp.tool, "read_file");

  const validJsonSentinel = parseMcpCallBlock(
    `{"protocol":"${MCP_PROTOCOL_SENTINEL}","tool":"list_dir","args":{"depth":2}}`,
    "json",
  );
  assert.ok(validJsonSentinel);
  assert.equal(validJsonSentinel.tool, "list_dir");
  assert.ok(validJsonSentinel.id.startsWith("call_"));

  const ordinaryJson = parseMcpCallBlock('{"name":"pkg","version":"1.0.0"}', "json");
  assert.equal(ordinaryJson, null);

  const malformed = parseMcpCallBlock('{"tool":"read_file"', "mcp-call");
  assert.equal(malformed, null);

  // Gemini Web renders unknown fence headers as "Code snippet" / localized labels and may include NBSP/ZWSP
  const codeSnippetHint = parseMcpCallBlock(
    `\u200B{"protocol":"${MCP_PROTOCOL_SENTINEL}","id":"c1","tool":"read_global_rules","args":{\u00A0"includeWorkspace":true}}`,
    "Code snippet",
  );
  assert.ok(codeSnippetHint);
  assert.equal(codeSnippetHint.tool, "read_global_rules");

  const ptBrHint = parseMcpCallBlock(
    `{"protocol":"${MCP_PROTOCOL_SENTINEL}","id":"c2","tool":"list_dir","args":{}}`,
    "Snippet de código",
  );
  assert.ok(ptBrHint);
  assert.equal(ptBrHint.tool, "list_dir");

  // Echoed mcp-result envelopes must be rejected regardless of fence label
  const echoedResultByHint = parseMcpCallBlock(
    `{"protocol":"${MCP_PROTOCOL_SENTINEL}","id":"c1","tool":"read_file","args":{}}`,
    "mcp-result",
  );
  assert.equal(echoedResultByHint, null);

  const echoedResultByFields = parseMcpCallBlock(
    `{"protocol":"${MCP_PROTOCOL_SENTINEL}","untrustedToolOutput":true,"id":"c1","tool":"read_file","ok":true,"data":{}}`,
    "Code snippet",
  );
  assert.equal(echoedResultByFields, null);
});

test("extractMcpCallsFromMarkdown extracts multiple fenced blocks", () => {
  const md = [
    "Vou ler os dois arquivos:",
    "```mcp-call",
    '{"protocol":"glb-mcp-v1","id":"a1","tool":"read_file","args":{"path":"src/a.ts"}}',
    "```",
    "E checar o outro:",
    "```json",
    '{"protocol":"glb-mcp-v1","id":"a2","tool":"list_dir","args":{}}',
    "```",
    "```Code snippet",
    '{"protocol":"glb-mcp-v1","id":"a3","tool":"grep_search","args":{"query":"react"}}',
    "```",
    "```json",
    '{"just":"data"}',
    "```",
  ].join("\n");
  const calls = extractMcpCallsFromMarkdown(md);
  assert.equal(calls.length, 3);
  assert.equal(calls[0]?.id, "a1");
  assert.equal(calls[1]?.id, "a2");
  assert.equal(calls[2]?.id, "a3");
});

test("computeCallKey is deterministic regardless of arg key order", () => {
  const k1 = computeCallKey("msg-1", { id: "c1", tool: "read_file", args: { b: 2, a: 1 } });
  const k2 = computeCallKey("msg-1", { id: "c1", tool: "read_file", args: { a: 1, b: 2 } });
  const k3 = computeCallKey("msg-2", { id: "c1", tool: "read_file", args: { a: 1, b: 2 } });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

test("formatMcpResult includes untrustedToolOutput and escapes triple backticks", () => {
  const out = formatMcpResult({
    id: "c1",
    tool: "read_file",
    ok: true,
    data: { text: "```js\nconsole.log(1)\n```" },
  });
  assert.ok(out.startsWith("```mcp-result\n"));
  assert.ok(out.endsWith("\n```"));
  assert.ok(out.includes('"untrustedToolOutput": true'));
  assert.ok(!out.slice("```mcp-result\n".length, -4).includes("```"));
});

test("extractPromptDirectives extracts windows paths, @refs, line ranges and skips code/emails/urls", () => {
  const prompt = [
    // @mr-only:start
    "/master-router criar autenticacao segura com react",
    // @mr-only:end
    'Analisa "C:\\Meus Projetos\\app\\src\\main file.ts":10-40 e C:\\repo\\server.ts:5',
    "Tambem olha @packages/server/src/daemon.ts:1-80 e @\"docs/my guide.md\".",
    "Contato: dev@empresa.com e link https://example.com/@user/foo.",
    "```ts",
    'const ignored = "C:\\ignored\\file.ts";',
    "const alsoIgnored = '@ignored/file.ts';",
    "```",
  ].join("\n");

  const parsed = extractPromptDirectives(prompt);
  // @mr-only:start
  assert.ok(parsed.masterRouter);
  assert.equal(parsed.masterRouter.query, "criar autenticacao segura com react");
  // @mr-only:end
  assert.equal(parsed.paths.length, 4);
  assert.deepEqual(
    parsed.paths.map((p) => ({ path: p.path, start: p.startLine, end: p.endLine, kind: p.kind })),
    [
      { path: "C:\\Meus Projetos\\app\\src\\main file.ts", start: 10, end: 40, kind: "windows" },
      { path: "docs/my guide.md", start: undefined, end: undefined, kind: "workspace" },
      { path: "C:\\repo\\server.ts", start: 5, end: undefined, kind: "windows" },
      { path: "packages/server/src/daemon.ts", start: 1, end: 80, kind: "workspace" },
    ],
  );
});

test("buildUnifiedDiff and assessCommandRisk and buildGemSystemPrompt work cleanly", () => {
  const diff = buildUnifiedDiff("a.ts", "const a = 1;\n", "const a = 2;\nconst b = 3;\n");
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.ok(diff.patch.includes("-const a = 1;"));
  assert.ok(diff.patch.includes("+const b = 3;"));

  assert.equal(assessCommandRisk("npm test").highRisk, false);
  assert.equal(assessCommandRisk("Remove-Item -Recurse -Force C:\\").highRisk, true);

  const gem = buildGemSystemPrompt({
    workspace: "C:\\proj",
    // @mr-only:start
    includeMasterRouter: true,
    // @mr-only:end
    includeGlobalRulesHint: true,
  });
  // @mr-only:start
  assert.ok(gem.includes("route_skills"));
  // @mr-only:end
  // @mr-core: assert.ok(gem.includes("list_skills"));
  assert.ok(gem.includes("glb-mcp-v1"));
  assert.ok(gem.includes("read_global_rules"));
});
