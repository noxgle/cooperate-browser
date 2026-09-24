# Native backend: extension + Python host (F1 done, F2–F5 next)

Chain (no `--marionette`, no geckodriver, no Selenium):

```
MCP bridge (TS, FF_BACKEND=native)
  --NDJSON stdio--> native/host.py (python3 + websockets)
  --ws 127.0.0.1:8765--> native/extension (MV3, background scripts)
  --tabs/windows/webNavigation/scripting--> page (navigator.webdriver stays false)
```

## Dev loop (temporary install, no signing needed)

```bash
# 1. plain Firefox, any profile, NO flags:
firefox -P <testowy> &
# 2. about:debugging → This Firefox → Load Temporary Add-on → native/extension/manifest.json
#    (or pack: python3 scripts/pack-extension.py + driver.installAddon for scripted setup)
# 3. run with native backend (host spawns automatically):
FF_BACKEND=native npm start
# 4. parity proof:
FF_PARITY_BACKENDS=marionette,native PARITY_LIVE=1 npx vitest run tests/parity
```

Env: `FF_NATIVE_PYTHON=python3` (default), `FF_NATIVE_WS_PORT=8765` (extension
+ host must agree; extension CSP `connect-src` must allow the port).

## Production install path (no flags ever)

1. Sign the extension via AMO (self-hosted signed channel) → permanent
   install on Release; `about:debugging` stays dev-only (temporary addons
   vanish on restart).
2. Host: `pip install websockets`, autostart optional (systemd user unit).
3. Bridge default stays `marionette` until F5 parity passes; daily-driver
   flips to `native` per-tool as phases land.

## Hard limits (F0 verdict, do not work around)

- Input is synthetic JS events (`isTrusted=false`); trusted widget input
  needs Marionette fallback or a fork (Bugzilla 1316741: no `chrome.debugger`
  in Firefox, 9 years NEW).
- No `about:`/system pages (match patterns), no native AX tree (DOM/ARIA
  adapter reused), visible-tab screenshots only.
- One extension↔host connection at a time (same 1-session rule as Marionette).
