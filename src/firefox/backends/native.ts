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

export class NativeBackend implements Backend {
  readonly name: BackendName = "native";
  private client: NativeHostClient | null = null;
  // Own snapshot generation (parity with contexts.bumpSnapshot): element
  // UIDs are single-snapshot; navigation/tab ops invalidate them.
  private snapshotGen = 1;
  // Firefox processes seen by the host at connect time (multi-instance guard).
  private instances: Array<{ pid: number; profile: string }> = [];

  async ensureConnected(): Promise<void> {
    if (this.client) return;
    this.client = new NativeHostClient();
    await this.client.start();
    // Snapshot the process landscape: with >1 Firefox running, the serving
    // instance is ambiguous (lesson: silent writes to a hidden window).
    try {
      const hello = await this.client.call("host.hello", {});
      const list = hello.firefox_instances;
      this.instances = Array.isArray(list)
        ? (list as Array<{ pid: number; profile: string }>)
        : [];
    } catch {
      this.instances = [];
    }
  }

  async disconnect(): Promise<void> {
    await this.client?.stop();
    this.client = null;
  }

  status(): ConnectionStatus {
    const cfg = getConfig();
    const ambiguous = this.instances.length > 1;
    return {
      connected: this.client !== null,
      geckodriverUrl: "native-extension (no geckodriver)",
      marionettePort: cfg.marionettePort,
      message: this.client
        ? ambiguous
          ? `attached to native host, BUT ${this.instances.length} Firefox instances run — verify visually which one serves (xprop _NET_WM_PID)`
          : "attached to native host"
        : "not connected",
      firefoxInstances: this.instances,
      instanceAmbiguous: ambiguous || undefined,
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
    this.requireSingleInstance("activate_tab");
    const res = await this.need().call("tabs.activate", { ...ref });
    await this.focusWindow();
    return res.tab as TabInfo;
  }
  async openTab(url?: string): Promise<TabInfo> {
    this.requireSingleInstance("open_tab");
    const res = await this.need().call("tabs.open", { url });
    this.snapshotGen += 1;
    await this.focusWindow();
    return res.tab as TabInfo;
  }
  async closeTab(ref?: TabRef): Promise<{ closed: TabInfo; active: TabInfo | null }> {
    this.requireSingleInstance("close_tab");
    const res = await this.need().call("tabs.close", { ...(ref ?? {}) });
    this.snapshotGen += 1;
    return res as unknown as { closed: TabInfo; active: TabInfo | null };
  }

  // --- F2: navigation ---
  async navigate(url: string, tabId?: string): Promise<TabInfo | null> {
    this.requireSingleInstance("navigate");
    const res = await this.need().call("nav.go", { url, tabId });
    this.snapshotGen += 1;
    await this.focusWindow();
    return (res.tab ?? null) as TabInfo | null;
  }
  async reload(tabId?: string): Promise<void> {
    this.requireSingleInstance("reload");
    await this.need().call("nav.reload", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }
  async goBack(tabId?: string): Promise<void> {
    this.requireSingleInstance("go_back");
    await this.need().call("nav.back", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }
  async goForward(tabId?: string): Promise<void> {
    this.requireSingleInstance("go_forward");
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

  /**
   * Single-shared-instance discipline: state-changing ops are REFUSED while
   * >1 Firefox runs (otherwise the agent may act in a hidden window while
   * the operator watches another). Reads stay allowed. The operator closes
   * the extra instance (or stops its bridge) and retries — explicit, safe.
   */
  private requireSingleInstance(op: string): void {
    if (this.instances.length > 1) {
      const who = this.instances.map((i) => `pid ${i.pid} (${i.profile})`).join(", ");
      throw new Error(
        `${op} refused: ${this.instances.length} Firefox instances run (${who}). ` +
          `Close the extra window(s) so agent and human share ONE instance, then retry.`,
      );
    }
  }

  /** Best-effort: raise the serving window so the human SEES agent actions. */
  private async focusWindow(): Promise<void> {
    try {
      await this.client?.call("ui.focus", {});
    } catch {
      // Headless / no X / ambiguous — visibility is best-effort, never fatal.
    }
  }

  /** Invalidate element UIDs (call after tab/navigation ops). */
  bumpSnapshot(): void {
    this.snapshotGen += 1;
  }

  // --- F4: interaction (synthetic events; see F0 verdict) ---
  private registry = new Map<string, number>();

  private checkUid(uid: string): void {
    const gen = this.registry.get(uid);
    if (gen === undefined || gen !== this.snapshotGen) {
      this.registry.delete(uid);
      throw new Error(`stale element '${uid}': DOM changed. Call find_elements again and use a fresh uid (snapshot ${this.snapshotGen}).`);
    }
  }

  async findElements(
    strategy: LocatorStrategy,
    selector: string,
    opts?: { max?: number; visibleOnly?: boolean },
  ): Promise<{ snapshotId: number; count: number; elements: FoundElement[] }> {
    const res = await this.need().call("dom.find", {
      strategy, selector,
      ...(opts?.max ? { max: opts.max } : {}),
      ...(opts?.visibleOnly ? { visibleOnly: true } : {}),
      snapId: this.snapshotGen,
    });
    const elements = ((res.elements ?? []) as FoundElement[]).map((e) => ({ ...e, snapshotId: this.snapshotGen }));
    for (const e of elements) this.registry.set(e.uid, this.snapshotGen);
    return { snapshotId: this.snapshotGen, count: Number(res.count ?? 0), elements };
  }

  async click(uid: string): Promise<void> {
    this.requireSingleInstance("click");
    this.checkUid(uid);
    await this.need().call("dom.act", { uid, action: "click" });
  }
  async typeText(uid: string, text: string, opts?: { submit?: boolean; clearFirst?: boolean; charDelayMs?: number }): Promise<void> {
    this.requireSingleInstance("type");
    this.checkUid(uid);
    void opts?.charDelayMs; // synthetic path has no per-char pacing; delay lives in bridge pacing
    await this.need().call("dom.act", {
      uid, action: "type", value: text,
      ...(opts?.submit ? { submit: true } : {}),
      ...(opts?.clearFirst ? { clearFirst: true } : {}),
    });
  }
  async fill(uid: string, value: string): Promise<void> {
    this.requireSingleInstance("fill");
    this.checkUid(uid);
    await this.need().call("dom.act", { uid, action: "fill", value });
  }
  async pressKey(key: string, uid?: string): Promise<void> {
    this.requireSingleInstance("press_key");
    if (uid) this.checkUid(uid);
    await this.need().call("dom.act", { action: "press", key, ...(uid ? { uid } : {}) });
  }
  async scroll(target: ScrollTarget): Promise<void> {
    this.requireSingleInstance("scroll");
    if (target.kind === "element") {
      this.checkUid(target.uid);
      await this.need().call("dom.act", { uid: target.uid, action: "scrollIntoView" });
    } else if (target.kind === "direction") {
      const dy = (target.amount ?? 600) * (target.direction === "down" ? 1 : -1);
      await this.need().call("page.scroll", { dy });
    } else {
      await this.need().call("page.scroll", { x: target.x ?? 0, y: target.y ?? 0 });
    }
  }

  /** Read back an input value (verification helper; extension-side). */
  async readValue(uid: string): Promise<string> {
    this.checkUid(uid);
    const res = await this.need().call("dom.get", { uid });
    return String(res.value ?? "");
  }

  /** Acceptance probe: what does the page see (webdriver flag, UA)? */
  async probePage(): Promise<Record<string, unknown>> {
    return this.need().call("page.probe", {});
  }

  // --- F5: waits + screenshot + downloads ---
  async waitForNavigation(opts?: { timeoutMs?: number; urlContains?: string }): Promise<{ url: string; title: string }> {
    const res = await this.need().call("wait.nav", { ...(opts ?? {}) });
    return res as unknown as { url: string; title: string };
  }
  async waitForElementVisible(strategy: LocatorStrategy, selector: string, timeoutMs?: number): Promise<{ uid: string; snapshotId: number }> {
    await this.need().call("wait.element", { strategy, selector, ...(timeoutMs ? { timeoutMs } : {}) });
    const found = await this.findElements(strategy, selector, { max: 1, visibleOnly: true });
    const first = found.elements[0];
    if (!first) throw new Error(`element not found after wait: ${strategy}=${selector}`);
    return { uid: first.uid, snapshotId: found.snapshotId };
  }
  async waitForDomChange(opts?: { timeoutMs?: number; selector?: string }): Promise<{ changed: boolean; fingerprint: string }> {
    const res = await this.need().call("wait.dom", { ...(opts ?? {}) });
    return res as unknown as { changed: boolean; fingerprint: string };
  }
  async takeScreenshot(): Promise<ScreenshotResult> {
    const res = await this.need().call("shot.capture", {});
    return res as unknown as ScreenshotResult;
  }
  async listDownloads(): Promise<Array<Record<string, unknown>>> {
    const res = await this.need().call("dl.list", {});
    return (res.downloads ?? []) as Array<Record<string, unknown>>;
  }
}
