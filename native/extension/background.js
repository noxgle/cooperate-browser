/* Native backend extension side (F1 spike).
 * Opens a WebSocket to the Python host on 127.0.0.1 and serves tab ops.
 * No Marionette involved; pages keep navigator.webdriver === false.
 * MV3 with persistent background scripts (Firefox), so the socket stays open.
 */
// Baked at image build time from WS_PORT (default 8765): sed replaces
// __WS_PORT__ so parallel stacks (dev + test + live) each get their own
// extension↔host channel without code forks.
const WS_URL = "ws://127.0.0.1:__WS_PORT__";
// Unique per background-page lifetime: distinguishes page restarts
// (new ID) from socket reconnects (same ID) in container logs.
const PAGE_ID = Math.random().toString(36).slice(2, 8);
let ws = null;
// Fast initial retry: bridge-spawned hosts live only ~15-20s per call,
// so a 10s backoff cycle could keep missing them. Cap stays 10s.
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 10000;
let retryMs = RETRY_BASE_MS;
// Global UID sequence: uids must be unique per snapshot ACROSS finds
// (per-find indexing collides: #q and #go would both be e2-0 and
// querySelector would resolve the wrong node).
let uidSeq = 0;

// Multi-session: each BRIDGE PROCESS (bridgeId) owns one tab in this shared
// Firefox. SESSION_ID labels may repeat; bridgeId never does. The map lives
// in storage.session (falls back to local) because Firefox recreates the
// background page roughly every minute and a plain Map would lose owners.
const SESSION_STORE_KEY = "ffmcp.sessionTabs";
let sessionTabs = new Map(); // bridgeId -> tabId (string)

function sessionStore() {
  try {
    return (browser.storage && (browser.storage.session || browser.storage.local)) || null;
  } catch (_) {
    return null;
  }
}

async function persistSessions() {
  try {
    const store = sessionStore();
    if (store) await store.set({ [SESSION_STORE_KEY]: Object.fromEntries(sessionTabs) });
  } catch (_) { /* storage blocked: in-memory only */ }
}

async function restoreSessions() {
  try {
    const store = sessionStore();
    if (store) {
      const raw = await store.get(SESSION_STORE_KEY);
      const saved = raw && raw[SESSION_STORE_KEY];
      if (saved && typeof saved === "object") {
        sessionTabs = new Map(Object.entries(saved).filter(([, v]) => typeof v === "string"));
      }
    }
    // Prune tabs that no longer exist (browser restart / manual close).
    const tabs = await browser.tabs.query({});
    const live = new Set(tabs.map((t) => String(t.id)));
    for (const [bid, tid] of sessionTabs) if (!live.has(tid)) sessionTabs.delete(bid);
  } catch (_) {
    sessionTabs = new Map();
  }
  await pushSessionMap();
}

async function pushSessionMap() {
  await persistSessions();
  const tabs = await allTabs().catch(() => []);
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const sessions = [...sessionTabs].map(([bridgeId, tabId]) => {
    const t = byId.get(tabId);
    return {
      bridgeId,
      tabId,
      url: t ? t.url : "",
      title: t ? t.title : "",
      label: "", // host fills in the SESSION_ID label from its own registry
    };
  });
  send({ method: "session.map", sessions });
}

function ownerOf(tabId) {
  for (const [bid, tid] of sessionTabs) if (tid === String(tabId)) return bid;
  return "";
}

function sessionIdOf(p) {
  return String((p && p.bridgeId) || "shared");
}

function assertOwned(tab, p) {
  const owner = ownerOf(tab.id);
  if (owner && owner !== sessionIdOf(p) && !p.allowCrossSession) {
    throw new Error(
      `tab ${tab.id} belongs to another agent session (${owner.slice(0, 8)}); ` +
        `work in your own tab or set FF_ALLOW_CROSS_SESSION=1 in the BRIDGE env`,
    );
  }
}

restoreSessions();

