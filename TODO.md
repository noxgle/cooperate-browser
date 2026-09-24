# Project: Firefox Shared-Session MCP PoC

## Goal

Zbudować możliwie mały, działający proof of concept, który pozwoli agentowi AI sterować już uruchomionym Firefoksem użytkownika przez cienki MCP bridge, na tym samym persistent profilu i w tej samej sesji co człowiek. PoC ma odpowiedzieć testami, czy taki workflow jest praktyczny bez forka Firefoksa.

## Context

Repozytorium zawiera obecnie wyłącznie wymagania w `prompt.md`; nie istnieje jeszcze implementacja ani plan. Główne ryzyko dotyczy faktycznej możliwości podłączenia do istniejącej instancji Firefoksa, dostępności istniejących kart, zachowania sesji logowania oraz stabilności naprzemiennej pracy człowieka i agenta.

## Scope

### In Scope

- Research i udokumentowanie aktualnych możliwości Remote Agent, WebDriver BiDi, Marionette i `geckodriver --connect-existing`.
- Mały MCP bridge, preferowany w TypeScript, bez własnego control plane w Firefoksie.
- Połączenie z istniejącą instancją Firefoksa i persistent profilem.
- Minimalne narzędzia browser, tabs, navigation, page inspection, element interaction, waits i screenshot.
- `get_browser_state` jako szybki punkt startowy agenta.
- Logowanie metryk sesji bez sekretów.
- Co najmniej pięć scenariuszy walidacyjnych i końcowy `docs/validation-report.md`.

### Non-Goals

- Fork Firefoksa, własny silnik, nowe GUI lub własny protokół automatyzacji.
- Produkcyjny permission system, multi-platform distribution, process manager i rozbudowana infrastruktura.
- Cookies API, clipboard, downloads, pełne network API, wiele profili, pełny Shadow DOM i pełne cross-origin frame support, chyba że okażą się blockerem walidacji.
- Ciągnięcie automatyzacji przez kopiowanie cookies lub tworzenie osobnego cookie store.

## Assumptions

- Docelowym środowiskiem PoC jest lokalny Linux z Firefoxem, Node.js/TypeScript i dostępnym `geckodriver`.
- Firefox może zostać uruchomiony w trybie wymaganym przez mechanizm zdalnego sterowania, np. z Marionette/Remote Agent.
- MCP client i bridge będą miały pojedynczy właścicielowy kanał sterowania dla jednej instancji Firefoksa.
- Rzeczywiste wersje Firefoksa, geckodrivera i bibliotek muszą zostać sprawdzone przed implementacją; nie wolno zakładać niezweryfikowanych nazw flag ani API.
- Testy logowania będą wykonywane na lokalnej stronie testowej lub bezpiecznej stronie użytkownika; sekrety, hasła i tokeny nie trafią do logów.

## Open Questions

- Czy aktualna wersja Firefoksa stabilnie pozwala na `connect-existing` do zwykłej, już używanej instancji i profilu bez wymuszenia nowego procesu/profilu?
- Czy wybrany wariant BiDi/geckodriver obsługuje wszystkie wymagane operacje oraz jak należy reprezentować aktywną kartę i okna?
- Czy dostępny jest natywny accessibility tree; jeśli nie, jaki ograniczony snapshot DOM/ARIA będzie wystarczający do walidacji?
- Jak zachowuje się pojedyncza sesja zdalna przy równoległym ręcznym używaniu Firefoksa, DevTools, popupów i iframe’ów Fission?
- Jakie konkretne wersje Firefoksa, geckodrivera, Node.js i zależności zapewniają powtarzalny PoC?

## Tech Stack

- **Firefox:** rzeczywista instancja użytkownika, uruchomiona z wymaganym trybem remote automation.
- **WebDriver BiDi przez geckodriver:** preferowany transport do browsing contexts, zdarzeń, nawigacji, input actions i screenshotów.
- **Marionette/WebDriver Classic:** fallback tylko tam, gdzie BiDi nie zapewnia potrzebnej funkcji lub kompatybilności.
- **TypeScript/Node.js:** cienki MCP bridge i warstwa mapowania narzędzi na backend przeglądarki.
- **MCP SDK:** transport narzędzi agenta, bez własnego control plane.
- **Lokalne pliki JSON/JSONL:** proste logi sesji; bez bazy danych.

