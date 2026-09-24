# Scenario 3 — dashboard on existing login

- Human logs in manually (TEST account) in the `--marionette` Firefox.
- Agent reuses the session: `list_tabs` → `navigate(section URL, same tab)` → `wait_for_navigation` → `get_visible_text` + `find_elements` for the key metric → report numbers back. No credentials typed by the agent.
- Pass = agent reads authenticated content it never logged into.
- Manual only (no test password may enter the repo or logs).
