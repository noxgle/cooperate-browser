# Session Log Format

- Location: `logs/session-<SESSION_ID|timestamp>.jsonl` (override with `SESSION_LOG_PATH` environment variable).
- One JSON object per line; never pretty-printed; safe to `tail`/`grep`.
- The bridge currently logs tool timing hooks only when the MCP middleware path is enabled; `scripts/e2e-*.mjs` report step timings to stdout instead. Manual sessions use the summary row below.

## Event Row

```json
{
  "sessionId": "poc-2026-09-24T06-52-00",
  "ts": "2026-09-24T06:52:19.415Z",
  "tool": "click",
  "ok": true,
  "ms": 87,
  "detail": "uid=e3-0 (truncated, redacted)"
}
```

| field | meaning |
|---|---|
| `sessionId` | `SESSION_ID` or generated `poc-<ts>`; groups one validation run |
| `ts` | ISO-8601 event timestamp |
| `tool` | MCP tool name (`navigate`, `click`, …) |
| `ok` | whether the tool returned success |
| `ms` | handler duration in milliseconds |
| `detail` | optional short context string, redacted, max 2000 chars |

## Session Summary Row (per prompt.md measurement)

Record one summary per scenario in `docs/validation-data/<scenario>.json`:

```json
{
  "task": "research — 3 tabs, agent reads and opens source",
  "agent_action_count": 9,
  "error_count": 0,
  "manual_handoff_count": 1,
  "ui_loss_count": 0,
  "browser_restarted": false,
  "restart_count": 0,
  "login_session_preserved": true,
  "agent_saved_time": "yes, ~8 min vs manual copy-paste",
  "notes": "no secrets"
}
```

## Redaction

`src/metrics/session-log.ts#redact` replaces `key=value`/`key: value` for
`password, passwd, token, cookie, secret, authorization, sessionid`, plus JWT-shaped
strings. Rule of thumb: if a value has no key name next to it, the logger cannot
recognize it — so never speak real credentials to the agent during PoC runs.

## Aggregation

```bash
npm run session-report -- logs
```
