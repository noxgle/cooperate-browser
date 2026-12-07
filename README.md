# Firefox shared-session MCP — multiple agents, one browser

The AI agent works in the **same** Firefox instance as the human user, on a dedicated test profile, without automation flags (`navigator.webdriver === false`). Since 2026-12-05 several MCP bridge processes (several agent sessions) can share that one Firefox concurrently; each session owns its own tab.

## Requirements

- Linux, Node.js ≥ 20.19, Python 3 + `websockets` (`pip install websockets`), `wmctrl`/`xprop` (window focus, optional).
- Separate **test profile** — the agent controls the attached profile (cookies, sessions). Never the main profile.
- Firefox ESR with the native extension installed (see below). Plain Release is invisible to the bridge by design.

## Verified environment

Tested on the developer host (2026-12-05/06), native backend with multiple concurrent MCP sessions:

| Component | Version / value |
|---|---|
| OS | Linux Mint 22.3 (Zena), Ubuntu `noble` base, kernel 6.8.0-151-generic, x86_64 |
| Node / npm | 20.20.2 / 10.8.2 (minimum: Node 20.19) |
| Python | 3.12.2 + `websockets` 15.0.1 |
| Firefox | ESR 153.8.0esr (manifest `strict_min_version: 128`; `install-esr.sh` defaults to 140.16.0) |
| geckodriver | 0.36.0 — only for the Marionette parity oracle |
| GUI focus | X11 `DISPLAY=:0` with `wmctrl` + `xprop` (optional; `--headless` works without X) |

Not tested: macOS, Windows, Wayland-only sessions without X11 compatibility. The bridge is Linux-only by design (process scan via `/proc`, host-side `wmctrl`/`xprop`). A plain Release Firefox may run alongside the test ESR — it is deliberately invisible to the bridge.

## Quick start (native backend — default)

```bash
npm install
npm run build
scripts/install-esr.sh install             # ESR + test profile + policies.json + extension 0.3.1
scripts/install-esr.sh status
~/.local/bin/firefox-esr --profile profiles/esr-shared &
FF_BACKEND=native npm run start            # MCP bridge on stdio
```

Or use the stack supervisor (starts Firefox, host and bridge; `Ctrl+C` stops the bridge):

```bash
scripts/stack.sh --backend native start
scripts/stack.sh --backend native status
scripts/stack.sh --backend native stop
```

The Python host is a **singleton**: the first bridge starts `native/host.py --standalone`, writes diagnostics to `logs/native-host.log` and records its PID in `logs/.native-host.lock`; later bridges attach over TCP `127.0.0.1:8767`. You do not need to start the host manually. To stop the shared host (disconnects ALL sessions): `scripts/stack.sh host-stop` — it locates the process by listening port even when the lockfile is stale.

Recovery if a client shows `[!] firefox-shared` while `host.py` is still running: an older bridge may have started the host with an inherited stderr pipe whose reader has since died, so the host accepts connections but never replies. Restart it with a durable log, then restart the MCP client session:

```bash
scripts/stack.sh host-stop
nohup python3 native/host.py --standalone >> logs/native-host.log 2>&1 &
echo $! > logs/.native-host.lock
```

## Multiple agent sessions (native only)

Register the SAME MCP entry in every client — no per-session configuration is needed:

```json
"firefox-shared": {
  "command": "node",
  "args": ["/path-to-repo/dist/src/index.js"],
  "env": {
    "SESSION_ID": "one-manual-1",
    "FF_PROFILE": "esr-shared",
    "MAX_SNAPSHOT_NODES": "80",
    "MAX_TEXT_CHARS": "15000",
    "FF_HEADLESS": "0"
  },
  "enabled": true
}
```

- `SESSION_ID` is a human label and **may repeat**. Each bridge process generates its own `bridgeId` (UUID), which is the real tab-ownership key.
- The extension keeps `bridgeId → tabId` in `browser.storage.session`, so ownership survives background-page restarts. The first session claims the human's unowned active tab; later sessions get fresh `about:blank` tabs.
- `browser_status` / `get_browser_state` show `sessionLabel`, `bridgeId`, `myTabId` and the list of attached `sessions`. Session logs get a `-<pid>` suffix so identical labels do not merge logs.
- A call with an explicit `tabId` owned by another session is refused; set `FF_ALLOW_CROSS_SESSION=1` in the **bridge env** (MCP config) to allow it.
- `launch_browser` is attach-first: if a matching ESR already runs, it returns `attached:true` instead of opening a second window.
- All extension traffic is serialized in the host; a long `wait_*` in one session delays the others. Parallel drivers/DevTools are outside the model.
- Full manual protocol: [`tests/scenarios/multi-session.md`](tests/scenarios/multi-session.md).

## Backend: Marionette vs Native

### Native (default; F1–F5 complete)
- No `--marionette`, no geckodriver, `navigator.webdriver === false`.
- WebExtension (MV2 persistent background) → Python WebSocket host → MCP bridge (NDJSON over TCP).
- **Multiple sessions** on one Firefox, one tab per session (see above).
- Limitations: synthetic input (`isTrusted=false`), no `about:` pages, visible-tab screenshots only.

### Marionette (regression oracle, single-session)
- Requires `firefox --marionette --marionette-port 2828` + `geckodriver --connect-existing --port 4444`.
- Full functionality (trusted input, native accessibility tree), used as the parity reference.
- Only ONE bridge per Firefox: a second WebDriver session gets `Session is already started`. Not suitable for multi-agent work.

```bash
# Marionette (manual):
firefox --marionette --marionette-port 2828 -P esr-shared &
geckodriver --connect-existing --marionette-port 2828 --port 4444 &
FF_BACKEND=marionette npm run start
```

## ESR installation (recommended)

`scripts/install-esr.sh install` is idempotent: user-local ESR under `~/apps` (no sudo), dedicated test profile, signatures-off pref, versioned XPI, `policies.json` force-install, headless native verification. No AMO needed.

Extension **0.3.1** adds the `storage` permission (per-session tab map). `scripts/pack-extension.py` bakes `FF_NATIVE_WS_PORT` (default `8765`) into `background.js`; a leftover `__WS_PORT__` placeholder means the extension will never connect. Repack/reinstall after changing the extension or port:

```bash
python3 scripts/pack-extension.py --out dist/ffmcp-native-esr.xpi
scripts/install-esr.sh install     # repacks + rewrites policies + verifies
# restart the ESR test browser so it picks up the new XPI
```

## Agent loop

`get_browser_state` → `list_tabs` → `open_tab`/`activate_tab` → `get_visible_text` → `find_elements` → `click`/`type`/`fill` → `wait_*` → verify.

Element UIDs live for one snapshot — after navigation, run `find_elements` again. Work in the tab returned as `myTabId`; passing another session's `tabId` is refused by default.

## Further reading

- [`AGENTS.md`](AGENTS.md) — OpenCode agent instructions and multi-session rules
- [`docs/agent-setup.md`](docs/agent-setup.md) — detailed MCP client setup
- [`native/README.md`](native/README.md) — native backend, host, limitations
- [`docs/native-plan.md`](docs/native-plan.md) — F0–F5 phases, decisions, multi-session design
- [`docs/limitations.md`](docs/limitations.md) — live limitations
- [`tests/scenarios/multi-session.md`](tests/scenarios/multi-session.md) — two-session manual test
- [`TODO.md`](TODO.md) — planned work
