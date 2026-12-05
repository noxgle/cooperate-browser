import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { Builder, WebDriver } from "selenium-webdriver";
import { loadConfig, type BridgeConfig } from "../config.js";

export interface FirefoxInstanceInfo {
  pid: number;
  profile: string;
  /** Resolved install label (firefox-esr). Plain Release never appears. */
  binary?: string;
}

export interface ConnectionStatus {
  connected: boolean;
  geckodriverUrl: string;
  marionettePort: number;
  sessionId?: string;
  message: string;
  /** Native backend only: Firefox processes seen by the host at connect. */
  firefoxInstances?: FirefoxInstanceInfo[];
  /** The profile this bridge expects (FF_PROFILE). */
  expectedProfile?: string;
  /** True when >1 Firefox runs and the serving instance is ambiguous. */
  instanceAmbiguous?: boolean;
  /**
   * True when the host could not see ANY process (empty scan) while the
   * extension is connected — typically an MCP-host sandbox hiding /proc.
   * Single-instance discipline cannot be verified: confirm visually.
   */
  instanceUnknown?: boolean;
  /** SESSION_ID label from this bridge's MCP config (may repeat). */
  sessionLabel?: string;
  /** Unique per-process id; the ownership key for this session's tab. */
  bridgeId?: string;
  /** Tab currently owned by this bridge (native backend only). */
  myTabId?: string;
  /** True once the extension WS is connected (host is always local). */
  extensionConnected?: boolean;
  /** All bridges attached to the shared host (native backend only). */
  sessions?: Array<{ bridgeId: string; label: string; tabId?: string; url?: string }>;
}

let driver: WebDriver | null = null;
let webdriverSessionId: string | null = null;
let config: BridgeConfig = loadConfig();

export function getConfig(): BridgeConfig {
  return config;
}

export function setConfigForTests(next: BridgeConfig): void {
  config = next;
}

export function getDriver(): WebDriver | null {
  return driver;
}

export function isConnected(): boolean {
  return driver !== null;
}

/**
 * Connect to geckodriver running with `--connect-existing`.
 * geckodriver must already be attached to the user's Firefox
 * (`firefox --marionette` + `geckodriver --connect-existing
 * --marionette-port 2828`).
 *
 * Stale-session recovery: geckodriver holds ONE WebDriver session. If a
 * previous bridge died without DELETE (e.g. SIGKILL from an MCP host),
 * the slot stays occupied. The bridge records its session in a lockfile;
 * on "Session already started" it reaps the session ONLY when the lockfile
 * proves it is ours and the owner PID is dead. A live foreign owner is
 * refused with a clear message instead of being stolen.
 */
export async function ensureConnected(): Promise<WebDriver> {
  if (driver) return driver;
  try {
    driver = await createSession();
    return driver;
  } catch (err) {
    if (isSlotOccupied(err)) {
      const reaped = await reapStaleSession().catch(() => null);
      if (reaped) {
        driver = await createSession();
        return driver;
      }
    }
    throw new Error(
      `Cannot connect to geckodriver at ${config.geckodriverUrl}. ` +
        `Start Firefox with '--marionette', then run ` +
        `'geckodriver --connect-existing --marionette-port ${config.marionettePort}'. ` +
        `If another bridge is attached, stop it first (one session per Firefox). ` +
        `Original error: ${messageOf(err)}`,
    );
  }
}

async function createSession(): Promise<WebDriver> {
  const builder = new Builder()
    .forBrowser("firefox")
    .usingServer(config.geckodriverUrl)
    // Ask geckodriver for a BiDi websocket URL when available.
    // Classic commands keep working even if BiDi is not used directly.
    .withCapabilities({
      browserName: "firefox",
      "webSocketUrl": true,
    });
  const created = await builder.build();
  try {
    const session = await created.getSession();
    webdriverSessionId = session.getId();
  } catch {
    webdriverSessionId = null;
  }
  await writeLockfile().catch(() => undefined);
  if (config.actionDelayMs > 0) {
    await sleep(config.actionDelayMs);
  }
  return created;
}

export async function disconnect(): Promise<void> {
  if (!driver) return;
  try {
    await driver.quit();
  } catch {
    // Ignore quit errors during PoC teardown; the user Firefox stays alive
    // because geckodriver in --connect-existing mode does not own it.
  } finally {
    driver = null;
    webdriverSessionId = null;
    await removeLockfile().catch(() => undefined);
  }
}

function lockfilePath(): string {
  const safe = config.geckodriverUrl.replace(/[^a-zA-Z0-9]+/g, "-");
  return `logs/.bridge-session-${safe}.json`;
}

interface SessionLock {
  geckodriverUrl: string;
  sessionId: string;
  pid: number;
  ts: string;
}

async function writeLockfile(): Promise<void> {
  if (!webdriverSessionId) return;
  await mkdir("logs", { recursive: true });
  const lock: SessionLock = {
    geckodriverUrl: config.geckodriverUrl,
    sessionId: webdriverSessionId,
    pid: process.pid,
    ts: new Date().toISOString(),
  };
  await writeFile(lockfilePath(), JSON.stringify(lock), "utf8");
}

async function removeLockfile(): Promise<void> {
  await rm(lockfilePath(), { force: true });
}

function isSlotOccupied(err: unknown): boolean {
  return /session already started/i.test(messageOf(err));
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reap a stale session recorded in our lockfile. Returns the reaped
 * session id, or null when there is nothing safe to reap (no lockfile,
 * foreign URL, or owner still alive).
 */
async function reapStaleSession(): Promise<string | null> {
  let lock: SessionLock;
  try {
    lock = JSON.parse(await readFile(lockfilePath(), "utf8")) as SessionLock;
  } catch {
    return null;
  }
  if (lock.geckodriverUrl !== config.geckodriverUrl || !lock.sessionId) return null;
  if (pidAlive(lock.pid)) return null; // live owner — never steal
  const res = await fetch(
    `${config.geckodriverUrl}/session/${lock.sessionId}`,
    { method: "DELETE" },
  ).catch(() => null);
  if (!res) return null;
  await removeLockfile().catch(() => undefined);
  // Deleted or already gone — either way the slot should be free.
  return lock.sessionId;
}

export function status(): ConnectionStatus {
  if (driver) {
    return {
      connected: true,
      geckodriverUrl: config.geckodriverUrl,
      marionettePort: config.marionettePort,
      sessionId: webdriverSessionId ?? undefined,
      message: "attached to geckodriver (connect-existing mode expected)",
    };
  }
  return {
    connected: false,
    geckodriverUrl: config.geckodriverUrl,
    marionettePort: config.marionettePort,
    message: "not connected; call ensureConnected() first",
  };
}

/** Small controlled delay between actions (human-like, not random). */
export async function paced(): Promise<void> {
  if (config.actionDelayMs > 0) await sleep(config.actionDelayMs);
}

export function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
