# Agent setup — jak podpiąć agenta do współdzielonego Firefoksa

Scenariusz docelowy: Ty przeglądasz, agent działa w **tym samym** Firefoksie
(profil testowy, zero flag automation). Najpierw działa przeglądarka + host
(`scripts/stack.sh start` albo ręcznie), potem podpinasz klienta.

## 1. `one` (główny klient)

Wpis w `~/.config/one/settings.json` (klucz `mcpServers`):

```json
{ "mcpServers": { "firefox-shared": {
  "command": "node",
  "args": ["/home/picon/workspace/mcp/cooperate-browser/dist/src/index.js"],
  "env": { "SESSION_ID": "praca-1",
           "FF_PROFILE": "esr-shared",
           "MAX_SNAPSHOT_NODES": "80",
           "MAX_TEXT_CHARS": "3000" }
} } }
```

- Ścieżkę `args` podmień na własną (repo → `dist/` po `npm run build`).
- `FF_PROFILE` musi zgadzać się z profilem działającego Firefoksa — inaczej
  mostek odmawia (koniec z cichą pracą na złym profilu).
- Limity `MAX_*` chronią przed odrzutami chunka (`one` nie przełyka dużych
  wyników; szczegóły w `docs/limitations.md`).
- Po KAŻDEJ zmianie wpisu: restart `one` (TUI wczytuje konfig raz).

Weryfikacja: `/mcp list` → `firefox-shared` z 25 narzędziami.

## 2. Claude Code

```bash
claude mcp add firefox-shared \
  --env SESSION_ID=praca-1 --env FF_PROFILE=esr-shared \
  --env MAX_SNAPSHOT_NODES=80 --env MAX_TEXT_CHARS=3000 \
  -- node /home/picon/workspace/mcp/cooperate-browser/dist/src/index.js
```

albo ręcznie w `mcp_settings.json` (ten sam kształt co wyżej).

## 3. MCP Inspector (tylko debug)

```bash
npx @modelcontextprotocol/inspector node dist/src/index.js
```

Do podglądu narzędzi i ręcznych wywołań — nie do pracy z agentem.

## 4. Weryfikacja podpięcia: `browser_status`

```json
{ "backend": "native", "connected": true,
  "firefoxInstances": [{"pid": 4623, "profile": ".../esr-shared"}],
  "expectedProfile": "esr-shared" }
```

- `instanceAmbiguous: true` → chodzą 2+ przeglądarki; zapis zablokowany do
  zostawienia jednej (sprawdź okna, nie procesy).
- `instanceUnknown: true` → sandbox klienta chowa `/proc`; potwierdź wzrokowo.
- `expectedProfile` vs `firefoxInstances` muszą się zgadzać.

## 5. Starter: otwórz wikipedię

Wklej agentowi:

> Otwórz wikipedię: `open_tab https://www.wikipedia.org`, potem
> `get_visible_text` i streść treść w 2 zdaniach.

Oczekiwane: nowa karta w TWOIM oknie (samo wyskoczy na wierzch), streszczenie
bez błędów. To cały „hello world" integracji.

## 6. Troubleshooting

| Objaw | Przyczyna | Fix |
|---|---|---|
| `MCP closed stdout` | FATAL przy starcie mostka | czytaj stderr: mismatch profilu / brak Firefoksa / zajęty port 8765 |
| `Separator … chunk exceed` | za duży wynik dla klienta | mniejsze `MAX_*` / `maxNodes` per call; screenshoty jako `jpeg` lub `saveTo: /tmp/…` |
| `…refused: N instances…` | 2+ przeglądarki | zamknij nadmiarowe okno (odczyt działa, zapis wraca po tym) |
| `Session/port busy` | martwy host/mostek trzyma slot | znajdź PID (`ss -ltnp`), ubij stracha, nie przeglądarkę |
| `FF_PROFILE mismatch` | zły profil działa | odpal właściwy albo `launch_browser`, albo zmień `FF_PROFILE` |
| Pytanie „new profile / quit" | martwy lock profilu | usuń `profiles/<nazwa>/lock` + `.parentlock` (procesu nie ma) |
| Modal downgrade | profil dotknięty nowszym Firefoksem | osobny profil per kanał (strażnik w `stack.sh` i `launch_browser`) |

## 7. Zasady operacyjne

1. Jedna instancja przeglądarki do zapisu; druga (np. prywatna) najwyżej czyta.
2. Profil testowy — nigdy główny (agent widzi ciasteczka i klika).
3. Haseł nie dyktuj agentowi; logowanie zawsze ręczne.
4. UID-e elementów żyją jeden snapshot — po nawigacji `find_elements` od nowa.
5. Agent z shellem (`bash`) omija wszystkie guardy mostka (zaobserwowane: sam
   `kill` procesów) — ufaj agentowi albo odbierz mu basha.
