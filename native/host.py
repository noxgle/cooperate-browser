#!/usr/bin/env python3
"""Native backend host (Python, stdlib + websockets).

Bridges two local hops the stock Firefox cannot do alone:

  MCP bridges (TS) --NDJSON TCP--> this host --ws 127.0.0.1--> extension

Why this shape: Native Messaging only allows extension -> host spawning,
so for bridge-initiated calls the extension dials OUT to a tiny ws server
here. ONE extension socket, MANY bridge clients: the host is a multiplexer,
so several agent sessions (several MCP bridge processes) can share ONE
Firefox. Each bridge sends its unique bridgeId; the extension owns a tab per
bridgeId. Requests are serialized before entering the extension socket.

Protocol (both hops): {"id": N, "method": "...", "params": {...}}
  -> {"id": N, "ok": true, "result": {...}} | {"id": N, "ok": false, "error": "..."}
The host rewrites client ids to its own global gid on the extension hop,
then translates replies back to the caller's id (clients all start at 1).
Special: {"method": "host.hello"} is answered locally (proves the pipe works
even before the extension connects); everything else requires the extension.
"""
import asyncio
import json
import os
import re
import sys
import uuid


def log(msg: str) -> None:
    """Diagnostics must never kill a handler.

    A detached host inherits the stub's stderr. When that MCP client exits,
    the pipe's read end disappears and print() raises BrokenPipeError. In the
    past this happened INSIDE on_bridge() before reading the first request,
    so every bridge got an empty reply and the MCP server showed as [!].
    """
    try:
        print(msg, file=sys.stderr)
    except (BrokenPipeError, OSError, ValueError):
        pass


WS_PORT = int(os.environ.get("FF_NATIVE_WS_PORT", "8765"))

try:
    import websockets
except ImportError:
    log("native host needs the 'websockets' package: pip install websockets")
    sys.exit(2)


TCP_PORT = int(os.environ.get("FF_NATIVE_TCP_PORT", "8767"))


class BridgeConn:
    """One attached MCP bridge (stdio or TCP)."""

    def __init__(self, token: str, writer, stdio: bool = False) -> None:
        self.token = token
        self.writer = writer
        self.stdio = stdio
        self.bridge_id = ""   # unique per bridge process (tab ownership key)
        self.label = ""       # SESSION_ID label from its MCP config
        self.last_activity = 0.0


