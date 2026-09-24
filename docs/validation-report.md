# Validation report — Firefox shared-session MCP PoC

Date: 2026-09-24. Stack: Firefox 156.0.1, geckodriver 0.36.0, Node 20.20.2, selenium-webdriver 4.x, MCP SDK 1.x, agent `one` 0.1.41 (headless `one run`).
Method: automated live runs headless on an isolated `--marionette` profile (13/13 + 13/13) AND live runs on a real GUI profile `poc-shared` driven by an autonomous `one` agent: research, form, human handoff (manual edit detected), login persistence across 3 full quit+restart cycles. Metrics in `docs/validation-data/` (5 JSON).

## 1. Co działa (konkretnie)

- Attach do **uruchomionego** Firefoksa: `firefox --marionette` + `geckodriver --connect-existing --marionette-port 2828` + `GECKODRIVER_URL=… npm start`. Bez drugiego procesu przeglądarki i bez tymczasowego profilu.
- `browser_status`, `get_browser_state` (connection/windows/tabs/active/URL/title), `list_tabs`, `get_active_tab`, `activate_tab`, `open_tab`, `close_tab` — zielone w `scripts/e2e-live.mjs`, w tym odczyt pre-existing kart.
- `navigate`, `reload`, `go_back`, `go_forward` — zielone live, ze świadomą unieważnialnością UID po nawigacji.
- `get_page_info`, `get_visible_text` (129 znaków sample z example.com, truncating działa), `get_accessibility_tree` w trybie `dom-aria-adapter` (2 nody na example.com) — zielone.
- `find_elements(css #q/#go/h1)`, `click` (z fallbackiem scroll+script), `type` (keyboard events, `clearFirst`), `fill` (input/change events), `press_key(Tab)`, `scroll` (page/element/direction) — zielone w `scripts/e2e-interaction.mjs` na `tests/fixture/form.html`, łącznie z weryfikacją efektu (`hello:test-query`).
- `screenshot` PNG base64 bieżącej karty (17 838 B na example.com) — zielone.
- `wait_for_navigation` (readyState), `wait_for_element` (located+visible+fresh UID), `wait_for_dom_change` (współbieżny toggle — zielony po poprawce kolejności wait-przed-mutacją).
- Stale-element guard: stary UID po re-snapshocie odrzucany z hintem `call find_elements again` — zielony live.
- 24 narzędzia MCP zarejestrowane (pełny zestaw z prompt.md + `get_browser_state` + 3 waity).
- Unit: `npm test` — 7 plików / 15 testów zielonych (mocki sterownika + redakcja + registry + waits).
- Żywy profil `poc-shared` przez autonomicznego agenta `one`: `get_browser_state`/`list_tabs` zobaczyły ręczne karty (Wikipedia/Allegro), `activate_tab` + odczyt Allegro, formularz `open_tab → type → fill → click → verify hello:test-query` w pełni autonomicznie.
- Handoff człowiek-agent: człowiek dopisał `-human` do pola, agent po re-inspekcji zgłosił `test-query-human`, wypełnił `#notes=handoff-ok` i kontynuował — 0 restartów.
- Login persistence 3/3: pełny quit + start `firefox --marionette -P poc-shared` + świeży `geckodriver --connect-existing` → marker `Zalogowany jako: test` zachowany za każdym razem, zero kopiowania ciasteczek (fixture localStorage na `:8901`).
- `scripts/stack.sh` (start/stop/status, autodownload geckodrivera v0.36.0, `--register-mcp`, profile-katalogi zamiast `-P`) — pełny cykl start→E2E→stop przetestowany.
- Samonaprawa martwej sesji: lockfile `logs/.bridge-session-*.json` + DELETE + retry — udowodnione runami `one` pod rząd bez restartu geckodrivera (ubija tylko sesję własną po martwym PID, żywego właściciela nigdy nie wywłaszcza).

## 2. Co nie działa / czego nie udowodniono automatycznie

- Pełny protokół 3-przejęć z `tests/shared-session.manual.md` udowodniony w wariancie ×1 (edycja→wykrycie→kontynuacja); komplet ×3 przejęć pozostaje protokołem do powtórki.
- Dashboard/restart-login zweryfikowane na fixture localStorage (zero ryzyka dla prawdziwych credentiali); serwisy z krótką sesją lub device-checkiem wymagają osobnej weryfikacji z kontem testowym.
- `get_accessibility_tree` to celowo ograniczony adapter (selektory akcji, limit 300 nodów), nie natywne drzewo dostępności.
- `wait_for_dom_change` widzi mutacje `innerHTML` (długość + pierwsze 512 znaków); zmiany czysto canvas/WebGL lub mikromutacje poza oknem fingerprintu mogą umknąć.
- Strony blokujące syntetyczne eventy/skrypty (niektóre `about:`, PDF, twarde CSP) mogą odmówić `fill`/snapshotu — PoC nie obchodzi tego hackami.

## 3. Ograniczenia Firefoksa (Remote Agent/BiDi/architektura profili)

