import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const out = resolve(process.argv[2] || ".");
const require = createRequire(join(resolve(process.env.DSH_SCREENSHOT_DEPS || "."), "package.json"));
await mkdir(out, { recursive: true });
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const CLIENT = new URL("../../lib/client.js", import.meta.url);
const src = await readFile(CLIENT, "utf8");

// The bundle registers itself through the host's loader; capture the definition.
let captured;
globalThis.window = {
  __ModuleLoader__: { load: (definition) => { captured = definition; } },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  document: { documentElement: { dataset: {} }, addEventListener: () => {} },
  fetch: async () => ({ ok: true, json: async () => ({}) }),
};
globalThis.document = globalThis.window.document;
globalThis.localStorage = globalThis.window.localStorage;

await import(CLIENT);
if (captured === undefined) throw new Error("没有捕获到模块定义");
const Components = captured.factory(() => React) ?? {};
console.log("组件:", Object.keys(Components).slice(0, 6).join(", "));

const marker = "const STYLES_CSS = `";
if (!src.includes(marker)) throw new Error("未找到面板样式");
const start = src.indexOf(marker) + marker.length;
let i = start, css = "";
while (i < src.length && src[i] !== "`") {
  if (src[i] === "\\") { css += src[i + 1] === "`" ? "`" : src[i] + src[i + 1]; i += 2; continue; }
  css += src[i++];
}

const models = [
  { id: "glm-5.2", name: "glm-5.2", contextWindow: 204800, contextSource: "known" },
  { id: "kimi-k3", name: "kimi-k3", contextWindow: 262144, contextSource: "known" },
  { id: "vision-demo", name: "vision-demo", contextWindow: 950272, contextSource: "known", vision: true },
  { id: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash", contextWindow: 1048576, contextSource: "known" },
  { id: "long-context-demo", name: "long-context-demo", contextWindow: 1000000, contextSource: "registry", vision: true },
];
const state = {
  apiBase: "https://relay.example.com", loggedIn: true, email: "you@example.com", hasKey: true,
  profile: { balance: 12.34 },
  user: { email: "you@example.com" },
  rateMultiplier: 6.67,
  models: { models, all: models, visible: 5, fetchedAt: Date.now(), stale: false },
  panel: { visible: [], contextOverrides: {} },
  canRecharge: true, currency: "CNY",
  rechargeMultiplier: 2, rechargeTiers: [{ minYuan: 100, rate: 0.4166667 }],
};
const hero = (extra = {}) => React.createElement(Components.HeroSummary, {
  state, canRecharge: true, busy: false, onRefresh() {}, onOpenRecharge() {}, ...extra,
});
const modelsTab = React.createElement(Components.ModelsTab, {
  state, canRecharge: true, pending: {},
  onRefreshModels() {}, onSaveVisible() {}, onSaveContext() {},
  onGoRecharge() {},
});
const rechargeTab = React.createElement(Components.RechargeTab, {
  state, canRecharge: true,
  onRecharge: async () => ({ url: "https://pay.example.com/checkout" }),
  onPoll() {}, onRefresh() {}, onRedeem() {},
});

const page = (children) => React.createElement("div", { "data-sub2api": "" },
  React.createElement("div", { style: { maxWidth: 760, margin: "0 auto", display: "flex", flexDirection: "column", gap: 12 } },
    ...children));

const write = async (name, children) => {
  const markup = renderToStaticMarkup(page(children));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
${css}
body { margin:0; padding:16px; background:#f6f7f9; font-family:-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif; }
</style></head><body>${markup}</body></html>`;
  await writeFile(join(out, `${name}.html`), html);
  console.log(`${name}.html 已写入（${markup.length} 字符）`);
};

await write("models", [hero(), modelsTab]);
await write("panel", [hero(), modelsTab, rechargeTab]);