class Host:
    def __init__(self) -> None:
        self.ext_ws = None
        self.ext_ready = asyncio.Event()
        self.ext_last_activity = 0.0
        self.seq = 0
        # gid -> (future, connection token, caller's local id)
        self.pending: dict[int, tuple] = {}
        self.loop = asyncio.get_event_loop()
        # Many bridges, one extension socket. Keyed by transport token.
        self.bridges: dict[str, BridgeConn] = {}
        # Latest session->tab map pushed by the extension.
        self.ext_sessions: dict[str, dict] = {}
        # Serialize ALL extension traffic: background uid counters, active
        # tab and dom state are shared across bridges.
        self.op_lock = asyncio.Lock()
        self.tcp_server = None

    # ---- extension side (ws server) ----
    async def on_extension(self, ws):
        # Newest-wins with idle guard: background pages get recreated by
        # Firefox (observed: new page every ~60s in containers), while the
        # dead page's socket can stay half-open server-side. A fresh dial
        # takes over ONLY if the current socket has been silent; an active
        # session is never stolen.
        if self.ext_ws is not None:
            idle_for = 0.0
            try:
                idle_for = self.loop.time() - self.ext_last_activity
            except Exception:
                idle_for = 0.0
            if idle_for < 15:
                await ws.send(json.dumps({"id": 0, "ok": False, "error": "another extension connection already holds the session"}))
                await ws.close()
                return
            log(f"[ffmcp-host] taking over from silent socket (idle {idle_for:.0f}s)")
            try:
                await self.ext_ws.close()
            except Exception:
                pass
            self.ext_ws = None
        self.ext_ws = ws
        self.ext_last_activity = self.loop.time()
        self.ext_ready.set()
        log("[ffmcp-host] extension connected")
        hb = asyncio.create_task(self._heartbeat(ws))
        try:
            async for raw in ws:
                self.ext_last_activity = self.loop.time()
                if isinstance(raw, bytes):
                    continue
                if isinstance(raw, str) and raw.startswith("hb:"):
                    continue  # heartbeat reply from extension
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                # Never trust the wire: a non-object (e.g. a bare JSON
                # string from a buggy peer) must not crash this handler —
                # that crash killed the socket every heartbeat cycle.
                if not isinstance(msg, dict):
                    log(f"[ffmcp-host] dropping non-object frame: {str(raw)[:80]}")
                    continue
                # Extension pushes its session->tab map on every mutation.
                # No id: informative frame, never a reply to a bridge call.
                if msg.get("method") == "session.map":
                    sessions = msg.get("sessions")
                    if isinstance(sessions, list):
                        self.ext_sessions = {
                            str(s.get("bridgeId")): s for s in sessions
                            if isinstance(s, dict) and s.get("bridgeId")
                        }
                    continue
                mid = msg.get("id")
                entry = self.pending.pop(mid, None) if isinstance(mid, int) else None
                if entry is not None:
                    fut = entry[0]
                    if not fut.done():
                        fut.set_result(msg)
        finally:
            hb.cancel()
            # A silent-socket takeover closes the OLD ws while the NEW one is
            # already serving: never clear readiness (or fail its replies).
            if self.ext_ws is ws:
                self.ext_ws = None
                self.ext_ready.clear()
            # Never leave a bridge waiting 15s after the socket dies: hand
            # every waiter a clean error translated back to its own id.
            for gid, (fut, _tok, _mid) in list(self.pending.items()):
                self.pending.pop(gid, None)
                if not fut.done():
                    fut.set_result({
                        "id": gid, "ok": False,
                        "error": "extension disconnected; retry after it reconnects",
                    })
            try:
                code = ws.close_code
            except Exception:
                code = "?"
            log(f"[ffmcp-host] extension disconnected (code={code})")

    async def _heartbeat(self, ws):
        # Application-level heartbeat (NOT websocket ping frames: background
        # pages under lifecycle pressure may miss protocol pings while still
        # running JS — data-channel heartbeat distinguishes dead peers from
        # throttled ones without killing the socket).
        n = 0
        # FF_HB_INTERVAL env exists for flap forensics (default 25s).
        interval = float(os.environ.get("FF_HB_INTERVAL", "25"))
        try:
            while True:
                await asyncio.sleep(interval)
                if self.ext_ws is not ws:
                    return
                n += 1
                try:
                    await asyncio.wait_for(ws.send(f"hb:{n}"), timeout=10)
                except Exception:
                    return
        except asyncio.CancelledError:
            pass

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
            log(f"[ffmcp-host] no stdio pipe ({exc}); use --standalone for service mode")
            return
        token = "stdio-" + uuid.uuid4().hex[:8]
        self.bridges[token] = BridgeConn(token, sys.stdout, stdio=True)
        log(f"[ffmcp-host] stdio bridge attached ({token})")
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
                if isinstance(msg, dict):
                    self.apply_identity(self.bridges.get(token), msg)
                    asyncio.create_task(self.handle_bridge_msg(token, msg, self._reply_stdio))
                continue
            if line == b"":
                break  # EOF: bridge went away cleanly
            if self.loop.time() - idle_since > 120 and os.getppid() == 1:
                log("[ffmcp-host] orphaned (ppid 1) and idle: exiting")
                break
        await self.release_bridge(token)
        # stdin closed: terminate so a fresh spawned host can take over
        os._exit(0)

    def _reply_stdio(self, obj):
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

    def _next_gid(self) -> int:
        self.seq += 1
        return self.seq

    def apply_identity(self, conn, msg) -> None:
        """Read session identity at frame arrival, not in the queued task."""
        if conn is None:
            return
        conn.last_activity = self.loop.time()
        params = msg.get("params") if isinstance(msg, dict) else None
        if isinstance(params, dict):
            bid = params.get("bridgeId")
            lab = params.get("sessionId")
            if isinstance(bid, str) and bid:
                conn.bridge_id = bid
            if isinstance(lab, str) and lab:
                conn.label = lab

    def connected_sessions(self) -> list:
        """Attached bridges + tab metadata pushed by the extension."""
        out = []
        for conn in self.bridges.values():
            info = dict(self.ext_sessions.get(conn.bridge_id, {}))
            info["bridgeId"] = conn.bridge_id
            info["label"] = conn.label
            out.append(info)
        return out

    async def release_bridge(self, token: str) -> None:
        """Drop a bridge; tell the extension to free its tab ownership."""
        conn = self.bridges.pop(token, None)
        bid = conn.bridge_id if conn else ""
        if not bid or any(c.bridge_id == bid for c in self.bridges.values()):
            return
        try:
            await asyncio.wait_for(self.ext_ready.wait(), timeout=2)
            if self.op_lock.locked():
                return  # another op owns the extension; skip best-effort release
            async with self.op_lock:
                ws = self.ext_ws
                if ws is not None:
                    await ws.send(json.dumps({
                        "id": self._next_gid(),
                        "method": "session.release",
                        "params": {"bridgeId": bid},
                    }))
        except Exception:
            pass  # best effort: a dead bridge must never break the others

    async def handle_bridge_msg(self, token, msg, reply):
        mid = msg.get("id")
        method = msg.get("method", "")
        params = msg.get("params", {})
        if not isinstance(params, dict):
            params = {}
        # Session identity comes from EVERY bridge request. bridgeId (unique
        # per bridge process) is the tab ownership key; label is cosmetic.
        self.apply_identity(self.bridges.get(token), msg)
        if method == "host.hello":
            reply({
                "id": mid,
                "ok": True,
                "result": {
                    "host": "ffmcp-python/0.5.0",
                    "firefox_instances": list_firefox_instances(),
                    "proc_visible": visible_pid_count(),
                    "extensionConnected": self.ext_ws is not None,
                    "sessions": self.connected_sessions(),
                },
            })
            return
        if method == "session.list":
            # Local answer from the pushed map; no extension round trip.
            reply({
                "id": mid, "ok": True,
                "result": {"sessions": self.connected_sessions()},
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
                ok_dir = dest.startswith("/tmp/") or dest.startswith("/shots/")
                if not ok_dir or dest in ("/tmp", "/tmp/", "/shots", "/shots/"):
                    raise ValueError("saveTo must be a file inside /tmp/ or /shots/")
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
        # Clients all count from 1, so never use their id on the shared
        # extension socket. Rewrite to a host-global gid and translate the
        # reply back to (connection, local id).
        gid = self._next_gid()
        fut: asyncio.Future = self.loop.create_future()
        self.pending[gid] = (fut, token, mid)
        try:
            async with self.op_lock:
                await ws.send(json.dumps({"id": gid, "method": method, "params": params}))
                res = await asyncio.wait_for(fut, timeout=15)
            if isinstance(res, dict):
                out = dict(res)
                out["id"] = mid
                reply(out)
            else:
                reply({"id": mid, "ok": False, "error": "protocol mismatch: non-object extension reply"})
        except asyncio.TimeoutError:
            self.pending.pop(gid, None)
            reply({"id": mid, "ok": False, "error": f"extension timeout on {method}"})
        except Exception as exc:
            self.pending.pop(gid, None)
            reply({"id": mid, "ok": False, "error": f"extension bridge error on {method}: {exc}"})

    # ---- bridge side (NDJSON over TCP, standalone/service mode) ----
    async def serve_tcp(self):
        async def on_bridge(reader, writer):
            peer = writer.get_extra_info("peername")
            token = "tcp-" + uuid.uuid4().hex[:8]
            conn = BridgeConn(token, writer)
            conn.last_activity = self.loop.time()
            self.bridges[token] = conn
            log(f"[ffmcp-host] bridge attached from {peer} ({token})")
            try:
                while True:
                    line = await reader.readline()
                    if not line:
                        break
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(msg, dict):
                        continue
                    self.apply_identity(conn, msg)

                    def reply(obj, w=writer):
                        w.write((json.dumps(obj) + "\n").encode())

                    asyncio.create_task(self.handle_bridge_msg(token, msg, reply))
                    await asyncio.sleep(0)  # let reply flush ordering stay sane
            finally:
                await self.release_bridge(token)
                try:
                    writer.close()
                except Exception:
                    pass
                log(f"[ffmcp-host] bridge detached ({peer})")

        self.tcp_server = await asyncio.start_server(
            on_bridge, "127.0.0.1", TCP_PORT, limit=Host.LINE_LIMIT,
        )
        log(f"[ffmcp-host] tcp bridges on 127.0.0.1:{TCP_PORT} (multi-session)")

def visible_pid_count():
    """How many PIDs can we see at all — sandbox detector (<20 = hidden /proc)."""
    try:
        import glob
        return sum(1 for p in glob.glob("/proc/[0-9]*") if p.split("/")[2].isdigit())
    except Exception:
        return 0


def _proc_binary(pid):
    """Install paths for a pid: (exe_path, argv0). Either may be None.
    NOTE: /proc/pid/exe resolves to firefox-bin for BOTH Release and ESR
    (the launcher execs into it) — exe alone NEVER distinguishes them.
    The install path does: .../firefox-esr/... vs .../firefox/..."""
    exe, argv0 = None, None
    try:
        exe = os.readlink(f"/proc/{pid}/exe")
    except (FileNotFoundError, PermissionError, OSError):
        pass
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            argv0 = f.read().decode("utf-8", "replace").split("\x00")[0] or None
    except (FileNotFoundError, PermissionError):
        pass
    return exe, argv0


def is_esr_binary(exe, argv0):
    """True when the install path marks ESR (.../firefox-esr/...),
    False for plain Release (.../firefox/...). Unknown -> None (fail-open:
    kept visible with binary 'unknown' instead of blinding the bridge)."""
    for p in (exe, argv0):
        if not p:
            continue
        pl = p.lower()
        if "esr" in pl:
            return True
        if "firefox" in pl:
            return False
    return None


def _display_binary(exe, argv0):
    """Human label: argv[0] basename (firefox-esr / firefox), else exe."""
    for p in (argv0, exe):
        if p and "/" in p or (p and p not in ("", "unknown")):
            base = p.split("/")[-1]
            if base:
                return base
    return "unknown"


def list_firefox_instances():
    """Best-effort scan of running Firefox ESR processes (pid + profile).

    Plain Release Firefox is INVISIBLE here by design: the bridge only
    shares the ESR session (FF_REQUIRE policy lives in the scan, not in
    per-op refusal). Each record carries the resolved binary name.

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
            if "firefox" not in raw.split("\x00")[0].split("/")[-1].lower():
                continue
            exe, argv0 = _proc_binary(pid)
            esr = is_esr_binary(exe, argv0)
            if esr is False:
                continue  # plain Release: invisible to the bridge
            binary = _display_binary(exe, argv0)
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
            out.append({"pid": int(pid), "profile": profile, "ppid": ppid,
                        "binary": binary})
    except Exception:
        return []
    # Drop launcher stubs: a collected pid that is the parent of another
    # collected firefox main is a stub, not a browsing instance.
    parents = {e["ppid"] for e in out}
    out = [e for e in out if e["pid"] not in parents]
    return [{"pid": e["pid"], "profile": e["profile"], "binary": e["binary"]} for e in out]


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

    # No pid: only unambiguous when a single ESR-owned window exists.
    # Release windows are invisible (wmctrl -lp pid cross-checked against
    # the ESR-only scan above) — never focused, never counted.
    esr_pids = {e["pid"] for e in list_firefox_instances()}
    wins = []
    for ln in (run("wmctrl", "-lp").stdout or "").splitlines():
        parts = ln.split(None, 4)
        if len(parts) < 4:
            continue
        wid, _desk, wpid = parts[0], parts[1], parts[2]
        try:
            owner = int(wpid)
        except ValueError:
            continue
        if owner in esr_pids:
            wins.append((wid, owner))
    if len(wins) == 1:
        run("wmctrl", "-i", "-a", wins[0][0])
        return {"window": wins[0][0], "pid": wins[0][1]}
    raise RuntimeError(f"cannot focus: {len(wins)} ESR windows, pass explicit pid")


async def main():
    standalone = "--standalone" in sys.argv
    host = Host()
    try:
        server = await websockets.serve(
            host.on_extension, "127.0.0.1", WS_PORT,
            max_size=Host.LINE_LIMIT,
            # No protocol ping timeouts: background pages under lifecycle
            # pressure may miss pings while alive; the app heartbeat above
            # is the liveness signal, and it never kills the socket.
            ping_interval=None,
            ping_timeout=None,
        )
    except OSError:
        # One host owns the extension socket; many bridges attach over TCP.
        # No traceback — print who holds the port so the operator can decide.
        log(
            f"[ffmcp-host] port 127.0.0.1:{WS_PORT} busy — another host already "
            f"serves this Firefox (check: ss -ltnp | grep {WS_PORT}). MCP bridges "
            f"should attach over TCP 127.0.0.1:{TCP_PORT}; do not spawn a second host.",
        )
        sys.exit(3)
    async with server:
        log(f"[ffmcp-host] ws on 127.0.0.1:{WS_PORT}")
        if standalone:
            # Service mode: no stdio owner; bridges attach over TCP.
            await host.serve_tcp()
            await asyncio.Event().wait()  # serve_tcp registers; run forever
        else:
            log("[ffmcp-host] stdio to bridge")
            await host.serve_stdio()


if __name__ == "__main__":
    asyncio.run(main())
