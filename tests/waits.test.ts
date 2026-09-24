import { describe, it, expect, vi } from "vitest";

vi.mock("../src/firefox/connection.js", () => ({
  ensureConnected: vi.fn(async () => ({})),
  paced: vi.fn(async () => undefined),
  messageOf: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getConfig: () => ({ defaultTimeoutMs: 1200, actionDelayMs: 0 }),
}));

import { waitForDomChange, waitForNavigation } from "../src/firefox/waits.js";
import { ensureConnected } from "../src/firefox/connection.js";

describe("waits", () => {
  it("wait_for_navigation resolves on complete", async () => {
    vi.mocked(ensureConnected).mockResolvedValue({
      executeScript: async () => "complete",
      getCurrentUrl: async () => "https://example.com/done",
      getTitle: async () => "done",
    } as never);
    const res = await waitForNavigation({ timeoutMs: 1000 });
    expect(res.url).toContain("example.com");
  });

  it("wait_for_dom_change detects mutation", async () => {
    let calls = 0;
    vi.mocked(ensureConnected).mockResolvedValue({
      executeScript: async () => (++calls < 3 ? "10:abc" : "12:abcd"),
    } as never);
    const res = await waitForDomChange({ timeoutMs: 1500, selector: "body" });
    expect(res.changed).toBe(true);
  });

  it("wait_for_dom_change times out with diagnostics", async () => {
    vi.mocked(ensureConnected).mockResolvedValue({
      executeScript: async () => "same",
      findElements: async () => [],
    } as never);
    await expect(waitForDomChange({ timeoutMs: 600 })).rejects.toThrow(/timeout/);
  });
});