## Constraints

- Najpierw research i minimalne połączenie; każda kolejna warstwa musi być weryfikowana przed rozbudową.
- Preferowany przepływ operacji: `inspect → act → wait → verify`.
- Synchronizacja ma używać event-driven waits lub kontrolowanych wait primitives, nie losowych sleepów.
- Jednocześnie ma działać jeden bridge dla jednej instancji; błędy połączenia muszą być czytelne i nie mogą niszczyć profilu.
- Wszystkie operacje ingerujące w stan strony muszą jasno wskazywać kartę/kontekst i po zmianie umożliwiać ponowną inspekcję.

## Architecture

```text
AI Agent
  │ MCP
  ▼
TypeScript MCP Bridge
  │ BiDi client / fallback WebDriver Classic
  ▼
geckodriver --connect-existing / Firefox Remote Agent
  ▼
Uruchomiony Firefox użytkownika
  ▼
Persistent user profile
```

Bridge powinien mieć osobne, cienkie moduły: lifecycle/connection, browsing contexts/tabs, page inspection, element lookup, input actions, waits, screenshots i session metrics. Stan bridge’a ma przechowywać wyłącznie identyfikatory bieżącego połączenia/kontekstu oraz dane diagnostyczne; sesja użytkownika pozostaje w Firefoksie.

Minimalny publiczny zestaw MCP tools:

- Browser: `browser_status`, `get_browser_state`.
- Tabs: `list_tabs`, `get_active_tab`, `activate_tab`, `open_tab`, `close_tab`.
- Navigation: `navigate`, `reload`, `go_back`, `go_forward`.
- Page: `get_page_info`, `get_visible_text`, `get_accessibility_tree`.
- Elements: `find_elements`.
- Interaction: `click`, `type`, `fill`, `press_key`, `scroll`.
- Screenshot: `screenshot`.
- Waits: `wait_for_navigation`, `wait_for_element`, `wait_for_dom_change`, o ile backend pozwala; w przeciwnym razie minimalny wrapper oparty na zdarzeniach/pollingu z timeoutem.

`get_browser_state` musi zwracać co najmniej: stan połączenia, windows, tabs, active tab, URL i title. Identyfikatory elementów powinny być krótkotrwałe; po nawigacji lub wykrytej zmianie DOM bridge ma wymagać ponownej inspekcji.

## Architecture Decisions

### ADR-001: Najpierw zweryfikować istniejącą sesję przez BiDi/Remote Agent

**Decision:** Jako główny kandydat sprawdzić WebDriver BiDi przez `geckodriver --connect-existing`, z użyciem persistent profilu i fallbackiem Marionette/WebDriver Classic tylko dla brakujących możliwości.

**Alternatives:** Bezpośredni klient Marionette; użycie gotowego `@mozilla/firefox-devtools-mcp`; osobny profil/proces; modyfikacja lub fork Firefoksa.

**Rationale:** BiDi najlepiej pasuje do TypeScript, event-driven waits, browsing contexts i współczesnych input actions. `connect-existing` odpowiada głównemu pytaniu, a fallback pozwala odróżnić ograniczenie API od ograniczenia Firefoksa. Gotowy pakiet Mozilli należy rozważyć w researchu jako przyspieszenie, ale nie przyjmować go bez sprawdzenia zakresu i przerostu funkcji.

**Trade-offs:** BiDi może ograniczać liczbę klientów, nie zapewniać pełnego accessibility tree i mieć problemy z iframe’ami Fission. Marionette jest starsze i stabilne, lecz mniej wygodne dla zdarzeń i TypeScript.

**Consequences:** PoC musi jawnie mierzyć single-client limitation, ręczne przejęcie kontroli, stale elementy, popupy, iframe’y i reconnect. Wynik może być negatywny; nie wolno obchodzić blokad ryzykownymi hackami.

### ADR-002: Persistent profil pozostaje własnością Firefoksa

**Decision:** Bridge dołącza do profilu używanego przez użytkownika; nie kopiuje cookies, nie utrzymuje własnego cookie store i nie uruchamia domyślnie tymczasowej sesji.

