import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Backend } from "../../firefox/backends/backend.js";
import { errorResult } from "./_helpers.js";

export function registerScreenshotTool(server: McpServer, backend: Backend): void {
  server.tool("screenshot", "Capture current tab as PNG (base64). Use for verify step.", {}, async () => {
    try {
      const shot = await backend.takeScreenshot();
      return {
        content: [
          { type: "text" as const, text: JSON.stringify({ tabId: shot.tabId, mimeType: shot.mimeType, bytes: shot.bytes }) },
          { type: "image" as const, data: shot.base64, mimeType: shot.mimeType },
        ],
      };
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });
}
