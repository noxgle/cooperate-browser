/* Bridge-level smoke: spawn the real MCP bridge (FF_BACKEND=native)
// and call list_tabs + get_browser_state through MCP protocol. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/src/index.js"],
  env: { ...process.env, FF_BACKEND: "native", SESSION_ID: "smoke-native" },
});
const client = new Client({ name: "smoke", version: "0.0.0" }, { capabilities: {} });
await client.connect(transport);
const tabs = await client.callTool({ name: "list_tabs", arguments: {} });
console.log("TOOLS list_tabs:", JSON.stringify(tabs.content?.[0]?.text ?? tabs).slice(0, 300));
const state = await client.callTool({ name: "get_browser_state", arguments: {} });
const parsed = JSON.parse(state.content[0].text);
console.log("BACKEND:", parsed.backend, "| tabs:", parsed.tabs.length, "| url:", parsed.url);
await client.close();
console.log("BRIDGE SMOKE DONE");
process.exit(0);
