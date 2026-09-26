#!/usr/bin/env python3
"""Native backend host (Python, stdlib + websockets).

Bridges two local hops the stock Firefox cannot do alone:

  MCP bridge (TS) --NDJSON stdio--> this host --ws 127.0.0.1--> extension

Why this shape: Native Messaging only allows extension -> host spawning,
so for bridge-initiated calls the extension dials OUT to a tiny ws server
here. Single extension socket at a time (same 1-session rule as Marionette).

Protocol (both hops): {"id": N, "method": "...", "params": {...}}
  -> {"id": N, "ok": true, "result": {...}} | {"id": N, "ok": false, "error": "..."}
Special: {"method": "host.hello"} is answered locally (proves the pipe works
even before the extension connects); everything else requires the extension.
"""
import asyncio
import json
import os
import sys

WS_PORT = int(os.environ.get("FF_NATIVE_WS_PORT", "8765"))

try:
    import websockets
except ImportError:
    print("native host needs the 'websockets' package: pip install websockets", file=sys.stderr)
    sys.exit(2)


TCP_PORT = int(os.environ.get("FF_NATIVE_TCP_PORT", "8767"))

BRIDGE_ACTIVE_MSG = (
    "another bridge holds this Firefox (1-session rule); "
    "stop it first"
)


class Host:
    def __init__(self) -> None:
        self.ext_ws = None
        self.ext_ready = asyncio.Event()
        self.seq = 0
        self.pending: dict[int, asyncio.Future] = {}
        self.loop = asyncio.get_event_loop()
        self.bridge_writer = None  # single active bridge (stdio or TCP)

    # ---- extension side (ws server) ----
    async def on_extension(self, ws):
        if self.ext_ws is not None:
            await ws.send(json.dumps({"id": 0, "ok": False, "error": "another extension connection already holds the session"}))
            await ws.close()
            return
        self.ext_ws = ws
        self.ext_ready.set()
        print("[ffmcp-host] extension connected", file=sys.stderr)
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                fut = self.pending.pop(msg.get("id"), None)
                if fut is not None and not fut.done():
                    fut.set_result(msg)
        finally:
            if self.ext_ws is ws:
                self.ext_ws = None
                self.ext_ready.clear()
            print("[ffmcp-host] extension disconnected", file=sys.stderr)

    # ---- bridge side (NDJSON stdio) ----
    async def serve_stdio(self):
        try:
            loop = asyncio.get_event_loop()
            reader = asyncio.StreamReader()
            await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
        except Exception as exc:
            print(f"[ffmcp-host] no stdio pipe ({exc}); use --standalone for service mode", file=sys.stderr)
            return
        if self.bridge_writer is not None:
            print("[ffmcp-host] refusing stdio bridge: " + BRIDGE_ACTIVE_MSG, file=sys.stderr)
            return
        self.bridge_writer = ("stdio", sys.stdout)
        while True:
            line = await reader.readline()
            if not line:
                break  # bridge went away; extension reconnects to the next host
            try:
                msg = json.loads(line.decode("utf-8"))
            except json.JSONDecodeError:
                continue
            asyncio.create_task(self.handle_bridge_msg(msg, self._reply_stdio))
        self.bridge_writer = None
        # stdin closed: terminate so a fresh spawned host can take over
        os._exit(0)

    def _reply_stdio(self, obj):
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

    async def handle_bridge_msg(self, msg, reply):
        mid = msg.get("id")
        method = msg.get("method", "")
        params = msg.get("params", {})
        if method == "host.hello":
            reply({
                "id": mid,
                "ok": True,
                "result": {
                    "host": "ffmcp-python/0.3.0",
                    "firefox_instances": list_firefox_instances(),
                },
            })
            return
        try:
            # 20s covers a full extension backoff cycle (max 10s) with margin.
            await asyncio.wait_for(self.ext_ready.wait(), timeout=20)
        except asyncio.TimeoutError:
            reply({"id": mid, "ok": False, "error": "extension not connected; load native/extension via about:debugging and keep it enabled"})
            return
        ws = self.ext_ws
        if ws is None:
            reply({"id": mid, "ok": False, "error": "extension not connected"})
            return
        fut: asyncio.Future = self.loop.create_future()
        self.pending[mid] = fut
        try:
            await ws.send(json.dumps({"id": mid, "method": method, "params": params}))
            res = await asyncio.wait_for(fut, timeout=15)
            reply(res if res.get("id") == mid else {"id": mid, "ok": False, "error": "protocol mismatch"})
        except asyncio.TimeoutError:
            self.pending.pop(mid, None)
            reply({"id": mid, "ok": False, "error": f"extension timeout on {method}"})

    # ---- bridge side (NDJSON over TCP, standalone/service mode) ----
    async def serve_tcp(self):
        async def on_bridge(reader, writer):
            peer = writer.get_extra_info("peername")
            if self.bridge_writer is not None:
                writer.write((json.dumps({"id": 0, "ok": False, "error": BRIDGE_ACTIVE_MSG}) + "\n").encode())
                await writer.drain()
                writer.close()
                print(f"[ffmcp-host] refused second bridge from {peer}", file=sys.stderr)
                return
            self.bridge_writer = ("tcp", writer)
            print(f"[ffmcp-host] bridge attached from {peer}", file=sys.stderr)
            try:
                while True:
                    line = await reader.readline()
                    if not line:
                        break
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except json.JSONDecodeError:
                        continue

                    def reply(obj, w=writer):
                        w.write((json.dumps(obj) + "\n").encode())

                    asyncio.create_task(self.handle_bridge_msg(msg, reply))
                    await asyncio.sleep(0)  # let reply flush ordering stay sane
            finally:
                if self.bridge_writer and self.bridge_writer[1] is writer:
                    self.bridge_writer = None
                try:
                    writer.close()
                except Exception:
                    pass
                print(f"[ffmcp-host] bridge detached ({peer})", file=sys.stderr)

        await asyncio.start_server(on_bridge, "127.0.0.1", TCP_PORT)
        print(f"[ffmcp-host] tcp bridges on 127.0.0.1:{TCP_PORT}", file=sys.stderr)

