import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

const strategy = z.enum(["css", "xpath", "id", "name", "tag", "linkText", "partialLinkText"]);

export function registerWaitTools(server: McpServer, backend: Backend): void {
  server.tool(
    "wait_for_navigation",
    "Wait until document readyState is complete (optionally URL contains). Event/poll based, no random sleeps.",
    {
      timeoutMs: z.number().min(500).max(60000).optional(),
      urlContains: z.string().optional(),
    },
    async (args) => {
      try {
        return jsonResult(await backend.waitForNavigation({ timeoutMs: args.timeoutMs, urlContains: args.urlContains }));
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "wait_for_element",
    "Wait for a visible element, returns a fresh uid.",
    {
      strategy,
      selector: z.string(),
      timeoutMs: z.number().min(500).max(60000).optional(),
    },
    async (args) => {
      try {
        return jsonResult(await backend.waitForElementVisible(args.strategy, args.selector, args.timeoutMs));
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "wait_for_dom_change",
    "Wait for innerHTML mutation of a selector (default body).",
    {
      selector: z.string().optional(),
      timeoutMs: z.number().min(500).max(60000).optional(),
    },
    async (args) => {
      try {
        return jsonResult(await backend.waitForDomChange({ selector: args.selector, timeoutMs: args.timeoutMs }));
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
