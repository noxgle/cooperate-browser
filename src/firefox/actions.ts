import { By, Key, until, WebElement } from "selenium-webdriver";
import { ensureConnected, paced, getConfig } from "./connection.js";
import { bumpSnapshot, currentSnapshotGeneration } from "./contexts.js";

export type LocatorStrategy = "css" | "xpath" | "id" | "name" | "tag" | "linkText" | "partialLinkText";

export interface FoundElement {
  uid: string;
  snapshotId: number;
  strategy: LocatorStrategy;
  selector: string;
  index: number;
  tag: string;
  text: string;
}

interface RegistryEntry {
  element: WebElement;
  snapshotId: number;
  selector: string;
  strategy: LocatorStrategy;
}

const registry = new Map<string, RegistryEntry>();

function toBy(strategy: LocatorStrategy, selector: string) {
  switch (strategy) {
    case "css": return By.css(selector);
    case "xpath": return By.xpath(selector);
    case "id": return By.id(selector);
    case "name": return By.name(selector);
    case "tag": return By.tagName(selector);
    case "linkText": return By.linkText(selector);
    case "partialLinkText": return By.partialLinkText(selector);
  }
}

function shortText(s: string, n = 120): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

export function staleHint(uid: string): string {
  return `stale element '${uid}': DOM changed. Call find_elements again and use a fresh uid (snapshot ${currentSnapshotGeneration()}).`;
}

function lookup(uid: string): RegistryEntry {
  const entry = registry.get(uid);
  if (!entry) throw new Error(staleHint(uid));
  if (entry.snapshotId !== currentSnapshotGeneration()) {
    registry.delete(uid);
    throw new Error(staleHint(uid));
  }
  return entry;
}

/**
 * Find elements and register short-lived UIDs. Any navigation bumps the
 * snapshot generation, which invalidates previously returned UIDs.
 */
export async function findElements(
  strategy: LocatorStrategy,
  selector: string,
  opts?: { max?: number; visibleOnly?: boolean },
): Promise<{ snapshotId: number; count: number; elements: FoundElement[] }> {
  const driver = await ensureConnected();
  const max = Math.min(opts?.max ?? 20, 50);
  const by = toBy(strategy, selector);
  const snapshotId = currentSnapshotGeneration();
  const found = await driver.findElements(by);
  const out: FoundElement[] = [];
  for (let i = 0; i < found.length && out.length < max; i++) {
    const el = found[i];
    let visible = true;
    let tag = "";
    let text = "";
    try {
      visible = await el.isDisplayed().catch(() => true);
      if (opts?.visibleOnly && !visible) continue;
      tag = (await el.getTagName().catch(() => "")) || "";
      text = shortText(await el.getText().catch(() => ""));
      if (!text && tag === "input") {
        text = shortText(
          `${await el.getAttribute("placeholder").catch(() => "")} ${await el.getAttribute("value").catch(() => "")} ${await el.getAttribute("name").catch(() => "")}`,
        );
      }
    } catch {
      continue; // element vanished mid-scan; skip it
    }
    const uid = `e${snapshotId}-${registry.size}`;
    registry.set(uid, { element: el, snapshotId, selector, strategy });
    out.push({ uid, snapshotId, strategy, selector, index: i, tag, text });
  }
  return { snapshotId, count: found.length, elements: out };
}

/** Find a single element via the UID registry (preferred) or fresh locator. */
export async function resolveElement(uid?: string, fresh?: { strategy: LocatorStrategy; selector: string; index?: number }): Promise<WebElement> {
  if (uid) return lookup(uid).element;
  if (fresh) {
    const res = await findElements(fresh.strategy, fresh.selector, { max: (fresh.index ?? 0) + 1 });
    const pick = res.elements[fresh.index ?? 0];
    if (!pick) throw new Error(`no element for ${fresh.strategy}=${fresh.selector}`);
    return lookup(pick.uid).element;
  }
  throw new Error("pass element uid (preferred) or a fresh strategy+selector");
}

export function keyName(name: string): string {
  const table = Key as unknown as Record<string, string>;
  // Selenium Key table uses UPPER_SNAKE (ENTER, ARROW_DOWN); accept common casings.
  const candidates = [name, name.toUpperCase(), name.toUpperCase().replace(/-/g, "_")];
  for (const c of candidates) {
    if (table[c]) return table[c];
  }
  const upperNoUnderscore = name.toUpperCase().replace(/_/g, "");
  for (const [k, v] of Object.entries(table)) {
    if (k.replace(/_/g, "") === upperNoUnderscore) return v;
  }
  // single chars pass through; named keys must exist in selenium Key table
  if (name.length === 1) return name;
  throw new Error(`unknown key '${name}'; use selenium Key names (Enter, Tab, Escape, ArrowDown, ...) or a single char`);
}

