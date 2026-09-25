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


class Host:
    def __init__(self) -> None:
        self.ext_ws = None
        self.ext_ready = asyncio.Event()
        self.seq = 0
        self.pending: dict[int, asyncio.Future] = {}
        self.loop = asyncio.get_event_loop()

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
        loop = asyncio.get_event_loop()
        reader = asyncio.StreamReader()
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
        while True:
            line = await reader.readline()
            if not line:
                break  # bridge went away; exit so a fresh host can start
            try:
                msg = json.loads(line.decode("utf-8"))
            except json.JSONDecodeError:
                continue
            asyncio.create_task(self.handle_bridge_msg(msg))
        # stdin closed: terminate; extension reconnects to the next host
        os._exit(0)

    async def handle_bridge_msg(self, msg):
        mid = msg.get("id")
        method = msg.get("method", "")
        params = msg.get("params", {})
        if method == "host.hello":
            self.reply({"id": mid, "ok": True, "result": {"host": "ffmcp-python/0.1.0"}})
            return
        try:
            # 20s covers a full extension backoff cycle (max 10s) with margin.
            await asyncio.wait_for(self.ext_ready.wait(), timeout=20)
        except asyncio.TimeoutError:
            self.reply({"id": mid, "ok": False, "error": "extension not connected; load native/extension via about:debugging and keep it enabled"})
            return
        ws = self.ext_ws
        if ws is None:
            self.reply({"id": mid, "ok": False, "error": "extension not connected"})
            return
        fut: asyncio.Future = self.loop.create_future()
        self.pending[mid] = fut
        try:
            await ws.send(json.dumps({"id": mid, "method": method, "params": params}))
            res = await asyncio.wait_for(fut, timeout=15)
            self.reply(res if res.get("id") == mid else {"id": mid, "ok": False, "error": "protocol mismatch"})
        except asyncio.TimeoutError:
            self.pending.pop(mid, None)
            self.reply({"id": mid, "ok": False, "error": f"extension timeout on {method}"})

    def reply(self, obj):
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


async def main():
    host = Host()
    async with websockets.serve(host.on_extension, "127.0.0.1", WS_PORT):
        print(f"[ffmcp-host] ws on 127.0.0.1:{WS_PORT}, stdio to bridge", file=sys.stderr)
        await host.serve_stdio()


if __name__ == "__main__":
    asyncio.run(main())
