import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { IntentOrchestrator } from "../core/orchestrator.js";
import { AppError } from "../utils/errors.js";

function toToolResult<T extends object>(label: string, data: T) {
  return {
    content: [
      {
        type: "text" as const,
        text: `${label}\n${JSON.stringify(data, null, 2)}`,
      },
    ],
    structuredContent: data as Record<string, unknown>,
  };
}

function formatError(error: unknown) {
  if (error instanceof AppError) {
    return {
      error: true,
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }
  if (error instanceof Error) {
    return {
      error: true,
      code: "UNEXPECTED_ERROR",
      message: error.message,
    };
  }
  return {
    error: true,
    code: "UNKNOWN_ERROR",
    message: "Unknown error",
  };
}

export function createMcpServer(orchestrator: IntentOrchestrator): McpServer {
  const server = new McpServer(
    {
      name: "omni-chain-intent-agent",
      version: "1.0.0",
    },
    {
      instructions:
        "Plan and execute OKX-based omni-chain intents. Use intent_plan first, then intent_execute with confirm=true, then poll intent_status.",
    },
  );

  server.registerTool(
    "intent_plan",
    {
      title: "Intent Plan",
      description:
        "Parse a natural-language asset movement intent, compare spot and convert routes, and persist a preview session.",
      inputSchema: {
        prompt: z.string().optional(),
        intent: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async (args) => {
      try {
        const session = await orchestrator.plan({
          prompt: args.prompt,
          intent: args.intent as Record<string, unknown> | undefined,
        });
        return toToolResult("Planning completed.", session);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(formatError(error), null, 2) }],
          isError: true,
        };
      }
    },
  );

  server.registerTool(
    "intent_execute",
    {
      title: "Intent Execute",
      description:
        "Execute a previously planned session after explicit confirmation. Re-quotes before trading and blocks non-whitelisted addresses.",
      inputSchema: {
        sessionId: z.string(),
        planId: z.string().optional(),
        confirm: z.boolean().default(false),
      },
    },
    async (args) => {
      try {
        const session = await orchestrator.execute(args);
        return toToolResult("Execution updated.", session);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(formatError(error), null, 2) }],
          isError: true,
        };
      }
    },
  );

  server.registerTool(
    "intent_status",
    {
      title: "Intent Status",
      description: "Load and optionally refresh a session, including withdrawal tracking.",
      inputSchema: {
        sessionId: z.string(),
        refresh: z.boolean().default(true),
      },
    },
    async (args) => {
      try {
        const session = await orchestrator.refreshStatus(args);
        return toToolResult("Status loaded.", session);
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify(formatError(error), null, 2) }],
          isError: true,
        };
      }
    },
  );

  return server;
}