**Alternatives:** Tymczasowy profil agenta; ręczne przenoszenie cookies; osobny profil synchronizowany.

**Rationale:** Tylko współdzielony profil odpowiada hipotezie i pozwala zweryfikować zachowanie istniejących loginów.

**Trade-offs:** Profil może być zablokowany przez drugi proces, a błędna automatyzacja może zmienić realny stan użytkownika. Dokumentacja musi ostrzegać o użyciu testowego konta/profilu podczas PoC.

**Consequences:** Acceptance test restartu Firefoksa i zachowania loginu jest obowiązkowy. Bridge nie może samowolnie tworzyć/usuwać profili.

### ADR-003: Accessibility jako ograniczony adapter, nie założenie protokołu

**Decision:** Najpierw sprawdzić natywne możliwości BiDi/Firefox; jeśli pełny accessibility tree nie jest dostępny, zaimplementować jawnie ograniczony snapshot DOM/ARIA przez dozwoloną evaluację i opisać jego granice.

**Alternatives:** Zależność od pełnego natywnego accessibility tree; integracja z zewnętrznym silnikiem accessibility; rezygnacja z inspekcji.

**Rationale:** Accessibility jest wymaganiem promptu, ale jego brak nie powinien blokować podstawowego testu shared session.

**Trade-offs:** Adapter DOM/ARIA może nie odzwierciedlać pełnego drzewa dostępności i może być mniej stabilny przy stronach dynamicznych.

**Consequences:** Narzędzie ma komunikować ograniczenia i preferować świeżą inspekcję przed akcją.

## Phases

### Phase 0: Research i feasibility gate

**Objective:** Potwierdzić wersje, flagi, transport, `connect-existing`, dostęp do istniejących kart, persistent profile, input, screenshot, waits i accessibility.

**Prerequisites:** `prompt.md`; dostęp do lokalnego Firefoksa/geckodrivera i aktualnej dokumentacji/source/testów.

**Expected outcome:** Udokumentowany wybór backendu albo precyzyjny blocker wraz z najbliższą alternatywą.

**Estimated effort:** 0.5–1 dnia. **Confidence:** Medium.

- [x] **Task:** Zweryfikować Remote Agent/BiDi/Marionette i tryb `connect-existing`
  - **Description:** Sprawdzić oficjalną dokumentację oraz aktualne testy/source dla wersji środowiska; potwierdzić wymagane flagi/porty, limit klientów, profile lock, browsing contexts, input actions, screenshot, lifecycle events i ograniczenia iframe/accessibility.
  - **Files:** `docs/research.md`, `README.md`
  - **Dependencies:** None
  - **Acceptance Criteria:** Dokumentacja zawiera wersje, komendy startowe, potwierdzone API i osobną listę niepotwierdzonych/nieobsługiwanych funkcji; gate wskazuje BiDi, Marionette albo wariant alternatywny.
  - **Verification:** Powtórzyć minimalne połączenie na docelowych wersjach; każda kluczowa flaga i endpoint ma działający eksperyment lub cytowane źródło.

### Phase 1: Minimal connection

**Objective:** Połączyć MCP bridge z już uruchomionym Firefoksem i zwrócić stan/karty.

**Prerequisites:** Phase 0 zakończona pozytywnym gate’em; wybrany backend.

**Expected outcome:** Agent może wykonać `browser_status`, `get_browser_state`, `list_tabs` i `get_active_tab` bez uruchamiania drugiej sesji.

**Estimated effort:** 0.5–1 dnia. **Confidence:** Medium.

- [x] **Task:** Utworzyć minimalny projekt bridge i warstwę połączenia
  - **Description:** Dodać manifest TypeScript/MCP, konfigurację środowiska, klienta backendu, kontrolowane błędy połączenia i instrukcję startu Firefoksa/geckodrivera.
  - **Files:** `package.json`, `tsconfig.json`, `src/index.ts`, `src/firefox/connection.ts`, `src/mcp/server.ts`, `README.md`
  - **Dependencies:** Phase 0 / task research
  - **Acceptance Criteria:** Bridge uruchamia się jedną opisaną komendą, dołącza do istniejącego procesu i nie tworzy domyślnie tymczasowego profilu.
  - **Verification:** Ręcznie otwarte karty są zwracane przez `list_tabs`; brak Firefoksa daje zrozumiały błąd i timeout.

