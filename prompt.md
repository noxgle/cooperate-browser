Jesteś senior software engineerem i browser automation engineerem.

Twoim zadaniem NIE jest budowa nowej przeglądarki ani fork Firefoksa.

Twoim zadaniem jest możliwie szybko zwalidować hipotezę:

**Czy współdzielona praca człowieka i agenta AI na tej samej realnej sesji Firefoksa jest praktyczna i użyteczna w codziennym korzystaniu z internetu?**

Masz zbudować możliwie mały, działający proof of concept, wykorzystujący istniejącego Firefoksa i jego aktualne mechanizmy zdalnego sterowania.

# Cel walidacji

Chcę móc normalnie korzystać z Firefoksa jako człowiek, a następnie podłączyć agenta AI, który:

* widzi istniejące karty,
* może wybrać kartę,
* może otworzyć nową kartę,
* może nawigować,
* może odczytać zawartość strony,
* może znaleźć element,
* może kliknąć,
* może wpisać tekst,
* może scrollować,
* może zrobić screenshot,
* może kontynuować pracę w tej samej sesji i profilu użytkownika.

Najważniejsze:

**Nie twórz osobnej tymczasowej sesji browserowej dla agenta.**

Agent ma pracować na tej samej realnej instancji/profilu Firefoksa, na której pracuje użytkownik, jeśli aktualne możliwości Firefoksa na to pozwalają.

Jeżeli istnieją ograniczenia techniczne, udokumentuj je precyzyjnie i wybierz najbliższy możliwy wariant.

# To NIE jest projekt produkcyjny

Nie buduj:

* forka Firefoksa,
* własnego browser engine,
* nowego GUI browsera,
* rozbudowanego permission systemu,
* własnego automation protocol,
* wieloplatformowego produktu,
* systemu dystrybucji.

To jest walidacja hipotezy.

Priorytet:

1. szybkość implementacji,
2. działający shared-session workflow,
3. ergonomia użycia,
4. zebranie ograniczeń,
5. decyzja czy warto inwestować dalej.

# Najpierw research

Przed implementacją sprawdź aktualny stan:

* Firefox Remote Agent,
* WebDriver BiDi,
* Marionette,
* dostęp do istniejących kart,
* możliwość dołączenia do już uruchomionej instancji,
* obsługę persistent profile,
* ograniczenia związane z uruchamianiem Firefoksa z remote automation,
* accessibility tree,
* input actions,
* screenshots.

Nie zgaduj API.

Sprawdź aktualną dokumentację i aktualny Firefox source/testy, jeśli będzie to potrzebne.

# Preferowana architektura PoC

Preferowany model:

AI Agent
↓
MCP Server / MCP Bridge
↓
Firefox Remote Agent / WebDriver BiDi / istniejący mechanizm Firefox
↓
Normalny Firefox
↓
Persistent user profile

Nie implementuj własnego control plane wewnątrz Firefoksa.

MCP bridge ma być cienki.

# Kluczowe pytanie badawcze

Najpierw ustal:

**Czy można bezpiecznie i stabilnie podłączyć automation/control client do tej samej instancji Firefoksa i tego samego profilu, którego użytkownik używa ręcznie?**

Jeżeli tak:

* wykorzystaj to.

Jeżeli nie:

* ustal dokładnie dlaczego,
* sprawdź najbliższe alternatywy,
* nie obchodź ograniczeń ryzykownymi hackami bez potrzeby.

# Minimalny zestaw MCP tools

Zaimplementuj tylko narzędzia potrzebne do walidacji.

## Browser

browser_status

## Tabs

list_tabs
get_active_tab
activate_tab
open_tab
close_tab

## Navigation

navigate
reload
go_back
go_forward

## Page

get_page_info
get_visible_text
get_accessibility_tree

## Elements

find_elements

## Interaction

click
type
fill
press_key
scroll

## Screenshot

screenshot

Nie dodawaj więcej, dopóki powyższe nie działa stabilnie.

# get_browser_state

Dodaj jedno pomocnicze narzędzie:

get_browser_state

które zwraca przynajmniej:

* browser connected,
* windows,
* tabs,
* active tab,
* URL,
* title.

Agent powinien móc od tego zaczynać pracę.

# Persistent profile

PoC powinien korzystać z realnego persistent profile, jeżeli pozwala na to wybrany mechanizm.

Najważniejszy acceptance test:

1. użytkownik ręcznie loguje się do strony,
2. zamyka lub restartuje Firefox,
3. uruchamia go ponownie z tym samym profilem,
4. agent korzysta z tej samej zalogowanej sesji.

Nie kopiuj ręcznie cookies.

Nie twórz własnego cookie store.

# Human + Agent workflow

PoC ma umożliwić taki scenariusz:

