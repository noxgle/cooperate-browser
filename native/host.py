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
import re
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
    # asyncio caps one NDJSON line at 64KB by default — base64 screenshots
    # (shot.save) are megabytes. Same limit exists on start_server readers
    # and the websockets extension channel. Keep all three above any sane
    # screenshot (shot.save additionally refuses >25MB itself).
    LINE_LIMIT = 64 * 1024 * 1024

    async def serve_stdio(self):
        try:
            loop = asyncio.get_event_loop()
            reader = asyncio.StreamReader(limit=self.LINE_LIMIT)
            await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
        except Exception as exc:
            print(f"[ffmcp-host] no stdio pipe ({exc}); use --standalone for service mode", file=sys.stderr)
            return
        if self.bridge_writer is not None:
            print("[ffmcp-host] refusing stdio bridge: " + BRIDGE_ACTIVE_MSG, file=sys.stderr)
            return
        self.bridge_writer = ("stdio", sys.stdout)
        idle_since = self.loop.time()
        while True:
            # Orphan reap: a stdio host whose bridge died WITHOUT closing
            # stdin (terminal-held, killed parent) would squat port 8765
            # forever, causing cascades of "extension not connected".
            # Reparented-to-init (ppid 1) + idle bridge = safe to exit.
            # (--standalone is exempt: stack pidfiles own its lifecycle.)
            try:
                line = await asyncio.wait_for(reader.readline(), timeout=5)
            except asyncio.TimeoutError:
                line = None  # no traffic, not EOF: run orphan check below
            if line:
                idle_since = self.loop.time()
                try:
                    msg = json.loads(line.decode("utf-8"))
                except json.JSONDecodeError:
                    continue
                asyncio.create_task(self.handle_bridge_msg(msg, self._reply_stdio))
                continue
            if line == b"":
                break  # EOF: bridge went away cleanly
            if self.loop.time() - idle_since > 120 and os.getppid() == 1:
                print("[ffmcp-host] orphaned (ppid 1) and idle: exiting", file=sys.stderr)
                break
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
                    "host": "ffmcp-python/0.4.0",
                    "firefox_instances": list_firefox_instances(),
                    "proc_visible": visible_pid_count(),
                },
            })
            return
        if method == "shot.save":
            # Chunk-limited MCP clients (e.g. one) cannot swallow base64
            # screenshots: persist to /tmp and return the path; the agent
            # reads the file with its own file tools, outside MCP chunks.
            try:
                import base64 as _b64
                raw_path = str(params.get("path", ""))
                dest = os.path.realpath(raw_path)
                if not dest.startswith("/tmp/") or dest in ("/tmp", "/tmp/"):
                    raise ValueError("saveTo must be a file inside /tmp/")
                os.makedirs(os.path.dirname(dest) or "/tmp", exist_ok=True)
                data = _b64.b64decode(params.get("base64", ""), validate=True)
                if len(data) > 25 * 1024 * 1024:
                    raise ValueError("screenshot too large (>25MB)")
                with open(dest, "wb") as f:
                    f.write(data)
                reply({"id": mid, "ok": True, "result": {"savedTo": dest, "bytes": len(data)}})
            except (ValueError, OSError) as exc:
                reply({"id": mid, "ok": False, "error": f"shot.save refused: {exc}"})
            return
        if method == "ui.focus":
            # Host-side X11 action: raise the serving window so the operator
            # SEES what the agent does. Never fails the caller hard — the
            # bridge treats focus errors as best-effort warnings.
            try:
                reply({"id": mid, "ok": True, "result": focus_firefox_window(params.get("pid"))})
            except RuntimeError as exc:
                reply({"id": mid, "ok": False, "error": str(exc)})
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

        await asyncio.start_server(on_bridge, "127.0.0.1", TCP_PORT, limit=Host.LINE_LIMIT)
        print(f"[ffmcp-host] tcp bridges on 127.0.0.1:{TCP_PORT}", file=sys.stderr)

def visible_pid_count():
    """How many PIDs can we see at all — sandbox detector (<20 = hidden /proc)."""
    try:
        import glob
        return sum(1 for p in glob.glob("/proc/[0-9]*") if p.split("/")[2].isdigit())
    except Exception:
        return 0


def list_firefox_instances():
    """Best-effort scan of running Firefox processes (pid + profile).

    Lets the operator see WHICH Firefox the extension socket may belong to
    when several instances run (lesson: silent writes to a hidden window).
    Never fails hard — returns [] when /proc is unavailable.
    """
    out = []
    try:
        import glob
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


def focus_firefox_window(pid=None):
    """Raise a Firefox window so the operator SEES what the agent does.

    pid: focus a window owned by this Firefox PID (from list_firefox_instances).
    Without pid: focus the single Firefox window when exactly one exists.
    Returns {"window": "0x..."} or raises RuntimeError with a clear reason.
    Headless / no X -> clean error (caller must treat as non-fatal).
    """
    import shutil
    import subprocess

    if shutil.which("wmctrl") is None or shutil.which("xprop") is None:
        raise RuntimeError("wmctrl/xprop missing (no X tools to raise windows)")
    if not os.environ.get("DISPLAY"):
        raise RuntimeError("no DISPLAY (headless, nothing to raise)")

    def run(*args):
        try:
            return subprocess.run(list(args), capture_output=True, text=True, timeout=10)
        except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
            raise RuntimeError(f"X tool failed: {exc}")

    if pid is not None:
        wanted = int(pid)
        ids = (run("wmctrl", "-l").stdout or "").splitlines()
        for line in ids:
            parts = line.split(None, 3)
            if not parts:
                continue
            wid = parts[0]
            prop = run("xprop", "-id", wid, "_NET_WM_PID").stdout or ""
            m = re.search(r"=\s*(\d+)", prop)
            if m and int(m.group(1)) == wanted:
                run("wmctrl", "-i", "-a", wid)
                return {"window": wid, "pid": wanted}
        raise RuntimeError(f"no visible window owned by firefox pid {wanted}")

    # No pid: only unambiguous when a single Firefox window exists.
    wins = [ln.split(None, 3)[0] for ln in (run("wmctrl", "-l").stdout or "").splitlines()
            if "firefox" in ln.lower() or "mozilla" in ln.lower()]
    if len(wins) == 1:
        run("wmctrl", "-i", "-a", wins[0])
        return {"window": wins[0], "pid": None}
    raise RuntimeError(f"cannot focus: {len(wins)} firefox windows, pass explicit pid")


async def main():
    standalone = "--standalone" in sys.argv
    host = Host()
    try:
        server = await websockets.serve(host.on_extension, "127.0.0.1", WS_PORT, max_size=Host.LINE_LIMIT)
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