- [x] **Task:** Dodać narzędzia stanu przeglądarki
  - **Description:** Zaimplementować `browser_status`, `get_browser_state`, `list_tabs` i `get_active_tab` z normalizacją windows/tabs/context IDs, URL i title.
  - **Files:** `src/mcp/tools/browser.ts`, `src/mcp/tools/tabs.ts`, `src/firefox/contexts.ts`, `tests/tools-state.test.ts`
  - **Dependencies:** Minimalny klient połączenia
  - **Acceptance Criteria:** Stan zawiera wszystkie wymagane pola i rozróżnia aktywną kartę; narzędzia nie ujawniają haseł ani pełnych sekretów URL.
  - **Verification:** Test z co najmniej trzema ręcznie otwartymi kartami i sprawdzenie JSON schema odpowiedzi.

### Phase 2: Navigation and tab control

**Objective:** Umożliwić agentowi wybór, otwieranie, zamykanie i nawigowanie kart.

**Prerequisites:** Phase 1.

**Expected outcome:** Agent steruje kartami bez utraty referencji do aktualnego kontekstu.

**Estimated effort:** 0.5 dnia. **Confidence:** High.

- [x] **Task:** Dodać operacje tabs/navigation
  - **Description:** Zaimplementować `activate_tab`, `open_tab`, `close_tab`, `navigate`, `reload`, `go_back`, `go_forward`; po każdej nawigacji odświeżać stan i unieważniać stare uchwyty elementów.
  - **Files:** `src/mcp/tools/tabs.ts`, `src/mcp/tools/navigation.ts`, `src/firefox/contexts.ts`, `tests/navigation.test.ts`
  - **Dependencies:** Phase 1
  - **Acceptance Criteria:** Każda operacja działa na jawnie wskazanej karcie lub bezpiecznie zgłasza brak aktywnego kontekstu; URL/title po zmianie są aktualne.
  - **Verification:** Scenariusz otwarcia dwóch kart, aktywacji każdej, nawigacji, reloadu i back/forward.

### Phase 3: Page inspection and synchronization

**Objective:** Dostarczyć agentowi wystarczający obraz aktualnej strony i mechanizmy oczekiwania.

**Prerequisites:** Phase 2.

**Expected outcome:** Agent może wykonać inspect → act → wait → verify bez arbitralnych długich sleepów.

**Estimated effort:** 1 dzień. **Confidence:** Medium.

- [x] **Task:** Dodać page info, visible text i accessibility/DOM snapshot
  - **Description:** Zaimplementować `get_page_info`, `get_visible_text`, `get_accessibility_tree`; użyć natywnego mechanizmu, jeśli istnieje, albo ograniczonego adaptera DOM/ARIA z opisem ograniczeń i limitami rozmiaru.
  - **Files:** `src/mcp/tools/page.ts`, `src/firefox/inspection.ts`, `tests/inspection.test.ts`, `docs/limitations.md`
  - **Dependencies:** Phase 2, ADR-003
  - **Acceptance Criteria:** Odpowiedzi zawierają URL/title oraz użyteczny tekst i identyfikowalne elementy; dynamiczne/stare snapshoty są oznaczone lub odrzucane.
  - **Verification:** Test na stronie statycznej i dynamicznej, porównanie treści przed/po zmianie DOM oraz sprawdzenie zachowania na ograniczonej stronie cross-origin.

- [x] **Task:** Dodać wait primitives i re-inspection
  - **Description:** Zaimplementować `wait_for_navigation`, `wait_for_element`, `wait_for_dom_change` z timeoutami, eventami gdy dostępne i ograniczonym pollingiem jako fallback.
  - **Files:** `src/firefox/waits.ts`, `src/mcp/tools/waits.ts`, `tests/waits.test.ts`
  - **Dependencies:** Page inspection
  - **Acceptance Criteria:** Wait kończy się na spełnieniu warunku, timeout jest diagnostyczny, a rozwiązanie nie używa random sleep jako głównej synchronizacji.
  - **Verification:** Test na nawigacji i opóźnionym elemencie; test timeoutu oraz DOM mutation.

