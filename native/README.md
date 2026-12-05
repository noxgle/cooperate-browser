# Native backend: extension + Python host (F1 done, F2–F5 next)

> **Docker path PARKED (2026-09-29): back to host-native ESR daily-driver.**
> Rationale: MV3 event-page suspend killed the control socket on idle;
> MV2 persistent fixed it, but container X11 papercuts + dual maintenance
> (image rebuilds per extension change) outweighed reproducibility gains.
> Docker files stay in repo for isolated test runs; daily work = below.

## Docker (Linux): browser + host in one container (PARKED, test-only)

Reproducible test/dev environment (NOT a daily-driver replacement — the
profile lives in a volume, separate from your main browser):

```bash
# persistent profile (default):
docker compose -f native/docker/docker-compose.yml up -d
# throwaway profile (reset on down):
docker compose -f native/docker/docker-compose.yml -f native/docker/docker-compose.ephemeral.yml up -d
```

- Image `ffstack:local`: pinned ESR + baked extension (policies force-install) + host; GUI on host `:0`, `--network host` so `127.0.0.1:8765/8767` just works, `shm_size: 2g`.
- Agent bridge stays ON THE HOST (spawned by `one`), talks over loopback.
- Verify: window appears → `node scripts/check-native.mjs` (tabs>0) → `page.probe` (`webdriver=false`).
- Down: `docker compose -f native/docker/docker-compose.yml down` (named volume survives; `down -v` wipes it).
- Headless (no X, CI-friendly): add `-f native/docker/docker-compose.headless.yml`
  (sets `FF_HEADLESS=1` in the entrypoint; screenshots render offscreen).
  Verified: open/navigate/read/`webdriver=false`/JPEG saveTo.
- Alternate ports (parallel stacks): build with `--build-arg WS_PORT=8766 --build-arg TCP_PORT=8768`
  and mirror them into bridge env (`FF_NATIVE_WS_PORT`, `FF_NATIVE_TCP_PORT`);
  extension bakes the ws port at build time (`__WS_PORT__` placeholder).
- Screenshots out: container `/tmp` is its own namespace, invisible from the host. Both compose files mount `./shots` at `/shots` (same path both sides) — agents: `saveTo: "/shots/x.jpg"`, then read via host file tools.
- Lessons: Dockerfile COPY cannot escape build context (kept `native/`); Ubuntu 24.04 already owns UID 1000 (use `ubuntu` user); buildx resolves `dockerfile:` against context dir.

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
firefox -P <test-profile> &
# 2. about:debugging → This Firefox → Load Temporary Add-on → native/extension/manifest.json
#    (or pack: python3 scripts/pack-extension.py + driver.installAddon for scripted setup)
# 3. run with native backend (host spawns automatically):
FF_BACKEND=native npm start
# 4. parity proof:
FF_PARITY_BACKENDS=marionette,native PARITY_LIVE=1 npx vitest run tests/parity
```

Env: `FF_NATIVE_PYTHON=python3` (default), `FF_NATIVE_WS_PORT=8765` (extension
+ host must agree; extension CSP `connect-src` must allow the port).

## Production install path (no flags ever, no AMO)

`scripts/install-esr.sh install` — repeatable, user-local (`~/apps`,
no sudo), fully headless-verified:

1. Firefox ESR 140.16.0 (pinned `ESR_VER`) → `~/apps/firefox-esr` +
   `~/.local/bin/firefox-esr` (SHA256-verified tarball).
2. Dedicated profile `profiles/esr-shared` + `user.js`
   (`xpinstall.signatures.required=false` — ESR-only).
3. Versioned XPI (`dist/ffmcp-native-esr.xpi`) + `policies.json`
   (`force_installed`, `file:///` URL) → unsigned install persists
   across restarts. AMO signing NOT needed on this path.
4. Verify step boots headless ESR and proves the extension online
   via the native backend. `status` / `uninstall` included.

Daily: `firefox-esr --profile profiles/esr-shared` (plain GUI, no flags)
+ persistent host + `FF_BACKEND=native npm start`.
Release + `about:debugging` stays dev-only (temporary addons vanish).
Host autostart (systemd user unit) still open (see native-plan).

Upgrade note: extension 0.3.0 adds the `storage` permission (per-session tab
ownership). Repack/reinstall it (`scripts/pack-extension.py` +
`scripts/install-esr.sh install`) or reload the temporary add-on — an old
0.2.0 install will not keep the session→tab map across background restarts.

## Hard limits (F0 verdict, do not work around)

- Input is synthetic JS events (`isTrusted=false`); trusted widget input
  needs Marionette fallback or a fork (Bugzilla 1316741: no `chrome.debugger`
  in Firefox, 9 years NEW).
- No `about:`/system pages (match patterns), no native AX tree (DOM/ARIA
  adapter reused), visible-tab screenshots only.
- One extension↔host socket, but **many MCP bridges** share it: the host is a
  multi-session multiplexer. Each bridge has a unique `bridgeId` and owns one
  tab; `SESSION_ID` is only a label and may repeat across sessions.
  Marionette remains single-session (geckodriver holds one WebDriver session).
