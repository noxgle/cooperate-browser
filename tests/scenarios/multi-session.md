# Scenario 5 — two agent sessions, one Firefox (native only)

- Configure the SAME MCP entry in two clients (e.g. two `one` sessions).
  Keep `SESSION_ID` as-is — it is only a label and may repeat.
  Required env: `FF_BACKEND=native`, `FF_PROFILE=esr-shared`, `FF_ALLOW_CROSS_SESSION` unset.
- Session A starts first: `browser_status` → `connected:true`, `sessions.length === 1`,
  `extensionConnected` true once the add-on dials in. `logs/.native-host.lock` exists.
- Session B starts: `browser_status` → `sessions.length === 2`, DIFFERENT `bridgeId`,
  no error, no second Firefox window (`list_firefox_instances` count unchanged).
- A: `open_tab` + navigate to fixture A; B: `open_tab` + navigate to fixture B.
  `list_tabs` shows both tabs annotated with their owning `sessionId` (bridgeId).
- Interleave `get_page_info` / `find_elements` / `click` on both sides:
  each side always sees ITS OWN url/title, and UIDs never expire because of
  the other session's navigation. A screenshot in A shows A's tab.
- Close session A (Ctrl+C): host survives, B's `browser_status` still connected,
  B keeps its tab; A's tab becomes unowned (may be closed by the human).
- `launch_browser` from B while the shared ESR runs returns `attached:true`
  with the existing pid — never spawns a second window.
- Negative test: B passes an explicit `tabId` owned by A → clear refusal
  ("belongs to another agent session"). With `FF_ALLOW_CROSS_SESSION=1` in the
  BRIDGE env (MCP config), the same call succeeds.
- Teardown: `scripts/stack.sh host-stop` (warns that ALL sessions disconnect).
