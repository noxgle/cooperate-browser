import { describe, it, expect } from "vitest";
import { backendNamesFromEnv, createBackend } from "../../src/firefox/backends/index.js";
import type { BackendName } from "../../src/firefox/backends/backend.js";

/**
 * Parity harness: the SAME expectations run against every backend listed in
 * FF_PARITY_BACKENDS (default: marionette only). Requires a live Firefox:
 * - marionette: geckodriver --connect-existing (GECKODRIVER_URL)
 * - native: extension + Python host installed (FF_NATIVE_PYTHON)
 * Skipped unless PARITY_LIVE=1.
 */
const LIVE = process.env.PARITY_LIVE === "1";
const backends = backendNamesFromEnv();

describe.each(backends.map((b): [BackendName] => [b]))("parity [%s]", (name) => {
  const backend = createBackend(name);

  it("lists pre-existing tabs with url+title", async () => {
    if (!LIVE) return;
    await backend.ensureConnected();
    try {
      const tabs = await backend.listTabs();
      expect(tabs.length).toBeGreaterThan(0);
      for (const t of tabs) {
        expect(typeof t.id).toBe("string");
        expect(typeof t.url).toBe("string");
        expect(typeof t.title).toBe("string");
      }
    } finally {
      await backend.disconnect();
    }
  });

  it("navigate → reload → back → forward", async () => {
    if (!LIVE) return;
    await backend.ensureConnected();
    try {
      const opened = await backend.openTab("https://example.com/");
      expect(opened.url).toContain("example.com");
      const nav = await backend.navigate("https://www.wikipedia.org/", opened.id);
      expect(nav?.url ?? "").toContain("wikipedia.org");
      await backend.reload(opened.id);
      await backend.goBack(opened.id);
      const back = await backend.getActiveTab();
      expect(back?.url ?? "").toContain("example.com");
      await backend.goForward(opened.id);
      const fwd = await backend.getActiveTab();
      expect(fwd?.url ?? "").toContain("wikipedia.org");
      await backend.closeTab({ tabId: opened.id });
    } finally {
      await backend.disconnect();
    }
  });

  it("page info + visible text + snapshot", async () => {
    if (!LIVE) return;
    await backend.ensureConnected();
    try {
      const opened = await backend.openTab("https://example.com/");
      const info = await backend.getPageInfo();
      expect(info.url).toContain("example.com");
      expect(info.title.length).toBeGreaterThan(0);
      expect(typeof info.readyState).toBe("string");
      const text = await backend.getVisibleText(2000);
      expect(text.text).toContain("documentation examples");
      expect(text.truncated).toBe(false);
      const snap = await backend.getAccessibilitySnapshot();
      expect(snap.mode).toBe("dom-aria-adapter");
      expect(snap.nodes.length).toBeGreaterThan(0);
      expect(snap.nodes[0].uid).toMatch(/^e\d+-\d+$/);
      await backend.closeTab({ tabId: opened.id });
    } finally {
      await backend.disconnect();
    }
  });

  it("find → type → fill → click → verify (synthetic input)", async () => {
    if (!LIVE) return;
    // Needs the local fixture server: python3 -m http.server 8901 --directory tests/fixture
    await backend.ensureConnected();
    try {
      const opened = await backend.openTab("http://127.0.0.1:8901/form.html");
      const q = await backend.findElements("css", "#q", { max: 2 });
      expect(q.elements.length).toBeGreaterThan(0);
      await backend.typeText(q.elements[0].uid, "parity-query", { clearFirst: true });
      const notes = await backend.findElements("css", "#notes", { max: 2 });
      await backend.fill(notes.elements[0].uid, "parity-note");
      const go = await backend.findElements("css", "#go", { max: 2 });
      await backend.click(go.elements[0].uid);
      const text = await backend.getVisibleText(3000);
      expect(text.text).toContain("hello:parity-query");
      await backend.pressKey("Tab");
      await backend.scroll({ kind: "direction", direction: "down", amount: 400 });
      await backend.closeTab({ tabId: opened.id });
    } finally {
      await backend.disconnect();
    }
  });

  it("waits + screenshot", async () => {
    if (!LIVE) return;
    await backend.ensureConnected();
    try {
      const opened = await backend.openTab("https://example.com/");
      const nav = await backend.waitForNavigation({ timeoutMs: 10000 });
      expect(nav.url).toContain("example.com");
      const el = await backend.waitForElementVisible("css", "p", 8000);
      expect(el.uid).toMatch(/^e\d+-\d+$/);
      const shot = await backend.takeScreenshot();
      expect(shot.mimeType).toBe("image/png");
      expect(shot.base64.length).toBeGreaterThan(1000);
      await backend.closeTab({ tabId: opened.id });
    } finally {
      await backend.disconnect();
    }
  });

  it("open → activate → close roundtrip", async () => {
    if (!LIVE) return;
    await backend.ensureConnected();
    try {
      const before = await backend.listTabs();
      const opened = await backend.openTab("https://example.com/");
      expect(opened.url).toContain("example.com");
      const active = await backend.activateTab({ tabId: opened.id });
      expect(active.id).toBe(opened.id);
      await backend.closeTab({ tabId: opened.id });
      const after = await backend.listTabs();
      expect(after.length).toBe(before.length);
    } finally {
      await backend.disconnect();
    }
  });
});
