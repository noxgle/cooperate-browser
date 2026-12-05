# F0: Native control plane — feasibility gate (branch `poc/native-control-plane`)

Date: 2026-09-24. Question: can the MCP tool surface be served on a **normal**
Firefox (no `--marionette`, no geckodriver, `navigator.webdriver === false`)
without forking Firefox?

## Verdict: CONDITIONAL GO

- **F1–F3 + F5 (tabs, navigation, read, waits, screenshots, downloads): GO**
  via a signed/self-hosted WebExtension (MV3) + Native Messaging host (Python).
  All needed APIs exist in stock Firefox and leave page fingerprint untouched.
- **F4 (click/fill/type/scroll): GO WITH DOCUMENTED LIMITS.**
  `chrome.debugger` (the only extension route to trusted CDP input) is
  **not implemented** in Firefox — Bugzilla 1316741, status NEW, 9 years open,
  "DevTools has currently no plans to enable this API".
  So native input = synthetic JS events via `scripting.executeScript`
  (works for ordinary forms; detectable by sophisticated bot detection;
  no true hover/focus semantics; no `about:` pages).
  **Trusted widget-level input still requires Marionette (fallback) or a fork.**
  This was the pre-accepted F0 outcome; no hacky workaround will be attempted.

## Capability matrix (sources: MDN, Extension Workshop, Bugzilla 1316741)

| Tool | Stock extension API | Fingerprint effect | Verdict |
|---|---|---|---|
| `list_windows/list_tabs` | `windows.getAll`, `tabs.query` (+`tabs` perm) | none | GO |
| `get_active_tab` | `tabs.query({active:true})` | none | GO |
| `activate_tab` | `tabs.update(id,{active:true})` + `windows.update(focused)` | none | GO |
| `open_tab/close_tab` | `tabs.create/remove` | none | GO |
| `navigate/reload/go_back/go_forward` | `tabs.update({url})/reload/goBack/goForward` | none | GO |
| `get_page_info` | `tabs.get` (url/title) | none | GO |
| `get_visible_text` | `scripting.executeScript` (innerText) | content script injected (page-visible only via DOM side effects we cause) | GO |
| `get_accessibility_tree` | same DOM/ARIA adapter as PoC (no native AX API for extensions) | same as above | GO (same limits) |
| `find_elements` | `scripting.executeScript` (querySelector) | same as above | GO |
| `click/fill/type` | synthetic `el.click()/sendKeys-via-value+bubbling` | `isTrusted=false` | GO WITH LIMITS |
| `press_key` | synthetic KeyboardEvent | `isTrusted=false` | GO WITH LIMITS |
| `scroll` | `window.scrollTo/scrollIntoView` via scripting | none observable | GO |
| `wait_for_navigation` | `webNavigation.onCompleted/onHistoryStateUpdated` events | none | GO (better than polling) |
| `wait_for_element/dom_change` | content-script MutationObserver + messaging | none | GO |
| `screenshot` | `tabs.captureVisibleTab` (needs `<all_urls>` or host perm) | none | GO (visible tab only) |
| `downloads` | `downloads` API | none | GO (F5) |
| trusted mouse/keyboard | `chrome.debugger` — NOT in Firefox | n/a | **NO (fork or Marionette fallback)** |
| `about:`/system pages | match patterns exclude them | n/a | NO (documented) |

## Install / distribution path (no flags, no fork)

1. Extension: MV3, permissions `tabs`, `windows`, `webNavigation`,
   `scripting`, `downloads`, `nativeMessaging` + host permissions
   (`<all_urls>` preferred for PoC; narrow later). Signed via AMO
   (self-hosted signed channel) for permanent install on Release;
   `about:debugging` temporary install for dev loop.
2. Native host: Python stdio JSON (Native Messaging framing: u32 length +
   UTF-8 JSON), manifest in `~/.mozilla/native-messaging-hosts/ffmcp.json`
   pointing at the venv/python script. Host speaks the same Backend
   protocol as the MCP bridge subprocess boundary.
3. MCP bridge selects backend via `FF_BACKEND=native|marionette`
   (default `marionette` until F5 parity passes; `native` requires the
   extension+host installed, otherwise fail-fast with setup instructions).

## F1 status (2026-09-24): DONE, parity 4/4 live

