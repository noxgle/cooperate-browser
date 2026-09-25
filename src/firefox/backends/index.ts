import type { Backend, BackendName } from "./backend.js";
import { MarionetteBackend } from "./marionette.js";
import { NativeBackend } from "./native.js";

export function backendFromEnv(env: NodeJS.ProcessEnv = process.env): Backend {
  const name = (env.FF_BACKEND ?? "native").toLowerCase();
  if (name === "native") return new NativeBackend();
  if (name === "marionette") return new MarionetteBackend();
  throw new Error(
    `unknown FF_BACKEND='${env.FF_BACKEND}' (expected 'native' or 'marionette'). ` +
      `Native needs the extension + Python host (native/README.md); ` +
      `marionette needs Firefox --marionette + geckodriver --connect-existing.`,
  );
}

export function backendNamesFromEnv(env: NodeJS.ProcessEnv = process.env): BackendName[] {
  const raw = (env.FF_PARITY_BACKENDS ?? "marionette").toLowerCase();
  const out: BackendName[] = [];
  for (const part of raw.split(",")) {
    const n = part.trim();
    if (n === "marionette" || n === "native") out.push(n);
  }
  if (out.length === 0) throw new Error(`FF_PARITY_BACKENDS='${env.FF_PARITY_BACKENDS}' selects no backend`);
  return [...new Set(out)];
}

export function createBackend(name: BackendName): Backend {
  return name === "native" ? new NativeBackend() : new MarionetteBackend();
}