export async function click(uid: string): Promise<void> {
  const el = await resolveElement(uid);
  try {
    await el.click();
  } catch (err) {
    // Fallback: scroll into view once, then click via script.
    const driver = await ensureConnected();
    await driver.executeScript("arguments[0].scrollIntoView({block:'center'})", el).catch(() => undefined);
    await paced();
    try {
      await el.click();
    } catch {
      await driver.executeScript("arguments[0].click()", el);
    }
    void err;
  }
  await paced();
}

export async function typeText(uid: string, text: string, opts?: { submit?: boolean; clearFirst?: boolean; charDelayMs?: number }): Promise<void> {
  const el = await resolveElement(uid);
  if (opts?.clearFirst) {
    try { await el.clear(); } catch { /* contenteditable etc. */ }
  }
  const charDelay = opts?.charDelayMs ?? 0;
  if (charDelay > 0) {
    // Human-like typing via keyboard events (small controlled delay).
    for (const ch of text) {
      await el.sendKeys(ch);
      await new Promise((r) => setTimeout(r, Math.min(charDelay, 100)));
    }
  } else {
    await el.sendKeys(text);
  }
  if (opts?.submit) await el.sendKeys(Key.ENTER);
  await paced();
}

export async function fill(uid: string, value: string): Promise<void> {
  const driver = await ensureConnected();
  const el = await resolveElement(uid);
  // `fill` sets the value deterministically then fires input/change.
  await driver.executeScript(
    `const el=arguments[0], v=arguments[1];
     el.focus();
     if('value' in el) el.value = v; else el.textContent = v;
     el.dispatchEvent(new Event('input',{bubbles:true}));
     el.dispatchEvent(new Event('change',{bubbles:true}));`,
    el,
    value,
  );
  await paced();
}

export async function pressKey(key: string, uid?: string): Promise<void> {
  const k = keyName(key);
  if (uid) {
    const el = await resolveElement(uid);
    await el.sendKeys(k);
  } else {
    const driver = await ensureConnected();
    // Global keypress: focus body first so the page receives it.
    const body = await driver.findElement(By.css("body")).catch(() => null);
    if (body) await body.sendKeys(k);
    else await driver.actions().sendKeys(k).perform();
  }
  await paced();
}

export type ScrollTarget =
  | { kind: "page"; x?: number; y?: number }
  | { kind: "element"; uid: string }
  | { kind: "direction"; direction: "up" | "down"; amount?: number };

export async function scroll(target: ScrollTarget): Promise<void> {
  const driver = await ensureConnected();
  if (target.kind === "element") {
    const el = await resolveElement(target.uid);
    await driver.executeScript("arguments[0].scrollIntoView({block:'center',behavior:'instant'})", el);
  } else if (target.kind === "direction") {
    const dy = (target.amount ?? 600) * (target.direction === "down" ? 1 : -1);
    await driver.executeScript("window.scrollBy(0, arguments[0])", dy);
  } else {
    await driver.executeScript("window.scrollTo(arguments[0], arguments[1])", target.x ?? 0, target.y ?? 0);
  }
  await paced();
}

/** Explicit re-inspection helper used by the inspect→act→wait→verify loop. */
export async function waitForElement(
  strategy: LocatorStrategy,
  selector: string,
  timeoutMs?: number,
): Promise<FoundElement> {
  const driver = await ensureConnected();
  const timeout = timeoutMs ?? getConfig().defaultTimeoutMs;
  const by = toBy(strategy, selector);
  const el = await driver.wait(until.elementLocated(by), timeout);
  try {
    await driver.wait(until.elementIsVisible(el), Math.min(timeout, 3000));
  } catch {
    // Visibility is best-effort; located element is enough for the PoC.
  }
  const res = await findElements(strategy, selector, { max: 1 });
  const first = res.elements[0];
  if (!first) throw new Error(`element not found after wait: ${strategy}=${selector}`);
  void el;
  return first;
}

export function registrySizeForTests(): number {
  return registry.size;
}

export function clearRegistryForTests(): void {
  registry.clear();
}
