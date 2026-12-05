import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config.js";
import { redact, summarizeSession } from "../src/metrics/session-log.js";
import { bumpSnapshot, currentSnapshotGeneration } from "../src/firefox/contexts.js";
import { keyName, clearRegistryForTests } from "../src/firefox/actions.js";

describe("config", () => {
  it("loads defaults", () => {
    const cfg = loadConfig({});
    expect(cfg.geckodriverUrl).toBe("http://127.0.0.1:4444");
    expect(cfg.marionettePort).toBe(2828);
    expect(cfg.sessionId).toMatch(/^poc-/);
  });

  it("respects env overrides", () => {
    const cfg = loadConfig({ GECKODRIVER_URL: "http://127.0.0.1:4455", MARIONETTE_PORT: "2829", ACTION_DELAY_MS: "0" } as never);
    expect(cfg.geckodriverUrl).toBe("http://127.0.0.1:4455");
    expect(cfg.marionettePort).toBe(2829);
    expect(cfg.actionDelayMs).toBe(0);
  });

  it("gives every bridge process its own id even with the same SESSION_ID", () => {
    const a = loadConfig({ SESSION_ID: "one-manual-1" });
    const b = loadConfig({ SESSION_ID: "one-manual-1" });
    expect(a.sessionId).toBe(b.sessionId); // label may repeat
    expect(a.bridgeId).not.toBe(b.bridgeId); // tab ownership key must not
    expect(a.sessionLogPath).toContain(String(process.pid));
  });
});

describe("session-log redaction", () => {
  it("redacts secrets and keeps shape", () => {
    expect(redact("my password=abc token xyz")).not.toContain("abc");
    expect(redact("my password=abc token xyz")).toContain("[REDACTED]");
    const row = summarizeSession({
      task: "research",
      agentActions: 10,
      errors: 1,
      manualHandoffs: 2,
      desyncs: 1,
      browserRestarts: 0,
      loginPreserved: true,
      timeSaved: "yes, ~10 min",
      notes: "user password should never leak",
    });
    expect(row["liczba_akcji_agenta"]).toBe(10);
    expect(JSON.stringify(row)).not.toContain("abc");
  });
});

describe("snapshot generation", () => {
  it("bumps on demand", () => {
    const before = currentSnapshotGeneration();
    bumpSnapshot();
    expect(currentSnapshotGeneration()).toBeGreaterThan(before);
  });
});

describe("keys", () => {
  it("resolves selenium keys and single chars", () => {
    expect(typeof keyName("Enter")).toBe("string");
    expect(keyName("a")).toBe("a");
    expect(() => keyName("NotARealKey123")).toThrow();
    clearRegistryForTests();
  });
});
