import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { status } from "../../firefox/connection.js";
import { getActiveTab, listTabs } from "../../firefox/contexts.js";
import { getPageInfo } from "../../firefox/inspection.js";
import { jsonResult, errorResult } from "./_helpers.js";

export function registerBrowserTools(server: McpServer): void {
  server.tool("browser_status", "Check whether the bridge is attached to Firefox via geckodriver.", {}, async () => {
    try {
      return jsonResult(status());
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool(
    "get_browser_state",
    "Starting point for the agent: connection + windows/tabs + active tab + URL/title.",
    {},
    async () => {
      try {
        const [st, tabs, active, page] = await Promise.all([
          Promise.resolve(status()),
          listTabs(),
          getActiveTab().catch(() => null),
          getPageInfo().catch(() => null),
        ]);
        return jsonResult({
          connected: st.connected,
          geckodriverUrl: st.geckodriverUrl,
          windows: 1,
          tabs,
          activeTab: active,
          url: page?.url ?? active?.url ?? "",
          title: page?.title ?? active?.title ?? "",
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
