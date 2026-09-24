#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { ensureConnected, status, disconnect } from "./firefox/connection.js";
import { buildMcpServer } from "./mcp/server.js";

async function main(): Promise<void> {
  const cfg = loadConfig();
  console.error(`[firefox-shared-mcp] session=${cfg.sessionId} geckodriver=${cfg.geckodriverUrl} marionette=${cfg.marionettePort}`);

  // Fail fast with an actionable message if Firefox/geckodriver is missing.
  // In --connect-existing mode this never launches Firefox by itself.
  try {
    await ensureConnected();
    console.error(`[firefox-shared-mcp] attached: ${JSON.stringify(status())}`);
  } catch (err) {
    console.error(`[firefox-shared-mcp] FATAL: ${err instanceof Error ? err.message : String(err)}`);
    console.error(`[firefox-shared-mcp] Start: firefox --marionette --profile ./profiles/<name>  &&  geckodriver --connect-existing --marionette-port ${cfg.marionettePort} --port 4444 (lub: scripts/stack.sh start)`);
    process.exit(1);
  }

  const server = await buildMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[firefox-shared-mcp] MCP bridge ready on stdio");

  const shutdown = async (signal: string) => {
    console.error(`[firefox-shared-mcp] ${signal}; detaching (user Firefox keeps running)`);
    // quit() ends the WebDriver session, not the user's Firefox in connect-existing mode.
    await disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error(`[firefox-shared-mcp] unhandled: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(1);
});
