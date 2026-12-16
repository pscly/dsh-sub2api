// Local preview only. Never attach to an existing browser or profile.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const out = resolve(process.argv[2] || ".");
const require = createRequire(join(resolve(process.env.DSH_SCREENSHOT_DEPS || "."), "package.json"));
const { chromium } = require("playwright-core");
const browser = await chromium.launch({
  ...(process.env.QA_CHROME ? { executablePath: process.env.QA_CHROME } : { channel: "chrome" }),
  headless: true, args: ["--disable-background-networking", "--disable-sync"],
});
try {
  const context = await browser.newContext({
    offline: true, javaScriptEnabled: false,
    viewport: { width: 880, height: 1200 }, deviceScaleFactor: 2, colorScheme: "light",
  });
  const page = await context.newPage();
  for (const name of ["models", "panel"]) {
    const url = pathToFileURL(join(out, `${name}.html`)).href;
    await page.goto(url, { waitUntil: "load" });
    const panel = page.locator("[data-sub2api] > div");
    if ((await panel.count()) !== 1) throw new Error(`${name} 预览不完整`);
    await panel.screenshot({ path: join(out, `${name}-new.png`), animations: "disabled" });
    console.log(`${name} 本地预览已保存`);
  }
} finally {
  await browser.close();
}
