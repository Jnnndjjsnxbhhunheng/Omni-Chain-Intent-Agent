#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { AtkMcpAdapter } from "./adapters/atk-mcp-adapter.js";
import { OkxNativeRestAdapter } from "./adapters/okx-rest-adapter.js";
import { IntentOrchestrator } from "./core/orchestrator.js";
import { IntentParser } from "./core/parser.js";
import { RoutePlanner } from "./core/planner.js";
import { RiskPolicyEngine } from "./core/risk.js";
import { createMcpServer } from "./mcp/server.js";
import { SQLiteSessionRepository } from "./persistence/sqlite-session-repository.js";
import { loadConfig } from "./utils/env.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const repository = new SQLiteSessionRepository(config.databasePath);
  const atk = new AtkMcpAdapter(config);
  const nativeOkx = new OkxNativeRestAdapter(config);
  const riskPolicy = new RiskPolicyEngine(config);
  const parser = new IntentParser();
  const planner = new RoutePlanner(atk, nativeOkx, riskPolicy);
  const orchestrator = new IntentOrchestrator(
    parser,
    planner,
    atk,
    nativeOkx,
    riskPolicy,
    repository,
  );

  const server = createMcpServer(orchestrator);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
