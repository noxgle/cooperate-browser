import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, type Socket } from "node:net";

/**
 * Client to the Python native host. Two transports, one protocol (NDJSON):
 *  1. TCP 127.0.0.1:8767 — persistent/service host (preferred; production).
 *  2. Spawned child over stdio — dev fallback when no service host runs.
 * Single Firefox session rule applies on both (second bridge gets a clear
 * error, never a stolen session).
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

export class NativeHostClient {
  private proc: ChildProcess | null = null;
  private socket: Socket | null = null;
  private sink: Sink | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();

  async start(): Promise<void> {
    if (this.sink) return;
    // 1. persistent host?
    const tcp = await this.tryTcp();
    if (tcp) {
      this.socket = tcp;
      this.sink = {
        writeLine: (line) => void tcp.write(line + "\n"),
        close: () => tcp.destroy(),
      };
      this.watchSocket(tcp);
    } else {
      // 2. spawn dev host over stdio.
      const script = findHostScript();
      const python = process.env.FF_NATIVE_PYTHON ?? "python3";
      const proc = spawn(python, [script], { stdio: ["pipe", "pipe", "inherit"] });
      this.proc = proc;
      proc.on("error", (err) => this.failAll(err));
      proc.on("exit", (code) =>
        this.failAll(
          new Error(
            code === 3
              ? `native host: port busy — another host holds this Firefox (1-session rule). Stop it first (ss -ltnp | grep 8765).`
              : `native host exited (${code}); is the extension + host installed? see docs/native-plan.md`,
          ),
        ),
      );
      const rl = createInterface({ input: proc.stdout! });
      rl.on("line", (line) => this.onLine(line));
      this.sink = {
        writeLine: (line) => {
          proc.stdin!.write(line + "\n", (err) => {
            if (err) this.failAll(err);
          });
        },
        close: () => {
          try {
            proc.kill();
          } catch {
            /* already gone */
          }
        },
      };
    }
    // Handshake: host must answer hello or we fail fast with setup hint.
    const hello = await this.rawCall("host.hello", {});
    if (!hello.ok) throw new Error(`native host hello failed: ${JSON.stringify(hello)}`);
  }

  private tryTcp(timeoutMs = 800): Promise<Socket | null> {
    return new Promise((resolve) => {
      const port = Number(process.env.FF_NATIVE_TCP_PORT ?? 8767);
      const sock = connect({ host: "127.0.0.1", port });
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

  async stop(): Promise<void> {
    const sink = this.sink;
    this.sink = null;
    this.socket = null;
    const proc = this.proc;
    this.proc = null;
    this.failAll(new Error("client stopped"));
    try {
      sink?.close();
    } catch {
      /* ignore */
    }
    void proc;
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
        sink.writeLine(JSON.stringify({ id, method, params }));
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
      // Host-level refusal (e.g. second bridge on a held session).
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
