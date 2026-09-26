import { By } from "selenium-webdriver";
import { ensureConnected } from "./connection.js";
import { getConfig } from "./connection.js";
import { bumpSnapshot, currentSnapshotGeneration } from "./contexts.js";

export interface PageInfo {
  url: string;
  title: string;
  readyState: string;
  tabId: string;
}

export interface SnapshotNode {
  uid: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  visible: boolean;
  disabled: boolean;
  href?: string;
  type?: string;
}

export interface AccessibilitySnapshot {
  snapshotId: number;
  url: string;
  title: string;
  truncated: boolean;
  nodes: SnapshotNode[];
  /** Honest PoC limitation: DOM/ARIA adapter, not a native accessibility tree. */
  mode: "dom-aria-adapter";
  note: string;
}

export async function getPageInfo(): Promise<PageInfo> {
  const driver = await ensureConnected();
  const [url, title, tabId] = await Promise.all([
    driver.getCurrentUrl(),
    driver.getTitle(),
    driver.getWindowHandle().catch(() => ""),
  ]);
  let readyState = "unknown";
  try {
    readyState = String(await driver.executeScript("return document.readyState"));
  } catch {
    // Non-HTML pages (about:, PDFs) may reject script execution.
  }
  return { url, title, readyState, tabId };
}

export async function getVisibleText(maxChars?: number): Promise<{ url: string; title: string; chars: number; truncated: boolean; text: string }> {
  const driver = await ensureConnected();
  const limit = maxChars ?? getConfig().maxTextChars;
  let raw = "";
  try {
    raw = String(
      await driver.executeScript(
        "const b=document.body; if(!b) return document.title||''; return (b.innerText||b.textContent||'').trim()",
      ),
    );
  } catch {
    // Fallback for pages where script is blocked: body element text.
    try {
      raw = await driver.findElement(By.css("body")).getText();
    } catch {
      raw = "";
    }
  }
  const truncated = raw.length > limit;
  const text = truncated ? raw.slice(0, limit) : raw;
  const info = await getPageInfo().catch(() => ({ url: "", title: "", readyState: "", tabId: "" }));
  return { url: info.url, title: info.title, chars: raw.length, truncated, text };
}

const SNAPSHOT_SCRIPT = `
const maxNodes = arguments[0] || 300;
const els = Array.from(document.querySelectorAll('a,button,input,select,textarea,[role],[tabindex],h1,h2,h3'));
const out = [];
const seen = new Set();
for (const el of els) {
  if (out.length >= maxNodes) break;
  try {
    const r = el.getBoundingClientRect();
    const visible = !!(r && (r.width > 0 || r.height > 0));
    const role = el.getAttribute('role') || (function(t){
      t=t.toLowerCase();
      if(t==='a') return 'link';
      if(t==='button') return 'button';
      if(t==='input') return (el.getAttribute('type')||'textbox');
      if(t==='select') return 'combobox';
      if(t==='textarea') return 'textbox';
      if(t==='h1'||t==='h2'||t==='h3') return 'heading';
      return t;
    })(el.tagName||'');
    const name = (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('placeholder') || el.getAttribute('value') || (el.innerText||el.textContent||'')).trim().slice(0,120);
    const key = el.tagName+':'+name+':'+(el.getAttribute('href')||'');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      tag: (el.tagName||'').toLowerCase(),
      role, name,
      text: ((el.innerText||el.textContent||'').trim().slice(0,160)),
      visible,
      disabled: el.hasAttribute && el.hasAttribute('disabled'),
      href: el.getAttribute('href') || undefined,
      type: el.getAttribute('type') || undefined,
    });
  } catch(e) {}
}
return { nodes: out, hitLimit: els.length > maxNodes };
`;

/**
 * Limited DOM/ARIA adapter (ADR-003). WebDriver Classic/BiDi does not expose
 * a native Firefox accessibility tree, so the PoC collects an explicitly
 * bounded list of actionable nodes. UIDs are short-lived; any navigation or
 * DOM change bumps the snapshot generation and callers must re-inspect.
 */
export async function getAccessibilitySnapshot(maxNodes?: number): Promise<AccessibilitySnapshot> {
  const driver = await ensureConnected();
  const limit = Math.min(Math.max(maxNodes ?? getConfig().maxSnapshotNodes, 10), 1000);
  const raw = (await driver.executeScript(SNAPSHOT_SCRIPT, limit).catch(() => ({
    nodes: [],
    hitLimit: false,
  }))) as { nodes: Omit<SnapshotNode, "uid">[]; hitLimit: boolean };
  const info = await getPageInfo().catch(() => ({ url: "", title: "", readyState: "", tabId: "" }));
  bumpSnapshot();
  const snapshotId = currentSnapshotGeneration();
  const nodes: SnapshotNode[] = (raw.nodes ?? []).map((n, i) => ({
    ...n,
    uid: `e${snapshotId}-${i}`,
  }));
  return {
    snapshotId,
    url: info.url,
    title: info.title,
    truncated: Boolean(raw.hitLimit),
    nodes,
    mode: "dom-aria-adapter",
    note: "Limited DOM/ARIA adapter, not a native Firefox accessibility tree. Re-inspect after navigation or DOM change; UIDs expire with snapshotId.",
  };
}