`list/get/activate/open/close` work natively end-to-end (TS→host→ws→extension→
`tabs` API) with identical semantics to Marionette, proven by
`FF_PARITY_BACKENDS=marionette,native PARITY_LIVE=1 npx vitest run tests/parity`
(4/4). Two spike fixes worth remembering: extension_pages CSP must allow
`connect-src ws://127.0.0.1:8765` (else the socket silently never opens), and
`tabs.open` must await `onUpdated(status=complete)` to match `driver.get`
semantics. Dev install was scripted via `driver.installAddon` (temporary);
production path = AMO signing (see `native/README.md`).

## F2 status (2026-09-24): DONE, parity 6/6 live

`nav.go/reload/back/forward` via `tabs.update/reload/goBack/goForward`.
Semantics fix required: history ops must await `onUpdated(complete)` like
`driver.navigate().back()` blocks — without it `goBack` reads a stale URL
(caught by parity, fixed in extension). Non-http(s) `nav.go` is refused
explicitly. Parity suite now covers F1+F2 on both backends (6/6 live).

## F3 status (2026-09-24): DONE, parity 8/8 live

`page.info/text/snapshot` via `tabs.get` + `scripting.executeScript`
(pure funcs, args-passed limits). Snapshot reuses the PoC DOM/ARIA adapter
selector set, so node shape matches Marionette; UID assignment + snapshot
generation live in TS (`NativeBackend.snapshotGen`, bumped on snapshot and
every tab/navigation op — parity with `contexts.bumpSnapshot`). Restricted
pages (no host perm, e.g. `about:blank`) degrade gracefully to empty text /
`readyState: unknown` instead of throwing. Parity suite covers F1–F3 (8/8).

## F4 status (2026-09-24): DONE, parity 10/10 live

