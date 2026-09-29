import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { errorResult } from "./_helpers.js";

export function registerScreenshotTool(server: McpServer, backend: Backend): void {
  server.tool(
    "screenshot",
    "Capture current tab. Default PNG base64 (can exceed chunk-limited clients — then use format jpeg and/or saveTo).",
    {
      format: z.enum(["png", "jpeg"]).optional().describe("Default png (back-compat). jpeg is 5-10x smaller."),
      quality: z.number().int().min(1).max(100).optional().describe("JPEG quality (default 60). Ignored for png."),
      saveTo: z.string().optional().describe("File inside /tmp/ (e.g. /tmp/shot.jpg), or /shots/... when running the docker stack (shared dir, readable from host). Saves there and returns the path instead of base64 — for chunk-limited clients."),
    },
    async (args) => {
      try {
        const shot = await backend.takeScreenshot({ format: args.format, quality: args.quality, saveTo: args.saveTo });
        if (shot.savedTo) {
          return {
            content: [
              { type: "text" as const, text: JSON.stringify({ tabId: shot.tabId, mimeType: shot.mimeType, bytes: shot.bytes, savedTo: shot.savedTo }) },
            ],
          };
        }
        return {
          content: [
            { type: "text" as const, text: JSON.stringify({ tabId: shot.tabId, mimeType: shot.mimeType, bytes: shot.bytes }) },
            { type: "image" as const, data: shot.base64, mimeType: shot.mimeType },
          ],
        };
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
