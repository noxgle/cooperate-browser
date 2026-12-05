# Native validation report — branch `poc/native-control-plane`

Date: 2026-09-25. Companion to `docs/validation-report.md` (Marionette PoC,
recommendation A, left untouched). This report closes the native track:
daily-driver Firefox control without `--marionette`, geckodriver, Selenium,
or a `navigator.webdriver === true` automation mode.

## 1. Scope delivered

- **F0 gate** (`docs/native-plan.md`): CONDITIONAL GO — extension covers
  F1–F3+F5 with `webdriver=false`; `chrome.debugger` NOT in Firefox
  (Bugzilla 1316741, 9y NEW), so trusted input stays synthetic-JS
  (documented) with Marionette fallback or fork as the honest options.
- **F1–F5 migration** with backend parity harness (`tests/parity`):
  tabs → navigation → inspection → interaction → waits/screenshots/downloads.
- **Primary acceptance 10/10** on plain Firefox (`docs/validation-data/native-acceptance.json`):
  normal browser, human tabs + manual login, agent `list_tabs`/read/find/fill,
  human takeover, agent re-read, page-asserted `navigator.webdriver === false`.
- **Tool wiring**: all 8 MCP tool modules on the injected `Backend`
  (`FF_BACKEND` hard selection, default `native`, no hybrid/fallback);
  `browser_status`/`get_browser_state` report the backend.
- **Daily-driver installer**: `scripts/install-esr.sh` (pinned ESR 140.16.0,
  SHA256, user-local, test profile, policies force-install, headless verify)
  — no AMO needed on this path.
- **Supervision**: `stack.sh --backend native|marionette` (pidfiles,
  profile/binary version guard, per-backend status/stop).
- **Agent-driven launch**: `launch_browser` (test profiles only, lock check,
  no shutdown tool by design).

## 2. Evidence matrix

| Claim (TODO.md) | Evidence | Result |
|---|---|---|
| Parity marionette vs native | `tests/parity` (6 cases × 2 backends) | 12/12 live |
| Unit tests | `npm test` | 21/21 |
| Live E2E headless | `scripts/e2e-live.mjs`, `e2e-interaction.mjs` | 13/13 + 13/13 |
| Manual scenarios | `docs/validation-data/` (6 JSON) | 5/5 + native acceptance |
| Login persistence quit ×3 | restart.json | 3/3 preserved |
| Human-agent handoff | handoff.json | proven (×3 protocol pending) |
| `launch_browser` in registry | 25 tools via MCP | live window opened |
| Native idle robustness | persistent host + alarms | 180s idle green |
| Multi-instance guard | ambiguous/refused/unknown states | live 1-3 instances |

## 3. What the native track proved beyond the PoC

- Shared-session works with **zero automation flags** and a page-observed
  `webdriver === false` (not assumed — probed in-page).
- Single-session rule holds on both transports; stale sessions self-heal
  (lockfile recovery, orphan-host reaping, clean exit(3) on port conflict).
- Same-instance discipline is enforceable: ambiguity refusal, `FF_PROFILE`
  per-op enforcement, `ui.focus` raising, instance reporting down to pid.
- Chunk-limited MCP clients need small defaults (6000/150) + `maxNodes` +
  `jpeg`/`saveTo` screenshot paths (all shipped).
- Limits that stayed limits: synthetic input (`isTrusted=false`), no
  `about:` pages, no native AX tree, visible-tab screenshots. The old
  "one session" limit was removed later for native (multi-session host,
  see `docs/native-plan.md`); Marionette remains single-session.

## 4. Recommendation

**Native backend is the daily-driver default; Marionette stays as the
regression oracle.** No fork is justified by collected evidence: every
daily workflow validated so far runs on stock Firefox (ESR) + signed-path
policies install. Revisit fork ONLY if trusted-input gaps block a real
daily site (none observed yet).

## 5. Explicitly deferred (from TODO.md Open Issues + threads)

Medium: AMO signing (ESR+policies covers daily use meanwhile), `<all_urls>`
narrowing, `downloads.download`, BiDi instead of DOM polling, multi-client
lock, richer snapshot. Low: systemd unit, `about:` pages, full-page
stitching, Shadow DOM, cross-origin iframe input, native AX tree,
clipboard/network APIs. Strategic: fork decision, Win/Mac ports,
production concept (systemd/audit/allowlist), full 3-handoff protocol,
real-login (non-fixture) validation.
