import { createRequire } from "node:module";
const { chromium } = createRequire("/root/1codes/tmpcode/dsh-sub2api/")("playwright-core");
const info = await (await fetch("http://192.168.44.11:8765/api/browsers/browser-a/connection")).json();
const browser = await chromium.connectOverCDP(info.data.cdp_ws_url);
const ctx = await browser.contexts()[0] || await browser.newContext();
for (const name of ["models", "panel"]) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 880, height: 1200 });
  await page.goto(`http://192.168.3.6:8088/${name}.html`, { waitUntil: "load" });
  await page.waitForTimeout(700);
  const box = await page.evaluate(() => {
    const r = document.querySelector("[data-sub2api]").getBoundingClientRect();
    return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
  });
  // Element screenshot, not a page clip: a browser overlay (an extension button) sits at
  // the right edge of the page and must not end up in a published screenshot.
  await page.locator("[data-sub2api] > div").screenshot({ path: `/tmp/shotenv/${name}-new.png` });
  console.log(`${name}: ${box.w}x${box.h}`);
  await page.close();
}
await browser.close();
