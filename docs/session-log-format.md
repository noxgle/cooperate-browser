# Session log format

- Location: `logs/session-<SESSION_ID|timestamp>.jsonl` (override with `SESSION_LOG_PATH`).
- One JSON object per line; never pretty-printed; safe to `tail`/`grep`.
- The bridge currently logs tool timing hooks only when the MCP middleware path is enabled; `scripts/e2e-*.mjs` report step timings to stdout instead. Manual sessions use the summary row below.

## Event row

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
| `ts` | ISO-8601 event time |
| `tool` | MCP tool name (`navigate`, `click`, …) |
| `ok` | whether the tool returned success |
| `ms` | handler duration |
| `detail` | optional short context, redacted, max 2000 chars |

## Session summary row (per prompt.md measurement)

Record one summary per scenario in `docs/validation-data/<scenario>.json`:

```json
{
  "zadanie": "research — 3 karty, agent czyta i otwiera źródło",
  "liczba_akcji_agenta": 9,
  "liczba_bledow": 0,
  "liczba_manualnych_przejec": 1,
  "liczba_ulat_sync": 0,
  "czy_restartowano_browser": false,
  "liczba_restartow": 0,
  "czy_sesja_logowania_zachowana": true,
  "czy_agent_oszczedzil_czas": "tak, ~8 min vs ręczne przeklejanie",
  "notatki": "bez sekretów"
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
