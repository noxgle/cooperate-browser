# Firefox shared-session MCP — PoC

Cienki mostek MCP, który pozwala agentowi AI pracować na **tej samej uruchomionej instancji Firefoksa i tym samym profilu**, którego używa człowiek. Bez forka, bez własnego protokołu, bez tymczasowej sesji.

- Backend domyślny: **native** — rozszerzenie MV3 + Python host, zwykły Firefox bez flag, `navigator.webdriver === false` (szczegóły: `native/README.md`, gate: `docs/native-plan.md`).
- Backend oracle/debug: **marionette** — WebDriver Classic przez `geckodriver --connect-existing` (tylko `FF_BACKEND=marionette`, testy parzystości, zero fallbacku w daily).
- Wybór twardy przez `FF_BACKEND` (brak hybrydy, brak cichego fallbacku); narzędzia raportują `backend` w `browser_status`/`get_browser_state`.
- 24 narzędzia: pełny zestaw z `prompt.md` + `get_browser_state` + `wait_for_navigation/element/dom_change`.
- Status: live-zweryfikowany na Firefox 156 + geckodriver 0.36.0 (headless, profil testowy) oraz natywnie na zwykłym Firefoksie GUI (acceptance 10/10, `docs/validation-data/native-acceptance.json`).

## Szybki start (native, daily-driver)

```bash
npm install
# 1. zwykły Firefox, dowolny profil testowy — BEZ flag:
firefox -P <testowy> &
# 2. rozszerzenie dev: about:debugging → Load Temporary Add-on → native/extension/manifest.json
#    (docelowo: podpis AMO; host: python3 + websockets)
# 3. mostek (default FF_BACKEND=native):
npm run build && npm start
```

## Szybki start (skrypt, backend marionette)

```bash
npm install
# Cały stack: Firefox (profil testowy) + geckodriver --connect-existing + mostek:
scripts/stack.sh start --session-id handoff-1
# status / stop:
scripts/stack.sh status --session-id handoff-1
scripts/stack.sh stop --session-id handoff-1
```

Opcje: `--profile <nazwa|/ścieżka>` (katalog `profiles/<nazwa>`, nigdy główny profil
bez `--allow-main-profile`), `--headless`, `--marionette-port`, `--geckodriver-port`,
`--geckodriver-bin`, `--register-mcp` (rejestracja w `claude`, z fallbackiem do
ręcznej komendy gdy brak CLI). Brakujący geckodriver skrypt pobiera sam (v0.36.0
do `~/.local/bin`). Jeden mostek na instancję — druga sesja WebDrivera dostaje
`Session is already started` (limit architektury, nie błąd skryptu).

Ręcznie (fallback bez skryptu):

```bash
# 1. Firefox CZŁOWIEKA z Marionette (profil TESTOWY!):
firefox --marionette --profile ./profiles/poc-shared &
# 2. geckodriver jako attach, nie launcher (pełna ścieżka, jeśli brak w PATH):
geckodriver --connect-existing --marionette-port 2828 --port 4444 &
# 3. mostek MCP (stdio):
GECKODRIVER_URL=http://127.0.0.1:4444 npm run build && npm start
```

Podłączenie klienta MCP (przykłady):

```bash
claude mcp add firefox-shared -- node /ścieżka/dist/src/index.js
# albo przez Inspector:
npx @modelcontextprotocol/inspector node dist/src/index.js
```

> ⚠️ Mostek ma władzę nad podpiętym profilem (ciasteczka, sesje). PoC uruchamiaj wyłącznie na profilu testowym i lokalnie (`127.0.0.1`), z zaufanym klientem. Prawdziwych haseł nie dyktuj agentowi — logi redagują tylko pary `klucz=wartość`.

## Pętla agenta

`get_browser_state` → `list_tabs` → `activate_tab` → `get_page_info` / `get_visible_text` → `find_elements` → `click` / `type` / `fill` / `press_key` / `scroll` → `wait_*` → verify (`get_visible_text` / `screenshot`). Po każdej nawigacji/mutacji: **re-inspect** (UID-e są jednosnapshotowe).

## Weryfikacja

```bash
npm run typecheck   # TS czysty
npm test            # 7 plików / 15 testów (mocki, bez przeglądarki)
# Live (wymaga kroku 1–2 powyżej):
node scripts/e2e-live.mjs         # attach, karty, nawigacja, odczyt, screenshot, waity
python3 -m http.server 8901 --directory tests/fixture &
FIXTURE_URL=http://127.0.0.1:8901/form.html node scripts/e2e-interaction.mjs
npm run session-report -- logs    # agregacja JSONL
```

Manuale (prawdziwy profil, konto testowe): `tests/shared-session.manual.md` (handoff ×3 przejęcia), `tests/persistence.manual.md` (restart ×3 z loginem), scenariusze `tests/scenarios/*.md`, metryki `docs/session-log-format.md`, wyniki `docs/validation-data/`.

## Dokumenty

- `prompt.md` — wymagania źródłowe; `TODO.md` — plan.
- `docs/research.md` — gate Phase 0 (źródła + wyniki live).
- `docs/limitations.md` — granice PoC (normatywne).
- `docs/validation-report.md` — raport końcowy + rekomendacja **A**.
- `docs/session-log-format.md` — format JSONL i wiersz podsumowania.

## Struktura

```
src/config.ts  src/index.ts
src/firefox/connection|contexts|inspection|actions|waits|screenshots.ts
src/mcp/server.ts  src/mcp/tools/{browser,tabs,navigation,page,elements,interaction,screenshot,waits}.ts
src/metrics/session-log.ts
scripts/e2e-live.mjs  scripts/e2e-interaction.mjs  scripts/session-report.ts
tests/*.test.ts  tests/fixture/form.html  tests/*.manual.md  tests/scenarios/
docs/research|limitations|session-log-format|validation-report.md  docs/validation-data/
```

## Konfiguracja (env)

| zmienna | default | znaczenie |
|---|---|---|
| `GECKODRIVER_URL` | `http://127.0.0.1:4444` | adres geckodrivera w trybie connect-existing |
| `MARIONETTE_PORT` | `2828` | tylko informacyjnie do komunikatów (nasłuch należy do Firefoksa) |
| `ACTION_DELAY_MS` | `120` | kontrolowany pacing między akcjami |
| `DEFAULT_TIMEOUT_MS` | `10000` | timeout waitów |
| `MAX_TEXT_CHARS` / `MAX_SNAPSHOT_NODES` | `12000` / `300` | limity odczytu |
| `SESSION_ID` / `SESSION_LOG_PATH` | `poc-<ts>` / `logs/session-….jsonl` | grupowanie logów |
