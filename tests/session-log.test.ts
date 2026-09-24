import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendSessionEvent, redact } from "../src/metrics/session-log.js";

describe("session-log", () => {
  it("appends JSONL without secrets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ffmcp-"));
    const log = join(dir, "s.jsonl");
    await appendSessionEvent(log, {
      sessionId: "t1",
      ts: new Date().toISOString(),
      tool: "type",
      ok: true,
      ms: 12,
      detail: "typed password=supersecret123 with token=abc123",
    });
    const content = await readFile(log, "utf8");
    expect(content).toContain('"tool":"type"');
    expect(content).not.toContain("supersecret123");
    expect(content).not.toContain("abc123");
    expect(content).toContain("[REDACTED]");
    expect(redact("Authorization: Bearer x")).toContain("[REDACTED]");
    await rm(dir, { recursive: true, force: true });
  });
});