function log(...args) {
  console.log("[ffmcp-native]", ...args);
}

async function handleCall(msg) {
  const { id, method, params } = msg;
  try {
    const result = await dispatch(method, params || {});
    send({ id, ok: true, result });
  } catch (err) {
    send({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

/**
 * MV2 equivalent of scripting.executeScript, normalized to MV3-style
 * [{result}] so all callers stay unchanged. func must be pure
 * (serialized via toString); args must be JSON-safe.
 */
async function execScript(tabId, func, args) {
  const res = await browser.tabs.executeScript(Number(tabId), {
    code: `(${func.toString()})(...${JSON.stringify(args || [])})`,
    runAt: "document_idle",
  });
  return (res || []).map((r) => ({ result: r }));
}

async function allTabs() {
  // tabs.query({}) returns every tab in every window (needs "tabs" perm for url/title).
  const tabs = await browser.tabs.query({});
  return tabs.map((t, i) => ({
    id: String(t.id),
    index: t.index,
    active: !!t.active,
    url: t.url || "",
    title: t.title || "",
    windowId: t.windowId,
    // Informative: which bridge owns this tab (undefined = unowned).
    sessionId: ownerOf(t.id) || undefined,
  }));
}

async function dispatch(method, p) {
  switch (method) {
    case "host.hello":
      return { extension: "ffmcp-native/0.7.0", sessions: [...sessionTabs].map(([bridgeId, tabId]) => ({ bridgeId, tabId })), methods: ["tabs.list", "tabs.activate", "tabs.open", "tabs.close", "nav.go", "nav.reload", "nav.back", "nav.forward", "page.info", "page.text", "page.snapshot", "dom.find", "dom.act", "dom.get", "page.scroll", "page.probe", "wait.nav", "wait.element", "wait.dom", "shot.capture", "dl.list", "session.release", "session.list"] };
    case "session.list":
      return { sessions: [...sessionTabs].map(([bridgeId, tabId]) => ({ bridgeId, tabId })) };
    case "session.release": {
      const bid = String(p.bridgeId || "");
      if (bid && sessionTabs.delete(bid)) await pushSessionMap();
      return { ok: true };
    }
    case "tabs.list": {
      return { tabs: await allTabs() };
    }
    case "tabs.activate": {
      const tabs = await allTabs();
      const bid = sessionIdOf(p);
      const mine = sessionTabs.get(bid);
      let target = null;
      if (p.tabId !== undefined) target = tabs.find((t) => t.id === String(p.tabId));
      else if (p.index !== undefined) target = tabs.find((t) => t.index === p.index);
      else target = (mine && tabs.find((t) => t.id === mine)) || tabs.find((t) => t.active) || tabs[0];
      if (!target) throw new Error("no tabs available");
      assertOwned(target, p);
      await browser.tabs.update(Number(target.id), { active: true });
      await browser.windows.update(target.windowId, { focused: true });
      sessionTabs.set(bid, String(target.id));
      await pushSessionMap();
      const fresh = await allTabs();
      return { tab: fresh.find((t) => t.id === target.id) };
    }
    case "tabs.open": {
      const bid = sessionIdOf(p);
      const created = await browser.tabs.create({ url: p.url || "about:blank", active: true });
      // Match Marionette driver.get semantics: resolve only after load commits.
      if (p.url && p.url !== "about:blank") await waitForLoad(Number(created.id), 10000).catch(() => undefined);
      sessionTabs.set(bid, String(created.id));
      await pushSessionMap();
      const fresh = await allTabs();
      return { tab: fresh.find((t) => t.id === String(created.id)) };
    }
    case "nav.go": {
      // navigate() rejects non-http(s) explicitly; tabs.update would fail opaquely.
      if (!/^https?:\/\//i.test(p.url || "")) throw new Error(`refusing to navigate to non-http(s) URL: ${p.url}`);
      const target = await needTab(p);
      await browser.tabs.update(Number(target.id), { url: p.url });
      // Match Marionette driver.get: resolve after load commits (best-effort).
      await waitForLoad(Number(target.id), 10000).catch(() => undefined);
      const fresh = await allTabs();
      return { tab: fresh.find((t) => t.id === target.id) };
    }
    case "nav.reload": {
      const id = await needTabId(p);
      await browser.tabs.reload(Number(id), p.bypassCache ? { bypassCache: true } : {});
      await waitForLoad(Number(id), 10000).catch(() => undefined);
      return { ok: true };
    }
    case "nav.back": {
      const id = await needTabId(p);
      try {
        await browser.tabs.goBack(Number(id));
      } catch (e) {
        throw new Error(`no back history: ${e && e.message ? e.message : e}`);
      }
      await waitForLoad(Number(id), 10000).catch(() => undefined);
      return { ok: true };
    }
    case "nav.forward": {
      const id = await needTabId(p);
      try {
        await browser.tabs.goForward(Number(id));
      } catch (e) {
        throw new Error(`no forward history: ${e && e.message ? e.message : e}`);
      }
      await waitForLoad(Number(id), 10000).catch(() => undefined);
      return { ok: true };
    }
    case "page.info": {
      const tab = await needTab(p);
      let readyState = "unknown";
      try {
        const r = await execScript(Number(tab.id), () => document.readyState);
        if (r && r[0]) readyState = String(r[0].result);
      } catch (_) { /* about:/restricted pages: no scripting */ }
      return { url: tab.url, title: tab.title, readyState, tabId: tab.id };
    }
    case "page.text": {
      const tab = await needTab(p);
      const limit = Math.min(Math.max(p.maxChars || 12000, 100), 50000);
      let raw = "";
      try {
        const r = await execScript(Number(tab.id), () => {
            const b = document.body;
            if (!b) return document.title || "";
            return ((b.innerText || b.textContent) || "").trim();
          });
        if (r && r[0]) raw = String(r[0].result || "");
      } catch (_) { /* restricted page */ }
      return {
        url: tab.url, title: tab.title,
        chars: raw.length, truncated: raw.length > limit,
        text: raw.length > limit ? raw.slice(0, limit) : raw,
      };
    }
    case "page.snapshot": {
      const tab = await needTab(p);
      const limit = Math.min(Math.max(p.maxNodes || 300, 10), 1000);
      let nodes = [];
      let hitLimit = false;
      try {
        const r = await execScript(Number(tab.id),  (maxNodes) => {
            const els = Array.from(document.querySelectorAll("a,button,input,select,textarea,[role],[tabindex],h1,h2,h3"));
            const out = [];
            const seen = new Set();
            for (const el of els) {
              if (out.length >= maxNodes) break;
              try {
                const rc = el.getBoundingClientRect();
                const visible = !!(rc && (rc.width > 0 || rc.height > 0));
                const role = el.getAttribute("role") || (() => {
                  const t = (el.tagName || "").toLowerCase();
                  if (t === "a") return "link";
                  if (t === "button") return "button";
                  if (t === "input") return el.getAttribute("type") || "textbox";
                  if (t === "select") return "combobox";
                  if (t === "textarea") return "textbox";
                  if (t === "h1" || t === "h2" || t === "h3") return "heading";
                  return t;
                })();
                const name = (el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("value") || el.innerText || el.textContent || "").trim().slice(0, 120);
                const key = el.tagName + ":" + name + ":" + (el.getAttribute("href") || "");
                if (seen.has(key)) continue;
                seen.add(key);
                out.push({
                  tag: (el.tagName || "").toLowerCase(), role, name,
                  text: ((el.innerText || el.textContent) || "").trim().slice(0, 160),
                  visible, disabled: !!(el.hasAttribute && el.hasAttribute("disabled")),
                  href: el.getAttribute("href") || undefined,
                  type: el.getAttribute("type") || undefined,
                });
              } catch (e) { /* skip dying node */ }
            }
            return { nodes: out, hitLimit: els.length > maxNodes };
          }, [limit]);
        if (r && r[0] && r[0].result) {
          nodes = r[0].result.nodes || [];
          hitLimit = !!r[0].result.hitLimit;
        }
      } catch (_) { /* restricted page: empty snapshot */ }
      return { url: tab.url, title: tab.title, truncated: hitLimit, nodes };
    }
    case "dom.find": {
      // F4: stamp data-ffmcp-uid so later dom.act can resolve the same node.
      // Synthetic-only world (F0 verdict): no trusted refs possible here.
      const tab = await needTab(p);
      const uidBase = uidSeq;
      const r = await execScript(Number(tab.id),  (opts) => {
          const by = (strategy, sel, root) => {
            const doc = root || document;
            switch (strategy) {
              case "xpath": {
                const it = document.evaluate(sel, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
                const out = [];
                for (let i = 0; i < it.snapshotLength; i++) out.push(it.snapshotItem(i));
                return out;
              }
              case "id": return doc.getElementById(sel) ? [doc.getElementById(sel)] : [];
              case "name": return Array.from(doc.getElementsByName(sel));
              case "tag": return Array.from(doc.getElementsByTagName(sel));
              case "linkText": return Array.from(doc.querySelectorAll("a")).filter((a) => (a.innerText || "").trim() === sel);
              case "partialLinkText": return Array.from(doc.querySelectorAll("a")).filter((a) => (a.innerText || "").includes(sel));
              default: return Array.from(doc.querySelectorAll(sel));
            }
          };
          const short = (s, n) => {
            const t = String(s || "").replace(/\s+/g, " ").trim();
            return t.length > n ? t.slice(0, n) + "…" : t;
          };
          let found = [];
          try {
            found = by(opts.strategy, opts.selector, document);
          } catch (e) {
            throw new Error(`bad selector (${opts.strategy}): ${e.message}`);
          }
          const out = [];
          // uidBase comes from the background-side global sequence
          // (content funcs must stay pure/serializable).
          for (let i = 0; i < found.length && out.length < opts.max; i++) {
            const el = found[i];
            if (!(el instanceof Element)) continue;
            try {
              if (opts.visibleOnly) {
                const rc = el.getBoundingClientRect();
                if (!rc || (rc.width === 0 && rc.height === 0)) continue;
              }
              const uid = `e${opts.snapId}-${opts.uidBase + out.length}`;
              el.setAttribute("data-ffmcp-uid", uid);
              let text = short(el.innerText || el.textContent, 120);
              if (!text && el.tagName === "INPUT") {
                text = short(`${el.getAttribute("placeholder") || ""} ${el.value || ""} ${el.name || ""}`, 120);
              }
              out.push({
                uid, strategy: opts.strategy, selector: opts.selector, index: i,
                tag: (el.tagName || "").toLowerCase(), text,
              });
            } catch (e) { /* skip dying node */ }
          }
          return { count: found.length, elements: out };
        }, [{ strategy: p.strategy, selector: p.selector, max: Math.min(p.max || 20, 50), visibleOnly: !!p.visibleOnly, snapId: String(p.snapId || "0"), uidBase }]);
      const payload = (r && r[0] && r[0].result) || { count: 0, elements: [] };
      uidSeq += (payload.elements || []).length;
      return { snapshotId: Number(p.snapId || 0), ...payload };
    }
    case "dom.act": {
      const tab = await needTab(p);
      const r = await execScript(Number(tab.id),  (opts) => {
          const el = opts.uid ? document.querySelector(`[data-ffmcp-uid="${opts.uid}"]`) : null;
          const fire = (target, type, init) => target.dispatchEvent(new (type.startsWith("key") ? KeyboardEvent : type.startsWith("mouse") || type === "click" ? MouseEvent : Event)(type, { bubbles: true, cancelable: true, ...(init || {}) }));
          const setNativeValue = (node, v) => {
            const proto = node.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, "value");
            if (desc && desc.set) desc.set.call(node, v);
            else node.value = v;
            node.dispatchEvent(new Event("input", { bubbles: true }));
            node.dispatchEvent(new Event("change", { bubbles: true }));
          };
          const focusables = () => Array.from(document.querySelectorAll("a[href],button,input,select,textarea,[tabindex]")).filter((n) => !n.disabled && n.getBoundingClientRect().width > 0);
          if (opts.action === "press" && !opts.uid) {
            const t = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
            if (opts.key === "Tab") {
              const f = focusables();
              const i = f.indexOf(document.activeElement);
              const next = f[(i + 1) % Math.max(f.length, 1)];
              if (next) next.focus();
              return { ok: true };
            }
            fire(t, "keydown", { key: opts.key });
            fire(t, "keypress", { key: opts.key });
            fire(t, "keyup", { key: opts.key });
            return { ok: true };
          }
          if (!el) throw new Error(`stale element '${opts.uid}': DOM changed. Call find_elements again and use a fresh uid.`);
          switch (opts.action) {
            case "scrollIntoView":
              el.scrollIntoView({ block: "center" });
              return { ok: true };
            case "click":
              try { el.focus(); } catch (e) { /* not focusable */ }
              fire(el, "mouseover", {});
              fire(el, "mousedown", { button: 0 });
              fire(el, "mouseup", { button: 0 });
              fire(el, "click", { button: 0 });
              return { ok: true };
            case "fill":
              try { el.focus(); } catch (e) { /* ignore */ }
              setNativeValue(el, opts.value);
              return { ok: true };
            case "type": {
              try { el.focus(); } catch (e) { /* ignore */ }
              if (opts.clearFirst) setNativeValue(el, "");
              const cur = ("value" in el) ? String(el.value || "") : (el.textContent || "");
              setNativeValue(el, cur + opts.value);
              if (opts.submit) fire(el, "keydown", { key: "Enter" });
              return { ok: true };
            }
            case "press":
              try { el.focus(); } catch (e) { /* ignore */ }
              fire(el, "keydown", { key: opts.key });
              fire(el, "keypress", { key: opts.key });
              fire(el, "keyup", { key: opts.key });
              return { ok: true };
            default:
              throw new Error(`unknown dom.act action '${opts.action}'`);
          }
        }, [{ uid: p.uid, action: p.action, value: p.value || "", key: p.key || "", submit: !!p.submit, clearFirst: !!p.clearFirst }]);
      const res = r && r[0] && r[0].result;
      if (!res || !res.ok) throw new Error(`dom.act failed: ${JSON.stringify(res)}`);
      return { ok: true };
    }
    case "dom.get": {
      const tab = await needTab(p);
      const r = await execScript(Number(tab.id),  (opts) => {
          const el = document.querySelector(`[data-ffmcp-uid="${opts.uid}"]`);
          if (!el) throw new Error(`stale element '${opts.uid}'`);
          return { value: ("value" in el) ? String(el.value ?? "") : (el.textContent || ""), tag: (el.tagName || "").toLowerCase() };
        }, [{ uid: p.uid }]);
      return (r && r[0] && r[0].result) || { value: "" };
    }
    case "page.scroll": {
      const tab = await needTab(p);
      await execScript(Number(tab.id),  (opts) => {
          if (opts.dy) window.scrollBy(0, opts.dy);
          else window.scrollTo(opts.x, opts.y);
        }, [{ x: p.x || 0, y: p.y || 0, dy: p.dy || 0 }]);
      return { ok: true };
    }
    case "wait.nav": {
      // Event-driven (webNavigation) with immediate-state fast path.
      const timeout = Math.min(Math.max(p.timeoutMs || 10000, 500), 60000);
      const check = async () => {
        const preferred = await needTab(p);
        const tabs = await allTabs();
        const t = p.tabId !== undefined ? tabs.find((x) => x.id === String(p.tabId)) : preferred;
        if (!t) return null;
        if (p.urlContains && !(t.url || "").includes(p.urlContains)) return null;
        try {
          const r = await execScript(Number(t.id),  () => document.readyState);
          if (r && r[0] && String(r[0].result) === "complete") return { url: t.url, title: t.title };
        } catch (_) {
          // Restricted page: treat tab metadata as the signal.
          if (!p.urlContains || (t.url || "").includes(p.urlContains)) return { url: t.url, title: t.title };
        }
        return null;
      };
      const now = await check();
      if (now) return now;
      const done = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          browser.webNavigation.onCompleted.removeListener(listener);
          browser.webNavigation.onHistoryStateUpdated.removeListener(listener);
          resolve(null);
        }, timeout);
        const listener = () => {
          check().then((hit) => {
            if (hit) {
              clearTimeout(timer);
              browser.webNavigation.onCompleted.removeListener(listener);
              browser.webNavigation.onHistoryStateUpdated.removeListener(listener);
              resolve(hit);
            }
          });
        };
        browser.webNavigation.onCompleted.addListener(listener);
        browser.webNavigation.onHistoryStateUpdated.addListener(listener);
      });
      if (!done) throw new Error(`wait_for_navigation timeout after ${timeout}ms`);
      return done;
    }
    case "wait.element": {
      // Bounded polling via scripting (no DOM event crosses the extension boundary).
      const timeout = Math.min(Math.max(p.timeoutMs || 10000, 500), 60000);
      const deadline = Date.now() + timeout;
      const tab = await needTab(p);
      for (;;) {
        const r = await execScript(Number(tab.id),  (opts) => {
            let els = [];
            try {
              if (opts.strategy === "xpath") {
                const it = document.evaluate(opts.selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
                for (let i = 0; i < it.snapshotLength; i++) els.push(it.snapshotItem(i));
              } else if (opts.strategy === "id") {
                const el = document.getElementById(opts.selector);
                if (el) els = [el];
              } else if (opts.strategy === "name") els = Array.from(document.getElementsByName(opts.selector));
              else if (opts.strategy === "tag") els = Array.from(document.getElementsByTagName(opts.selector));
              else els = Array.from(document.querySelectorAll(opts.selector));
            } catch (e) { return { error: String(e.message || e) }; }
            const vis = els.filter((el) => {
              try {
                const rc = el.getBoundingClientRect();
                return rc && (rc.width > 0 || rc.height > 0);
              } catch (_) { return false; }
            });
            return { total: els.length, visible: vis.length };
          }, [{ strategy: p.strategy, selector: p.selector }]).catch((e) => [{ result: { error: String(e.message || e) } }]);
        const payload = (r && r[0] && r[0].result) || {};
        if (payload.error) throw new Error(`wait_for_element failed: ${payload.error}`);
        if (payload.visible > 0) {
          // Register a fresh uid via dom.find for the caller to act on.
          return { found: true };
        }
        if (Date.now() >= deadline) throw new Error(`wait_for_element timeout after ${timeout}ms for ${p.strategy}=${p.selector}`);
        await new Promise((res) => setTimeout(res, 300));
      }
    }
    case "wait.dom": {
      const timeout = Math.min(Math.max(p.timeoutMs || 10000, 500), 60000);
      const sel = p.selector || "body";
      const fp = async () => {
        try {
          const r = await execScript(Number((await needTab(p)).id),  (s) => {
              const el = document.querySelector(s);
              if (!el) return "missing";
              return String(el.innerHTML.length) + ":" + String(el.innerHTML.slice(0, 512));
            }, [sel]);
          return (r && r[0]) ? String(r[0].result) : "unavailable";
        } catch (_) {
          return "unavailable";
        }
      };
      const before = await fp();
      await new Promise((res) => setTimeout(res, 300));
      const deadline = Date.now() + timeout - 300;
      for (;;) {
        const nowFp = await fp();
        if (nowFp !== before && nowFp !== "unavailable") {
          return { changed: true, fingerprint: String(nowFp).slice(0, 128) };
        }
        if (Date.now() >= deadline) throw new Error(`wait_for_dom_change timeout after ${timeout}ms (no mutation for '${sel}')`);
        await new Promise((res) => setTimeout(res, 300));
      }
    }
    case "shot.capture": {
      // Visible tab only (tabs API limit, documented).
      // format jpeg + quality shrinks output 5-10x for chunk-limited clients.
      const format = p.format === "jpeg" ? "jpeg" : "png";
      const quality = Math.min(Math.max(Number(p.quality ?? 60), 1), 100);
      const opts = format === "jpeg" ? { format, quality } : { format };
      // captureVisibleTab only sees the ACTIVE tab: raise this session's own
      // tab first instead of screenshotting a different agent's page.
      const tab = await needTab(p);
      try {
        await browser.tabs.update(Number(tab.id), { active: true });
        await browser.windows.update(tab.windowId, { focused: true });
      } catch (_) { /* best effort (headless windows) */ }
      const dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, opts);
      const headerEnd = String(dataUrl).indexOf(",");
      const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";
      const base64 = headerEnd >= 0 ? String(dataUrl).slice(headerEnd + 1) : "";
      return { tabId: tab.id, mimeType, base64, bytes: Math.round((base64.length * 3) / 4) };
    }
    case "dl.list": {
      const items = await browser.downloads.search({ limit: 20, orderBy: ["-startTime"] });
      return {
        downloads: (items || []).map((d) => ({
          id: d.id, url: d.url, filename: d.filename, state: d.state,
          bytesReceived: d.bytesReceived, totalBytes: d.totalBytes,
        })),
      };
    }
    case "page.probe": {
      // Acceptance assertion: prove the page does NOT see automation mode.
      const tab = await needTab(p);
      try {
        const r = await execScript(Number(tab.id),  () => ({ webdriver: navigator.webdriver, userAgent: navigator.userAgent }),);
        return { url: tab.url, ...(r && r[0] ? r[0].result : { webdriver: "unknown" }) };
      } catch (_) {
        return { url: tab.url, webdriver: "unknown (restricted page)" };
      }
    }
    case "tabs.close": {
      const tabs = await allTabs();
      const mine = sessionTabs.get(sessionIdOf(p));
      let target = null;
      if (p.tabId !== undefined) target = tabs.find((t) => t.id === String(p.tabId));
      else if (p.index !== undefined) target = tabs.find((t) => t.index === p.index);
      else target = (mine && tabs.find((t) => t.id === mine)) || tabs.find((t) => t.active) || tabs[0];
      if (!target) throw new Error("no tabs available");
      assertOwned(target, p);
      await browser.tabs.remove(Number(target.id));
      for (const [bid, tid] of sessionTabs) {
        if (tid === String(target.id)) { sessionTabs.delete(bid); break; }
      }
      await pushSessionMap();
      const fresh = await allTabs();
      return { closed: target, active: fresh.find((t) => t.active) || fresh[0] || null };
    }
    default:
      throw new Error(`unknown method '${method}' (native backend migrates phase by phase; see docs/native-plan.md)`);
  }
}

async function needTabId(p) {
  return (await needTab(p)).id;
}

async function needTab(p) {
  const tabs = await allTabs();
  if (!tabs.length) throw new Error("no tabs available");
  const bid = sessionIdOf(p);
  // Explicit tabId always wins, but never silently hijack another agent.
  if (p.tabId !== undefined) {
    const target = tabs.find((t) => t.id === String(p.tabId));
    if (!target) throw new Error(`tab ${p.tabId} not found`);
    assertOwned(target, p);
    return target;
  }
  // Already bound: follow OUR tab, never whatever happens to be active.
  const bound = sessionTabs.get(bid);
  if (bound) {
    const mine = tabs.find((t) => t.id === bound);
    if (mine) return mine;
    sessionTabs.delete(bid); // tab was closed: rebind below
  }
  // First call: claim the human's active tab if it is unowned; otherwise
  // allocate a fresh background tab so sessions cannot fight over focus.
  const active = tabs.find((t) => t.active) || tabs[0];
  let target;
  if (!ownerOf(active.id)) {
    target = active;
  } else {
    const created = await browser.tabs.create({ url: "about:blank", active: false });
    target = tabs.find((t) => t.id === String(created.id))
      || (await allTabs()).find((t) => t.id === String(created.id))
      || { id: String(created.id), url: "about:blank", title: "", windowId: active.windowId };
  }
  sessionTabs.set(bid, String(target.id));
  await pushSessionMap();
  return target;
}

function waitForLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      browser.tabs.onUpdated.removeListener(listener);
      resolve(false);
    }, timeoutMs);
    function listener(updatedId, info) {
      if (updatedId === tabId && info.status === "complete") {
        clearTimeout(timer);
        browser.tabs.onUpdated.removeListener(listener);
        resolve(true);
      }
    }
    browser.tabs.onUpdated.addListener(listener);
  });
}