1. Użytkownik uruchamia Firefox.
2. Użytkownik ręcznie otwiera kilka stron.
3. Użytkownik loguje się ręcznie.
4. Agent łączy się do MCP.
5. Agent wykonuje list_tabs().
6. Agent rozpoznaje istniejące karty.
7. Agent wybiera jedną kartę.
8. Agent odczytuje stronę.
9. Agent klika element.
10. Agent wpisuje tekst.
11. Użytkownik ręcznie wykonuje kolejną operację.
12. Agent ponownie odczytuje zmieniony stan.
13. Obie strony korzystają z tej samej sesji.

Jeżeli tego scenariusza nie da się osiągnąć bez modyfikacji Firefoksa, to jest kluczowy wynik walidacji i należy go jasno opisać.

# Human-like interaction

Na potrzeby PoC nie buduj skomplikowanego systemu human-like behavior.

Dodaj prostą możliwość:

* krótkiego opóźnienia pomiędzy akcjami,
* typing mode z keyboard events,
* event-driven waits,
* ponownej inspekcji po zmianie strony.

Preferuj:

inspect → act → wait → verify

nad:

inspect once → wykonaj długą sekwencję akcji.

Nie używaj random sleep jako głównego mechanizmu synchronizacji.

Jeżeli potrzebujesz opóźnień, stosuj małe, kontrolowane wartości.

# Wait primitives

Jeżeli wybrany backend na to pozwala, zaimplementuj:

wait_for_navigation
wait_for_element
wait_for_dom_change

Jeżeli nie, zaimplementuj minimalny wrapper pozwalający agentowi uniknąć arbitralnych sleepów.

# Nie optymalizuj przedwcześnie

Nie rozwiązuj na tym etapie:

* perfect stale element handling,
* pełnego Shadow DOM support,
* pełnego cross-origin frame support,
* całego network API,
* cookies API,
* clipboard API,
* downloads API,
* multiple profiles management,
* full browser lifecycle supervisor.

Jeżeli coś z tego pojawi się jako blocker walidacji, wtedy dodaj minimalną obsługę.

# MCP bridge

MCP bridge powinien być prosty do uruchomienia.

Docelowy workflow developerski:

install dependencies

start Firefox in required mode

start MCP bridge

connect agent

Dokumentacja powinna zawierać konkretne komendy.

# Nie buduj ciężkiej infrastruktury

Unikaj:

* baz danych,
* distributed services,
* Docker, jeśli nie jest potrzebny,
* rozbudowanego config systemu,
* własnego IPC,
* własnego browser process managera.

Jeżeli wystarczy pojedynczy proces Node.js/Python/Rust jako MCP bridge, wybierz najprostsze rozwiązanie.

Preferuj TypeScript, jeśli integracja MCP i WebDriver BiDi jest wygodna w tym stacku.

# Struktura projektu

Projekt PoC powinien być mały.

Przykładowo:

poc/
src/
mcp/
firefox/
tools/
tests/
docs/
package.json
README.md

Nie twórz dużego monorepo.

# Measurement / walidacja

To bardzo ważne.

Celem nie jest tylko to, żeby "technicznie działało".

Musisz odpowiedzieć, czy rozwiązanie jest praktyczne.

Dodaj prosty system logowania sesji testowych.

Dla każdej sesji zapisuj:

* zadanie,
* liczba akcji agenta,
* liczba błędów,
* liczba manualnych przejęć przez użytkownika,
* liczba przypadków utraty synchronizacji,
* czy trzeba było restartować browser,
* czy sesja logowania została zachowana,
* czy agent faktycznie oszczędził czas.

Nie loguj sekretów ani haseł.

# Scenariusze walidacyjne

Przetestuj minimum 5 realnych scenariuszy.

## Scenariusz 1 — research

Użytkownik otwiera kilka kart z artykułami.

Agent:

* listuje karty,
* wybiera właściwe,
* czyta treść,
* otwiera dodatkowe źródło.

## Scenariusz 2 — formularz

Użytkownik otwiera formularz.

Agent:

* znajduje pola,
* wpisuje dane testowe,
* użytkownik przejmuje kontrolę przed submit.

## Scenariusz 3 — dashboard

Użytkownik jest zalogowany do aplikacji webowej.

Agent:

* używa istniejącej sesji,
* przechodzi do wybranej sekcji,
* odczytuje dane.

## Scenariusz 4 — human handoff

Agent wykonuje część pracy.

Użytkownik ręcznie zmienia stan strony.

Agent ponownie odczytuje stan i kontynuuje.

## Scenariusz 5 — restart

Firefox zostaje zamknięty.

Po ponownym uruchomieniu z tym samym profilem:

* sesja logowania nadal istnieje,
* MCP ponownie może sterować browserem.