`dom.find/act/get` + `page.scroll` via content scripting with synthetic
events (focus + mouseover/down/up/click, native value setter + input/change,
KeyboardEvent trio, programmatic Tab focus stepping). UID addressing via
`data-ffmcp-uid` stamped at find time; TS registry enforces single-snapshot
validity with the same stale message as Marionette.
Real bug caught by parity: per-find UID indexing collided across finds
(#q and #go both `e2-0`, clicks landing on the wrong node) — fixed with a
background-side global UID sequence. Parity suite covers F1–F4 (10/10 live).
F0 limits stand: `isTrusted=false`, no `about:` pages, Tab stepping is
emulated. Port-8901 scare during testing turned out to be stale-profile
cruft, not a Firefox restriction (verified clean: 8901 works).

## F5 status (2026-09-24): DONE, parity 12/12 live — MIGRATION COMPLETE (F1–F5)

`wait.nav` (event-driven `webNavigation` + immediate-state fast path),
`wait.element`/`wait.dom` (bounded extension-side polling),
`shot.capture` (`tabs.captureVisibleTab`, visible tab only),
`dl.list` (`downloads.search`, native-only — no WebDriver equivalent in PoC).
Parity suite covers F1–F5: **12/12 live on marionette+native**.
Remaining native-only surface (`listDownloads`) is intentionally outside the
shared `Backend` interface until a Marionette equivalent exists or the
interface is extended by decision.

## Primary acceptance test (2026-09-25): PASS 10/10

Plain Firefox via `web-ext run` (no `--marionette`, no geckodriver, test
profile), temporary extension install, human opened tabs + logged in manually
(fixture), agent connected natively and executed list/read/find/fill,
human took over, agent re-read the changed state (`Zalogowany jako` marker
intact). **Page-asserted `navigator.webdriver === false`** with normal UA.
Full trace in `docs/validation-data/native-acceptance.json`.
Debug lessons: `"windows"` is not a Firefox permission (manifest warning);
background can sit `Stopped` until Inspect starts it; bridge-spawned hosts
need fast extension retry (0.5s) + 20s host wait or the cycles keep missing.
Remaining production gap: AMO signing for permanent install (dev uses
`about:debugging`/web-ext temporary install, vanishing on restart).

## Robustness (2026-09-25): persistent host + clean 1-session rule

Per-call spawned hosts created a rendezvous problem (extension backoff vs
short-lived hosts) and orphan hosts squatted port 8765 after kills, causing
cascades of misleading "extension not connected" errors. Fixed by design:
- `host.py --standalone`: service mode, no stdio owner, plus TCP NDJSON
  bridge port 127.0.0.1:8767. Bind conflicts exit(3) with a clean message.
- `NativeHostClient`: tries TCP first (persistent host), falls back to
  spawned stdio child. Host-level refusals (`id: 0`) fail fast with the
  server's message instead of a generic "connection closed".
- Exactly one bridge at a time is enforced with a clear error
  ("another bridge holds this Firefox (1-session rule)"), never a steal.
- Verified: idle 180s + call green, parity 6/6 native, MCP bridge smoke
  (`scripts/smoke-native.mjs`, `backend: native`), second-bridge rejection
  message green. Extension alarms keepalive stays as second line of defense.
- DevOps lesson: never `pkill -f` a pattern present in your own shell
  cmdline (it suicides); use the `[b]racket` trick.
- Multi-instance guard (lesson from a live mix-up: writes landed in a
  hidden test window while the operator watched another): `host.hello`
  reports `/proc`-scanned main Firefox instances (pid+profile, children
  excluded, default-profile instances included via parenthood check —
  filtering them caused a false-negative AMBIG);
  `browser_status`/`NativeBackend.status()` lists them and sets
  `instanceAmbiguous` with an `xprop _NET_WM_PID` hint when >1 runs.
  Verified live: 1 clean, 2-3 flagged. (Glob `[0-9]` single-digit trap
  included in lessons.)
- Same-instance discipline (operator: "agent opens THE SAME one"):
  mutating tools are REFUSED while ambiguous (reads stay open);
  `ui.focus` (host-side wmctrl/xprop) raises the serving window
  best-effort after open/activate/navigate, silent headless.
  Refusal message verified live with pids/profiles.
- Orphan-host self-reaping: stdio hosts reparented to init (ppid 1) with
  120s bridge silence exit themselves instead of squatting port 8765
  forever (`--standalone` exempt, stack-owned). This was the true cause
  behind most "extension not connected" cascades — not background death:
  the extension redials fine whenever the port is actually free.

## ESR daily-driver installer (2026-09-25): DONE, verified end-to-end

`scripts/install-esr.sh` (user-local `~/apps`, no sudo, idempotent):
ESR 140.16.0 SHA256-verified → test profile + signatures-off user.js →
versioned XPI → `policies.json` force-install → headless verify (native
backend sees tabs, extension connected). **No AMO needed on this path.**
Install-script lessons: newer ESR ships `.tar.xz` (probe both); `head -1`
in `set -euo pipefail` dies by SIGPIPE (use `grep -m1`/python, no pipes);
CRLF in SHA256SUMS breaks `$` anchors; `set -e` + `| head` masks real RCs
(always capture the callee's exit code, not the pager's).

## Tool wiring + stack native mode + launch_browser (2026-09-25): DONE

- MCP tools run on the injected `Backend` (`context.ts` singleton,
  `FF_BACKEND` hard selection, default `native`, no hybrid/fallback);
  `browser_status`/`get_browser_state` report the backend name.
- `stack.sh --backend native|marionette` supervises Firefox + host/bridge
  (or geckodriver) under pidfiles, with a profile/binary version guard
  (ESR refuses Release-touched profiles).
- `launch_browser`: the agent opens its own plain Firefox on a test
  profile (main/locked refused, no shutdown tool by design), verified
  live ("Bermudy" case).
- Single-instance discipline + multi-instance guard + orphan reaping
  as documented above. `npm test` 21/21, typecheck clean.

## Fork distribution Tier-1 (2026-09-27): LIVE (release published, installed from it)

- Release `tandem-esr-140.16.0` in `noxgle/cooperate-firefox-esr`
  (tarball + `.sha256`, provenance inside).
- Runner egress to Mozilla hit a wall (all 3 mirrors refused in <1s on
  Actions, fine locally) → first release seeded manually with the IDENTICAL
  steps (download → SHA256 → repack + provenance → `gh release upload`).
  Workflow keeps mirror-fallback for future runs; if egress persists,
  seeding stays manual (documented, 10 min).
- Proven: `install-esr.sh` pulled the fork tarball (SHA OK), extracted a
  working ESR 140.16.0, wrote profile/XPI/policies. Live-extension verify
  deferred once (port held by operator's live host — correctly refused,
  not forced).

- Fork: `noxgle/cooperate-firefox-esr`, branch `esr-140-cooperate` (audit anchor; no local clone needed).
- `.github/workflows/esr-dist.yml`: manual dispatch (`esr_ver`, default 140.16.0) → official tarball + SHA256 verify → repack with `tandem-provenance.json` → GitHub Release `tandem-esr-<ver>` (+`.sha256`). No cron (stability policy: manual updates).
- `install-esr.sh`: `FF_ESR_DIST_URL` (default: our Releases) with automatic Mozilla CDN fallback (verified live: fallback path green end-to-end).
- Supply chain: pinned versions, hash-verified at both ends, public workflow log as audit. AMO still not needed on this path.

## MV2 persistent background (2026-09-29): the flap fix

Root-caused a weeks-long ghost: MV3 backgrounds are **non-persistent event
pages** (MDN) — Firefox unloads them after ~25-30s idle, killing the control
socket; alarms only resurrected it minutely. Symptoms misattributed along
the way: port squatters, CSP, backoff pileups (all real but secondary —
fixed regardless: single-flight dials, jitter, newest-wins takeover,
orphan reaping, 64MB line limits, PAGE_ID diagnostics).
Fix: `manifest_version: 2` + `"persistent": true` (Firefox still fully
supports MV2) + `execScript()` compat wrapper mapping `tabs.executeScript`
to MV3-style `[{result}]` (11 call sites, pure funcs only). Proof: 4 min
idle → instant call green, 3 socket events total (vs dozens before).
Side catch: IANA removed `<h1>` from example.com — parity now asserts
stable copy ("documentation examples", `css: p`).

## Multi-session (2026-12-05): N bridges → 1 Firefox, own tab per session

Supersedes the 1-session rule for the NATIVE backend only.

- `NativeHostClient`: TCP-first; if no host listens, wins an atomic
  `logs/.native-host.lock` (`open('wx')`), spawns `host.py --standalone`
  detached and waits for :8767. `exit 3` (another host won the port) means
  "attach to it", not failure. `stop()` only closes our socket — the shared
  host survives the first agent's exit.
- `host.py`: registry of many bridges; host-global `gid` rewritten on the
  extension hop and translated back to each caller's local id (clients all
  count from 1); one `asyncio.Lock` serializes all extension traffic;
  pending futures are resolved with a clean error on extension disconnect;
  `session.release` on bridge disconnect; `session.map` pushed by the
  extension keeps tab metadata fresh in `host.hello`/`browser_status`.