// Watchdog: alarms wake a suspended background page and heal a dead socket.
// (Firefox may stop an idle background; without this, calls fail until the
// user opens about:debugging and clicks Inspect.)
try {
  browser.alarms.onAlarm.addListener(() => ensureOpen());
  // Minimum reliable period is 1 minute (sub-minute values are rejected
  // on some channels, which silently disables the whole watchdog).
  browser.alarms.create("ffmcp-keepalive", { periodInMinutes: 1 });
  if (browser.runtime && browser.runtime.onStartup) browser.runtime.onStartup.addListener(() => ensureOpen());
} catch (err) {
  console.error("[ffmcp-native] keepalive alarm failed:", err);
}

let dialInFlight = false;

function ensureOpen() {
  if (dialInFlight) return; // single-flight: alarms/onclose/startup must never double-dial
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  connect();
}

function connect() {
  if (dialInFlight) return;
  dialInFlight = true;
  const mine = new WebSocket(WS_URL);
  ws = mine;
  ws.onopen = () => {
    dialInFlight = false;
    log(`[${PAGE_ID}] connected to host`, WS_URL);
    retryMs = RETRY_BASE_MS;
    // Host caches tab ownership from this push (fresh after every reconnect).
    void pushSessionMap();
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === "string" && ev.data.startsWith("hb:")) {
      // RAW echo (NOT via send(), which JSON-stringifies: quoted "hb:N"
      // used to crash the host's json.loads(...).get() and kill the socket
      // every 25s — the infamous flap cycle).
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(ev.data);
      } catch (_) { /* socket dying anyway; backoff redials */ }
      return;
    }
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    // Server-side refusal (id 0): another page holds the session (e.g. a
    // previous background lifetime whose socket never closed server-side).
    // Back off hard instead of hot-looping redials against the holder.
    if (msg && msg.id === 0 && msg.ok === false) {
      log(`[${PAGE_ID}] session held elsewhere, backing off:`, msg.error);
      retryMs = RETRY_MAX_MS;
      return;
    }
    if (msg && (msg.id !== undefined) && msg.method) handleCall(msg);
  };
  ws.onclose = (ev) => {
    dialInFlight = false;
    if (ws === mine) ws = null;
    // Jittered backoff: parallel dialers from alarms+onclose used to
    // lockstep into pileups (host rejects all but one, losers redial).
    const wait = retryMs + Math.floor(Math.random() * 500);
    log(`[${PAGE_ID}] host socket closed (code=${ev && ev.code} reason=${(ev && ev.reason) || "none"}), retry in ${wait}ms`);
    setTimeout(connect, wait);
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  };
  ws.onerror = () => {
    // No explicit close(): the close event follows on its own and drives
    // exactly one reconnect. Explicit close() here double-triggered paths.
  };
}

connect();
