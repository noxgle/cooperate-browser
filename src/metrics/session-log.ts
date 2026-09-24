import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export interface SessionMetrics {
  task: string;
  agentActions: number;
  errors: number;
  manualHandoffs: number;
  desyncs: number;
  browserRestarts: number;
  loginPreserved: boolean | null;
  timeSaved: string | null;
  notes?: string;
}

export interface SessionEvent {
  sessionId: string;
  ts: string;
  tool: string;
  ok: boolean;
  ms: number;
  detail?: string;
}

const REDACT_KEYS = ["password", "passwd", "token", "cookie", "secret", "authorization", "sessionid"];

export function redact(text: string): string {
  let out = text;
  // Redact key=value / key: value pairs including the secret value.
  for (const k of REDACT_KEYS) {
    out = out.replace(new RegExp(`${k}\\s*[:=]\\s*\\S+`, "gi"), `${k}=[REDACTED]`);
    out = out.replace(new RegExp(`(["']${k}["']\\s*:\\s*["'])[^"']+`, "gi"), `$1[REDACTED]`);
  }
  // Redact long bearer-ish tokens conservatively.
  out = out.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED-JWT]");
  return out;
}

export async function appendSessionEvent(logPath: string, event: SessionEvent): Promise<void> {
  await mkdir(dirname(logPath), { recursive: true });
  const line = JSON.stringify({
    ...event,
    detail: event.detail ? redact(event.detail).slice(0, 2000) : undefined,
  });
  await appendFile(logPath, line + "\n", "utf8");
}

/** Build the per-session summary row required by prompt.md measurement section. */
export function summarizeSession(input: SessionMetrics): Record<string, unknown> {
  return {
    zadanie: input.task,
    liczba_akcji_agenta: input.agentActions,
    liczba_bledow: input.errors,
    liczba_manualnych_przejec: input.manualHandoffs,
    liczba_ulat_sync: input.desyncs,
    czy_restartowano_browser: input.browserRestarts > 0,
    liczba_restartow: input.browserRestarts,
    czy_sesja_logowania_zachowana: input.loginPreserved,
    czy_agent_oszczedzil_czas: input.timeSaved,
    notatki: input.notes ? redact(input.notes) : undefined,
  };
}
