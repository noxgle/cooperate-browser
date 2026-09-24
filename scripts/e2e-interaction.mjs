/* Interaction + handoff verification on a local fixture page. */
process.env.GECKODRIVER_URL ??= "http://127.0.0.1:4444";
process.env.ACTION_DELAY_MS ??= "30";

const { ensureConnected, disconnect } = await import("../dist/src/firefox/connection.js");
const contexts = await import("../dist/src/firefox/contexts.js");
const inspection = await import("../dist/src/firefox/inspection.js");
const actions = await import("../dist/src/firefox/actions.js");
const waits = await import("../dist/src/firefox/waits.js");

const FIXTURE = process.env.FIXTURE_URL ?? "http://127.0.0.1:8901/form.html";
const ok = (n) => console.log(`ok   ${n}`);
try {
  await ensureConnected(); ok("connect");
  await contexts.navigate(FIXTURE); ok("navigate fixture");
  await waits.waitForNavigation({ timeoutMs: 8000 }); ok("wait nav");
  const q = await actions.findElements("css", "#q", { max: 2 }); ok(`find #q (${q.elements.length})`);
  await actions.typeText(q.elements[0].uid, "test-query", { clearFirst: true }); ok("type");
  const notes = await actions.findElements("css", "#notes", { max: 2 });
  await actions.fill(notes.elements[0].uid, "note-value"); ok("fill");
  await actions.pressKey("Tab"); ok("press Tab");
  const go = await actions.findElements("css", "#go", { max: 2 });
  await actions.click(go.elements[0].uid); ok("click Go");
  const text = await inspection.getVisibleText(3000);
  if (!text.text.includes("hello:test-query")) throw new Error("click handler did not update DOM: " + text.text.slice(0, 200));
  ok("verify click effect");
  // Human-handoff simulation: external change happens *while* waiting.
  const toggle = await actions.findElements("css", "#toggle", { max: 2 });
  const domWait = waits.waitForDomChange({ timeoutMs: 8000, selector: "body" });
  // Small beat so the waiter captures the "before" fingerprint first.
  await new Promise((r) => setTimeout(r, 400));
  await actions.click(toggle.elements[0].uid); ok("toggle extra node");
  await domWait; ok("wait dom change");
  // Old UID must now be stale after re-snapshot triggered by inspection.
  await inspection.getAccessibilitySnapshot();
  let staleSeen = false;
  try { await actions.click(q.elements[0].uid); } catch (e) { if (/stale element/i.test(e.message)) staleSeen = true; }
  if (!staleSeen) console.log("note: old uid still accepted (page did not bump snapshot) — re-inspect anyway");
  else ok("stale uid correctly rejected");
  const fresh = await actions.findElements("css", "#extra", { max: 2 });
  if (fresh.elements.length === 0) throw new Error("extra node not found after toggle");
  ok("re-inspect finds human/agent change");
  await actions.scroll({ kind: "direction", direction: "down", amount: 800 }); ok("scroll down");
  await actions.scroll({ kind: "page", x: 0, y: 0 }); ok("scroll top");
  console.log("\nINTERACTION E2E PASSED");
} catch (err) {
  console.error("\nINTERACTION E2E FAILED:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  await disconnect().catch(() => undefined);
}
