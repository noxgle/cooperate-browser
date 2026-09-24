import { By } from "selenium-webdriver";
import { ensureConnected, getConfig } from "./connection.js";
import { findElements, type LocatorStrategy } from "./actions.js";

/**
 * Wait primitives. Prefer event/condition-driven waits over sleeps.
 * Fallbacks use bounded polling with explicit timeouts.
 */

async function poll<T>(
  fn: () => Promise<T | null>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | null = null;
  while (Date.now() < deadline) {
    last = await fn().catch(() => null);
    if (last !== null && last !== undefined) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  void last;
  throw new Error(`timeout after ${timeoutMs}ms`);
}

export async function waitForNavigation(opts?: { timeoutMs?: number; urlContains?: string; readyState?: string }): Promise<{ url: string; title: string }> {
  const driver = await ensureConnected();
  const timeout = opts?.timeoutMs ?? getConfig().defaultTimeoutMs;
  return poll(async () => {
    const [ready, url, title] = await Promise.all([
      driver.executeScript("return document.readyState").catch(() => "unknown"),
      driver.getCurrentUrl().catch(() => ""),
      driver.getTitle().catch(() => ""),
    ]);
    if (opts?.urlContains && !String(url).includes(opts.urlContains)) return null;
    if (String(ready) !== "complete" && opts?.readyState !== "any") return null;
    return { url: String(url), title: String(title) };
  }, timeout);
}

export async function waitForElementVisible(
  strategy: LocatorStrategy,
  selector: string,
  timeoutMs?: number,
): Promise<{ uid: string; snapshotId: number }> {
  const timeout = timeoutMs ?? getConfig().defaultTimeoutMs;
  const deadline = Date.now() + timeout;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await findElements(strategy, selector, { max: 1, visibleOnly: true });
      if (res.elements.length > 0) {
        return { uid: res.elements[0].uid, snapshotId: res.snapshotId };
      }
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`wait_for_element timeout after ${timeout}ms for ${strategy}=${selector}${lastErr ? `: ${String(lastErr)}` : ""}`);
}

export async function waitForDomChange(opts?: { timeoutMs?: number; selector?: string }): Promise<{ changed: boolean; fingerprint: string }> {
  const driver = await ensureConnected();
  const timeout = opts?.timeoutMs ?? getConfig().defaultTimeoutMs;
  const sel = opts?.selector ?? "body";
  const fingerprint = async (): Promise<string> => {
    try {
      return String(
        await driver.executeScript(
          `const el=document.querySelector(arguments[0]);
           if(!el) return 'missing';
           return String(el.innerHTML.length)+':'+String(el.innerHTML.slice(0,512));`,
          sel,
        ),
      );
    } catch {
      return "unavailable";
    }
  };
  const before = await fingerprint();
  // Give the page a beat to start mutating (controlled, not random sleep loop).
  await new Promise((r) => setTimeout(r, 300));
  try {
    const changed = await poll(async () => {
      const now = await fingerprint();
      return now !== before ? now : null;
    }, timeout - 300);
    return { changed: true, fingerprint: String(changed).slice(0, 128) };
  } catch {
    const now = await fingerprint();
    if (now !== before) return { changed: true, fingerprint: now.slice(0, 128) };
    // Fallback: also accept node-count change via a cheap locator signal.
    const count = await driver.findElements(By.css(sel)).then((e: unknown[]) => e.length).catch(() => 0);
    void count;
    throw new Error(`wait_for_dom_change timeout after ${timeout}ms (no mutation observed for '${sel}')`);
  }
}
