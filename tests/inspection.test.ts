import { describe, it, expect, vi } from "vitest";

vi.mock("../src/firefox/connection.js", () => ({
  ensureConnected: vi.fn(),
  paced: vi.fn(async () => undefined),
  messageOf: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getConfig: () => ({ defaultTimeoutMs: 2000, actionDelayMs: 0, maxTextChars: 50, maxSnapshotNodes: 5 }),
  status: () => ({ connected: true }),
}));

import { ensureConnected } from "../src/firefox/connection.js";
import { getPageInfo, getVisibleText, getAccessibilitySnapshot } from "../src/firefox/inspection.js";

describe("inspection (mocked)", () => {
  it("truncates visible text and builds limited snapshot", async () => {
    vi.mocked(ensureConnected).mockResolvedValue({
      getCurrentUrl: async () => "https://example.com/",
      getTitle: async () => "Example",
      getWindowHandle: async () => "h1",
      executeScript: async (script: string) => {
        if (String(script).includes("readyState")) return "complete";
        if (String(script).includes("querySelectorAll")) {
          return { nodes: [{ tag: "button", role: "button", name: "OK", text: "OK", visible: true, disabled: false }], hitLimit: false };
        }
        return "x ".repeat(100);
      },
      findElement: () => ({ getText: async () => "fallback" }),
    } as never);

    const text = await getVisibleText();
    expect(text.truncated).toBe(true);
    expect(text.text.length).toBeLessThanOrEqual(50);

    const snap = await getAccessibilitySnapshot();
    expect(snap.mode).toBe("dom-aria-adapter");
    expect(snap.nodes[0].uid).toMatch(/^e\d+-0$/);
  });

  it("page info exposes url/title/tab", async () => {
    vi.mocked(ensureConnected).mockResolvedValue({
      getCurrentUrl: async () => "https://example.com/a",
      getTitle: async () => "A",
      getWindowHandle: async () => "h9",
      executeScript: async () => "complete",
    } as never);
    const info = await getPageInfo();
    expect(info).toMatchObject({ url: "https://example.com/a", title: "A", tabId: "h9" });
  });
});
