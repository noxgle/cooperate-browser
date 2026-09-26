# Validation Report — Firefox Shared-Session MCP PoC

Date: 2026-09-24. Stack: Firefox 156.0.1, geckodriver 0.36.0, Node 20.20.2, selenium-webdriver 4.x, MCP SDK 1.x, agent `one` 0.1.41 (headless `one run`).
Method: automated live runs headless on an isolated `--marionette` profile (13/13 + 13/13) AND live runs on a real GUI profile `poc-shared` driven by an autonomous `one` agent: research, form, human handoff (manual edit detected), login persistence across 3 full quit+restart cycles. Metrics in `docs/validation-data/` (5 JSON files).

## 1. What Works (Specifics)

- Attach to a **running** Firefox: `firefox --marionette` + `geckodriver --connect-existing --marionette-port 2828` + `GECKODRIVER_URL=… npm start`. No second browser process, no temporary profile.
- `browser_status`, `get_browser_state` (connection/windows/tabs/active/URL/title), `list_tabs`, `get_active_tab`, `activate_tab`, `open_tab`, `close_tab` — green in `scripts/e2e-live.mjs`, including reading pre-existing tabs.
- `navigate`, `reload`, `go_back`, `go_forward` — green live, with conscious UID invalidation after navigation.
- `get_page_info`, `get_visible_text` (129 character sample from example.com, truncating works), `get_accessibility_tree` in `dom-aria-adapter` mode (2 nodes on example.com) — green.
- `find_elements(css #q/#go/h1)`, `click` (with scroll+script fallback), `type` (keyboard events, `clearFirst`), `fill` (input/change events), `press_key(Tab)`, `scroll` (page/element/direction) — green in `scripts/e2e-interaction.mjs` on `tests/fixture/form.html`, including effect verification (`hello:test-query`).
- `screenshot` PNG base64 of the current tab (17,838 bytes on example.com) — green.
- `wait_for_navigation` (readyState), `wait_for_element` (located+visible+fresh UID), `wait_for_dom_change` (concurrent toggle — green after order fix: wait must start before mutation).
- Stale-element guard: stale UID after re-snapshot rejected with hint `call find_elements again` — green live.
- 24 MCP tools registered (full prompt.md set + `get_browser_state` + 3 waits).
- Unit: `npm test` — 7 files / 15 green tests (driver mocks + redaction + registry + waits).
- Live profile `poc-shared` through autonomous agent `one`: `get_browser_state`/`list_tabs` saw manual tabs (Wikipedia/Allegro), `activate_tab` + read Allegro, form `open_tab → type → fill → click → verify hello:test-query` fully autonomous.
- Human-agent handoff: human added `-human` to the field, agent after re-inspection reported `test-query-human`, filled `#notes=handoff-ok` and continued — 0 restarts.
- Login persistence 3/3: full quit + start `firefox --marionette -P poc-shared` + fresh `geckodriver --connect-existing` → `Logged in as: test` marker preserved every time, zero cookie copying (fixture localStorage on `:8901`).
- `scripts/stack.sh` (start/stop/status, autodownload geckodriver v0.36.0, `--register-mcp`, profile directories instead of `-P`) — full cycle start→E2E→stop tested.
- Dead session self-repair: lockfile `logs/.bridge-session-*.json` + DELETE + retry — proven by `one` runs in sequence without restarting geckodriver (kills only own session after dead PID, never evicts live owner).

## 2. What Does Not Work / Not Automatically Proven

- Full 3-transfer protocol from `tests/shared-session.manual.md` proven in x1 variant (edit→detection→continuation); full x3 transfers remains a protocol to replay.
- Dashboard/restart-login verified on fixture localStorage (zero risk for real credentials); services with short sessions or device-check require separate verification with a test account.
- `get_accessibility_tree` is intentionally a limited adapter (action selectors, 300-node limit), not a native accessibility tree.
- `wait_for_dom_change` sees `innerHTML` mutations (length + first 512 characters); changes purely on canvas/WebGL or micro-mutations outside the fingerprint window may be missed.
- Pages blocking synthetic events/scripts (some `about:`, PDF, hard CSP) may refuse `fill`/snapshot — PoC does not work around this with hacks.

