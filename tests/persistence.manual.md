# Persistence / restart — manual protocol (Phase 6)

Acceptance test from prompt.md: manual login → close/restart Firefox with the SAME profile → agent reuses the logged-in session. No cookie copying, no custom cookie store.

## Setup

Use a dedicated TEST profile and TEST account. Never the main profile with real credentials.

```bash
firefox --marionette -P poc-persist &
geckodriver --connect-existing --marionette-port 2828 --port 4444 &
GECKODRIVER_URL=http://127.0.0.1:4444 SESSION_ID=persist-1 npm start
```

## Script (repeat ≥3×)

1. Human: log in manually to the test site in the `--marionette` Firefox.
2. Agent: `get_page_info` + `get_visible_text` → record logged-in marker (e.g. username/avatar text, NOT the password).
3. Fully quit Firefox (`Menu → Quit`, not just closing a window).
4. Start again with the same profile and flag: `firefox --marionette -P poc-persist &`.
5. Re-attach: `geckodriver --connect-existing --marionette-port 2828 --port 4444 &` (new geckodriver process is fine; it is not a browser session).
6. Restart bridge: `GECKODRIVER_URL=http://127.0.0.1:4444 SESSION_ID=persist-2 npm start`.
7. Agent: `get_browser_state` → `get_page_info` on the test site → logged-in marker still present, no login form.
8. Record: `loginPreserved=true/false`, whether a restart of Firefox was needed mid-task, and any profile-lock errors.

## Expected

- Login survives because the profile owns cookies/storage, not the bridge.
- The bridge reconnects with a fresh WebDriver session id; old tab handles/element UIDs are invalid after restart (re-`list_tabs` first).
- If the site forces re-login (short session, device check), record it as a site property, not a PoC failure — then repeat with a longer-lived test app.

## Automated analogue (headless)

`scripts/e2e-live.mjs` proves reconnect works at the protocol level
(connect → tabs → navigate → read → screenshot → disconnect → reconnect).
It cannot prove cookie persistence without a real login; that part stays manual by design.