- Extension: `bridgeId → tabId` in `browser.storage.session` (fallback
  `local`), pruned on load; first caller claims the unowned active tab,
  later callers get fresh `about:blank` tabs; explicit cross-session `tabId`
  refused unless `FF_ALLOW_CROSS_SESSION=1` in the BRIDGE env; `shot.capture`
  activates its own tab before `captureVisibleTab`.
- `config.ts`: `bridgeId` = UUID per process, `SESSION_ID` stays a label;
  default log path gains `-<pid>` so identical labels do not merge logs.
- `launch_browser`: attach-first via `host.hello.firefox_instances` — a
  running matching ESR returns `attached:true`, never a second window.
- `scripts/stack.sh`: reuses an existing host instead of spawning a
  duplicate; new `host-stop` command for the shared singleton.
- Tests: `tests/native-host-multisession.test.ts` (2 fake-host clients),
  config uniqueness test; `npm test` 24/24, typecheck clean. Manual scenario
  in `tests/scenarios/multi-session.md`.

## Architecture on this branch

```
AI Agent → MCP tools (unchanged surface, src/mcp/tools/*)
                ↓ Backend interface (src/firefox/backends/backend.ts)
      ┌─────────┴──────────┐
      ▼                    ▼
MarionetteBackend    NativeBackend
(selenium → gecko)   (stdio → Python host → extension → page)
      │                    │
      └─ parity harness (tests/parity/*, same expectations) ─┘
```

MarionetteBackend stays the **regression oracle**; NativeBackend migrates
phase by phase (F1→F5). Unmigrated tools route to MarionetteBackend in dev
(`FF_BACKEND=native` + per-tool fallback map), never in daily-driver mode.

## Risks carried forward

- Synthetic input limits (documented, accepted by stakeholder).
- Extension review/signing latency for install path.
- `<all_urls>` permission UX (scary prompt; narrow to user allowlist later).
- One session per Firefox still applies to MARIONETTE only. Native now
  supports many MCP bridges on one host/Firefox with per-session tabs
  (see multi-session section above); a competing driver/devtools is still
  outside the model.
