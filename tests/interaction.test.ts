import { describe, it, expect, vi } from "vitest";

vi.mock("../src/firefox/connection.js", () => ({
  ensureConnected: vi.fn(),
  paced: vi.fn(async () => undefined),
  messageOf: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getConfig: () => ({ defaultTimeoutMs: 1000, actionDelayMs: 0 }),
}));

import { ensureConnected } from "../src/firefox/connection.js";
import { findElements, clearRegistryForTests } from "../src/firefox/actions.js";
import { bumpSnapshot } from "../src/firefox/contexts.js";

function elMock(text = "hello") {
  return {
    isDisplayed: async () => true,
    getTagName: async () => "button",
    getText: async () => text,
    getAttribute: async () => "",
    click: async () => undefined,
    sendKeys: async () => undefined,
    clear: async () => undefined,
  };
}

describe("interaction registry", () => {
  it("issues uids and invalidates them after snapshot bump", async () => {
    clearRegistryForTests();
    vi.mocked(ensureConnected).mockResolvedValue({ findElements: async () => [elMock("one"), elMock("two")] } as never);
    const res = await findElements("css", "button", { max: 5 });
    expect(res.elements).toHaveLength(2);
    expect(res.elements[0].uid).toMatch(/^e\d+-/);
    bumpSnapshot(); // navigation/DOM change
    const { resolveElement } = await import("../src/firefox/actions.js");
    await expect(resolveElement(res.elements[0].uid)).rejects.toThrow(/stale element/);
  });
});
