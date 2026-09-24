import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  getAccessibilitySnapshot,
  getPageInfo,
  getVisibleText,
} from "../../firefox/inspection.js";
import { jsonResult, errorResult } from "./_helpers.js";

export function registerPageTools(server: McpServer): void {
  server.tool("get_page_info", "URL + title + readyState + tab id for the current tab.", {}, async () => {
    try {
      return jsonResult(await getPageInfo());
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool(
    "get_visible_text",
    "Bounded visible text of the current page (truncated, never secrets-filtered beyond size).",
    { maxChars: z.number().int().min(100).max(50000).optional() },
    async (args) => {
      try {
        return jsonResult(await getVisibleText(args.maxChars));
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "get_accessibility_tree",
    "Limited DOM/ARIA adapter snapshot (NOT a native Firefox AX tree). UIDs expire on navigation/DOM change.",
    {},
    async () => {
      try {
        return jsonResult(await getAccessibilitySnapshot());
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
