import { ensureConnected, paced, messageOf } from "./connection.js";

export interface TabInfo {
  /** WebDriver window handle (opaque id of tab/window). */
  id: string;
  index: number;
  active: boolean;
  url: string;
  title: string;
}

function safeString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Read url/title for one handle without losing the caller's tab. */
async function describeHandle(
  driver: Awaited<ReturnType<typeof ensureConnected>>,
  handle: string,
  current: string,
): Promise<{ url: string; title: string }> {
  const needsSwitch = handle !== current;
  if (needsSwitch) await driver.switchTo().window(handle);
  try {
    const [url, title] = await Promise.all([
      driver.getCurrentUrl().catch(() => ""),
      driver.getTitle().catch(() => ""),
    ]);
    return { url: safeString(url), title: safeString(title) };
  } finally {
    if (needsSwitch) {
      try {
        await driver.switchTo().window(current);
      } catch {
        // Tab may have been closed concurrently by the user.
      }
    }
  }
}

export async function listTabs(): Promise<TabInfo[]> {
  const driver = await ensureConnected();
  const handles = await driver.getAllWindowHandles();
  const current = await driver.getWindowHandle().catch(() => handles[0] ?? "");
  const tabs: TabInfo[] = [];
  for (let i = 0; i < handles.length; i++) {
    const meta = await describeHandle(driver, handles[i], current).catch(() => ({
      url: "",
      title: "",
    }));
    tabs.push({
      id: handles[i],
      index: i,
      active: handles[i] === current,
      url: meta.url,
      title: meta.title,
    });
  }
  return tabs;
}

export async function getActiveTab(): Promise<TabInfo | null> {
  const tabs = await listTabs();
  return tabs.find((t) => t.active) ?? tabs[0] ?? null;
}

function resolveTarget(
  tabs: TabInfo[],
  ref?: { tabId?: string; index?: number },
): TabInfo {
  if (ref?.tabId) {
    const byId = tabs.find((t) => t.id === ref.tabId);
    if (!byId) throw new Error(`unknown tabId '${ref.tabId}'; call list_tabs again`);
    return byId;
  }
  if (typeof ref?.index === "number") {
    const byIndex = tabs.find((t) => t.index === ref.index);
    if (!byIndex) throw new Error(`unknown tab index ${ref.index}; call list_tabs again`);
    return byIndex;
  }
  const active = tabs.find((t) => t.active) ?? tabs[0];
  if (!active) throw new Error("no tabs available");
  return active;
}

export async function activateTab(ref: { tabId?: string; index?: number }): Promise<TabInfo> {
  const driver = await ensureConnected();
  const tabs = await listTabs();
  const target = resolveTarget(tabs, ref);
  await driver.switchTo().window(target.id);
  await paced();
  // Re-read so the caller gets fresh active flags.
  const refreshed = await listTabs();
  const now = refreshed.find((t) => t.id === target.id);
  if (!now) throw new Error("tab disappeared after activation");
  return now;
}

export async function openTab(url?: string): Promise<TabInfo> {
  const driver = await ensureConnected();
  await driver.switchTo().newWindow("tab");
  await paced();
  if (url) {
    await driver.get(url);
    await paced();
  }
  const tabs = await listTabs();
  const active = tabs.find((t) => t.active) ?? tabs[tabs.length - 1];
  if (!active) throw new Error("failed to open tab");
  // Opening a tab changes browsing contexts -> element refs are stale.
  bumpSnapshot();
  return active;
}

export async function closeTab(ref?: { tabId?: string; index?: number }): Promise<{ closed: TabInfo; active: TabInfo | null }> {
  const driver = await ensureConnected();
  const tabs = await listTabs();
  const target = resolveTarget(tabs, ref);
  await driver.switchTo().window(target.id);
  await driver.close();
  await paced();
  bumpSnapshot();
  const remaining = await driver.getAllWindowHandles().catch(() => [] as string[]);
  if (remaining.length === 0) return { closed: target, active: null };
  try {
    await driver.switchTo().window(remaining[0]);
  } catch {
    // Best effort; user may have changed windows meanwhile.
  }
  const active = await getActiveTab();
  return { closed: target, active };
}

// --- navigation (operates on an explicit tab when given) ---

async function withTab<T>(
  tabId: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const driver = await ensureConnected();
  if (!tabId) return fn();
  const current = await driver.getWindowHandle().catch(() => "");
  if (current && current !== tabId) await driver.switchTo().window(tabId);
  try {
    return await fn();
  } finally {
    if (current && current !== tabId) {
      try {
        await driver.switchTo().window(current);
      } catch {
        // Tab closed concurrently; keep the explicit tab active.
        try {
          await driver.switchTo().window(tabId);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

export async function navigate(url: string, tabId?: string): Promise<TabInfo | null> {
  if (!/^https?:\/\//i.test(url) && !/^about:/i.test(url) && !/^file:/i.test(url)) {
    throw new Error(`refusing to navigate to non-http(s)/about/file URL: ${url}`);
  }
  await withTab(tabId, async () => {
    const driver = await ensureConnected();
    await driver.get(url);
    await paced();
  });
  bumpSnapshot();
  return getActiveTab();
}

export async function reload(tabId?: string): Promise<void> {
  await withTab(tabId, async () => {
    const driver = await ensureConnected();
    await driver.navigate().refresh();
    await paced();
  });
  bumpSnapshot();
}

export async function goBack(tabId?: string): Promise<void> {
  await withTab(tabId, async () => {
    const driver = await ensureConnected();
    await driver.navigate().back();
    await paced();
  });
  bumpSnapshot();
}

export async function goForward(tabId?: string): Promise<void> {
  await withTab(tabId, async () => {
    const driver = await ensureConnected();
    await driver.navigate().forward();
    await paced();
  });
  bumpSnapshot();
}

// --- snapshot/element-ref invalidation ---
// Element UIDs are only valid for one DOM snapshot generation.
let snapshotGeneration = 1;

export function currentSnapshotGeneration(): number {
  return snapshotGeneration;
}

export function bumpSnapshot(): void {
  snapshotGeneration += 1;
}

export function formatError(op: string, err: unknown): string {
  return `${op} failed: ${messageOf(err)}`;
}
