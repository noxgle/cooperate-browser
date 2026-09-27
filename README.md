# Firefox shared-session MCP — start from scratch

The AI agent works in the **same** Firefox instance as the human user, on a standard profile, without automation flags (`navigator.webdriver === false`).

## Requirements

- Linux, Node.js ≥ 20.19, Python 3 + `websockets` (`pip install websockets`), curl, `wmctrl`/`xprop` (window focus, optional).
- Separate **test profile** — the agent controls the attached profile (cookies, sessions). Never the main profile.

## Quick start

```bash
# 1. Install dependencies
npm install

# 2. Start Firefox with Marionette (default backend)
firefox --marionette --marionette-port 2828 -P esr-shared &

# 3. Start geckodriver
geckodriver --connect-existing --marionette-port 2828 --port 4444 &

# 4. Start the MCP bridge
npm run start
```

Or use the `stack.sh` script:

```bash
scripts/stack.sh start
scripts/stack.sh stop
scripts/stack.sh status
```

## Backend: Marionette vs Native

### Marionette (default, regression oracle)
- Requires `--marionette` and geckodriver (`--connect-existing`).
- Full functionality: trusted input, full accessibility tree, all operations.
- Used as a reference point (parity) for Native.

### Native (F1–F5 complete, production-ready)
- No `--marionette`, no geckodriver, `navigator.webdriver === false`.
- WebExtension (MV3) → Python WebSocket host → MCP bridge.
- Parity 12/12 with Marionette (tabs, nav, page, interaction, waits, screenshot, downloads).
- **Limitations:** synthetic input (`isTrusted=false`), no `about:` pages, visible-tab screenshots only.

```bash
# Start native:
FF_BACKEND=native npm run start
# OR
scripts/stack.sh --backend native start
```

## ESR Installation (recommended)

```bash
scripts/install-esr.sh install   # Firefox ESR user-local (~/apps, no sudo)
scripts/install-esr.sh status    # everything OK?
firefox-esr --profile profiles/esr-shared &
FF_BACKEND=native npm run start
```

The script downloads ESR 140.16.0 (SHA256-verified), creates profile `profiles/esr-shared`, installs the extension via `policies.json` (force_install). No AMO, no signatures, fully automated.

## Agent (MCP config) — pełna instrukcja: [`docs/agent-setup.md`](docs/agent-setup.md)

MCP entry (stdio, spawns its own bridge):
```json
{
  "mcpServers": {
    "firefox-shared": {
      "command": "node",
      "args": ["/path-to-repo/dist/src/index.js"],
      "env": {
        "SESSION_ID": "work-1",
        "FF_PROFILE": "esr-shared",
        "MAX_SNAPSHOT_NODES": "80",
        "MAX_TEXT_CHARS": "3000"
      }
    }
  }
}
```

## Agent loop

`get_browser_state` → `list_tabs` → `activate_tab` → `get_visible_text` → `find_elements` → `click`/`type`/`fill` → `wait_*` → verify.

Element UIDs live for one snapshot — after navigation, run `find_elements` again.

## Further reading

- [`AGENTS.md`](AGENTS.md) — OpenCode agent instructions
- [`native/README.md`](native/README.md) — native backend, host, limitations
- [`docs/native-plan.md`](docs/native-plan.md) — F0–F5 phases, decisions
- [`docs/limitations.md`](docs/limitations.md) — live limitations
- [`docs/validation-report.md`](docs/validation-report.md) — validation results
- [`tests/scenarios/`](tests/scenarios/) — validation scenarios
- [`TODO.md`](TODO.md) — planned work
