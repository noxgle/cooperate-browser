/**
 * Backend abstraction (branch poc/native-control-plane).
 *
 * The MCP tool surface (src/mcp/tools/*) must not know whether it talks to
 * Firefox via Marionette/WebDriver (reference oracle) or via the native
 * extension + Native Messaging host (daily-driver goal, navigator.webdriver
 * stays false). Both backends implement this interface with IDENTICAL
 * semantics; tests/parity/* runs the same expectations against each.
 */
import type { FoundElement, LocatorStrategy, ScrollTarget } from "../actions.js";
import type { TabInfo } from "../contexts.js";
import type { AccessibilitySnapshot, PageInfo } from "../inspection.js";
import type { ConnectionStatus } from "../connection.js";

export type BackendName = "marionette" | "native";

export interface TabRef {
  tabId?: string;
  index?: number;
}

export interface TextResult {
  url: string;
  title: string;
  chars: number;
  truncated: boolean;
  text: string;
}

export interface ScreenshotOptions {
  /** Default png (back-compat). jpeg + quality shrinks 5-10x for chunk-limited clients. */
  format?: "png" | "jpeg";
  /** JPEG quality 1-100 (default 60). Ignored for png. */
  quality?: number;
  /**
   * Save to a file instead of returning base64 (default /tmp when true
   * without path... see tool docs). Result carries savedTo + bytes and an
   * EMPTY base64, so MCP chunks stay small; the agent reads the file itself.
   */
  saveTo?: string;
}

export interface ScreenshotResult {
  tabId: string;
  mimeType: "image/png" | "image/jpeg";
  base64: string;
  bytes: number;
  savedTo?: string;
}

export interface Backend {
  readonly name: BackendName;
  ensureConnected(): Promise<void>;
  disconnect(): Promise<void>;
  status(): ConnectionStatus;

  // F1: tabs
  listTabs(): Promise<TabInfo[]>;
  getActiveTab(): Promise<TabInfo | null>;
  activateTab(ref: TabRef): Promise<TabInfo>;
  openTab(url?: string): Promise<TabInfo>;
  closeTab(ref?: TabRef): Promise<{ closed: TabInfo; active: TabInfo | null }>;

  // F2: navigation
  navigate(url: string, tabId?: string): Promise<TabInfo | null>;
  reload(tabId?: string): Promise<void>;
  goBack(tabId?: string): Promise<void>;
  goForward(tabId?: string): Promise<void>;

  // F3: inspection
  getPageInfo(): Promise<PageInfo>;
  getVisibleText(maxChars?: number): Promise<TextResult>;
  getAccessibilitySnapshot(maxNodes?: number): Promise<AccessibilitySnapshot>;

  // F4: interaction
  findElements(
    strategy: LocatorStrategy,
    selector: string,
    opts?: { max?: number; visibleOnly?: boolean },
  ): Promise<{ snapshotId: number; count: number; elements: FoundElement[] }>;
  click(uid: string): Promise<void>;
  typeText(uid: string, text: string, opts?: { submit?: boolean; clearFirst?: boolean; charDelayMs?: number }): Promise<void>;
  fill(uid: string, value: string): Promise<void>;
  pressKey(key: string, uid?: string): Promise<void>;
  scroll(target: ScrollTarget): Promise<void>;

  // F5: waits + screenshot
  waitForNavigation(opts?: { timeoutMs?: number; urlContains?: string }): Promise<{ url: string; title: string }>;
  waitForElementVisible(strategy: LocatorStrategy, selector: string, timeoutMs?: number): Promise<{ uid: string; snapshotId: number }>;
  waitForDomChange(opts?: { timeoutMs?: number; selector?: string }): Promise<{ changed: boolean; fingerprint: string }>;
  takeScreenshot(opts?: ScreenshotOptions): Promise<ScreenshotResult>;

  // Lifecycle (agent-driven): ensure a plain browser on a TEST profile and
  // wait until the control plane sees it. Attaches (attached:true) when the
  // profile already runs instead of spawning duplicates. No flags, no
  // automation mode. There is intentionally no shutdown_browser: closing
  // the user's browser from the agent is out of scope.
  launchBrowser(
    profile?: string,
    opts?: { headless?: boolean },
  ): Promise<{ pid: number; profile: string; profileDir: string; attached?: boolean; headless?: boolean }>;
}