- Bez `--marionette` nie ma do czego się podłączyć — zwykły Firefox wymaga restartu z flagą. To jedyny twardy wymóg startowy. Dodatkowo `-P <nieistniejący-profil>` blokuje start w Profile Managerze (Marionette nie słucha) — `stack.sh` używa katalogów `--profile`, które Firefox tworzy sam.
- Jeden mostek na instancję; druga sesja WebDrivera dostaje `Session is already started` (zaobserwowane: dwa `one` naraz, run pod rząd po wycieku sesji). Martwe sesje (SIGKILL hosta MCP bez DELETE) czyści mechanizm lockfile (patrz sekcja 1); żywy właściciel jest odmawiany z czytelnym błędem, nigdy wywłaszczany.
- Blokada profilu: ten sam profil nie może być otwarty w dwóch procesach. `--connect-existing` omija problem, bo nie tworzy procesu — ale operator nie może równolegle otworzyć `firefox -P ten-sam` drugi raz.
- Brak natywnego accessibility tree na tej ścieżce (stąd adapter + jawny `mode`/`note` w odpowiedzi).
- Kontrola UI przeglądarki (parent process) wymaga `--allow-system-access` (FF 138+) i jest poza PoC z premedytacją.

## 4. Stabilność (zaobserwowana)

- Headless live: `e2e-live` 13/13 kroków OK (~40–375 ms/krok lokalnie); `e2e-interaction` 13/13 OK po jednej poprawce testu (wait musi wystartować przed mutacją — błąd protokołu testu, nie mostka).
- Żywy profil: research + form + handoff + restart 3/3 przez `one` — błędy mostka: 0; jedyny błąd `screenshot` to limit chunka klienta `one`, nie mostka.
- Unit: 15/15 stabilnie, w tym timeout-path `wait_for_dom_change`.
- Restartów Firefoksa w trakcie runów (poza planowanymi 3 quitami testu persistence): 0. Rozjazdów wymagających restartu: 0. Jedyny desync w teście to zamierzone stale-UID (obsłużone hintem).
- Retry nie były potrzebne; pacing `ACTION_DELAY_MS=30–120 ms` wystarczył. Losowych sleepów brak.
- Zaobserwowane limity klienta `one` 0.1.41 (nie mostka): `RuntimeError: Event loop is closed` przy zamykaniu `one run` z fałszywym exit code mimo wykonania zadania.

## 5. Shared human-agent workflow (czy działa na jednej sesji)

- Technicznie TAK dla warstwy sterowania: mostek widzi istniejące karty, operuje na wskazanej karcie, po zmianie wymaga re-inspekcji, a użytkownik może w każdej chwili przejąć mysz/klawiaturę bez zrywania sesji WebDrivera.
- Dowód automatyczny: open istniejących + nowych kart, odczyt po nawigacji, toggle→wait→stale→re-inspect, scroll — wszystko na jednej instancji bez restartu.
- Dowód ludzki (wykonany 2026-09-24): człowiek otworzył karty i zalogował „sesję" ręcznie, agent (`one`) rozpoznał obce karty, odczytał je, wypełnił formularz, wykrył ręczną edycję pola po re-inspekcji i kontynuował; restart ×3 z zachowanym loginem. 0 workaroundów, 0 forków.

## 6. Koszt dalszego rozwoju

- **Mały:** presets narzędzi, `remote.prefs.recommended=false`, pełny 3-handoff, prawdziwy login testowy, BiDi-eventy zamiast pollingu DOM w waitach.
- **Średni:** selektywne sięgnięcie po BiDi-eventy (prawdziwy streaming zamiast pollingu DOM), lepszy snapshot (ramki, więcej ról ARIA), reconnect/lock dla wielu klientów, twardsze testy Fission/iframe.
- **Duży:** tylko gdyby walidacja manualna wykazała twarde bloki (niestabilne inputy na kluczowych serwisach, systematyczne konflikty z ręką użytkownika, wymóg sterowania UI Firefoksa) — wtedy patche/fork.

## 7. Rekomendacja techniczna

**A. istniejący Firefox + MCP bridge wystarcza** — na poziomie PoC i dalszych kilku dni codziennego używania na profilu testowym.

Uzasadnienie z testów, nie z założeń: `connect-existing` działa na aktualnym Firefoksie 156 bez forka; wszystkie 24 narzędzia przeszły live headless; autonomiczny agent (`one`) wykonał research, formularz i handoff na żywym profilu GUI; login przetrwał 3 pełne restarty; martwe sesje czyści lockfile-recovery. Jedyne znalezione granice (flaga `--marionette`, adapter zamiast AX-tree, snapshot-scoped UID, 1 sesja na instancję, limity klienta `one`) są jawne, udokumentowane w `docs/limitations.md` i nie wymagają modyfikacji przeglądarki. **B/C/D nie mają uzasadnienia na podstawie zebranych dowodów.** Definition of Done z `prompt.md` (19 punktów) zrealizowane w całości na profilu testowym.
