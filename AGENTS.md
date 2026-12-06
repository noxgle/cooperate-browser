# AGENTS.md — instructions for OpenCode agents

## What this project is

**firefox-shared-session-mcp** — a thin Model Context Protocol (MCP) bridge that lets an AI agent interact with a **shared, human-controlled** Firefox instance via two backends:

- **Native** (default): browser extension (MV2 persistent background) → Python WebSocket host → MCP bridge (no Marionette/geckodriver). Several MCP bridges can share one Firefox; one tab per session.
- **Marionette** (regression oracle, single-session): geckodriver + Selenium WebDriver (`--marionette`, `--connect-existing`).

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

Verified host (2026-12-05/06): Linux Mint 22.3 / Ubuntu `noble`, kernel 6.8 x86_64, Node 20.20.2, Python 3.12.2 + websockets 15.0.1, Firefox ESR 153.8.0esr, geckodriver 0.36.0, X11 `:0` + `wmctrl`/`xprop`. See [`README.md`](README.md#verified-environment) for the full table and untested platforms (macOS/Windows/Wayland-only).

---

## Quick start (Native backend — default)

See [`native/README.md`](native/README.md) for full details.

```bash
npm install && npm run build
scripts/install-esr.sh install   # user-local ESR + extension 0.3.1, headless-verified
~/.local/bin/firefox-esr --profile profiles/esr-shared &
FF_BACKEND=native npm run start  # MCP bridge on stdio
```

Or use the supervisor (starts Firefox + singleton host + bridge):

```bash
scripts/stack.sh --backend native start
scripts/stack.sh --backend native status
scripts/stack.sh host-stop       # stops the SHARED host — disconnects all sessions
```

Dev-only alternative: load `native/extension/manifest.json` via `about:debugging → Load Temporary Add-on`. The Python host is auto-started by the first bridge; no manual step needed.

When repacking the extension, `scripts/pack-extension.py` bakes `FF_NATIVE_WS_PORT` (default 8765) into `background.js`. A leftover `__WS_PORT__` placeholder means the extension never connects. Bump the manifest version when reinstalling so Firefox picks up the new XPI.

---

## Quick start (Marionette backend — single session only)

```bash
firefox --marionette --marionette-port 2828 -P esr-shared &
geckodriver --connect-existing --marionette-port 2828 --port 4444 &
FF_BACKEND=marionette npm run start
```

Second WebDriver session on the same geckodriver gets `Session is already started`. The bridge exits with code 0 on `SIGINT` / `SIGTERM`; Firefox itself is never killed.

---

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `FF_BACKEND` | `native` | `marionette` or `native` |
| `GECKODRIVER_URL` | `http://127.0.0.1:4444` | geckodriver WebSocket URL (Marionette only) |
| `MARIONETTE_PORT` | `2828` | Firefox Marionette port |
| `FF_PROFILE` | `esr-shared` | Firefox profile name or path |
| `FF_AGENT_PROFILE` | _(deprecated)_ | Same as `FF_PROFILE` |
| `SESSION_ID` | `poc-<ISO>` | Human label for logs/status; MAY repeat across sessions (tab ownership uses the per-process `bridgeId`) |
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
| `FF_ALLOW_CROSS_SESSION` | `0` | Bridge env only. `1` allows an agent to target a tab owned by another session. Default: refused. |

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
| _(native-only)_ | `listDownloads` | Recent downloads from the shared profile (no Marionette equivalent) |

---

## Agent operating rules

1. **Never use the main browser profile.** Always use a dedicated test profile (e.g. `esr-shared`).
2. **ESR-only session.** The bridge sees only `firefox-esr` — plain Release Firefox is invisible (scan, focus, auto-launch all ignore it). When no ESR runs, the bridge auto-opens it on first use, never at client boot (`FF_AUTO_LAUNCH=0` disables).
3. **One Firefox process at a time.** A second running Firefox blocks agent writes. Read-only access may still work. Check `browser_status` for `instanceAmbiguous`. Many *agent sessions* are fine — see below.
4. **One tab per agent session.** Every bridge process gets a unique `bridgeId`; the extension binds it to its own tab. `SESSION_ID` is only a human label and may repeat. `browser_status` shows `bridgeId`, `myTabId` and all `sessions`.
5. **UIDs are ephemeral.** Element UIDs expire after navigation/DOM change — always re-run `find_elements` after navigating.
6. **No secrets in logs.** The bridge writes to `SESSION_LOG_PATH`; never pass credentials through it. The path gets a `-<pid>` suffix so sessions sharing one `SESSION_ID` do not mix logs.
7. **Native backend limitations:**
   - Input is synthetic JS events (`isTrusted=false`); cannot type into native widgets.
   - No `about:` pages, no system pages (match patterns exclude them).
   - Only visible-tab screenshots.
8. **Always verify.** After an action, confirm by reading back state (`get_page_info`, `get_visible_text`, etc.).

---

## Wiele sesji agentów na jednej przeglądarce (native)

Kilka procesów mostka MCP (kilku klientów/agentów) współdzieli **jednego** Firefoxa:

- Pierwszy mostek uruchamia singletona `python3 native/host.py --standalone` i zapisuje jego PID w `logs/.native-host.lock`; kolejne podłączają się po TCP `127.0.0.1:8767`. Nie trzeba uruchamiać hosta ręcznie ani wpisywać unikalnego `SESSION_ID`.
- `SESSION_ID` z konfiguracji MCP to tylko etykieta (może być identyczna we wszystkich sesjach). Unikalny klucz własności karty to `bridgeId` generowany per proces mostka.
- Rozszerzenie mapuje `bridgeId → tabId` w `browser.storage.session` (z fallbackiem na `local`), więc mapa przetrwa recreate background page. Pierwsza sesja przejmuje wolną aktywną kartę człowieka; następne dostają własne `about:blank`.
- host szereguje cały ruch do rozszerzenia jednym `asyncio.Lock` i tłumaczy ID żądań (każdy klient liczy od 1).
- `screenshot` aktywuje własną kartę sesji przed `captureVisibleTab`.
- Jawne wskazanie `tabId` należącego do innej sesji jest odrzucane; wyłącznik `FF_ALLOW_CROSS_SESSION=1` ustawia się w **env mostka** (konfiguracja MCP), nie w shellu agenta.
- `launch_browser` jest attach-first: jeśli pasujący profil ESR już działa, zwraca `attached:true` zamiast otwierać nowe okno.
- Zatrzymanie współdzielonego hosta: `scripts/stack.sh host-stop` (odłącza wszystkie sesje). Zwykły `scripts/stack.sh stop` gasi tylko to, co sam uruchomił.

Marionette pozostaje **jednosyjny** (geckodriver trzyma jeden WebDriver session) — używany jako oracle parity, nie do pracy wielu agentów.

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
