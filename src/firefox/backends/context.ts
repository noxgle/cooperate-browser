import type { Backend } from "./backend.js";
import { backendFromEnv } from "./index.js";

let backend: Backend | null = null;

/**
 * Hard backend selection (no hybrid, no silent fallback).
 * FF_BACKEND=native|marionette (default: native). Marionette modules stay
 * in the repo ONLY as the parity oracle (tests/parity) and explicit
 * FF_BACKEND=marionette debugging — never as a runtime fallback.
 */
export function getBackend(env: NodeJS.ProcessEnv = process.env): Backend {
  if (!backend) backend = backendFromEnv(env);
  return backend;
}

/** Test hook: swap the singleton (unit tests). */
export function setBackendForTests(next: Backend | null): void {
  backend = next;
}
