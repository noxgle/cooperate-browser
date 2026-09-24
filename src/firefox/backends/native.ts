/**
 * NativeBackend — WebExtension + Python Native Messaging host.
 * No --marionette, no geckodriver, no Selenium; navigator.webdriver stays false.
 *
 * Status: F1 spike in progress (extension/host protocol). Unmigrated phases
 * throw phase-labeled errors; the bridge routes those tools to
 * MarionetteBackend in dev (FF_BACKEND=native still requires explicit
 * per-tool fallback opt-in — see factory).
 */
import { getConfig } from "../connection.js";
import type {
  Backend,
  BackendName,
  ScreenshotResult,
  TabRef,
  TextResult,
} from "./backend.js";
import type { FoundElement, LocatorStrategy, ScrollTarget } from "../actions.js";
import type { TabInfo } from "../contexts.js";
import type { AccessibilitySnapshot, PageInfo } from "../inspection.js";
import type { ConnectionStatus } from "../connection.js";
import { NativeHostClient } from "./native-host.js";

function todo(phase: string, op: string): Error {
  return new Error(`native backend: ${op} not yet migrated (${phase}); use FF_BACKEND=marionette or wait for ${phase}`);
}

export class NativeBackend implements Backend {
  readonly name: BackendName = "native";
  private client: NativeHostClient | null = null;
  // Own snapshot generation (parity with contexts.bumpSnapshot): element
  // UIDs are single-snapshot; navigation/tab ops invalidate them.
  private snapshotGen = 1;

  async ensureConnected(): Promise<void> {
    if (this.client) return;
    this.client = new NativeHostClient();
    await this.client.start();
  }

  async disconnect(): Promise<void> {
    await this.client?.stop();
    this.client = null;
  }

  status(): ConnectionStatus {
    const cfg = getConfig();
    return {
      connected: this.client !== null,
      geckodriverUrl: "native-extension (no geckodriver)",
      marionettePort: cfg.marionettePort,
      message: this.client ? "attached to native host" : "not connected",
    };
  }

  private need(): NativeHostClient {
    if (!this.client) throw new Error("native backend not connected; call ensureConnected() first");
    return this.client;
  }

  // --- F1: tabs (spike target) ---
  async listTabs(): Promise<TabInfo[]> {
    const res = await this.need().call("tabs.list", {});
    return res.tabs as TabInfo[];
  }
  async getActiveTab(): Promise<TabInfo | null> {
    const tabs = await this.listTabs();
    return tabs.find((t) => t.active) ?? tabs[0] ?? null;
  }
  async activateTab(ref: TabRef): Promise<TabInfo> {
    const res = await this.need().call("tabs.activate", { ...ref });
    return res.tab as TabInfo;
  }
  async openTab(url?: string): Promise<TabInfo> {
    const res = await this.need().call("tabs.open", { url });
    this.snapshotGen += 1;
    return res.tab as TabInfo;
  }
  async closeTab(ref?: TabRef): Promise<{ closed: TabInfo; active: TabInfo | null }> {
    const res = await this.need().call("tabs.close", { ...(ref ?? {}) });
    this.snapshotGen += 1;
    return res as unknown as { closed: TabInfo; active: TabInfo | null };
  }

  // --- F2: navigation ---
  async navigate(url: string, tabId?: string): Promise<TabInfo | null> {
    const res = await this.need().call("nav.go", { url, tabId });
    this.snapshotGen += 1;
    return (res.tab ?? null) as TabInfo | null;
  }
  async reload(tabId?: string): Promise<void> {
    await this.need().call("nav.reload", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }
  async goBack(tabId?: string): Promise<void> {
    await this.need().call("nav.back", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }
  async goForward(tabId?: string): Promise<void> {
    await this.need().call("nav.forward", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }

  // --- F3: inspection ---
  async getPageInfo(): Promise<PageInfo> {
    const res = await this.need().call("page.info", {});
    return res as unknown as PageInfo;
  }
  async getVisibleText(maxChars?: number): Promise<TextResult> {
    const res = await this.need().call("page.text", { ...(maxChars ? { maxChars } : {}) });
    return res as unknown as TextResult;
  }
  async getAccessibilitySnapshot(): Promise<AccessibilitySnapshot> {
    const res = await this.need().call("page.snapshot", {});
    this.snapshotGen += 1;
    const gen = this.snapshotGen;
    const raw = Array.isArray(res.nodes) ? (res.nodes as Array<Record<string, unknown>>) : [];
    const nodes = raw.map((n, i) => ({ ...n, uid: `e${gen}-${i}` }));
    return {
      snapshotId: gen,
      url: String(res.url ?? ""),
      title: String(res.title ?? ""),
      truncated: Boolean(res.truncated),
      nodes: nodes as AccessibilitySnapshot["nodes"],
      mode: "dom-aria-adapter",
      note: "Limited DOM/ARIA adapter via extension scripting (same limits as Marionette path); UIDs expire with snapshotId.",
    };
  }

  /** Current snapshot generation (used by F4 element registry). */
  currentSnapshot(): number {
    return this.snapshotGen;
  }

  /** Invalidate element UIDs (call after tab/navigation ops). */
  bumpSnapshot(): void {
    this.snapshotGen += 1;
  }

  // --- F4: interaction ---
  findElements(): Promise<{ snapshotId: number; count: number; elements: FoundElement[] }> {
    throw todo("F4", "findElements");
  }
  click(): Promise<void> {
    throw todo("F4", "click");
  }
  typeText(): Promise<void> {
    throw todo("F4", "typeText");
  }
  fill(): Promise<void> {
    throw todo("F4", "fill");
  }
  pressKey(): Promise<void> {
    throw todo("F4", "pressKey");
  }
  scroll(): Promise<void> {
    throw todo("F4", "scroll");
  }

  // --- F5: waits + screenshot ---
  waitForNavigation(): Promise<{ url: string; title: string }> {
    throw todo("F5", "waitForNavigation");
  }
  waitForElementVisible(): Promise<{ uid: string; snapshotId: number }> {
    throw todo("F5", "waitForElementVisible");
  }
  waitForDomChange(): Promise<{ changed: boolean; fingerprint: string }> {
    throw todo("F5", "waitForDomChange");
  }
  takeScreenshot(): Promise<ScreenshotResult> {
    throw todo("F5", "takeScreenshot");
  }
}
