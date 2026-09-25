import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

const tabRef = {
  tabId: z.string().optional().describe("Tab id from list_tabs (preferred)"),
  index: z.number().int().min(0).optional().describe("Tab index from list_tabs"),
};

export function registerTabTools(server: McpServer, backend: Backend): void {
  server.tool("list_tabs", "List existing user tabs (ids + URL/title).", {}, async () => {
    try {
      return jsonResult({ tabs: await backend.listTabs() });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool("get_active_tab", "Return the currently active tab.", {}, async () => {
    try {
      return jsonResult({ tab: await backend.getActiveTab() });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool(
    "activate_tab",
    "Switch Firefox to an existing tab. Prefer tabId; index is accepted.",
    tabRef,
    async (args) => {
      try {
        return jsonResult({ tab: await backend.activateTab(args) });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "open_tab",
    "Open a new tab, optionally navigating to a URL.",
    { url: z.string().optional().describe("https://... / about:blank") },
    async (args) => {
      try {
        return jsonResult({ tab: await backend.openTab(args.url) });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool("close_tab", "Close a tab (default: active). Never closes the last-chance state silently.", tabRef, async (args) => {
    try {
      const hasRef = args.tabId !== undefined || args.index !== undefined;
      return jsonResult(await backend.closeTab(hasRef ? args : undefined));
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });
}
