import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the connection layer so navigation/context logic is tested without Firefox.
vi.mock("../src/firefox/connection.js", () => ({
  ensureConnected: vi.fn(),
  paced: vi.fn(async () => undefined),
  messageOf: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getConfig: () => ({ defaultTimeoutMs: 2000, actionDelayMs: 0, maxTextChars: 1000, maxSnapshotNodes: 50 }),
  status: () => ({ connected: true }),
  isConnected: () => true,
}));

import { ensureConnected } from "../src/firefox/connection.js";
import { listTabs, activateTab, navigate, openTab, closeTab } from "../src/firefox/contexts.js";

function mockDriver(handles: string[], current: string) {
  let cur = current;
  return {
    getAllWindowHandles: vi.fn(async () => [...handles]),
    getWindowHandle: vi.fn(async () => cur),
    switchTo: () => ({
      window: vi.fn(async (h: string) => { cur = h; }),
      newWindow: vi.fn(async () => { handles.push(`h${handles.length + 1}`); cur = handles[handles.length - 1]; }),
    }),
    getCurrentUrl: vi.fn(async () => `https://${cur}.example/`),
    getTitle: vi.fn(async () => `title-${cur}`),
    get: vi.fn(async () => undefined),
    close: vi.fn(async () => { const i = handles.indexOf(cur); if (i >= 0) handles.splice(i, 1); cur = handles[0] ?? ""; }),
    navigate: () => ({ refresh: vi.fn(async () => undefined), back: vi.fn(async () => undefined), forward: vi.fn(async () => undefined) }),
  };
}

describe("tabs/navigation (mocked driver)", () => {
  beforeEach(() => vi.resetAllMocks());

  it("lists three tabs with active flag", async () => {
    vi.mocked(ensureConnected).mockResolvedValue(mockDriver(["h1", "h2", "h3"], "h2") as never);
    const tabs = await listTabs();
    expect(tabs).toHaveLength(3);
    expect(tabs.find((t) => t.active)?.id).toBe("h2");
    expect(tabs[0]).toMatchObject({ index: 0, url: expect.stringContaining("http") });
  });

  it("activates, navigates, opens and closes", async () => {
    const handles = ["h1", "h2"];
    vi.mocked(ensureConnected).mockResolvedValue(mockDriver(handles, "h1") as never);
    const active = await activateTab({ index: 1 });
    expect(active.id).toBe("h2");
    const afterNav = await navigate("https://example.com");
    expect(afterNav).toBeTruthy();
    const opened = await openTab("https://example.com/more");
    expect(opened).toBeTruthy();
    const closed = await closeTab({ index: 0 });
    expect(closed.closed).toBeTruthy();
  });
});
