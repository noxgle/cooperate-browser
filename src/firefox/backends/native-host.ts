import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, type Socket } from "node:net";

/**
 * Client to the Python native host. One persistent host serves MANY bridges:
 *   MCP bridge A/B/C --NDJSON TCP 127.0.0.1:8767--> host --ws--> extension
 *
 * The first bridge starts the host (detached, survives bridge exit); later
 * bridges attach to the same TCP port. A lockfile makes the start atomic.
 * A stdio-spawned host is kept as a dev fallback, but multi-session always
 * uses the shared TCP host.
 */

/** Walk up from this module until native/host.py is found (works from src/ and dist/). */
function findHostScript(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "native", "host.py");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("native/host.py not found relative to backend module");
}

interface Sink {
  writeLine(line: string): void;
  close(): void;
}

/** Identity sent with every call: label (config) + unique per-process key. */
export interface BridgeIdentity {
  sessionId: string;
  bridgeId: string;
  /** FF_ALLOW_CROSS_SESSION=1 in the BRIDGE env: allow explicit cross-tab writes. */
  allowCrossSession: boolean;
}

const LOCK_PATH = "logs/.native-host.lock";
/** Host diagnostics go to a file, never to the spawning MCP client's stderr. */
const HOST_LOG_PATH = "logs/native-host.log";

