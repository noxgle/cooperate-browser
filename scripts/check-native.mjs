/* check-native.mjs: minimal native-backend probe for installers/CI.
 * Prints tab count; exit 0 on success, 1 with FAIL line otherwise. */
try {
  const { createBackend } = await import("../dist/src/firefox/backends/index.js");
  const b = createBackend("native");
  await b.ensureConnected();
  const tabs = await b.listTabs();
  console.log(`tabs: ${tabs.length}`);
  await b.disconnect();
} catch (err) {
  console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
