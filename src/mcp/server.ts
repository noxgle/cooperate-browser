import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getConfig } from "../firefox/connection.js";
import { getBackend } from "../firefox/backends/context.js";
import { appendSessionEvent } from "../metrics/session-log.js";

export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: "firefox-shared-session", version: "0.2.0" },
    { capabilities: { tools: {} } },
  );

  // Lazy imports avoid cycles and keep server.ts thin.
  // Registration happens in buildMcpServer(); this factory exists for tests.
  return server;
}

export async function buildMcpServer(): Promise<McpServer> {
  const server = createMcpServer();
  // Hard backend selection: every tool talks to the SAME backend instance.
  // No hybrid, no silent Marionette fallback (branch poc/native-control-plane).
  const backend = getBackend();
  const { registerBrowserTools } = await import("./tools/browser.js");
  const { registerTabTools } = await import("./tools/tabs.js");
  const { registerNavigationTools } = await import("./tools/navigation.js");
  const { registerPageTools } = await import("./tools/page.js");
  const { registerElementTools } = await import("./tools/elements.js");
  const { registerInteractionTools } = await import("./tools/interaction.js");
  const { registerScreenshotTool } = await import("./tools/screenshot.js");
  const { registerWaitTools } = await import("./tools/waits.js");

  registerBrowserTools(server, backend);
  registerTabTools(server, backend);
  registerNavigationTools(server, backend);
  registerPageTools(server, backend);
  registerElementTools(server, backend);
  registerInteractionTools(server, backend);
  registerScreenshotTool(server, backend);
  registerWaitTools(server, backend);

  return server;
}

/** Wrap tool timing/metrics without touching stdout (MCP uses stdout). */
export async function logToolEvent(tool: string, ms: number, ok: boolean, detail?: string): Promise<void> {
  try {
    const cfg = getConfig();
    await appendSessionEvent(cfg.sessionLogPath, {
      sessionId: cfg.sessionId,
      ts: new Date().toISOString(),
      tool,
      ok,
      ms,
      detail,
    });
  } catch (err) {
    console.error(`[metrics] failed to append session event: ${err instanceof Error ? err.message : String(err)}`);
  }
}
