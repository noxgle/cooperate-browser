import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Tiny local aggregator for PoC session JSONL logs (no DB). */
const dir = process.argv[2] ?? "logs";
const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".jsonl"));
if (files.length === 0) {
  console.log(`no session logs in ${dir}/`);
  process.exit(0);
}
let tools = 0, errors = 0;
const byTool = new Map<string, number>();
for (const f of files) {
  const lines = (await readFile(join(dir, f), "utf8")).split("\n").filter(Boolean);
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as { tool: string; ok: boolean };
      tools += 1;
      if (!e.ok) errors += 1;
      byTool.set(e.tool, (byTool.get(e.tool) ?? 0) + 1);
    } catch { /* skip partial line */ }
  }
  console.log(`${f}: ${lines.length} events`);
}
console.log(`total tool events: ${tools}, errors: ${errors}`);
console.log("by tool:", Object.fromEntries(byTool));
