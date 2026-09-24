import { ensureConnected } from "./connection.js";

export async function takeScreenshot(): Promise<{ tabId: string; mimeType: "image/png"; base64: string; bytes: number }> {
  const driver = await ensureConnected();
  const base64 = await driver.takeScreenshot();
  const bytes = Math.round((base64.length * 3) / 4);
  const tabId = await driver.getWindowHandle().catch(() => "");
  return { tabId, mimeType: "image/png", base64, bytes };
}
