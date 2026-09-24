# Scenario 5 — restart keeps login + reattach

- Human logged in (TEST account) → quit Firefox → start `firefox --marionette -P <same>` → re-attach geckodriver + bridge → agent reads the logged-in page.
- Success = login marker present, `list_tabs`/`get_browser_state` work, no cookie copying.
- Full script: `tests/persistence.manual.md` (repeat ≥3×). Protocol-level reconnect is covered automatically by `scripts/e2e-live.mjs` (disconnect/reconnect cycle).
