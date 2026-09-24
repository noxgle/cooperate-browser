import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * NDJSON JSON-RPC-ish client to the Python native-messaging host
 * (native/host.py). One JSON object per line, correlated by `id`.
 * The host itself talks to the WebExtension via Native Messaging framing;
 * this hop is plain stdio between two local processes we own.
 */
export class NativeHostClient {
  private proc: ChildProcess | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private buf = "";

  async start(): Promise<void> {
    if (this.proc) return;
    const script = findHostScript();
    const python = process.env.FF_NATIVE_PYTHON ?? "python3";
    this.proc = spawn(python, [script], { stdio: ["pipe", "pipe", "inherit"] });
    this.proc.on("error", (err) => this.failAll(err));
    this.proc.on("exit", (code) => this.failAll(new Error(`native host exited (${code}); is the extension + host installed? see docs/native-plan.md`)));
    const rl = createInterface({ input: this.proc.stdout! });
    rl.on("line", (line) => this.onLine(line));
    // Handshake: host must answer hello or we fail fast with setup hint.
    const hello = await this.rawCall("host.hello", {});
    if (!hello.ok) throw new Error(`native host hello failed: ${JSON.stringify(hello)}`);
  }

  async stop(): Promise<void> {
    const p = this.proc;
    this.proc = null;
    this.failAll(new Error("client stopped"));
    if (p && !p.killed) {
      p.kill();
    }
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
      const proc = this.proc;
      if (!proc?.stdin?.writable) {
        reject(new Error("native host not running; install extension + host (docs/native-plan.md)"));
        return;
      }
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ id, method, params }) + "\n", (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`native ${method} timeout`));
      }, 15_000).unref?.();
    });
  }

  private onLine(line: string): void {
    let msg: { id?: number } & Record<string, unknown>;
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return; // host log noise on stdout is ignored (host should use stderr)
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    this.buf = "";
    p.resolve(msg);
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }
}
