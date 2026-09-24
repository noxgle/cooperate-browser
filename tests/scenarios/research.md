# Scenario 1 — research (multi-tab read + open source)

- Human opens 3 article tabs manually.
- Agent: `get_browser_state` → `list_tabs` → `activate_tab` each → `get_page_info` + `get_visible_text` per tab → `open_tab(new source URL)` → `wait_for_navigation` → read + `screenshot`.
- Record: tabs seen/total, read errors, whether the new tab kept the same profile/session.
- Automated coverage: `scripts/e2e-live.mjs` (open/navigate/read/screenshot on example.com).
