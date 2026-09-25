import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Backend } from "../../firefox/backends/backend.js";
import { jsonResult, errorResult } from "./_helpers.js";

export function registerInteractionTools(server: McpServer, backend: Backend): void {
  server.tool("click", "Click a fresh element UID from find_elements.", { uid: z.string() }, async (args) => {
    try {
      await backend.click(args.uid);
      return jsonResult({ ok: true, uid: args.uid });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }
  });

  server.tool(
    "type",
    "Type via keyboard events (human-like). Prefer fresh uid + small charDelayMs.",
    {
      uid: z.string(),
      text: z.string().describe("Text to type (never a real password in PoC logs)"),
      submit: z.boolean().optional(),
      clearFirst: z.boolean().optional(),
      charDelayMs: z.number().min(0).max(100).optional(),
    },
    async (args) => {
      try {
        await backend.typeText(args.uid, args.text, { submit: args.submit, clearFirst: args.clearFirst, charDelayMs: args.charDelayMs });
        return jsonResult({ ok: true, uid: args.uid, chars: args.text.length });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "fill",
    "Deterministically set input value + fire input/change (for controlled form tests).",
    { uid: z.string(), value: z.string() },
    async (args) => {
      try {
        await backend.fill(args.uid, args.value);
        return jsonResult({ ok: true, uid: args.uid });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "press_key",
    "Press a key name (Enter, Tab, Escape, ArrowDown...) or single char. Native backend uses synthetic events.",
    { key: z.string(), uid: z.string().optional().describe("Focus target; default is page body") },
    async (args) => {
      try {
        await backend.pressKey(args.key, args.uid);
        return jsonResult({ ok: true, key: args.key });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "scroll",
    "Scroll page or element into view.",
    {
      mode: z.enum(["page", "element", "direction"]).describe("page needs x/y; element needs uid; direction needs direction+amount"),
      x: z.number().optional(),
      y: z.number().optional(),
      uid: z.string().optional(),
      direction: z.enum(["up", "down"]).optional(),
      amount: z.number().min(50).max(5000).optional(),
    },
    async (args) => {
      try {
        if (args.mode === "element") {
          if (!args.uid) throw new Error("uid required for element scroll");
          await backend.scroll({ kind: "element", uid: args.uid });
        } else if (args.mode === "direction") {
          await backend.scroll({ kind: "direction", direction: args.direction ?? "down", amount: args.amount });
        } else {
          await backend.scroll({ kind: "page", x: args.x, y: args.y });
        }
        return jsonResult({ ok: true });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
