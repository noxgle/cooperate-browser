/**
 * MarionetteBackend — the validated PoC as regression oracle.
 * Thin delegation to the existing selenium-webdriver modules; no logic here.
 */
import {
  ensureConnected as conn,
  disconnect as disc,
  status as stat,
  type ConnectionStatus,
} from "../connection.js";
import {
  activateTab as aActivate,
  closeTab as aClose,
  getActiveTab as aActive,
  goBack as aBack,
  goForward as aForward,
  listTabs as aList,
  navigate as aNavigate,
  openTab as aOpen,
  reload as aReload,
  type TabInfo,
} from "../contexts.js";
import {
  findElements as aFind,
  click as aClick,
  fill as aFill,
  pressKey as aKey,
  scroll as aScroll,
  typeText as aType,
  type LocatorStrategy,
  type ScrollTarget,
  type FoundElement,
} from "../actions.js";
import {
  getAccessibilitySnapshot as aSnap,
  getPageInfo as aInfo,
  getVisibleText as aText,
  type AccessibilitySnapshot,
  type PageInfo,
} from "../inspection.js";
import {
  waitForDomChange as aDom,
  waitForElementVisible as aEl,
  waitForNavigation as aNav,
} from "../waits.js";
import { takeScreenshot as aShot } from "../screenshots.js";
import type { Backend, ScreenshotOptions, ScreenshotResult, TabRef, TextResult } from "./backend.js";

export class MarionetteBackend implements Backend {
  readonly name = "marionette" as const;

  async ensureConnected(): Promise<void> {
    await conn();
  }
  async disconnect(): Promise<void> {
    await disc();
  }
  status(): ConnectionStatus {
    return stat();
  }

  listTabs(): Promise<TabInfo[]> {
    return aList();
  }
  getActiveTab(): Promise<TabInfo | null> {
    return aActive();
  }
  activateTab(ref: TabRef): Promise<TabInfo> {
    return aActivate(ref);
  }
  openTab(url?: string): Promise<TabInfo> {
    return aOpen(url);
  }
  closeTab(ref?: TabRef): Promise<{ closed: TabInfo; active: TabInfo | null }> {
    return aClose(ref);
  }

  navigate(url: string, tabId?: string): Promise<TabInfo | null> {
    return aNavigate(url, tabId);
  }
  reload(tabId?: string): Promise<void> {
    return aReload(tabId);
  }
  goBack(tabId?: string): Promise<void> {
    return aBack(tabId);
  }
  goForward(tabId?: string): Promise<void> {
    return aForward(tabId);
  }

  getPageInfo(): Promise<PageInfo> {
    return aInfo();
  }
  getVisibleText(maxChars?: number): Promise<TextResult> {
    return aText(maxChars);
  }
  getAccessibilitySnapshot(maxNodes?: number): Promise<AccessibilitySnapshot> {
    return aSnap(maxNodes);
  }

  findElements(
    strategy: LocatorStrategy,
    selector: string,
    opts?: { max?: number; visibleOnly?: boolean },
  ): Promise<{ snapshotId: number; count: number; elements: FoundElement[] }> {
    return aFind(strategy, selector, opts);
  }
  click(uid: string): Promise<void> {
    return aClick(uid);
  }
  typeText(uid: string, text: string, opts?: { submit?: boolean; clearFirst?: boolean; charDelayMs?: number }): Promise<void> {
    return aType(uid, text, opts);
  }
  fill(uid: string, value: string): Promise<void> {
    return aFill(uid, value);
  }
  pressKey(key: string, uid?: string): Promise<void> {
    return aKey(key, uid);
  }
  scroll(target: ScrollTarget): Promise<void> {
    return aScroll(target);
  }

  waitForNavigation(opts?: { timeoutMs?: number; urlContains?: string }): Promise<{ url: string; title: string }> {
    return aNav(opts);
  }
  waitForElementVisible(strategy: LocatorStrategy, selector: string, timeoutMs?: number): Promise<{ uid: string; snapshotId: number }> {
    return aEl(strategy, selector, timeoutMs);
  }
  waitForDomChange(opts?: { timeoutMs?: number; selector?: string }): Promise<{ changed: boolean; fingerprint: string }> {
    return aDom(opts);
  }
  takeScreenshot(opts?: ScreenshotOptions): Promise<ScreenshotResult> {
    // WebDriver screenshot is PNG-only in this PoC; JPEG/saveTo need native.
    if ((opts?.format ?? "png") !== "png" || opts?.saveTo) {
      throw new Error(
        `takeScreenshot(${JSON.stringify(opts ?? {})}) unsupported on marionette backend ` +
          `(PNG base64 only). Use FF_BACKEND=native for jpeg/saveTo.`,
      );
    }
    return aShot();
  }

  launchBrowser(): Promise<{ pid: number; profile: string; profileDir: string; attached?: boolean; headless?: boolean }> {
    throw new Error(
      "launch_browser is not supported on the marionette backend: it attaches to an already-running Firefox. " +
        "Start one via scripts/stack.sh (marionette) or plain firefox --marionette, then attach.",
    );
  }
}