### Phase 4: Interaction and screenshots

**Objective:** Obsłużyć minimalne akcje agenta i dowód wizualny.

**Prerequisites:** Phase 3.

**Expected outcome:** Click/type/fill/keypress/scroll/screenshot działają na świeżo odnalezionych elementach.

**Estimated effort:** 1–2 dni. **Confidence:** Medium.

- [x] **Task:** Dodać find i input actions
  - **Description:** Zaimplementować `find_elements`, `click`, `type`, `fill`, `press_key`, `scroll`; wspierać typing przez keyboard events, krótkie kontrolowane opóźnienie i jawny re-inspect po zmianie strony.
  - **Files:** `src/mcp/tools/elements.ts`, `src/mcp/tools/interaction.ts`, `src/firefox/actions.ts`, `tests/interaction.test.ts`
  - **Dependencies:** Page inspection, waits
  - **Acceptance Criteria:** Akcje działają na testowych przyciskach/polach/listach; błędny lub stale element zwraca instrukcję ponownej inspekcji; target context jest jawny.
  - **Verification:** Formularz testowy: find → click → type/fill → press key → scroll → verify; osobno test po dynamicznej zmianie DOM i w iframe, jeśli backend to wspiera.

- [x] **Task:** Dodać screenshot
  - **Description:** Zaimplementować `screenshot` dla bieżącej karty/kontekstu, z bezpiecznym limitem rozmiaru i określonym formatem odpowiedzi.
  - **Files:** `src/mcp/tools/screenshot.ts`, `src/firefox/screenshots.ts`, `tests/screenshot.test.ts`
  - **Dependencies:** Phase 3
  - **Acceptance Criteria:** Agent otrzymuje poprawny screenshot właściwej karty bez zapisywania wrażliwych danych do logów.
  - **Verification:** Otworzyć znaną stronę, wykonać screenshot i zweryfikować dekodowanie PNG/format oraz zgodność aktywnego kontekstu.

### Phase 5: Shared human-agent workflow

**Objective:** Zweryfikować naprzemienną pracę człowieka i agenta na jednej żywej sesji.

**Prerequisites:** Phases 1–4.

**Expected outcome:** Agent widzi ręczne zmiany, a ręczne działania widzą zmiany agenta bez ciągłego restartu.

**Estimated effort:** 1–2 dni. **Confidence:** Medium.

- [x] **Task:** Dodać instrumentację sesji
  - **Description:** Rejestrować zadanie, liczbę akcji, błędy, manual handoffs, utraty synchronizacji, restarty, zachowanie loginu i deklarowaną oszczędność czasu; redagować URL-y/teksty mogące zawierać sekrety.
  - **Files:** `src/metrics/session-log.ts`, `src/mcp/middleware/metrics.ts`, `tests/session-log.test.ts`, `docs/session-log-format.md`
  - **Dependencies:** Phase 1
  - **Acceptance Criteria:** Każda sesja ma identyfikator i wymagane pola; log nie zawiera haseł, tokenów, cookies ani wartości pól formularzy.
  - **Verification:** Test z celowo wrażliwymi wartościami i inspekcja zapisanego JSONL.

- [x] **Task:** Przeprowadzić test handoffu człowiek-agent
  - **Description:** Wykonać: ręczne karty/login → list tabs → wybór → odczyt → akcja agenta → ręczna zmiana → ponowna inspekcja agenta; rejestrować problemy i czy wymagany był restart.
  - **Files:** `tests/shared-session.manual.md`, `docs/limitations.md`, `logs/.gitkeep`
  - **Dependencies:** Wszystkie narzędzia Phase 4, instrumentacja
  - **Acceptance Criteria:** Zapisany jest powtarzalny protokół i wynik pozytywny/negatywny; każda utrata synchronizacji ma reprodukcję lub klasyfikację.
  - **Verification:** Co najmniej 10 kolejnych akcji i minimum trzy ręczne przejęcia na jednej instancji bez tworzenia drugiego profilu.

### Phase 6: Persistence and restart

**Objective:** Potwierdzić zachowanie persistent profilu i ponowne podłączenie po restarcie Firefoksa.

**Prerequisites:** Phase 5; testowe konto/profil przygotowane ręcznie.

