# Scenario 2 — form with handoff before submit

- Human opens the form (local `tests/fixture/form.html` or a test staging form).
- Agent: `find_elements(#q)` → `type(clearFirst)` → `find_elements(#notes)` → `fill` → `press_key(Tab)` → `get_visible_text` verify. Agent STOPS before submit.
- Human takes over, reviews values, submits manually.
- Agent: `wait_for_dom_change` + re-read to confirm post-submit state.
- Automated coverage: `scripts/e2e-interaction.mjs` (type/fill/key/click/verify, stops at Go-click verification; submit stays manual on real sites).