/** Does a PID recorded in the lockfile really belong to our host? */
async function isStandaloneHost(pid: number): Promise<boolean> {
  if (process.platform !== "linux") return true; // no /proc: fail open
  try {
    const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8");
    return cmdline.includes("host.py") && cmdline.includes("--standalone");
  } catch {
    return false;
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class NativeHostClient {
  private proc: ChildProcess | null = null;
  private socket: Socket | null = null;
  private sink: Sink | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();

  constructor(private readonly identity: BridgeIdentity) {}

  async start(): Promise<void> {
    if (this.sink) return;
    // 1. shared host already running?
    let tcp = await this.tryTcp();
    if (!tcp) {
      // 2. start it atomically (only one bridge wins the lockfile).
      if (await this.acquireHostLock()) {
        this.spawnHost();
      }
      tcp = await this.waitForTcp(12_000);
    }
    if (!tcp) {
      throw new Error(
        `native host did not start on TCP ${this.tcpPort()} within 12s. ` +
          `Check: python3 native/host.py --standalone (logs/.native-host.lock).`,
      );
    }
    this.socket = tcp;
    this.sink = {
      writeLine: (line) => void tcp.write(line + "\n"),
      close: () => tcp.destroy(),
    };
    this.watchSocket(tcp);
    // Handshake: host must answer hello or we fail fast with setup hint.
    const hello = await this.rawCall("host.hello", {});
    if (!hello.ok) throw new Error(`native host hello failed: ${JSON.stringify(hello)}`);
  }

  private tcpPort(): number {
    return Number(process.env.FF_NATIVE_TCP_PORT ?? 8767);
  }

  /**
   * Create logs/.native-host.lock with O_EXCL. Winner starts the host.
   * A lock whose owner is dead is stale and removed (crashed bridge).
   */
  private async acquireHostLock(): Promise<boolean> {
    await mkdir("logs", { recursive: true });
    const claim = async (): Promise<boolean> => {
      try {
        const fh = await open(LOCK_PATH, "wx");
        // Our own pid marks "starting"; overwritten with host pid below.
        await fh.writeFile(String(process.pid));
        await fh.close();
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw err;
      }
    };
    if (await claim()) return true;
    let pid = 0;
    try {
      pid = Number((await readFile(LOCK_PATH, "utf8")).trim());
    } catch {
      /* unreadable: treat as stale */
    }
    // A live PID only counts when it is OUR host: a stale lock from a dead
    // bridge (or a recycled PID) must not block a fresh start forever.
    if (pidAlive(pid) && (await isStandaloneHost(pid))) return false;
    await rm(LOCK_PATH, { force: true });
    return claim();
  }

  private spawnHost(): void {
    const script = findHostScript();
    const python = process.env.FF_NATIVE_PYTHON ?? "python3";
    // NEVER inherit the bridge's stderr: when that MCP client exits, the
    // pipe reader disappears and every host log write raises BrokenPipeError
    // inside on_bridge(), so the host accepts TCP connections but answers
    // nothing. A detached host needs its own durable log destination.
    let logFd: number | undefined;
    try {
      mkdirSync("logs", { recursive: true });
      logFd = openSync(HOST_LOG_PATH, "a");
    } catch {
      logFd = undefined; // fall back to /dev/null, never to a parent pipe
    }
    const proc = spawn(python, [script, "--standalone"], {
      detached: true,
      stdio: ["ignore", "ignore", logFd ?? "ignore"],
      env: {
        ...process.env,
        FF_NATIVE_WS_PORT: process.env.FF_NATIVE_WS_PORT ?? "8765",
        FF_NATIVE_TCP_PORT: process.env.FF_NATIVE_TCP_PORT ?? "8767",
      },
    });
    if (logFd !== undefined) closeSync(logFd); // child keeps its own fd
    proc.on("error", (err) => this.failAll(err));
    proc.on("exit", (code) => {
      if (code === 3) return; // another host won the port — we attach to it
      this.failAll(new Error(`native host exited (${code}); is the extension installed? see docs/native-plan.md`));
    });
    this.proc = proc;
    proc.unref();
    // Publish the host pid synchronously, so a stale lock cannot survive a
    // crash between spawning the host and an async lockfile update.
    if (proc.pid) {
      try {
        writeFileSync(LOCK_PATH, String(proc.pid));
      } catch {
        /* best effort */
      }
    }
  }

  private async waitForTcp(timeoutMs: number): Promise<Socket | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const sock = await this.tryTcp(300);
      if (sock) return sock;
      await sleep(250);
    }
    return null;
  }

  private tryTcp(timeoutMs = 800): Promise<Socket | null> {
    return new Promise((resolve) => {
      const sock = connect({ host: "127.0.0.1", port: this.tcpPort() });
      const done = (s: Socket | null) => {
        sock.removeAllListeners();
        resolve(s);
      };
      const timer = setTimeout(() => {
        sock.destroy();
        done(null);
      }, timeoutMs);
      sock.once("connect", () => {
        clearTimeout(timer);
        done(sock);
      });
      sock.once("error", () => {
        clearTimeout(timer);
        sock.destroy();
        done(null);
      });
    });
  }

  private watchSocket(sock: Socket): void {
    let buf = "";
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        this.onLine(line);
      }
    });
    sock.on("close", () => this.failAll(new Error("persistent host connection closed")));
    sock.on("error", (err) => this.failAll(err));
  }

  /** Detach from the shared host. NEVER kill it: other sessions may use it. */
  async stop(): Promise<void> {
    const sink = this.sink;
    this.sink = null;
    this.socket = null;
    this.failAll(new Error("client stopped"));
    try {
      sink?.close();
    } catch {
      /* ignore */
    }
    this.proc = null;
  }

  async call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await this.rawCall(method, params);
    if (!res.ok) {
      throw new Error(`native ${method} failed: ${typeof res.error === "string" ? res.error : JSON.stringify(res)}`);
    }
    return (res.result ?? {}) as Record<string, unknown>;
  }

  private rawCall(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const sink = this.sink;
      if (!sink) {
        reject(new Error("native host not running; install extension + host (docs/native-plan.md)"));
        return;
      }
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      try {
        // The host keys tab ownership by bridgeId; SESSION_ID is only a
        // human-readable label and MAY repeat across sessions.
        sink.writeLine(JSON.stringify({
          id,
          method,
          params: {
            ...params,
            sessionId: this.identity.sessionId,
            bridgeId: this.identity.bridgeId,
            allowCrossSession: this.identity.allowCrossSession,
          },
        }));
      } catch (err) {
        this.pending.delete(id);
        reject(err as Error);
        return;
      }
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`native ${method} timeout`));
      }, 25_000).unref?.();
    });
  }

  private onLine(line: string): void {
    let msg: { id?: number } & Record<string, unknown>;
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return; // host log noise is ignored (host should use stderr)
    }
    if (typeof msg.id !== "number") return;
    if (msg.id === 0 && msg.ok === false) {
      // Host-level refusal (malformed request, etc.) — never a normal reply.
      this.failAll(new Error(typeof msg.error === "string" ? msg.error : JSON.stringify(msg)));
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    p.resolve(msg);
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }
}