# Kryteria sukcesu PoC

Walidacja jest pozytywna, jeśli większość poniższych punktów działa bez ciągłych workaroundów:

1. agent widzi istniejące karty,
2. agent pracuje na realnym profilu użytkownika,
3. login session jest zachowana,
4. użytkownik i agent mogą pracować naprzemiennie,
5. agent poprawnie reaguje na zmiany stanu strony,
6. click/type/scroll są wystarczająco stabilne,
7. nie trzeba restartować Firefoksa co kilka zadań,
8. MCP bridge jest prosty w uruchomieniu,
9. rozwiązanie faktycznie oszczędza użytkownikowi czas.

# Kryteria negatywnej walidacji

Nie próbuj za wszelką cenę udowodnić, że pomysł działa.

Walidacja jest negatywna lub wymaga forka, jeśli np.:

* istniejącego Firefoksa nie da się sensownie podłączyć do shared-session automation,
* agent musi zawsze uruchamiać osobny profil,
* istniejące karty użytkownika są niedostępne,
* interakcje są niestabilne,
* Remote Agent/BiDi wymaga zbyt wielu ograniczeń,
* ręczne działania użytkownika stale rozbijają automation,
* konieczne są duże patche do Firefoksa.

Jeżeli tak jest, opisz dokładnie blocker.

To będzie podstawa decyzji o budowie forka.

# Końcowy raport

Po zakończeniu implementacji i testów przygotuj:

docs/validation-report.md

Raport musi zawierać:

## 1. Co działa

Konkretnie.

## 2. Co nie działa

Konkretnie.

## 3. Ograniczenia Firefoksa

Które wynikają z Remote Agent/BiDi/profile architecture.

## 4. Stabilność

Jak często występują problemy.

## 5. Shared human-agent workflow

Czy rzeczywiście działa na jednej sesji.

## 6. Koszt dalszego rozwoju

Oszacuj względnie:

* mały,
* średni,
* duży.

Bez sztucznej precyzji.

## 7. Rekomendacja techniczna

Jedna z:

A. istniejący Firefox + MCP bridge wystarcza

B. istniejący Firefox + małe patche wystarczy

C. potrzebny jest lekki fork

D. potrzebny jest głęboki fork / native MCP control plane

Rekomendacja ma wynikać z testów, nie z wcześniejszych założeń.

# Sposób pracy

Pracuj iteracyjnie.

## Faza 0 — research

Sprawdź aktualne możliwości Firefoksa.

## Faza 1 — minimal connection

Połącz się z Firefoxem i wykonaj:

get browser state / list tabs.

## Faza 2 — navigation

Dodaj:

* open tab,
* activate tab,
* navigate.

## Faza 3 — page state

Dodaj:

* visible text,
* accessibility tree.

## Faza 4 — interaction

Dodaj:

* find,
* click,
* type,
* scroll.

## Faza 5 — shared-session tests

Przetestuj pracę ręczną i agentową naprzemiennie.

## Faza 6 — persistence

Przetestuj profile i restart.

## Faza 7 — real workflows

Przeprowadź pięć scenariuszy walidacyjnych.

## Faza 8 — raport

Przygotuj validation-report.md.

# Ważne

Nie kończ na analizie.

Masz faktycznie stworzyć działający PoC.

Nie buduj więcej niż potrzeba do odpowiedzi na główne pytanie:

**Czy istniejący Firefox może być praktycznym wspólnym środowiskiem pracy dla człowieka i agenta AI bez budowania pełnego forka przeglądarki?**

Jeśli odpowiedź brzmi "nie", znajdź dokładny techniczny powód.

Jeśli odpowiedź brzmi "tak", dostarcz minimalne rozwiązanie, które mogę faktycznie używać przez kilka dni w codziennej pracy.

# Definition of Done

PoC jest ukończony, gdy mogę:

1. uruchomić Firefox z persistent profile,
2. ręcznie otworzyć kilka kart,
3. ręcznie zalogować się do strony,
4. podłączyć agenta MCP,
5. wykonać list_tabs,
6. wybrać istniejącą kartę,
7. odczytać jej zawartość,
8. znaleźć element,
9. kliknąć,
10. wpisać tekst,
11. przewinąć,
12. ręcznie przejąć kontrolę,
13. zmienić stronę,
14. oddać kontrolę agentowi,
15. agent ponownie rozpoznaje aktualny stan,
16. zamknąć i uruchomić Firefox ponownie,
17. zachować zalogowaną sesję,
18. używać rozwiązania w kilku rzeczywistych zadaniach,
19. otrzymać raport mówiący, czy pełny fork Firefoksa ma techniczne uzasadnienie.

Najważniejszy priorytet:

**Validate the workflow before building the browser.**