## 3. Firefox Limits (Remote Agent/BiDi/profile Architecture)

- Without `--marionette` there is nothing to attach to — a normally-started Firefox requires a restart with the flag. This is the only hard startup requirement. Additionally, `-P <nonexistent-profile>` blocks start in Profile Manager (Marionette doesn't listen) — `stack.sh` uses `--profile` directories that Firefox creates automatically.
- One bridge per instance; a second WebDriver session gets `Session is already started` (observed: two `one` instances, sequential runs after session leak). Dead sessions (SIGKILL of MCP host without DELETE) are cleaned by the lockfile mechanism (see section 1); a living owner is refused with a clear error, never evicted.
- Profile lock: the same profile cannot be opened in two processes. `--connect-existing` bypasses this because it doesn't create a process — but the operator cannot concurrently open `firefox -P same` a second time.
- No native accessibility tree on this path (hence the adapter + explicit `mode`/`note` in the response).
- Browser UI (parent process) control requires `--allow-system-access` (FF 138+) and is out of scope by design.

## 4. Observed Stability

- Headless live: `e2e-live` 13/13 steps OK (~40–375 ms/step locally); `e2e-interaction` 13/13 OK after one test fix (wait must start before mutation — test protocol error, not bridge error).
- Live profile: research + form + handoff + restart 3/3 through `one` — bridge errors: 0; the only `screenshot` error was a `one` client chunk limit, not a bridge issue.
- Unit: 15/15 stable, including timeout-path `wait_for_dom_change`.
- Firefox restarts during runs (beyond the planned 3 quits of the persistence test): 0. Resyncs requiring restart: 0. The only desync in the test was the intended stale-UID (handled with hint).
- Retries were not needed; pacing `ACTION_DELAY_MS=30–120 ms` was sufficient. No random sleeps.
- Observed `one` 0.1.41 client limits (not the bridge): `RuntimeError: Event loop is closed` when closing `one run` with a false exit code despite task completion.

## 5. Shared Human-Agent Workflow (Does It Work on One Session?)

- Technically YES for the control layer: the bridge sees existing tabs, operates on the specified tab, requires re-inspection after changes, and the user can take over mouse/keyboard at any time without breaking the WebDriver session.
- Automatic proof: opening existing + new tabs, reading after navigation, toggle→wait→stale→re-inspect, scroll — all on one instance without restart.
- Manual proof (executed 2026-09-24): human opened tabs and logged into "the session" manually, agent (`one`) recognized foreign tabs, read them, filled the form, detected manual field edit after re-inspection and continued; restart x3 with preserved login. 0 workarounds, 0 forks.

## 6. Further Development Cost

- **Small:** tool presets, `remote.prefs.recommended=false`, full 3-handoff, real test login, BiDi-events instead of DOM polling in waits.
- **Medium:** selective BiDi-event reach (true streaming instead of DOM polling), better snapshot (frames, more ARIA roles), reconnect/lock for multiple clients, harder Fission/iframe tests.
- **Large:** only if manual validation reveals hard blocks (unstable inputs on key services, systematic conflicts with human user input, browser UI control requirement) — then patches/fork.

## 7. Technical Recommendation

**A. Existing Firefox + MCP bridge is sufficient** — at PoC level and for several more days of daily use on a test profile.

Justification from tests, not assumptions: `connect-existing` works on current Firefox 156 without a fork; all 24 tools passed live headless; autonomous agent (`one`) executed research, form, and handoff on live GUI profile; login survived 3 full restarts; dead sessions cleaned by lockfile-recovery. The only found boundaries (the `--marionette` flag, adapter instead of AX-tree, snapshot-scoped UID, 1 session per instance, `one` client limits) are explicit, documented in `docs/limitations.md`, and do not require browser modification. **B/C/D have no justification based on collected evidence.** Definition of Done from `prompt.md` (19 points) fully realized on the test profile.
