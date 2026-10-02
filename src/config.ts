/**
 * Central PoC configuration. Env-driven, no heavy config system.
 *
 * Required workflow:
 *  1. `firefox --marionette [--marionette-port 2828] -P <profile>`
 *  2. `geckodriver --connect-existing --marionette-port 2828 --port 4444`
 *  3. `GECKODRIVER_URL=http://127.0.0.1:4444 npm start`
 */
export interface BridgeConfig {
  geckodriverUrl: string;
  marionettePort: number;
  actionDelayMs: number;
  defaultTimeoutMs: number;
  maxTextChars: number;
  maxSnapshotNodes: number;
  sessionLogPath: string;
  sessionId: string;
  /**
   * The profile THIS bridge works with (name or path). Enforced on connect:
   * no matching running instance -> hard error (silent work on the wrong
   * profile is exactly the bug class this project keeps hunting).
   * FF_AGENT_PROFILE stays as a deprecated fallback for launch default.
   */
  profile: string;
  /**
   * FF_HEADLESS=1: launch_browser spawns Firefox-ESR with --headless.
   * Default GUI.
   */
  headless: boolean;
  /**
   * FF_AUTO_LAUNCH=0 disables it (default ON). When enabled and the
   * scan shows zero Firefox-ESR instances, ensureConnected() opens ESR
   * itself (GUI unless headless). Plain Release is ignored, never opened.
   */
  autoLaunch: boolean;
}

function num(env: string | undefined, fallback: number): number {
  const v = Number(env);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const now = new Date().toISOString().replace(/[:.]/g, "-");
  return {
    geckodriverUrl: env.GECKODRIVER_URL ?? "http://127.0.0.1:4444",
    marionettePort: num(env.MARIONETTE_PORT, 2828),
    actionDelayMs: num(env.ACTION_DELAY_MS, 120),
    defaultTimeoutMs: num(env.DEFAULT_TIMEOUT_MS, 10_000),
    // Conservative defaults: MCP clients (e.g. `one`) chunk or reject
    // oversized tool results ("Separator is not found, and chunk exceed
    // the limit"). Raise via env for clients with bigger previews.
    maxTextChars: num(env.MAX_TEXT_CHARS, 6_000),
    maxSnapshotNodes: num(env.MAX_SNAPSHOT_NODES, 150),
    sessionLogPath:
      env.SESSION_LOG_PATH ?? `logs/session-${env.SESSION_ID ?? now}.jsonl`,
    sessionId: env.SESSION_ID ?? `poc-${now}`,
    profile: env.FF_PROFILE ?? env.FF_AGENT_PROFILE ?? "esr-shared",
    headless: /^(1|true|yes)$/i.test(env.FF_HEADLESS ?? ""),
    autoLaunch: env.FF_AUTO_LAUNCH === undefined ? true : /^(1|true|yes)$/i.test(env.FF_AUTO_LAUNCH),
  };
}
