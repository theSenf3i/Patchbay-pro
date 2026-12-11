import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getDefaultConfigDir, loadOrCreateConfig } from "./config.js";
import { createBridgeMcpServer } from "./mcp-server.js";
import { AccessPolicy } from "./policy.js";
import { SkillsIndex } from "./skills.js";
import { BridgeStore } from "./store.js";
import { TerminalManager } from "./tools/terminal.js";

function parseWorkspaceArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--workspace" && argv[i + 1]) {
      return path.resolve(argv[i + 1]!);
    }
  }
  return undefined;
}

async function main() {
  const configDir = getDefaultConfigDir();
  const config = await loadOrCreateConfig(configDir);
  const wsArg = parseWorkspaceArg(process.argv.slice(2));
  if (wsArg) {
    config.activeWorkspace = wsArg;
  }

  const store = new BridgeStore(configDir);
  const policy = new AccessPolicy(configDir, () => config);
  const skills = new SkillsIndex(() => config);
  const terminal = new TerminalManager(() => config, policy);

  const server = createBridgeMcpServer({
    config: () => config,
    policy,
    store,
    skills,
    terminal,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await terminal.killAll();
    await server.close();
    store.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("Failed to start MCP stdio server:", err);
  process.exit(1);
});
