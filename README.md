# Firefox shared-session MCP — start od zera

Agent AI pracuje w **tej samej** instancji Firefoksa co człowiek, na zwykłym profilu, bez flag automation (`navigator.webdriver === false`).

## Wymagania

- Linux, Node.js ≥ 20.19, Python 3 + `websockets` (`pip install websockets`), curl, `wmctrl`/`xprop` (focus okna, opcjonalnie).
- Osobny **profil testowy** — agent ma władzę nad podpiętym profilem (ciasteczka, sesje). Nigdy główny profil.

## Krok 1 — instalacja (raz)

```bash
npm install
scripts/install-esr.sh install   # Firefox ESR user-local (~/apps, bez sudo) + rozszerzenie na stałe przez policies
scripts/install-esr.sh status    # wszystko OK?
```

Skrypt pobiera ESR (SHA256), tworzy profil `profiles/esr-shared`, pakuje rozszerzenie i wymusza instalację polityką. Bez AMO, bez podpisów, w całości automatycznie.

## Krok 2 — start (każdorazowo)

```bash
scripts/stack.sh --backend native start --profile esr-shared --session-id praca-1
```

Stawia: zwykły Firefox + host Pythona + mostek MCP (foreground — terminal zostaje zajęty). Koniec pracy:
```bash
scripts/stack.sh stop --session-id praca-1
```

## Krok 3 — agent (raz na klienta)

Wpis MCP (stdio, spawnuje własny mostek):
```json
{ "mcpServers": { "firefox-shared": {
  "command": "node",
  "args": ["/ścieżka-do-repo/dist/src/index.js"],
  "env": { "SESSION_ID": "praca-1" }
} } }
```
`npm run build` po każdej zmianie w `src/`. W `one`: globalnie `~/.config/one/settings.json`, weryfikacja: `/mcp list`.

## Krok 4 — ręcznie (zawsze Ty)

1. Pracuj w oknie Firefoksa normalnie (karty, logowanie — haseł nie dyktuj agentowi).
2. **Jedna instancja naraz** — druga otwarta przeglądarka blokuje zapis agenta (celowo; odczyt działa). Sprawdź: `browser_status` → `instanceAmbiguous`.
3. Po akcji agenta okno samo wyskakuje na wierzch. Nie widzisz zmian? Porównaj okna (`xprop _NET_WM_PID`) — pisałeś może w innym.

## Pętla agenta

`get_browser_state` → `list_tabs` → `activate_tab` → `get_visible_text` → `find_elements` → `click`/`type`/`fill` → `wait_*` → verify. UID-e elementów żyją jeden snapshot — po nawigacji rób `find_elements` od nowa.

## Co dalej czytać

- `native/README.md` — backend, host, limity (syntetyczny input, brak `about:`).
- `docs/native-plan.md` — gate F0, fazy F1–F5, decyzje.
- `docs/validation-data/` — wyniki scenariuszy; `tests/*.manual.md` — protokoły handoff/restartu.
