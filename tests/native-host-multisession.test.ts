import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:net";
import { NativeHostClient } from "../src/firefox/backends/native-host.js";

/**
 * Two MCP bridge clients against ONE host socket server. Every client counts
 * its request ids from 1; the real host rewrites them on the extension hop
 * and translates replies back. Here the fake host echoes ids verbatim, which
 * is exactly what a correct host-level translation looks like to a client.
 */
describe("NativeHostClient — multi-session", () => {
  let server: Server;
  let port = 0;
  const originalPort = process.env.FF_NATIVE_TCP_PORT;

  beforeAll(async () => {
    server = createServer((sock) => {
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          try {
            const msg = JSON.parse(line) as { id: number; params: Record<string, unknown> };
            sock.write(JSON.stringify({
              id: msg.id,
              ok: true,
              result: { echo: { sessionId: msg.params.sessionId, bridgeId: msg.params.bridgeId, allowCrossSession: msg.params.allowCrossSession } },
            }) + "\n");
          } catch {
            /* ignore malformed line */
          }
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    port = typeof addr === "object" && addr ? addr.port : 0;
    process.env.FF_NATIVE_TCP_PORT = String(port);
  });

  afterAll(async () => {
    if (originalPort === undefined) delete process.env.FF_NATIVE_TCP_PORT;
    else process.env.FF_NATIVE_TCP_PORT = originalPort;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function client(sessionId: string, bridgeId: string): NativeHostClient {
    return new NativeHostClient({ sessionId, bridgeId, allowCrossSession: false });
  }

  it("two bridges attach to one host and keep their identities separate", async () => {
    const a = client("one-manual-1", "bridge-A");
    const b = client("one-manual-1", "bridge-B"); // same label, different key
    await Promise.all([a.start(), b.start()]);
    try {
      const [ra, rb] = await Promise.all([
        a.call("page.info", {}),
        b.call("page.info", {}),
      ]);
      expect(ra.echo).toEqual({ sessionId: "one-manual-1", bridgeId: "bridge-A", allowCrossSession: false });
      expect(rb.echo).toEqual({ sessionId: "one-manual-1", bridgeId: "bridge-B", allowCrossSession: false });
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
  });

  it("detaching one bridge leaves the host available for another", async () => {
    const first = client("one-manual-1", "bridge-1");
    await first.start();
    await first.stop();

    const second = client("one-manual-1", "bridge-2");
    await second.start();
    try {
      const res = await second.call("page.info", {});
      expect(res.echo).toMatchObject({ bridgeId: "bridge-2" });
    } finally {
      await second.stop();
    }
  });
});