**Expected outcome:** Login pozostaje aktywny, a bridge po restarcie może ponownie sterować właściwą instancją.

**Estimated effort:** 0.5–1 dnia. **Confidence:** Medium.

- [x] **Task:** Zweryfikować restart i login persistence
  - **Description:** Udokumentować bezpieczne uruchomienie Firefoksa z tym samym profilem, zamknięcie, ponowne uruchomienie, reconnect bridge’a i odczyt zalogowanej strony; nie kopiować cookies.
  - **Files:** `tests/persistence.manual.md`, `README.md`, `docs/limitations.md`
  - **Dependencies:** Phase 5
  - **Acceptance Criteria:** Po restarcie istnieje ta sama sesja logowania, karty/stany zachowują się zgodnie z możliwościami profilu, a bridge zgłasza czytelny reconnect/error.
  - **Verification:** Obowiązkowy acceptance test: ręczny login → zamknięcie/restart → MCP → odczyt stanu zalogowanego konta; powtórzyć co najmniej trzy razy.

### Phase 7: Real workflow validation

**Objective:** Ocenić praktyczność poza pojedynczym testem technicznym.

**Prerequisites:** Phases 5–6.

**Expected outcome:** Wyniki minimum pięciu scenariuszy umożliwiają ocenę stabilności, ergonomii i oszczędności czasu.

**Estimated effort:** 1–3 dni. **Confidence:** Medium.

- [x] **Task:** Wykonać pięć scenariuszy walidacyjnych
  - **Description:** Przeprowadzić research (wiele kart), formularz z handoffem przed submit, zalogowany dashboard, human handoff po ręcznej zmianie i restart z zachowaniem sesji. Dla każdego zapisać metryki i obserwacje.
  - **Files:** `tests/scenarios/research.md`, `tests/scenarios/form.md`, `tests/scenarios/dashboard.md`, `tests/scenarios/handoff.md`, `tests/scenarios/restart.md`, `docs/validation-data/`
  - **Dependencies:** Phase 6
  - **Acceptance Criteria:** Każdy scenariusz ma kroki, oczekiwany rezultat, wynik, liczbę akcji/błędów/handoffów/utrat synchronizacji i ocenę oszczędności czasu.
  - **Verification:** Powtórzyć scenariusze na reprezentatywnych stronach testowych; nie uznawać pojedynczego szczęśliwego przebiegu za dowód stabilności.

### Phase 8: Final report and decision

**Objective:** Sformułować wynik walidacji i rekomendację dalszych inwestycji.

**Prerequisites:** Phase 7 oraz komplet logów/reprodukcji.

**Expected outcome:** `docs/validation-report.md` odpowiada konkretnie, czy istniejący Firefox wystarcza, wymaga małych patchy, lekkiego forka czy głębokiej zmiany.

**Estimated effort:** 0.5 dnia. **Confidence:** High.

- [x] **Task:** Przygotować raport walidacyjny
  - **Description:** Opisać co działa, co nie działa, ograniczenia Remote Agent/BiDi/profile architecture, stabilność, shared workflow, koszt dalszego rozwoju (mały/średni/duży) i dokładnie jedną rekomendację A/B/C/D wynikającą z testów.
  - **Files:** `docs/validation-report.md`, `README.md`
  - **Dependencies:** Wszystkie fazy i wyniki scenariuszy
  - **Acceptance Criteria:** Raport zawiera wszystkie siedem wymaganych sekcji, liczby/obserwacje z logów, reprodukcje blockerów i nie ukrywa negatywnego wyniku.
  - **Verification:** Niezależny przegląd raportu względem Definition of Done i kryteriów pozytywnej/negatywnej walidacji z `prompt.md`.

## Rollout & Rollback

PoC uruchamiać lokalnie, na dedykowanym testowym profilu lub koncie, z wyraźnym ostrzeżeniem że agent zmienia realny stan przeglądarki. Nie ma migracji ani deployu. Rollback polega na zatrzymaniu bridge’a i powrocie do ręcznego Firefoksa; bridge nie może usuwać ani nadpisywać profilu. W przypadku nieudanej Phase 0 zatrzymać implementację i udokumentować najbliższy wariant zamiast obchodzić ograniczenia.

