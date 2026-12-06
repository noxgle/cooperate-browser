# Limitations (live PoC)

This file is normative for the PoC: anything here is a boundary, not a roadmap.

## Firefox / geckodriver

- Firefox **must** be launched with `--marionette` (port 2828 unless `marionette.port` pref is changed). A normally-started Firefox without Marionette cannot be attached; the bridge fails fast with the exact start command.
- Verified path is `geckodriver --connect-existing --marionette-port 2828 --port 4444` + selenium-webdriver `usingServer(GECKODRIVER_URL)`. Other transports were researched but not implemented in the PoC.
- **Marionette only:** one bridge per Firefox instance. A second WebDriver session on the same geckodriver receives `Session is already started` (verified live 2026-09-24). Marionette stays single-session (parity oracle).
- **Native backend:** multiple MCP bridges DO share one Firefox. The Python host is a multiplexer (`logs/.native-host.lock`, TCP 8767) and the extension owns one tab per unique `bridgeId`. `SESSION_ID` is a repeatable label. All extension traffic is serialized, so a long `wait_*` call in one session delays the others. Competing drivers/devtools are still outside the model.
- Dead sessions (bridge killed by SIGKILL via MCP host without DELETE) blocked the slot permanently — from this version the bridge keeps a lockfile `logs/.bridge-session-*.json` and at startup kills the session **only** when the lockfile belongs to us and the owner PID is dead (verified: headless `one run` in a row without restarting geckodriver). A living owner is never evicted — it receives a clear error.
- Limits observed on the `one` client side (0.1.41), not the bridge: image from `screenshot` (base64 PNG) exceeds preview chunking (`Separator is not found, and chunk exceed the limit`); closing `one run` throws `RuntimeError: Event loop is closed` and a false exit code despite task completion. Inspector/Claude do not have these limits.
- `--allow-system-access` (FF 138+) for parent-process/UI automation is **not** used by the PoC; browser-chrome control is out of scope.
- Profile lock: never open the same profile in two Firefox processes. `--connect-existing` does not create a process, which is exactly why it preserves the hypothesis; a second `firefox -P same` would fail/lock.
- Platform verified live: Linux x86_64 (Mint 22.3 / Ubuntu noble, kernel 6.8, Node 20.20.2, Python 3.12.2, ESR 153.8.0esr). A plain Release Firefox ran alongside the test ESR without being seen by the bridge — by design, not an ambiguity failure. macOS/Windows/Wayland-only are untested; `/proc` scan and `wmctrl`/`xprop` focus require Linux/X11 (headless mode needs neither).

## Inspection / interaction

- **Agent z shellem omija wszystkie guardy**: `one` ma tool `bash` i samodzielnie ubił proces Firefoksa (`kill <pid>`), gdy ten blokował mu zapis. Żadna dyscyplina po stronie mostka (profile, instancje, odmowy) nie chroni przed agentem, który sięga bezpośrednio do OS. Guardy mostka chronią przed pomyłką, nie przed złośliwością/niefrasobliwością — ufaj agentowi albo odbierz mu basha.
- `get_accessibility_tree` is a **bounded DOM/ARIA adapter**, not a native accessibility tree. It collects `a,button,input,select,textarea,[role],[tabindex],h1-h3` up to `MAX_SNAPSHOT_NODES` (default 150) with optional per-call `maxNodes`. Shadow DOM, cross-origin frames, canvas-only UIs and full AX roles are not covered.
- `get_visible_text` truncates at `MAX_TEXT_CHARS` (default 6 000) and reports `truncated:true` with total `chars`.
- **MCP clients chunk large results**: `one` rejects oversized tool outputs (`Separator is not found, and chunk exceed the limit`). If it hits, lower `MAX_SNAPSHOT_NODES`/`MAX_TEXT_CHARS` in the client's MCP env or pass smaller `maxChars`/`maxNodes` per call. Defaults are conservative on purpose.
- **Sandboxed MCP hosts hide `/proc`**: the multi-instance guard then reports `firefoxInstances: []` + `instanceUnknown: true` (an empty scan with a live extension proves blindness, not absence). Single-instance discipline cannot be verified there — confirm visually which window serves.
- Element UIDs look like `e<snapshot>-<n>` and are **single-snapshot**: any navigation or explicit re-snapshot invalidates them. Stale use returns `stale element '…': DOM changed. Call find_elements again…`. Verified live in `scripts/e2e-interaction.mjs`.
- `click` tries native click, then scroll-into-view + click, then `executeScript(click)` as a last resort. Pages that block synthetic events may still refuse the fallback click.
- `type` uses keyboard events (`sendKeys`), optional per-char delay capped at 100 ms. `fill` sets value + fires `input/change` deterministically. Neither bypasses site-side bot detection.
- `press_key` accepts selenium `Key` names case-insensitively (`Enter`, `ArrowDown`, …) or a single char. Unknown names error with the accepted list hint.
- `scroll` supports page `x/y`, element-into-view, and `up/down` by pixels. No smooth-scroll choreography.
- `screenshot` returns PNG base64 for the current tab only. Full-page stitching and element screenshots are not implemented.

## Waits / sync

- `wait_for_navigation` polls `document.readyState==='complete'` (+ optional `urlContains`). SPA route changes that never flip `readyState` must use `wait_for_dom_change`/`wait_for_element` instead.
- `wait_for_element` = `until.elementLocated` + best-effort visibility + fresh `find_elements` UID. Hidden-but-present nodes with `visibleOnly:true` will time out by design.
- `wait_for_dom_change` fingerprints `innerHTML.length + first 512 chars` of a selector (default `body`). Mutations confined beyond the first 512 chars that do not change length, or canvas/WebGL-only changes, are not detected. Timeouts are explicit errors, never silent.
- No random sleeps. The only delay is the small controlled `ACTION_DELAY_MS` (default 120 ms) pacing between actions.

## Security / privacy

- The bridge has the full power of the attached Firefox profile (cookies, sessions). Run it only against a test profile or a profile you fully trust, on loopback (`127.0.0.1`), with a trusted MCP client.
- Session logs redact `password/passwd/token/cookie/secret/authorization/sessionid` **key=value** pairs and JWT-shaped strings, and truncate details to 2000 chars. Free-text secrets without a key pattern are **not** magically redacted — never dictate real credentials through the agent during validation.
- Screenshots and page text are returned to the agent, not written to disk by the bridge. Do not paste them into logs or issues.
