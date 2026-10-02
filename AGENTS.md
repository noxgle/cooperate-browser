# AGENTS.md — instructions for OpenCode agents

## What this project is

**firefox-shared-session-mcp** — a thin Model Context Protocol (MCP) bridge that lets an AI agent interact with a **shared, human-controlled** Firefox instance via two backends:

- **Marionette** (default): geckodriver + Selenium WebDriver (`--marionette`, `--connect-existing`).
- **Native**: browser extension (MV3) → Python WebSocket host → MCP bridge (no Marionette/geckodriver).

PoC / research stage. **NOT for production use.**

---

## Prerequisites

| Item | Required |
|---|---|
| OS | Linux (tested on Mint / Ubuntu) |
| Node.js | ≥ 20.19 |
| Python 3 | `websockets` pip package (for native backend) |
| Firefox | ESR 140+ (recommended) or Release |
| `npm` | for building and running the bridge |

---

## Quick start (Marionette backend)

```bash
# 1. Install dependencies
npm install

# 2. Start Firefox with Marionette on a test profile
firefox --marionette --marionette-port 2828 -P esr-shared &

# 3. Start geckodriver (connects to the already-running Firefox)
geckodriver --connect-existing --marionette-port 2828 --port 4444 &

# 4. Run the MCP bridge (foreground, stdio)
npm run start
```

The bridge exits with code 0 on `SIGINT` / `SIGTERM`; Firefox itself is never killed.

---

## Quick start (Native backend)

See [`native/README.md`](native/README.md) for full details.

```bash
# 1. Install the extension temporarily:
#    Firefox → about:debugging → This Firefox → Load Temporary Add-on
#    → select native/extension/manifest.json

# 2. Start with native backend:
FF_BACKEND=native npm run start
```

Or install ESR + extension permanently:

```bash
scripts/install-esr.sh install   # user-local, no sudo, headless-verified
firefox-esr --profile profiles/esr-shared &
FF_BACKEND=native npm run start
```

---

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `FF_BACKEND` | `native` | `marionette` or `native` |
| `GECKODRIVER_URL` | `http://127.0.0.1:4444` | geckodriver WebSocket URL (Marionette only) |
| `MARIONETTE_PORT` | `2828` | Firefox Marionette port |
| `FF_PROFILE` | `esr-shared` | Firefox profile name or path |
| `FF_AGENT_PROFILE` | _(deprecated)_ | Same as `FF_PROFILE` |
| `SESSION_ID` | `poc-<ISO>` | Session identifier (used in logs) |
| `ACTION_DELAY_MS` | `120` | Delay (ms) between actions |
| `DEFAULT_TIMEOUT_MS` | `10000` | Default wait timeout (ms) |
| `MAX_TEXT_CHARS` | `6000` | Max characters in visible-text snapshots |
| `MAX_SNAPSHOT_NODES` | `150` | Max nodes in accessibility tree snapshots |
| `SESSION_LOG_PATH` | `logs/session-<id>.jsonl` | Path for session-event log |
| `FF_NATIVE_PYTHON` | `python3` | Python executable for native backend |
| `FF_NATIVE_WS_PORT` | `8765` | WebSocket port (extension ↔ host) |
| `FF_NATIVE_TCP_PORT` | `8767` | TCP bridge port (persistent host) |
| `FF_HEADLESS` | `0` | `launch_browser` spawns `--headless` (GUI default) |
| `FF_AUTO_LAUNCH` | `1` | Auto-open firefox-esr when none runs (`0` disables) |

---

## MCP tool categories (as registered by the bridge)

| Module | Tools | Purpose |
|---|---|---|
| `browser.ts` | `browser_status`, `launch_browser` | Check connection, backend info, profile match, launch new Firefox |
| `tabs.ts` | `list_tabs`, `get_active_tab`, `activate_tab`, `open_tab`, `close_tab` | Tab management |
| `navigation.ts` | `navigate`, `reload`, `go_back`, `go_forward` | Navigation |
| `page.ts` | `get_page_info`, `get_visible_text`, `get_accessibility_tree` | Page content inspection |
| `elements.ts` | `find_elements` | Locate DOM/ARIA elements (returns short-lived UIDs) |
| `interaction.ts` | `click`, `type`, `fill`, `press_key`, `scroll` | User-like interaction |
| `screenshot.ts` | `screenshot` | Capture page screenshot (PNG, JPEG, saveTo) |
| `waits.ts` | `wait_for_navigation`, `wait_for_element`, `wait_for_dom_change` | Synchronization |
| _(native-only)_ | _(none)_ | `listDownloads` (intended for future Backend interface) |

---

## Agent operating rules

1. **Never use the main browser profile.** Always use a dedicated test profile (e.g. `esr-shared`).
2. **ESR-only session.** The bridge sees only `firefox-esr` — plain Release Firefox is invisible (scan, focus, auto-launch all ignore it). When no ESR runs, the bridge auto-opens it on first use, never at client boot (`FF_AUTO_LAUNCH=0` disables).
3. **One instance at a time.** A second running Firefox blocks agent writes. Read-only access may still work. Check `browser_status` for `instanceAmbiguous`.
3. **UIDs are ephemeral.** Element UIDs expire after navigation/DOM change — always re-run `find_elements` after navigating.
4. **No secrets in logs.** The bridge writes to `SESSION_LOG_PATH`; never pass credentials through it.
5. **Native backend limitations:**
   - Input is synthetic JS events (`isTrusted=false`); cannot type into native widgets.
   - No `about:` pages, no system pages (match patterns exclude them).
   - Only visible-tab screenshots.