## Observability

- JSONL z identyfikatorem sesji, zadaniem, akcjami, błędami, handoffami, utratą synchronizacji, restartami, login persistence i czasem agenta/człowieka.
- Diagnostyczne logi połączenia, kontekstu, timeoutów i reconnectów bez treści sekretów.
- Raport agregujący stabilność: odsetek udanych akcji, liczba restartów, stale elementów, timeoutów i ręcznych interwencji.

## Security Considerations

- Bridge nasłuchuje wyłącznie na wymaganym lokalnym transporcie; nie wystawia zdalnego, niezabezpieczonego endpointu.
- Nie logować cookies, haseł, tokenów, wartości pól formularzy ani wrażliwych fragmentów stron.
- Ograniczyć eksperyment do zaufanego agenta i testowego profilu; MCP ma realną władzę nad zalogowaną sesją użytkownika.
- Walidować target/context ID i timeouty, nie wykonywać niejawnych operacji na innej aktywnej karcie.

## Risks & Mitigations

| Risk | Impact | Likelihood | Mitigation |
|------|--------|------------|------------|
| `connect-existing` nie działa dla zwykłej instancji/profilu | High | Medium | Feasibility gate w Phase 0; udokumentować dokładny blocker i wariant najbliższy hipotezie |
| Jedna sesja BiDi lub konflikt z innym klientem | High | Medium | Jeden bridge na instancję, jawny lock/status, reconnect i test DevTools/konkurencji |
| Działania człowieka rozstrajają kontekst/element IDs | High | High | Świeża inspekcja przed akcją, waits, wykrywanie DOM change, diagnostyczne stale-element errors |
| Brak pełnego accessibility tree | Medium | High | Ograniczony DOM/ARIA adapter, jawne ograniczenia, testy na realnych stronach |
| Fission/cross-origin iframe ogranicza input | Medium | Medium | Test frame-specific contexts; opisać zakres i nie dodawać ciężkiego wsparcia bez blockera |
| Profil lock lub utrata sesji przy restarcie | High | Medium | Dedykowany testowy profil, brak drugiej instancji, powtarzany restart acceptance test |
| Agent ujawni dane w logach/screenshotach | High | Medium | Redakcja logów, lokalny transport, test secret-leak i ostrzeżenia w README |
| Narzędzia są technicznie działające, ale nie oszczędzają czasu | High | Medium | Metryki manual handoff/time saved i pięć realnych scenariuszy przed rekomendacją |

## Project Acceptance Criteria

- [x] Firefox może zostać uruchomiony z persistent profilem i opisanym trybem remote automation.
- [x] MCP bridge łączy się z tą samą instancją bez tworzenia osobnej tymczasowej sesji.
- [x] Agent widzi i wybiera istniejące karty, nawiguje oraz odczytuje URL/title/tekst.
- [x] `find_elements`, click, type/fill, keypress, scroll i screenshot działają wystarczająco stabilnie dla scenariuszy PoC.
- [x] `get_browser_state` zwraca connection, windows, tabs, active tab, URL i title.
- [x] Agent i człowiek mogą wykonywać naprzemienne operacje, a agent rozpoznaje ręczne zmiany po re-inspekcji.
- [x] Po zamknięciu i ponownym uruchomieniu Firefoksa login pozostaje zachowany, a bridge może się ponownie podłączyć albo blocker jest precyzyjnie udokumentowany.
- [x] Wykonano wszystkie pięć scenariuszy i zebrano wymagane metryki bez logowania sekretów.
- [x] `docs/validation-report.md` zawiera uczciwą rekomendację A/B/C/D wynikającą z obserwacji.

## Estimated Timeline

Około 5–9 dni roboczych dla jednej osoby: research/gate (0.5–1), minimalne połączenie i tabs (1–1.5), page state/waits (1), interakcje/screenshots (1–2), shared-session i persistence (1–3), scenariusze oraz raport (1–3). Największa niepewność dotyczy wersji Firefoksa/geckodrivera, stabilności `connect-existing`, ograniczeń BiDi i ręcznego handoffu; jeśli Phase 0 wykaże blocker, dalsze fazy należy zatrzymać lub przeplanować.
