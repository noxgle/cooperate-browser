# TODO.md — Firefox Shared-Session MCP PoC

## Status

**PoC Acceptance Complete** — All core features implemented and verified.

## Completed (Accepted)

### Phase 0: Feasibility gate (F0)
- [x] `geckodriver --connect-existing` verification passed
- [x] Native backend (extension + host) feasibility verified
- [x] ADR-001/002/003 decision records

### Phase 1: Tabs (F1) — 4/4 parity
- [x] `list_tabs`, `get_active_tab`, `activate_tab`, `open_tab`, `close_tab`
- [x] CSP `connect-src ws://127.0.0.1:8765` fix
- [x] `tabs.open` await `onUpdated(status=complete)` semantics fix

### Phase 2: Navigation (F2) — 6/6 parity
- [x] `navigate`, `reload`, `go_back`, `go_forward`
- [x] History ops await `onUpdated(complete)` fix
- [x] Non-http(s) URLs explicitly rejected

### Phase 3: Page Inspection (F3) — 8/8 parity
- [x] `get_page_info`, `get_visible_text`, `get_accessibility_tree`
- [x] DOM/ARIA adapter reuses PoC logic
- [x] Restricted pages graceful degradation

### Phase 4: Interaction (F4) — 10/10 parity
- [x] `find_elements`, `click`, `type`, `fill`, `press_key`, `scroll`
- [x] Background-side global UID sequence fix (cross-find collisions)
- [x] Synthetic events (`isTrusted=false`) limitations documented

### Phase 5: Waits + Screenshot + Downloads (F5) — 12/12 parity
- [x] `wait_for_navigation` (event-driven + fast path)
- [x] `wait_for_element`, `wait_for_dom_change`
- [x] `screenshot` (PNG/JPEG/saveTo, visible tab only)
- [x] `listDownloads` (native-only, no Marionette equivalent)

### Infrastructure
- [x] `scripts/stack.sh` — start/stop/status (pid management, config files)
- [x] `scripts/install-esr.sh` — ESR user-level install (SHA256, policies.json)
- [x] Multi-instance guard (`instanceAmbiguous`, `xprop _NET_WM_PID`)
- [x] Orphan-host auto-recovery (120s silent exit)
- [x] `launch_browser` (agent starts new Firefox)
- [x] `browser_status` shows backend info (+ `bridgeId`, `myTabId`, `sessions`)
- [x] Multi-session native host (N bridges → 1 Firefox, own tab per bridge)
- [x] Session logging (`session-log.ts`, JSONL, sensitive info redaction)
- [x] Parity test suite (12/12 passed)
- [x] Unit tests (21/21 passed)
- [x] Validation report (Recommendation A)

## Open Issues / Future Work

### Priority: Medium
- [ ] AMO signing permanent install path (current ESR path uses `policies.json` bypass)
- [ ] `&amp;lt;all_urls&amp;gt;` permission prompt optimization (narrow to allowlist)
- [ ] `downloads` upload API (`downloads.download`)
- [ ] BiDi events replace DOM polling (`wait_for_dom_change`)
- [x] Multi-client reconnect/lock (singleton host + atomic lockfile + per-bridge tabs)
- [ ] Per-session tab persistence across full Firefox restart (map is pruned when tabs close)
- [ ] Better snapshot: frames, more ARIA roles

### Priority: Low
- [ ] systemd user unit for persistent host
- [ ] `about:` page access (may require Marionette fallback)
- [ ] Full-page screenshot stitching
- [ ] Shadow DOM support
- [ ] Cross-origin frame input
- [ ] Native AX tree (may require Marionette or fork)
- [ ] Clipboard, network API, downloads upload

## Validation Summary

| Metric | Result |
|--------|--------|
| Parity (marionette vs native) | 12/12 |
| Unit tests | 21/21 |
| Live E2E (headless) | 13/13 + 13/13 |
| Manual scenarios | 5/5 |
| Login persistence (quit × 3) | 3/3 |
| Human-agent handoff | 1/1 (×3 pending) |
| Recommendation | A (existing Firefox + MCP bridge sufficient) |
