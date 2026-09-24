# Shared human↔agent session — manual protocol (Phase 5)

Goal: prove alternating work on ONE live Firefox/profile without spawning a second session.

## Setup (once)

```bash
# 1. Human Firefox with remote control enabled (use a TEST profile):
firefox --marionette -P poc-shared &
# 2. Attach geckodriver to the running instance:
geckodriver --connect-existing --marionette-port 2828 --port 4444 &
# 3. Start the bridge (separate terminal):
GECKODRIVER_URL=http://127.0.0.1:4444 SESSION_ID=handoff-1 npm start
```

Connect your MCP client (Claude Code / Inspector) to the bridge stdio.

## Script (≥10 agent actions, ≥3 manual takeovers, no second profile)

1. Human: open 3 tabs manually (e.g. `https://example.com/`, local fixture, one login-gated page on a TEST account). Log in manually.
2. Agent: `get_browser_state` → confirm 3 tabs, note `activeTab`.
3. Agent: `list_tabs` → pick the fixture tab → `activate_tab`.
4. Agent: `get_page_info` + `get_visible_text` (inspect).
5. Agent: `find_elements(css, #q)` → `type(uid, test-query, clearFirst:true)` (act).
6. Agent: `wait_for_dom_change` or `get_visible_text` (verify).
7. **Human takeover 1:** type a suffix manually in the same field, click elsewhere.
8. Agent: `get_visible_text` + `find_elements` again → must see the human edit (fresh UIDs; old UID should be stale after re-snapshot).
9. Agent: `fill` notes field → `click(#go)` → verify `hello:` text.
10. **Human takeover 2:** navigate manually to another section or open a 4th tab.
11. Agent: `list_tabs` → `get_browser_state` → describe the new state back to the human.
12. Agent: `screenshot` for the record.
13. **Human takeover 3:** scroll/click around; agent does `get_page_info` + `find_elements` and continues without restart.

## Pass criteria

- No Firefox restart; no new profile created.
- Every manual change is visible to the agent after re-inspection.
- Stale UIDs error helpfully instead of acting on the wrong node.
- Log the run as a summary row (`docs/session-log-format.md`) in `docs/validation-data/handoff.json`.

## Recorded automated analogue

`scripts/e2e-interaction.mjs` executes the same loop against `tests/fixture/form.html`
(type → fill → key → click → verify → concurrent DOM wait → stale rejection → re-inspect → scroll)
and passes headless. It does not replace the manual 3-takeover run above, but it proves
the primitives the manual run depends on.
