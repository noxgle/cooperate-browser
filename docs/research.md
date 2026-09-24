# Research: Firefox shared-session automation (Phase 0 gate)

Date: 2026-09-24. Environment verified: Firefox 156.0, geckodriver 0.36.0, Node 20.20.2, selenium-webdriver 4.x, @modelcontextprotocol/sdk 1.x.

## Sources (no API guessing)

- `firefox-source-docs.mozilla.org/testing/geckodriver/Flags.html`: `--connect-existing` attaches geckodriver to an existing Firefox instead of launching one; that Firefox must have Marionette enabled via `--marionette` (default port 2828, overridable with `--marionette-port`); `--websocket-port` (default 9222) is the BiDi port; `--allow-system-access` (FF 138+) gates parent-process/UI control.
- Selenium docs (`selenium.dev/documentation/webdriver/`): WebDriver Classic is the stable HTTP path; WebDriver BiDi adds a WebSocket for event streaming and is the cross-browser CDP replacement; JS bindings use `Builder().forBrowser('firefox').usingServer(url)` plus `By/until/Key/actions`.
- `github.com/mozilla/firefox-devtools-mcp`: official Mozilla MCP server uses Selenium WebDriver under the hood, supports `--connect-existing --marionette-port 2828`, `--profile-path`, and tool presets (`slim/basic/developer/...`); confirms the Selenium+geckodriver stack as the endorsed route.

## Verified live (this repo, headless PoC profile)

- `firefox --no-remote --marionette --profile /tmp/ff-poc-profile --headless about:blank` listens on `127.0.0.1:2828`.
- `/tmp/geckodriver --connect-existing --marionette-port 2828 --port 4444` listens on `127.0.0.1:4444` and attaches without launching a new Firefox.
- `scripts/e2e-live.mjs` (all green): connect → `list_tabs` sees pre-existing tabs → `open_tab(https://example.com/)` → wait nav → page info/text/snapshot → `find h1` → activate/navigate/reload/back/forward → screenshot → wait element.
- `scripts/e2e-interaction.mjs` on `tests/fixture/form.html` (all green): navigate → find → `type` (keyboard events) → `fill` → `press_key(Tab)` → `click(Go)` → DOM verify → concurrent `wait_for_dom_change` + toggle click → stale-UID rejection → re-inspect finds new node → scroll down/top.
- MCP registry check: 24 tools registered (full prompt.md set + `get_browser_state` + 3 waits).

## Decision gate: PASS (option A path)

Selected: **WebDriver Classic via geckodriver `--connect-existing` using selenium-webdriver JS**, with `webSocketUrl:true` capability so BiDi is available when needed. Reasons:

1. Directly answers the research question: attaches to the same instance/profile, exposes existing tabs as window handles, preserves logins in the profile.
2. Stable, documented, TypeScript-friendly; no custom protocol, no Firefox fork, no browser-embedded control plane.
3. Same stack the official Mozilla MCP server uses, so the PoC stays on the endorsed path.
4. Fallback ladder is clear: Classic covers tabs/navigation/input/screenshot today; BiDi can be adopted incrementally for event streaming without changing the MCP surface.

Alternatives rejected for the PoC: raw Marionette TCP client (no events, weak TS SDK), direct BiDi WebSocket hand-rolled client (more code, less stability gain), separate agent profile (violates the hypothesis), Firefox patches/fork (out of scope until a blocker proves them necessary).

## Confirmed capabilities → PoC mapping

| Need | Mechanism | PoC tool |
|---|---|---|
| attach to running Firefox | `geckodriver --connect-existing --marionette-port 2828` | `browser_status`, `get_browser_state` |
| existing tabs | `getAllWindowHandles/getWindowHandle/switchTo().window()` | `list_tabs`, `get_active_tab`, `activate_tab` |
| new/close tab | `switchTo().newWindow('tab')`, `close()` | `open_tab`, `close_tab` |
| navigate/history | `get()`, `navigate().refresh/back/forward` | `navigate`, `reload`, `go_back`, `go_forward` |
| read state | `getCurrentUrl/getTitle/executeScript(readyState/innerText)` | `get_page_info`, `get_visible_text` |
| actionable nodes | bounded `querySelectorAll` DOM/ARIA adapter | `get_accessibility_tree`, `find_elements` |
| input | `click/sendKeys/Key/actions/executeScript(click/input events)` | `click`, `type`, `fill`, `press_key`, `scroll` |
| screenshot | `takeScreenshot()` PNG base64 | `screenshot` |
| waits | `until.elementLocated/elementIsVisible` + bounded `innerHTML` polling | `wait_for_navigation`, `wait_for_element`, `wait_for_dom_change` |
| metrics | local JSONL, redacted | `logs/*.jsonl`, `scripts/session-report.ts` |

## Known limits (tracked in `docs/limitations.md`)

- Firefox must be started with `--marionette`; stock launches without it are not attachable.
- One operator-owned bridge per Firefox; concurrent BiDi/automation clients can conflict.
- No native Firefox accessibility tree over this path — PoC uses an explicitly limited DOM/ARIA adapter.
- Element UIDs are snapshot-scoped; navigation/DOM change invalidates them by design (verified live).
- `data:` URLs and some privileged pages restrict script execution; PoC prefers `http(s)/about:blank/file` + local fixtures for tests.
- Profile lock: two Firefox processes cannot share one profile; `--connect-existing` avoids a second process, but the operator must not open the same profile twice.
- Headless PoC profile was used for automated verification; real-profile + manual-handoff validation remains a manual step (`tests/shared-session.manual.md`, `tests/persistence.manual.md`).
