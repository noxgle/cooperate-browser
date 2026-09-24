# Scenario 4 — human handoff mid-task

- Agent starts: read fixture tab, fill two fields, click Toggle (adds `#extra`).
- Human changes state manually (edits a field, navigates, or opens a tab).
- Agent: `get_browser_state` → `list_tabs` → fresh `find_elements` → continues; old UIDs must fail with the stale-element hint.
- Full script: `tests/shared-session.manual.md`. Automated primitive proof: `scripts/e2e-interaction.mjs` (stale rejection + re-inspect green).
