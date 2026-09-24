/* Live PoC verification against headless Firefox + geckodriver --connect-existing.
 * Run: GECKODRIVER_URL=http://127.0.0.1:4444 node scripts/e2e-live.mjs
 * Requires: firefox --marionette (port 2828) + geckodriver --connect-existing.
 */
process.env.GECKODRIVER_URL ??= "http://127.0.0.1:4444";
process.env.ACTION_DELAY_MS ??= "50";

const { ensureConnected, status, disconnect } = await import("../dist/src/firefox/connection.js");
const contexts = await import("../dist/src/firefox/contexts.js");
const inspection = await import("../dist/src/firefox/inspection.js");
const actions = await import("../dist/src/firefox/actions.js");
const waits = await import("../dist/src/firefox/waits.js");
const shots = await import("../dist/src/firefox/screenshots.js");

const results = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const data = await fn();
    results.push({ step: name, ok: true, ms: Date.now() - t0, data });
    console.log(`ok   ${name} (${Date.now() - t0}ms)`);
    return data;
  } catch (err) {
    results.push({ step: name, ok: false, ms: Date.now() - t0, error: err?.message ?? String(err) });
    console.log(`FAIL ${name}: ${err?.message ?? err}`);
    throw err;
  }
};

try {
  await step("connect", ensureConnected);
  await step("status", async () => status());
  await step("list_tabs_initial", contexts.listTabs);
  const opened = await step("open_tab_example", () => contexts.openTab("https://example.com/"));
  console.log("  opened:", JSON.stringify(opened));
  await step("wait_nav", () => waits.waitForNavigation({ timeoutMs: 15000 }));
  await step("page_info", inspection.getPageInfo);
  const text = await step("visible_text", () => inspection.getVisibleText(2000));
  console.log("  text chars:", text.chars, "sample:", JSON.stringify(text.text.slice(0, 120)));
  const snap = await step("a11y_snapshot", inspection.getAccessibilitySnapshot);
  console.log(`  snapshot nodes: ${snap.nodes.length} mode=${snap.mode}`);
  const found = await step("find_h1", () => actions.findElements("css", "h1", { max: 5 }));
  console.log("  h1:", JSON.stringify(found.elements));
  await step("activate_first_tab", () => contexts.activateTab({ index: 0 }));
  await step("navigate_http", () => contexts.navigate("https://example.com/"));
  await step("reload", () => contexts.reload());
  await step("back_forward", async () => { await contexts.goBack(); await contexts.goForward(); });
  const shot = await step("screenshot", shots.takeScreenshot);
  console.log(`  screenshot bytes: ${shot.bytes}`);
  await step("wait_element", () => waits.waitForElementVisible("css", "body", 8000));
  console.log("\nALL LIVE STEPS PASSED");
} catch (err) {
  console.error("\nLIVE E2E FAILED:", err?.message ?? err);
  process.exitCode = 1;
} finally {
  console.log(JSON.stringify({ results: results.map((r) => ({ step: r.step, ok: r.ok, ms: r.ms })) }, null, 2));
  await disconnect().catch(() => undefined);
  // NOTE: disconnect() quits the WebDriver session; headless test Firefox keeps
  // running under its own PID so the operator can inspect/kill it explicitly.
}