def list_firefox_instances():
    """Best-effort scan of running Firefox processes (pid + profile).

    Lets the operator see WHICH Firefox the extension socket may belong to
    when several instances run (lesson: silent writes to a hidden window).
    Never fails hard — returns [] when /proc is unavailable.
    """
    out = []
    try:
        import glob
        import re
        for pid in filter(str.isdigit, (p.split("/")[2] for p in glob.glob("/proc/[0-9]*"))):
            try:
                with open(f"/proc/{pid}/cmdline", "rb") as f:
                    raw = f.read().decode("utf-8", "replace")
            except (FileNotFoundError, PermissionError):
                continue
            if "firefox" not in raw.split("\x00")[0].split("/")[-1]:
                continue
            args = raw.split("\x00")
            # Skip child roles (contentproc, rdd, gpu, ...): only main
            # instances own a profile and can host the serving window.
            if any(a.startswith("-contentproc") or a in ("-rdd", "-gpu", "-utility", "-socket", "-plugin") for a in args):
                continue
            profile = None
            for i, a in enumerate(args):
                if a in ("-P", "--profile", "-profile") and i + 1 < len(args):
                    profile = args[i + 1]
                    break
            m = re.search(r"-profile\s+(\S+)", raw.replace("\x00", " "))
            if not profile and m:
                profile = m.group(1)
            if not profile:
                # No explicit profile flag: keep as "(default)" candidate;
                # launcher stubs are removed below via parenthood check.
                # (Lesson: dropping these caused a false-negative AMBIG
                # while the operator watched the wrong window.)
                profile = "(default)"
            try:
                with open(f"/proc/{pid}/stat") as f:
                    ppid = int(f.read().split()[3])
            except (FileNotFoundError, PermissionError, ValueError, IndexError):
                ppid = 0
            out.append({"pid": int(pid), "profile": profile, "ppid": ppid})
    except Exception:
        return []
    # Drop launcher stubs: a collected pid that is the parent of another
    # collected firefox main is a stub, not a browsing instance.
    parents = {e["ppid"] for e in out}
    out = [e for e in out if e["pid"] not in parents]
    return [{"pid": e["pid"], "profile": e["profile"]} for e in out]


async def main():
    standalone = "--standalone" in sys.argv
    host = Host()
    try:
        server = await websockets.serve(host.on_extension, "127.0.0.1", WS_PORT)
    except OSError:
        # Single-host model: the extension talks to exactly one host.
        # No traceback — print who holds the port so the operator can decide.
        print(
            f"[ffmcp-host] port 127.0.0.1:{WS_PORT} busy — another host is running "
            f"(check: ss -ltnp | grep {WS_PORT}). Stop it first; two bridges "
            f"cannot share one Firefox (same 1-session rule as Marionette).",
            file=sys.stderr,
        )
        sys.exit(3)
    async with server:
        print(f"[ffmcp-host] ws on 127.0.0.1:{WS_PORT}", file=sys.stderr)
        if standalone:
            # Service mode: no stdio owner; bridges attach over TCP.
            await host.serve_tcp()
            await asyncio.Event().wait()  # serve_tcp registers; run forever
        else:
            print("[ffmcp-host] stdio to bridge", file=sys.stderr)
            await host.serve_stdio()


if __name__ == "__main__":
    asyncio.run(main())
