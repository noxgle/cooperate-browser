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
  ScreenshotOptions,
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
  private instances: Array<{ pid: number; profile: string; binary?: string }> = [];
  private procBlind = false;
  private noBrowser = false;
  // Multi-session view from the shared host / extension.
  private sessions: Array<{ bridgeId: string; label: string; tabId?: string; url?: string }> = [];
  private extensionConnected = false;
  private myTabId = "";

  /** Does a scanned profile path/name match the expected FF_PROFILE? */
  private static profileMatches(scanned: string, expected: string): boolean {
    if (scanned === expected) return true;
    const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
    return base(scanned) === base(expected);
  }

  async ensureConnected(): Promise<void> {
    if (this.client) return;
    const cfg = getConfig();
    this.client = new NativeHostClient({
      sessionId: cfg.sessionId,   // human label (may repeat)
      bridgeId: cfg.bridgeId,     // unique per bridge process (tab owner)
      allowCrossSession: /^(1|true|yes)$/i.test(process.env.FF_ALLOW_CROSS_SESSION ?? ""),
    });
    await this.client.start();
    // Snapshot the process landscape: with >1 Firefox running, the serving
    // instance is ambiguous (lesson: silent writes to a hidden window).
    // NOTE: no refusal here — the bridge must boot so browser_status and
    // launch_browser can recover a wrong/absent landscape. Enforcement
    // happens per data op in requireProfile().
    await this.refreshInstances();
    // NOTE: no auto-launch here — connect/status must stay side-effect
    // free (starting the MCP client must NOT pop a browser window).
    // Auto-open happens lazily in requireProfile() on first data op.
  }

  /** Re-read the process landscape (cheap; keeps ambiguity/profile fresh). */
  private async refreshInstances(): Promise<void> {
    try {
      const hello = await this.need().call("host.hello", {});
      const list = hello.firefox_instances;
      this.instances = Array.isArray(list)
        ? (list as Array<{ pid: number; profile: string }>)
        : [];
      const procs = Number(hello.proc_visible ?? 0);
      this.procBlind = this.instances.length === 0 && procs > 0 && procs < 20;
      this.noBrowser = this.instances.length === 0 && procs >= 20;
      const rawSessions = Array.isArray(hello.sessions) ? hello.sessions : [];
      this.sessions = rawSessions.map((s: Record<string, unknown>) => ({
        bridgeId: String(s.bridgeId ?? ""),
        label: String(s.label ?? ""),
        ...(s.tabId ? { tabId: String(s.tabId) } : {}),
        ...(s.url ? { url: String(s.url) } : {}),
      }));
      this.extensionConnected = hello.extensionConnected === true;
      const mine = this.sessions.find((s) => s.bridgeId === getConfig().bridgeId);
      this.myTabId = mine?.tabId ?? "";
    } catch {
      this.instances = [];
      this.procBlind = false;
      this.noBrowser = false;
      this.sessions = [];
      this.extensionConnected = false;
      this.myTabId = "";
    }
  }

  /**
   * FF_PROFILE enforcement per data op (not at connect). Blind scan []
   * warns in status() instead of refusing (sandboxed MCP hosts cannot
   * verify at all). status/launch_browser stay always available.
   */
  private async requireProfile(op: string): Promise<void> {
    await this.refreshInstances();
    // Lazy auto-open ESR on first data op (not at connect, so booting the
    // MCP client never spawns a window). The scan lists ESR only; zero
    // matches with a trustworthy scan (noBrowser) -> open ESR ourselves,
    // GUI unless headless. Blind scans never trigger it (no duplicates).
    // Opt-out: FF_AUTO_LAUNCH=0.
    if (this.instances.length === 0 && this.noBrowser && getConfig().autoLaunch) {
      try {
        await this.launchBrowser();
        await this.refreshInstances();
      } catch {
        /* launch failure surfaces via status()/this op's error, not here */
      }
    }
    const expected = getConfig().profile;
    if (this.instances.length > 0 && !this.instances.some((i) => NativeBackend.profileMatches(i.profile, expected))) {
      const running = this.instances.map((i) => `${i.profile} (pid ${i.pid})`).join(", ");
      throw new Error(
        `${op} refused: bridge expects FF_PROFILE '${expected}', but running: ${running}. ` +
          `Start the right Firefox or call launch_browser('${expected}'), then retry.`,
      );
    }
  }

  async disconnect(): Promise<void> {
    await this.client?.stop();
    this.client = null;
  }

  status(): ConnectionStatus {
    const cfg = getConfig();
    const ambiguous = this.instances.length > 1;
    // Empty scan means: sandboxed /proc (blind) OR genuinely no Firefox.
    // proc_visible from hello distinguishes them (<20 pids = sandbox).
    const unknown = this.client !== null && this.instances.length === 0 && this.procBlind;
    return {
      connected: this.client !== null,
      geckodriverUrl: "native-extension (no geckodriver)",
      marionettePort: cfg.marionettePort,
      message: !this.client
        ? "not connected"
        : ambiguous
          ? `attached to native host, BUT ${this.instances.length} Firefox instances run — verify visually which one serves (xprop _NET_WM_PID)`
          : unknown
            ? "attached to native host (process scan blind — single instance NOT verifiable, confirm visually)"
            : this.noBrowser
              ? getConfig().autoLaunch
                ? "attached to native host, but NO Firefox-ESR is visible and auto-launch failed — start firefox-esr on the test profile, then reconnect"
                : "attached to native host, but NO Firefox-ESR is visible (plain Release is ignored by design) — start firefox-esr or call launch_browser, then reconnect"
              : this.sessions.length > 1
                 ? `attached to native host (${this.sessions.length} agent sessions share this Firefox; each owns its own tab)`
                 : "attached to native host",
      firefoxInstances: this.instances,
      instanceAmbiguous: ambiguous || undefined,
      instanceUnknown: unknown || undefined,
      expectedProfile: getConfig().profile,
      sessionLabel: cfg.sessionId,
      bridgeId: cfg.bridgeId,
      myTabId: this.myTabId || undefined,
      extensionConnected: this.extensionConnected,
      sessions: this.sessions,
    };
  }

  private need(): NativeHostClient {
    if (!this.client) throw new Error("native backend not connected; call ensureConnected() first");
    return this.client;
  }

  // --- F1: tabs (spike target) ---
  async listTabs(): Promise<TabInfo[]> {
    await this.requireProfile("listTabs");
    const res = await this.need().call("tabs.list", {});
    return res.tabs as TabInfo[];
  }
  async getActiveTab(): Promise<TabInfo | null> {
    await this.requireProfile("getActiveTab");
    const tabs = await this.listTabs();
    // listTabs() refreshed host.hello, so myTabId is current. Prefer OUR tab:
    // the globally active one may belong to a different agent session.
    const mine = this.myTabId ? tabs.find((t) => t.id === this.myTabId) : undefined;
    return mine ?? tabs.find((t) => t.active) ?? tabs[0] ?? null;
  }
  async activateTab(ref: TabRef): Promise<TabInfo> {
    await this.requireProfile("activateTab");
    this.requireSingleInstance("activate_tab");
    const res = await this.need().call("tabs.activate", { ...ref });
    await this.focusWindow();
    return res.tab as TabInfo;
  }
  async openTab(url?: string): Promise<TabInfo> {
    await this.requireProfile("openTab");
    this.requireSingleInstance("open_tab");
    const res = await this.need().call("tabs.open", { url });
    this.snapshotGen += 1;
    await this.focusWindow();
    return res.tab as TabInfo;
  }
  async closeTab(ref?: TabRef): Promise<{ closed: TabInfo; active: TabInfo | null }> {
    await this.requireProfile("closeTab");
    this.requireSingleInstance("close_tab");
    const res = await this.need().call("tabs.close", { ...(ref ?? {}) });
    this.snapshotGen += 1;
    return res as unknown as { closed: TabInfo; active: TabInfo | null };
  }

  // --- F2: navigation ---
  async navigate(url: string, tabId?: string): Promise<TabInfo | null> {
    await this.requireProfile("navigate");
    this.requireSingleInstance("navigate");
    const res = await this.need().call("nav.go", { url, tabId });
    this.snapshotGen += 1;
    await this.focusWindow();
    return (res.tab ?? null) as TabInfo | null;
  }
  async reload(tabId?: string): Promise<void> {
    await this.requireProfile("reload");
    this.requireSingleInstance("reload");
    await this.need().call("nav.reload", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }
  async goBack(tabId?: string): Promise<void> {
    await this.requireProfile("goBack");
    this.requireSingleInstance("go_back");
    await this.need().call("nav.back", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }
  async goForward(tabId?: string): Promise<void> {
    await this.requireProfile("goForward");
    this.requireSingleInstance("go_forward");
    await this.need().call("nav.forward", { ...(tabId ? { tabId } : {}) });
    this.snapshotGen += 1;
  }

  // --- F3: inspection ---
  async getPageInfo(): Promise<PageInfo> {
    await this.requireProfile("getPageInfo");
    const res = await this.need().call("page.info", {});
    return res as unknown as PageInfo;
  }
  async getVisibleText(maxChars?: number): Promise<TextResult> {
    await this.requireProfile("getVisibleText");
    const res = await this.need().call("page.text", { ...(maxChars ? { maxChars } : {}) });
    return res as unknown as TextResult;
  }
  async getAccessibilitySnapshot(maxNodes?: number): Promise<AccessibilitySnapshot> {
    await this.requireProfile("getAccessibilitySnapshot");
    const { getConfig: cfg } = await import("../connection.js");
    const limit = Math.min(Math.max(maxNodes ?? cfg().maxSnapshotNodes, 10), 1000);
    const res = await this.need().call("page.snapshot", { maxNodes: limit });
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
   * Escape hatch FF_ALLOW_MULTI=1 (operator accepts ambiguity knowingly;
   * logged in status message).
   */
  private requireSingleInstance(op: string): void {
    if (this.instances.length > 1 && process.env.FF_ALLOW_MULTI !== "1") {
      const who = this.instances.map((i) => `pid ${i.pid} (${i.profile})`).join(", ");
      throw new Error(
        `${op} refused: ${this.instances.length} Firefox instances run (${who}). ` +
          `Close the extra window(s) so agent and human share ONE instance, then retry. ` +
          `NOTE for operators (not agents): FF_ALLOW_MULTI=1 belongs in the BRIDGE process env ` +
          `(MCP client settings.json), never in the agent shell — 'export' inside the agent does nothing.`,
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

  private async pidAlive(pid: number): Promise<boolean> {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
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
    await this.requireProfile("findElements");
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
    await this.requireProfile("click");
    this.requireSingleInstance("click");
    this.checkUid(uid);
    await this.need().call("dom.act", { uid, action: "click" });
  }
  async typeText(uid: string, text: string, opts?: { submit?: boolean; clearFirst?: boolean; charDelayMs?: number }): Promise<void> {
    await this.requireProfile("typeText");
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
    await this.requireProfile("fill");
    this.requireSingleInstance("fill");
    this.checkUid(uid);
    await this.need().call("dom.act", { uid, action: "fill", value });
  }
  async pressKey(key: string, uid?: string): Promise<void> {
    await this.requireProfile("pressKey");
    this.requireSingleInstance("press_key");
    if (uid) this.checkUid(uid);
    await this.need().call("dom.act", { action: "press", key, ...(uid ? { uid } : {}) });
  }
  async scroll(target: ScrollTarget): Promise<void> {
    await this.requireProfile("scroll");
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
    await this.requireProfile("readValue");
    this.checkUid(uid);
    const res = await this.need().call("dom.get", { uid });
    return String(res.value ?? "");
  }

  /** Acceptance probe: what does the page see (webdriver flag, UA)? */
  async probePage(): Promise<Record<string, unknown>> {
    await this.requireProfile("probePage");
    return this.need().call("page.probe", {});
  }

  async launchBrowser(
    profile?: string,
    opts?: { headless?: boolean },
  ): Promise<{ pid: number; profile: string; profileDir: string; attached?: boolean; headless?: boolean }> {
    const { spawn } = await import("node:child_process");
    const { existsSync, mkdirSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const name = (profile ?? getConfig().profile).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      throw new Error(`launch_browser refused: bad profile name '${name}'`);
    }
    if (["default", "default-release", "Default"].includes(name) && process.env.FF_ALLOW_MAIN_PROFILE !== "1") {
      throw new Error(
        `launch_browser refused: '${name}' looks like a MAIN profile. ` +
          `The agent only launches test profiles (set FF_ALLOW_MAIN_PROFILE=1 to override).`,
      );
    }
    // Repo root = first ancestor containing package.json of this project.
    let dir = dirname(fileURLToPath(import.meta.url));
    let root = "";
    for (let i = 0; i < 8; i++) {
      try {
        const pkg = JSON.parse((await import("node:fs")).readFileSync(join(dir, "package.json"), "utf8") as string) as { name?: string };
        if (pkg.name === "firefox-shared-session-mcp") {
          root = dir;
          break;
        }
      } catch {
        /* keep walking */
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    if (!root) throw new Error("launch_browser: repo root not found");
    const profileDir = join(root, "profiles", name);
    // Multi-session attach-first: any ESR already running on this profile is
    // THE shared browser for every bridge. Never open a second window just
    // because this session happened to start later than another one.
    try {
      const hello = await this.need().call("host.hello", {});
      const list = (hello.firefox_instances ?? []) as Array<{ pid: number; profile: string }>;
      const running = list.find((i) => NativeBackend.profileMatches(i.profile, name));
      if (running?.pid) {
        await this.refreshInstances();
        await this.focusWindow();
        return { pid: running.pid, profile: name, profileDir, attached: true };
      }
    } catch {
      /* host not ready: fall back to the profile-lock checks below */
    }
    mkdirSync(profileDir, { recursive: true });
    // Unsigned force-install needs signatures off (ESR-only pref, same as
    // install-esr.sh/stack.sh write). Without it policies silently skip us.
    const { appendFileSync } = await import("node:fs");
    const userJs = join(profileDir, "user.js");
    let hasPref = false;
    try {
      hasPref = (await import("node:fs")).readFileSync(userJs, "utf8").includes("xpinstall.signatures.required");
    } catch {
      /* fresh profile */
    }
    if (!hasPref) {
      appendFileSync(userJs, 'user_pref("xpinstall.signatures.required", false);\nuser_pref("extensions.autoDisableScopes", 0);\n');
    }
    // Attach-first: a lock held by a LIVE pid means "already open" — return
    // it instead of spawning a duplicate (the duplicate spiral from live
    // testing). A lock pointing at a DEAD pid is stale: remove and proceed.
    const lockPath = join(profileDir, "lock");
    if (existsSync(lockPath)) {
      const { readlinkSync } = await import("node:fs");
      let holder = 0;
      try {
        const m = /:(\d+)\s*$/.exec(readlinkSync(lockPath));
        holder = m ? Number(m[1]) : 0;
      } catch {
        holder = 0;
      }
      const alive = holder > 0 && (await this.pidAlive(holder));
      if (alive) {
        await this.focusWindow();
        return { pid: holder, profile: name, profileDir, attached: true };
      }
      const { rmSync } = await import("node:fs");
      try {
        rmSync(lockPath, { force: true });
        rmSync(join(profileDir, ".parentlock"), { force: true });
      } catch {
        /* best effort */
      }
    }
    // ESR-only (plain-Release path reverted): no PATH-scanned firefox.
    const home = process.env.HOME ?? "";
    const candidates = [
      join(home, ".local/bin/firefox-esr"),
      join(home, "apps/firefox-esr/firefox"),
    ];
    const bin = candidates.find((c) => {
      try {
        return c.length > 0 && existsSync(c);
      } catch {
        return false;
      }
    });
    if (!bin) throw new Error("launch_browser: no firefox-esr/firefox binary found (run scripts/install-esr.sh install)");
    // Profile/binary version guard: ESR refuses profiles touched by newer
    // Release (downgrade block dialog) instead of starting. Fail fast with
    // a fresh-profile suggestion rather than spawning a stuck dialog.
    try {
      const { execFileSync } = await import("node:child_process");
      const { readFileSync: readSync } = await import("node:fs");
      const ini = readSync(join(profileDir, "compatibility.ini"), "utf8");
      const lastVer = /^\s*LastVersion\s*=\s*(\d+)/im.exec(ini)?.[1] ?? "";
      const binVer = /(\d+)/.exec(execFileSync(bin, ["--version"], { timeout: 15000 }).toString())?.[1] ?? "";
      if (lastVer && binVer && lastVer !== binVer) {
        throw new Error(
          `launch_browser refused: profile '${name}' was last used by Firefox ${lastVer}, ` +
            `but this launch would use ${binVer} — Firefox would show a downgrade block instead of starting. ` +
            `Use a fresh profile name (e.g. '${name}-esr' for ESR, '${name}-rel' for Release) or the matching binary.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("launch_browser refused:")) throw err;
      // Missing ini (fresh profile) or unreadable version: proceed, Firefox decides.
    }
    // Headless toggle: tool arg wins, else FF_HEADLESS env (config).
    // GUI is the default — headless only on explicit ask.
    const headless = opts?.headless ?? getConfig().headless;
    const ffArgs = ["--no-remote", "--profile", profileDir, "about:blank"];
    if (headless) ffArgs.push("--headless");
    const child = spawn(bin, ffArgs, {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, MOZ_NO_REMOTE: "1", ...(headless ? { MOZ_HEADLESS: "1" } : {}) },
    });
    child.unref();
    const pid = child.pid;
    if (!pid) throw new Error("launch_browser: spawn failed (no pid)");
    // Wait until OUR pid shows up in the host's instance scan (proof the
    // agent's browser — not someone else's — is online), then focus it.
    // 90s: first run on a fresh profile installs the extension via
    // policies + inits everything, which takes a minute or more.
    const deadline = Date.now() + 90_000;
    let seen = false;
    while (Date.now() < deadline) {
      try {
        const hello = await this.need().call("host.hello", {});
        const list = (hello.firefox_instances ?? []) as Array<{ pid: number; profile: string }>;
        this.instances = list;
        if (list.some((i) => i.pid === pid)) {
          seen = true;
          break;
        }
      } catch {
        /* host/extension not ready yet */
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!seen) {
      throw new Error(
        `launch_browser: firefox started (pid ${pid}) but the control plane did not see it within 30s. ` +
          `Is the extension installed in profile '${name}' (policies.json / install-esr.sh)?`,
      );
    }
    await this.focusWindow();
    return { pid, profile: name, profileDir, headless };
  }

  // --- F5: waits + screenshot + downloads ---
  async waitForNavigation(opts?: { timeoutMs?: number; urlContains?: string }): Promise<{ url: string; title: string }> {
    await this.requireProfile("waitForNavigation");
    const res = await this.need().call("wait.nav", { ...(opts ?? {}) });
    return res as unknown as { url: string; title: string };
  }
  async waitForElementVisible(strategy: LocatorStrategy, selector: string, timeoutMs?: number): Promise<{ uid: string; snapshotId: number }> {
    await this.requireProfile("waitForElementVisible");
    await this.need().call("wait.element", { strategy, selector, ...(timeoutMs ? { timeoutMs } : {}) });
    const found = await this.findElements(strategy, selector, { max: 1, visibleOnly: true });
    const first = found.elements[0];
    if (!first) throw new Error(`element not found after wait: ${strategy}=${selector}`);
    return { uid: first.uid, snapshotId: found.snapshotId };
  }
  async waitForDomChange(opts?: { timeoutMs?: number; selector?: string }): Promise<{ changed: boolean; fingerprint: string }> {
    await this.requireProfile("waitForDomChange");
    const res = await this.need().call("wait.dom", { ...(opts ?? {}) });
    return res as unknown as { changed: boolean; fingerprint: string };
  }
  async takeScreenshot(opts?: ScreenshotOptions): Promise<ScreenshotResult> {
    await this.requireProfile("takeScreenshot");
    const format = opts?.format === "jpeg" ? "jpeg" : "png";
    const quality = Math.min(Math.max(opts?.quality ?? 60, 1), 100);
    const res = await this.need().call("shot.capture", { format, quality });
    const shot = res as unknown as ScreenshotResult;
    if (opts?.saveTo) {
      const saved = await this.need().call("shot.save", { base64: shot.base64, path: opts.saveTo });
      return { tabId: shot.tabId, mimeType: shot.mimeType, base64: "", bytes: shot.bytes, savedTo: String(saved.savedTo ?? opts.saveTo) };
    }
    return shot;
  }
  async listDownloads(): Promise<Array<Record<string, unknown>>> {
    await this.requireProfile("listDownloads");
    const res = await this.need().call("dl.list", {});
    return (res.downloads ?? []) as Array<Record<string, unknown>>;
  }
}
