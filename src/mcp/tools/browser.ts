import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

export function registerBrowserTools(server: McpServer, backend: Backend): void {
  server.tool("browser_status", "Check whether the bridge is attached to Firefox.", {}, async () => {
    try {
      return jsonResult({ ...backend.status(), backend: backend.name });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool(
    "launch_browser",
    "Agent-driven start: launch a plain Firefox on a TEST profile (no flags, no automation mode) and wait until the control plane sees it. Refuses main profiles and locked (already running) profiles. There is no shutdown tool — closing the browser is the human's job.",
    { profile: z.string().optional().describe("Test profile name (default: esr-shared). Created under profiles/ if missing.") },
    async (args) => {
      try {
        return jsonResult(await backend.launchBrowser(args.profile));
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "get_browser_state",
    "Starting point for the agent: connection + windows/tabs + active tab + URL/title.",
    {},
    async () => {
      try {
        const [st, tabs, active, page] = await Promise.all([
          Promise.resolve(backend.status()),
          backend.listTabs(),
          backend.getActiveTab().catch(() => null),
          backend.getPageInfo().catch(() => null),
        ]);
        return jsonResult({
          backend: backend.name,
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
