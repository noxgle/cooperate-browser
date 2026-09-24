/* Native backend extension side (F1 spike).
 * Opens a WebSocket to the Python host on 127.0.0.1 and serves tab ops.
 * No Marionette involved; pages keep navigator.webdriver === false.
 * MV3 with persistent background scripts (Firefox), so the socket stays open.
 */
const WS_URL = "ws://127.0.0.1:8765";
let ws = null;
let retryMs = 1000;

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
  }));
}

async function dispatch(method, p) {
  switch (method) {
    case "host.hello":
      return { extension: "ffmcp-native/0.2.0", methods: ["tabs.list", "tabs.activate", "tabs.open", "tabs.close", "nav.go", "nav.reload", "nav.back", "nav.forward"] };
    case "tabs.list": {
      return { tabs: await allTabs() };
    }
    case "tabs.activate": {
      const tabs = await allTabs();
      let target = null;
      if (p.tabId !== undefined) target = tabs.find((t) => t.id === String(p.tabId));
      else if (p.index !== undefined) target = tabs.find((t) => t.index === p.index);
      else target = tabs.find((t) => t.active) || tabs[0];
      if (!target) throw new Error("no tabs available");
      await browser.tabs.update(Number(target.id), { active: true });
      await browser.windows.update(target.windowId, { focused: true });
      const fresh = await allTabs();
      return { tab: fresh.find((t) => t.id === target.id) };
    }
    case "tabs.open": {
      const created = await browser.tabs.create({ url: p.url || "about:blank", active: true });
      // Match Marionette driver.get semantics: resolve only after load commits.
      if (p.url && p.url !== "about:blank") await waitForLoad(Number(created.id), 10000).catch(() => undefined);
      const fresh = await allTabs();
      return { tab: fresh.find((t) => t.id === String(created.id)) };
    }
    case "nav.go": {
      // navigate() rejects non-http(s) explicitly; tabs.update would fail opaquely.
      if (!/^https?:\/\//i.test(p.url || "")) throw new Error(`refusing to navigate to non-http(s) URL: ${p.url}`);
      const tabs = await allTabs();
      const target = p.tabId !== undefined
        ? tabs.find((t) => t.id === String(p.tabId))
        : tabs.find((t) => t.active) || tabs[0];
      if (!target) throw new Error("no tabs available");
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
    case "tabs.close": {
      const tabs = await allTabs();
      let target = null;
      if (p.tabId !== undefined) target = tabs.find((t) => t.id === String(p.tabId));
      else if (p.index !== undefined) target = tabs.find((t) => t.index === p.index);
      else target = tabs.find((t) => t.active) || tabs[0];
      if (!target) throw new Error("no tabs available");
      await browser.tabs.remove(Number(target.id));
      const fresh = await allTabs();
      return { closed: target, active: fresh.find((t) => t.active) || fresh[0] || null };
    }
    default:
      throw new Error(`unknown method '${method}' (native backend migrates phase by phase; see docs/native-plan.md)`);
  }
}

async function needTabId(p) {
  const tabs = await allTabs();
  const target = p.tabId !== undefined
    ? tabs.find((t) => t.id === String(p.tabId))
    : tabs.find((t) => t.active) || tabs[0];
  if (!target) throw new Error("no tabs available");
  return target.id;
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

function connect() {
  ws = new WebSocket(WS_URL);
  ws.onopen = () => {
    log("connected to host", WS_URL);
    retryMs = 1000;
  };
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg && (msg.id !== undefined) && msg.method) handleCall(msg);
  };
  ws.onclose = () => {
    log(`host socket closed, retry in ${retryMs}ms`);
    setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 10000);
  };
  ws.onerror = () => {
    try { ws.close(); } catch (_) { /* reconnect via onclose */ }
  };
}

connect();
