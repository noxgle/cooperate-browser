import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

const strategy = z.enum(["css", "xpath", "id", "name", "tag", "linkText", "partialLinkText"]);

export function registerElementTools(server: McpServer, backend: Backend): void {
  server.tool(
    "find_elements",
    "Find elements and get short-lived UIDs. Re-inspect after navigation/DOM change.",
    {
      strategy,
      selector: z.string().describe("e.g. css='form input[name=q]' xpath='//button'"),
      max: z.number().int().min(1).max(50).optional(),
      visibleOnly: z.boolean().optional(),
    },
    async (args) => {
      try {
        return jsonResult(await backend.findElements(args.strategy, args.selector, { max: args.max, visibleOnly: args.visibleOnly }));
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