6. **Always verify.** After an action, confirm by reading back state (`get_page_info`, `get_visible_text`, etc.).

---

## Project structure

```
├── src/
│   ├── index.ts           # Entry point, stdio transport, SIGINT handling
│   ├── config.ts          # Env-driven configuration (BridgeConfig)
│   ├── firefox/
│   │   ├── connection.ts  # Geckodriver connection, lockfile, stale session recovery
│   │   ├── contexts.ts    # Tab/window context management
│   │   ├── actions.ts     # Element actions (click, type, fill, key, scroll)
│   │   ├── inspection.ts  # Page info, visible text, accessibility snapshot
│   │   ├── screenshots.ts # Screenshot capture (PNG base64)
│   │   ├── waits.ts       # Synchronization primitives
│   │   └── backends/
│   │       ├── backend.ts       # Backend interface (all tools)
│   │       ├── index.ts       # Backend factory (FF_BACKEND)
│   │       ├── context.ts     # Backend singleton (getBackend, getConfig)
│   │       ├── marionette.ts  # MarionetteBackend (selenium-webdriver)
│   │       ├── native.ts      # NativeBackend (extension + Python host)
│   │       └── native-host.ts # NativeHostClient (TCP + spawned stdio)
│   ├── mcp/
│   │   ├── server.ts      # MCP server factory + logToolEvent
│   │   └── tools/
│   │       ├── _helpers.ts    # Utility helpers
│   │       ├── browser.ts     # browser_status, launch_browser
│   │       ├── tabs.ts        # list/activate/open/close tabs
│   │       ├── navigation.ts  # navigate, reload, go_back, go_forward
│   │       ├── page.ts        # get_page_info, text, snapshot
│   │       ├── elements.ts    # find_elements
│   │       ├── interaction.ts # click, type, fill, key, scroll
│   │       ├── screenshot.ts  # screenshot (PNG/JPEG/saveTo)
│   │       └── waits.ts       # wait_for_* primitives
│   └── metrics/
│       └── session-log.ts # Session event logging (JSONL, secret redaction)
├── native/
│   ├── host.py            # Python WebSocket host (standalone + spawn modes)
│   ├── extension/
│   │   ├── manifest.json  # MV3 manifest (tabs, windows, webNavigation, scripting, downloads)
│   │   └── background.js  # Extension background (all APIs)
│   └── README.md
├── scripts/
│   ├── stack.sh           # Start/stop/status (Firefox + host/geckodriver + bridge)
│   ├── install-esr.sh     # Install Firefox ESR user-local (policies.json + XPI)
│   ├── pack-extension.py  # Pack native extension
│   └── session-report.ts  # Session log reporter
├── tests/
│   ├── *.test.ts          # Vitest unit tests (21 tests)
│   ├── fixture/           # HTML test fixtures (form.html, login.html, dashboard.html)
│   ├── scenarios/         # Manual scenario docs (research, form, handoff, restart, dashboard)
│   ├── parity/            # Parity test suite (marionette vs native)
│   ├── *.manual.md        # Manual test protocols (persistence, shared-session)
│   └── validation-data/   # JSON validation traces
├── docs/
│   ├── native-plan.md     # F0–F5 development phases, decisions, status
│   ├── limitations.md     # Live limitations (normative)
│   ├── research.md        # Research notes
│   └── validation-report.md # Validation results (Recommendation A)
├── profiles/              # Firefox profiles (esr-shared, poc-shared)
├── logs/                  # Session logs, stack PIDs, lockfiles
├── AGENTS.md              # Agent instructions (this file)
├── README.md              # Quick start guide
├── TODO.md                # Completed + future work
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

---

## Build & test

```bash
npm run build          # tsc -p tsconfig.json
npm test               # vitest run (21 tests)
npm run typecheck      # tsc --noEmit
```

---

## Useful commands

```bash
# Start/stop/status (native backend by default)
scripts/stack.sh start
scripts/stack.sh stop
scripts/stack.sh status

# Marionette backend
scripts/stack.sh --backend marionette start

# ESR installation
scripts/install-esr.sh install
scripts/install-esr.sh status
scripts/install-esr.sh uninstall

# Session report
npm run session-report

# Run agent (stdio mode)
npm run start
```

---

## Further documentation

- [`README.md`](README.md) — Quick start guide
- [`native/README.md`](native/README.md) — Native backend details
- [`docs/native-plan.md`](docs/native-plan.md) — Development phases (F0–F5)
- [`docs/limitations.md`](docs/limitations.md) — Known limitations (normative)
- [`docs/research.md`](docs/research.md) — Research notes
- [`docs/validation-report.md`](docs/validation-report.md) — Validation results
- [`prompt.md`](prompt.md) — Original requirements
- [`tests/scenarios/`](tests/scenarios/) — Manual test scenarios
