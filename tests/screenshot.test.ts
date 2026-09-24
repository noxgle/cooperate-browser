import { describe, it, expect, vi } from "vitest";

vi.mock("../src/firefox/connection.js", () => ({
  ensureConnected: vi.fn(),
  paced: vi.fn(async () => undefined),
  messageOf: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getConfig: () => ({ defaultTimeoutMs: 1000, actionDelayMs: 0 }),
}));

import { ensureConnected } from "../src/firefox/connection.js";
import { takeScreenshot } from "../src/firefox/screenshots.js";

describe("screenshot", () => {
  it("returns png base64 with tab id", async () => {
    const png = Buffer.from("fakepng").toString("base64");
    vi.mocked(ensureConnected).mockResolvedValue({
      takeScreenshot: async () => png,
      getWindowHandle: async () => "h1",
    } as never);
    const shot = await takeScreenshot();
    expect(shot.mimeType).toBe("image/png");
    expect(shot.base64).toBe(png);
    expect(shot.tabId).toBe("h1");
  });
});
