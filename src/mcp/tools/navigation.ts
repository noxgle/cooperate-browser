import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

export function registerNavigationTools(server: McpServer, backend: Backend): void {
  server.tool(
    "navigate",
    "Navigate a tab to an http(s)/about/file URL. Invalidates old element UIDs.",
    {
      url: z.string().describe("Target URL"),
      tabId: z.string().optional().describe("Tab id; default keeps current tab"),
    },
    async (args) => {
      try {
        return jsonResult({ tab: await backend.navigate(args.url, args.tabId) });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool("reload", "Reload the tab.", { tabId: z.string().optional() }, async (args) => {
    try {
      await backend.reload(args.tabId);
      return jsonResult({ ok: true });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool("go_back", "History back.", { tabId: z.string().optional() }, async (args) => {
    try {
      await backend.goBack(args.tabId);
      return jsonResult({ ok: true });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool("go_forward", "History forward.", { tabId: z.string().optional() }, async (args) => {
    try {
      await backend.goForward(args.tabId);
      return jsonResult({ ok: true });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });
}
