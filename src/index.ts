#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { getBackend } from "./firefox/backends/context.js";
import { buildMcpServer } from "./mcp/server.js";

async function backendHint(): Promise<string> {
  const name = (process.env.FF_BACKEND ?? "native").toLowerCase();
  if (name === "native") {
    return "install native/extension (about:debugging or web-ext) + python3 host (native/README.md)";
  }
  return (
    `firefox --marionette --profile ./profiles/<name> && ` +
    `geckodriver --connect-existing --marionette-port <port> --port 4444 (lub: scripts/stack.sh start)`
  );
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const backend = getBackend();
  console.error(`[firefox-shared-mcp] session=${cfg.sessionId} backend=${backend.name}`);

  // Fail fast with an actionable message if the backend is unreachable.
  // The bridge never launches Firefox by itself.
  try {
    await backend.ensureConnected();
    console.error(`[firefox-shared-mcp] attached: ${JSON.stringify({ ...backend.status(), backend: backend.name })}`);
  } catch (err) {
    console.error(`[firefox-shared-mcp] FATAL: ${err instanceof Error ? err.message : String(err)}`);
    console.error(`[firefox-shared-mcp] Setup for backend '${backend.name}': ${await backendHint()}`);
    process.exit(1);
  }

  const server = await buildMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[firefox-shared-mcp] MCP bridge ready on stdio");

  const shutdown = async (signal: string) => {
    console.error(`[firefox-shared-mcp] ${signal}; detaching (user Firefox keeps running)`);
    await backend.disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error(`[firefox-shared-mcp] unhandled: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(1);
});
