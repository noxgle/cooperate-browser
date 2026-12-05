import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

export function registerBrowserTools(server: McpServer, backend: Backend): void {
  server.tool("browser_status", "Check whether the bridge is attached to Firefox. In native mode shows this session's bridgeId/myTabId and all sessions sharing the browser.", {}, async () => {
    try {
      return jsonResult({ ...backend.status(), backend: backend.name });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool(
    "launch_browser",
    "Agent-driven start: launch Firefox-ESR on a TEST profile (no automation mode) and wait until the control plane sees it. GUI by default; headless:true (or FF_HEADLESS=1) spawns --headless. When no ESR runs, the bridge auto-opens it on first use (never at client boot; FF_AUTO_LAUNCH=0 disables). Plain Release Firefox is ignored, never touched. Refuses main profiles and locked (already running) profiles. There is no shutdown tool — closing the browser is the human's job.",
    {
      profile: z.string().optional().describe("Test profile name (default: esr-shared). Created under profiles/ if missing."),
      headless: z.boolean().optional().describe("Launch with --headless (no window). DEFAULT OMIT (GUI). Pass true ONLY when the human explicitly asked for headless. Overrides FF_HEADLESS env."),
    },
    async (args) => {
      try {
        return jsonResult(await backend.launchBrowser(args.profile, { headless: args.headless }));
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
          sessionLabel: st.sessionLabel,
          bridgeId: st.bridgeId,
          myTabId: st.myTabId,
          sessions: st.sessions,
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
