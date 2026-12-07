#!/usr/bin/env python3
"""Host-level multi-session smoke test (no pytest, no browser needed).

Starts native/host.py --standalone on ephemeral ports, connects a fake
extension over WebSocket and TWO bridge clients over TCP with the SAME
SESSION_ID. Verifies:
  * per-client ids start at 1 and are translated back correctly,
  * both bridges are registered (distinct bridgeId ownership keys),
  * each request reaches the extension with its own bridgeId,
  * disconnecting one bridge releases its tab ownership,
  * the host survives the first bridge (shared session rule).
"""
import asyncio
import json
import os
import socket
import sys
import tempfile
from pathlib import Path

try:
    from websockets.asyncio.client import connect as ws_connect
except ImportError:  # websockets < 13
    from websockets.connect import connect as ws_connect

REPO = Path(__file__).resolve().parents[1]
HOST = REPO / "native" / "host.py"


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


async def wait_tcp(port, timeout=10):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        try:
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.close()
            await writer.wait_closed()
            return
        except OSError:
            await asyncio.sleep(0.1)
    raise RuntimeError(f"host did not listen on TCP {port}")


async def main():
    ws_port, tcp_port = free_port(), free_port()
    env = {
        **os.environ,
        "FF_NATIVE_WS_PORT": str(ws_port),
        "FF_NATIVE_TCP_PORT": str(tcp_port),
    }
    log = tempfile.NamedTemporaryFile(prefix="ffmcp-host-smoke-", suffix=".log", delete=False)
    releases = []

    async def fake_extension():
        async with ws_connect(f"ws://127.0.0.1:{ws_port}") as ws:
            await ws.send(json.dumps({"method": "session.map", "sessions": [
                {"bridgeId": "A", "tabId": "91", "url": "http://a/"},
                {"bridgeId": "B", "tabId": "92", "url": "http://b/"},
            ]}))
            async for raw in ws:
                msg = json.loads(raw)
                if msg.get("method") == "session.release":
                    releases.append(msg.get("params", {}).get("bridgeId"))
                    continue
                await ws.send(json.dumps({
                    "id": msg["id"],
                    "ok": True,
                    "result": {"echo": msg.get("params"), "tab": "tab-" + str(msg.get("params", {}).get("bridgeId"))},
                }))

    proc = await asyncio.create_subprocess_exec(
        sys.executable, str(HOST), "--standalone",
        env=env, stdout=log, stderr=asyncio.subprocess.STDOUT,
    )
    ext_task = None
    try:
        await wait_tcp(tcp_port)
        ext_task = asyncio.create_task(fake_extension())
        await asyncio.sleep(0.3)  # extension map push

        clients = []
        for _ in range(2):
            clients.append(await asyncio.open_connection("127.0.0.1", tcp_port))

        async def call(index, method):
            reader, writer = clients[index]
            writer.write((json.dumps({
                "id": 1,  # every client counts from 1
                "method": method,
                "params": {"bridgeId": ("A", "B")[index], "sessionId": "one-manual-1"},
            }) + "\n").encode())
            await writer.drain()
            return json.loads(await asyncio.wait_for(reader.readline(), 10))

        # Both hellos are concurrent: registration must not depend on order.
        hello_a, hello_b = await asyncio.gather(call(0, "host.hello"), call(1, "host.hello"))
        assert hello_a["id"] == 1 and hello_b["id"] == 1, "client ids must survive id translation"
        assert hello_b["result"]["extensionConnected"] is True
        owners = {s.get("bridgeId") for s in hello_b["result"]["sessions"]}
        assert {"A", "B"} <= owners, f"both bridges must be registered: {owners}"

        page_a, page_b = await asyncio.gather(call(0, "page.info"), call(1, "page.info"))
        assert page_a["result"]["tab"] == "tab-A", page_a
        assert page_b["result"]["tab"] == "tab-B", page_b
        print("PASS: two bridges, identical SESSION_ID, per-bridge request routing")

        # First bridge leaves: shared host and second bridge keep working.
        clients[0][1].close()
        await asyncio.sleep(0.3)
        still = await call(1, "host.hello")
        owners = {s.get("bridgeId") for s in still["result"]["sessions"]}
        assert "A" not in owners and "B" in owners, f"release failed: {owners}"
        assert "A" in releases, f"extension did not receive session.release: {releases}"
        print("PASS: first bridge detached; host + second bridge alive; tab released")
    finally:
        if ext_task:
            ext_task.cancel()
        proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), 5)
        except asyncio.TimeoutError:
            proc.kill()
        log.close()
        print(f"host log: {log.name}")


async def broken_stderr_scenario():
    """Regression: a host orphaned by a dead MCP client must still answer.

    The old code inherited the bridge's stderr pipe. When that client died,
    print() in on_bridge() raised BrokenPipeError BEFORE reading the request;
    the host stayed alive but every bridge got an empty reply ([!] in one).
    """
    ws_port, tcp_port = free_port(), free_port()
    env = {
        **os.environ,
        "FF_NATIVE_WS_PORT": str(ws_port),
        "FF_NATIVE_TCP_PORT": str(tcp_port),
    }
    read_fd, write_fd = os.pipe()
    proc = await asyncio.create_subprocess_exec(
        sys.executable, str(HOST), "--standalone",
        env=env,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=write_fd,
    )
    os.close(write_fd)
    os.close(read_fd)  # nobody will ever read the host's diagnostics
    try:
        await wait_tcp(tcp_port)
        reader, writer = await asyncio.open_connection("127.0.0.1", tcp_port)
        writer.write((json.dumps({
            "id": 7, "method": "host.hello",
            "params": {"sessionId": "orphan", "bridgeId": "orphan-1"},
        }) + "\n").encode())
        await writer.drain()
        line = await asyncio.wait_for(reader.readline(), 5)
        assert line, "host closed the connection instead of replying"
        reply = json.loads(line)
        assert reply["id"] == 7 and reply.get("ok") is True, reply
        print("PASS: host answers with a dead stderr pipe (no '[!]' bridge)")
        writer.close()
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), 5)
        except asyncio.TimeoutError:
            proc.kill()


if __name__ == "__main__":
    try:
        asyncio.run(main())
        asyncio.run(broken_stderr_scenario())
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
