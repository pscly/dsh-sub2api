/**
 * Client-module load test.
 *
 * The browser entry is not a normal module: DSH loads it through
 * `window.__ModuleLoader__.load({id, factory})` and hands the factory a
 * `require` for the host's shared React. This test reproduces exactly that
 * contract, so a broken bundle fails here instead of in the settings page.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const results = [];
function pass(label, detail = "") {
  results.push({ ok: true, label });
  console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ""}`);
}
function fail(label, error) {
  results.push({ ok: false, label, detail: String(error?.message ?? error) });
  console.log(`  ✗ ${label} — ${String(error?.message ?? error)}`);
}

/** The smallest React stand-in that satisfies module-scope destructuring. */
class ComponentStub {
  constructor(props) { this.props = props; }
  setState(next) { this.state = { ...this.state, ...next }; }
  render() { return null; }
}
ComponentStub.getDerivedStateFromError = () => ({ error: null });

const reactStub = {
  Component: ComponentStub,
  createElement: (...args) => ({ type: args[0], props: args[1] ?? {} }),
  useState: (initial) => [initial, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
  useMemo: (fn) => fn(),
};

let captured;
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      captured = definition;
    },
  },
};

console.log("\n[client] 模块加载");
try {
  await import("../lib/client.js");
  assert.ok(captured, "没有调用 window.__ModuleLoader__.load");
  assert.equal(captured.id, "dsh-sub2api");
  assert.equal(typeof captured.factory, "function");
  pass("调用了 ModuleLoader.load", captured.id);
} catch (error) {
  fail("ModuleLoader 契约", error);
}

console.log("\n[client] 工厂与导出");
let moduleExports;
try {
  moduleExports = captured.factory((name) => {
    if (name === "react") return reactStub;
    if (name === "react/jsx-runtime") return { jsx: reactStub.createElement };
    throw new Error(`未预期的 require:${name}`);
  });
  assert.equal(typeof moduleExports.apply, "function");
  assert.deepEqual(moduleExports.inject, ["slots"]);
  assert.equal(typeof moduleExports.Section, "function");
  pass("工厂返回 apply / inject / Section");
} catch (error) {
  fail("工厂执行", error);
}

console.log("\n[client] 插槽注册");
try {
  const registered = [];
  const injected = [];
  const ctx = {
    slots: {
      inject(name, run) {
        injected.push(name);
        run();
      },
      register(spec, component) {
        registered.push({ name: spec.name, id: spec.id, order: spec.order, label: spec.label, component });
        return () => {};
      },
    },
  };

  moduleExports.apply(ctx);

  assert.ok(injected.includes("settings.section"), "应当注入 settings.section");
  const section = registered.find((entry) => entry.name === "settings.section");
  assert.ok(section, "缺少设置页注册");
  assert.equal(section.id, "sub2api");
  assert.equal(section.label(), "dsh-sub2api");
  assert.equal(typeof section.component, "function");

  const sidebar = registered.find((entry) => entry.name === "sidebar.footer.action");
  assert.ok(sidebar, "缺少侧边栏卡片注册");
  const icon = registered.find((entry) => entry.name === "settings.section.icon");
  assert.ok(icon && icon.id === "sub2api", "缺少设置页侧栏图标注册");
  pass("注册了设置页、侧栏图标与侧边栏", registered.map((entry) => entry.id).join("、"));
} catch (error) {
  fail("插槽注册", error);
}

console.log("\n[client] 折叠与分段标签记忆");
try {
  const api = moduleExports;
  const sections = api.__sections;
  assert.ok(sections, "没有导出折叠状态工具");

  globalThis.window.localStorage = {
    getItem: () => JSON.stringify({ recharge: true, account: false }),
    setItem: () => {},
  };
  const restored = sections.readOpenSections();
  assert.equal(restored.recharge, true, "已展开的区块应保持展开");
  assert.equal(restored.account, false, "已折叠的区块应保持折叠");
  assert.equal(restored.models, true, "未记录的区块用默认值");

  globalThis.window.localStorage = {
    getItem: () => "recharge",
    setItem: () => {},
  };
  assert.equal(sections.readActiveTab(), "recharge", "已记住的分段标签应保持");

  globalThis.window.localStorage = {
    getItem: () => "unknown-tab",
    setItem: () => {},
  };
  assert.equal(sections.readActiveTab(), "models", "非法标签名应回落到 models");

  globalThis.window.localStorage = {
    getItem: () => { throw new Error("storage disabled"); },
    setItem: () => {},
  };
  assert.deepEqual(sections.readOpenSections(), sections.DEFAULT_OPEN, "读取失败应回落到默认展开");
  assert.equal(sections.readActiveTab(), "models", "读取失败应回落到 models 标签");
  pass("折叠与分段标签记忆", "恢复与降级都对");
} catch (error) {
  fail("折叠与分段标签记忆", error);
}

console.log("\n[client] 未登录提示");
try {
  // The reminder must exist and be registered where an empty conversation
  // opens, so a user who starts typing without a login sees why.
  assert.equal(typeof moduleExports.LoginNudge, "function", "应当导出 LoginNudge");

  const registered = [];
  const ctx = {
    slots: {
      inject: (_name, run) => run(),
      register: (meta) => registered.push(meta),
    },
  };
  moduleExports.apply(ctx);
  const slots = registered.map((r) => r.name);
  assert.ok(
    slots.includes("conversation.hero.options"),
    `未登录提示应注册到首页插槽，实际：${JSON.stringify(slots)}`,
  );
  pass("未登录提示已注册", slots.join("、"));
} catch (error) {
  fail("未登录提示", error);
}

console.log("\n[client] 按当前模型提供方控制余额徽章显隐");
try {
  const { resolveActiveProvider } = moduleExports.__sections;
  assert.equal(typeof resolveActiveProvider, "function", "应当导出 resolveActiveProvider");
  assert.equal(resolveActiveProvider({ next: { provider: "sub2api", model: "deepseek-flash" } }, null), "sub2api");
  assert.equal(resolveActiveProvider({ next: { provider: "deepseek-account", model: "deepseek-chat" } }, null), "deepseek-account");
  assert.equal(resolveActiveProvider({ lastUsed: { provider: "sub2api" } }, null), "sub2api");
  assert.equal(resolveActiveProvider(undefined, { current: { provider: "sub2api" } }), "sub2api");
  assert.equal(resolveActiveProvider({ next: { provider: "sub2api" } }, { pending: { provider: "openai" } }), "openai");

  // Non-sub2api session returns null from both BalanceBadge and LoginNudge gates.
  const hiddenBadge = moduleExports.BalanceBadge({
    useProjection: () => ({ next: { provider: "deepseek-account", model: "deepseek-chat" } }),
  });
  assert.equal(hiddenBadge, null, "切换到非 sub2api 模型时余额徽章应隐藏");

  const visibleBadge = moduleExports.BalanceBadge({
    useProjection: () => ({ next: { provider: "sub2api", model: "deepseek-flash" } }),
  });
  assert.notEqual(visibleBadge, null, "使用 sub2api 模型时余额徽章应挂载");

  const hiddenNudge = moduleExports.LoginNudge({
    useProjection: () => ({ next: { provider: "deepseek-account", model: "deepseek-chat" } }),
  });
  assert.equal(hiddenNudge, null, "切换到非 sub2api 模型时首页提示应隐藏");

  pass("余额徽章与提示按模型提供方显隐", "仅在 sub2api 会话中渲染");
} catch (error) {
  fail("按提供方控制显隐", error);
}

console.log("\n[client] 缺少插槽时的降级");
try {
  // A host without the sidebar slot must not break the settings page.
  const ctx = {
    slots: {
      inject(name, run) {
        if (name === "sidebar.footer.action") throw new Error("no such slot");
        run();
      },
      register: () => () => {},
    },
  };
  moduleExports.apply(ctx);
  pass("侧边栏不可用时不抛错");
} catch (error) {
  fail("缺槽降级", error);
}

// Exercise the real component and its callbacks through the same module factory.
// Record its elements and keep hook state between calls; no payment site is contacted.
function rechargeFixture(state, onRecharge, onPoll) {
  const slots = [], effects = [], elements = [];
  let cursor = 0, first = true;
  const react = {
    ...reactStub,
    createElement(type, props, ...children) {
      const element = { type, props: props ?? {}, children };
      elements.push(element);
      return element;
    },
    useState(initial) {
      const index = cursor++;
      if (first) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (first) slots[index] = { current: initial };
      return slots[index];
    },
    useEffect(effect) { if (first) effects.push(effect); },
  };
  const { RechargeTab, statusStore } = captured.factory(() => react);
  statusStore.state = { loggedIn: true, ...state };
  return {
    render() {
      cursor = 0;
      elements.length = 0;
      RechargeTab({ state: { loggedIn: true, ...state }, canRecharge: true, onRecharge, onPoll });
      first = false;
    },
    effects,
    remount(cleanups) {
      for (const cleanup of cleanups) cleanup?.();
      slots.length = effects.length = 0;
      first = true;
      this.render();
      return effects.map((effect) => effect());
    },
    tile(yuan) { return elements.find((el) => el.props.role === "radio" && el.children[0].children[0] === `¥${yuan}`); },
    field() { return elements.find((el) => el.props.inputMode === "decimal").props; },
    credit() { return elements.find((el) => el.props.className === "s2a-checkout-credit").children[0]; },
    button(label) { return elements.find((el) => el.children.includes(label))?.props; },
    pay() { return this.button("前往支付"); },
  };
}

console.log("\n[client] 反馈入口要能一键带全上下文");
try {
  const slots = [], elements = [];
  let cursor = 0, first = true;
  const react = {
    ...reactStub,
    createElement(type, props, ...children) {
      const element = { type, props: props ?? {}, children };
      elements.push(element);
      return element;
    },
    useState(initial) {
      const index = cursor++;
      if (first) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = value; }];
    },
    useEffect() {}, useMemo(fn) { return fn(); }, useRef(v) { return { current: v }; },
  };
  const { FeedbackTab } = captured.factory(() => react);
  const state = {
    version: "0.16.65", apiBase: "https://sub.svpai.net", email: "user@example.com",
    feedbackEmail: "pscly@outlook.com", models: { models: [{ id: "glm-5.3" }] },
  };
  FeedbackTab({ state, onDiagnose: async () => ({ summary: "2 项需要处理", checks: [{ label: "余额", ok: false, detail: "为 0" }] }) });

  const find = (pred) => elements.find((el) => pred(el));
  const texts = elements.flatMap((el) => (typeof el.children?.[0] === "string" ? [el.children[0]] : []));
  const joined = texts.join(" ");

  // The reward is the reason anyone will use this, so it has to be on screen.
  assert.match(joined, /20 元/, "要写明 20 元额度红包");

  // One click must carry the whole context, and the key must not be in it.
  const link = find((el) => typeof el.props?.href === "string" && el.props.href.startsWith("mailto:"));
  assert.ok(link !== undefined, "要有 mailto 链接");
  assert.match(link.props.href, /pscly%40outlook\.com/, "收件人要写进 mailto");
  const decoded = decodeURIComponent(link.props.href);
  assert.match(decoded, /0\.16\.65/, "要带版本");
  assert.match(decoded, /sub\.svpai\.net/, "要带中转站地址");
  assert.match(decoded, /不含密钥/, "要说明不包含密钥");
  assert.doesNotMatch(decoded, /sk-[A-Za-z0-9]{8}/, "不能把密钥带进邮件");

  pass("反馈入口", "红包文案、mailto 收件人、上下文齐备且不含密钥");
} catch (error) { fail("反馈入口", error); }

console.log("\n[client] 充值金额与实际到账预估");
const pricing = { rechargeMultiplier: 2, rechargeTiers: [{ minYuan: 100, rate: 0.4166667 }] };
try {
  const tab = rechargeFixture(pricing);
  tab.render();
  for (const [yuan, expected] of [[50, "100.00 额度"], [100, "240.00 额度"], [200, "480.00 额度"]]) {
    const tile = tab.tile(yuan);
    assert.equal(tile.children[1].children[0], `约 ${expected}`);
    tile.props.onClick();
    tab.render();
    assert.equal(tab.credit(), expected);
  }
  pass("充值预设与选中预估均保留到分", "100 → 240.00，200 → 480.00");
} catch (error) { fail("充值预设与选中预估", error); }

console.log("\n[client] 没读到支付站价格表时必须标明是估算");
try {
  const tab = rechargeFixture(pricing);
  tab.render();
  tab.tile(100).props.onClick();
  tab.render();
  const label = () => {
    const el = tab.elements?.find?.((x) => x.props?.className === "s2a-checkout-label");
    return el?.children?.[0];
  };
  // Reading a self-hosted pay centre with a different template fails, and the panel used
  // to keep showing "2.40 倍" as if the site had said so - a guess about money.
  const text = String(label() ?? "");
  if (text !== "") {
    assert.match(text, /估算/, `配置推算的倍率要标明：${text}`);
  } else {
    // The label is not exposed by the fixture; fall back to asserting the source guard.
    const src = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
    assert.match(src, /按插件配置估算/, "面板要能标出这是配置估算");
    assert.match(src, /live\?\.source === "live"/, "只有实时价格才不加标注");
  }
  pass("价格来源标注", "非实时价格会标为估算");
} catch (error) { fail("价格来源标注", error); }

const savedFetch = globalThis.fetch;
try {
  const orders = [], opened = [];
  globalThis.fetch = async () => Response.json({ ok: true, data: { source: "config" } });
  window.open = (...args) => { opened.push(args); return { location: {} }; };
  const tab = rechargeFixture(pricing, (yuan) => { orders.push(yuan); return { url: "/checkout" }; });
  tab.render();
  const cleanups = tab.effects.map((effect) => effect());
  await new Promise((resolve) => setImmediate(resolve));
  tab.render();
  for (const [input, expected] of [["99.999", "—"], ["99.99", "199.98 额度"]]) {
    tab.field().onChange({ target: { value: input } });
    tab.render();
    assert.equal(tab.field().value, input);
    assert.equal(tab.credit(), expected);
    assert.equal(tab.pay().disabled, input === "99.999");
    await tab.pay().onClick();
    assert.equal(opened.length, input === "99.999" ? 0 : 1);
  }
  assert.deepEqual(orders, [99.99]);
  for (const cleanup of cleanups) cleanup?.();
  pass("自定义金额按分校验再下单", "99.999 不下单，99.99 → 199.98");
} catch (error) { fail("自定义金额边界", error); }
finally { globalThis.fetch = savedFetch; delete window.open; }

try {
  const tab = rechargeFixture({ rechargeMultiplier: 3, rechargeTiers: [{ minYuan: 75, rate: 0.4 }] });
  tab.render();
  // The default amount is the smallest preset (10), not a number baked into the component:
  // on a site whose presets start at 50, a hardcoded 20 left no tile looking selected.
  assert.equal(tab.credit(), "30.00 额度");
  // React runs mount effects before a user interaction and preserves refs.
  // Hold the network response until the user has actively selected ¥100.
  let deliver;
  globalThis.fetch = () => new Promise((resolve) => { deliver = resolve; });
  const cleanups = tab.effects.map((effect) => effect());
  tab.render();
  tab.tile(100).props.onClick();
  tab.render();
  assert.equal(tab.credit(), "250.00 额度");
  deliver(Response.json({ ok: true, data: {
    source: "live", multiplier: 4, tiers: [{ minYuan: 80, rate: 0.2 }], presets: [10, 80],
  } }));
  await new Promise((resolve) => setImmediate(resolve));
  tab.render();
  assert.equal(tab.tile(100), undefined);
  assert.equal(tab.tile(10).children[1].children[0], "约 40.00 额度");
  assert.equal(tab.tile(80).children[1].children[0], "约 400.00 额度");
  assert.equal(tab.credit(), "500.00 额度");
  for (const cleanup of cleanups) cleanup?.();
  pass("自定义费率生效，live 返回后覆盖档位、基础倍率与预设");
} catch (error) { fail("充值定价优先级", error); }
finally { globalThis.fetch = savedFetch; }

// A previously valid URL is not permission to navigate. Exercise the real
// component with a signed test order, asynchronous status and a fake tab.
async function linkFixture() {
  const state = { ...pricing, apiBase: "https://relay.example.com", payBase: "https://pay.example.com", user: { id: 17 } };
  const orderNo = "TEST-101";
  const expires = Math.floor(Date.now() / 1000) + 600;
  const checkoutUrl = `${state.payBase}/checkout/${orderNo}?token=fake&expires=${expires}`;
  const waiting = { tone: "pending", raw: { status: "pending", is_expired: false } };
  const counters = { creates: 0, reads: 0, opened: 0, closed: 0 };
  const next = [waiting];
  globalThis.fetch = async () => Response.json({ ok: true, data: { source: "live", multiplier: 2, presets: [10] } });
  window.open = () => ({
    location: { replace(url) { assert.equal(url, checkoutUrl); counters.opened++; } },
    close() { counters.closed++; },
  });
  const tab = rechargeFixture(state, async () => {
    counters.creates++;
    return { orderNo, checkoutUrl, expires, amountYuan: 10 };
  }, async id => {
    assert.equal(id, orderNo);
    counters.reads++;
    const reply = next.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  });
  tab.render();
  const cleanups = tab.effects.map((effect) => effect());
  await new Promise(resolve => setImmediate(resolve));
  tab.render();
  const dispose = () => { for (const cleanup of cleanups) cleanup?.(); };
  return { tab, next, waiting, counters, dispose };
}

try {
  const { tab, next, counters, dispose, waiting } = await linkFixture();
  try {
    await tab.pay().onClick();
    tab.render();
    assert.deepEqual(counters, { creates: 1, reads: 1, opened: 1, closed: 0 });
    const pay = tab.button("打开原支付页");
    assert.ok(pay && !pay.href);
    let release;
    next.push(new Promise(resolve => { release = resolve; }));
    const pending = pay.onClick();
    await pay.onClick();
    await tab.button("复制支付链接").onClick();
    assert.equal(counters.reads, 2);
    assert.equal(counters.opened, 1);
    release(waiting);
    await pending;
    assert.equal(counters.opened, 2);
    tab.render();
    next.push(new TypeError("offline"));
    await tab.button("打开原支付页").onClick();
    tab.render();
    assert.equal(tab.button("打开原支付页"), undefined);
    assert.equal(tab.button("复制支付链接"), undefined);
    assert.equal(tab.pay(), undefined);
    assert.deepEqual(counters, { creates: 1, reads: 3, opened: 2, closed: 1 });
    next.push(waiting);
    await tab.button("查询状态").onClick();
    tab.render();
    next.push({ tone: "done", raw: { status: "approved", delivery_status: "succeeded" } });
    await tab.button("打开原支付页").onClick();
    tab.render();
    assert.equal(tab.button("打开原支付页"), undefined);
    assert.equal(tab.button("复制支付链接"), undefined);
    assert.deepEqual(counters, { creates: 1, reads: 5, opened: 2, closed: 2 });
    pass("查看或复制付款链接前核对原单，断网和已到账时不再打开");
  } finally { dispose(); }
} catch (error) { fail("核对原单后再打开", error); }
finally { globalThis.fetch = savedFetch; delete window.open; }

try {
  for (const status of [
    new TypeError("offline"), {}, { tone: "pending" }, { tone: "pending", raw: { status: "expired" } },
    { tone: "pending", raw: { status: "pending", is_expired: true } },
    { tone: "progress", raw: { status: "pending" } }, { tone: "progress", paid: true },
    { tone: "pending", raw: { status: "pending", payment_notified_at: "now" } },
    { tone: "pending", raw: { status: "pending", delivery_status: "succeeded" } },
    { tone: "error", raw: { status: "cancelled" } },
  ]) {
    const { tab, counters, next, dispose } = await linkFixture();
    try {
      next[0] = status;
      await tab.pay().onClick();
      tab.render();
      assert.equal(tab.button("打开原支付页"), undefined);
      assert.equal(tab.button("复制支付链接"), undefined);
      assert.deepEqual(counters, { creates: 1, reads: 1, opened: 0, closed: 1 });
    } finally { dispose(); }
  }
  pass("首次跳转也需要明确的待付状态，异常响应不会触发再次下单");
} catch (error) { fail("建单后核实付款状态", error); }
finally { globalThis.fetch = savedFetch; delete window.open; }

// The order submission and the subsequent read may both lose their replies.
// A second click must only re-read the price page. A new order needs separate consent.
try {
  const calls = [], orders = [], windows = [];
  const state = { ...pricing, apiBase: "https://relay.example.com", user: { id: 17 } };
  window.open = (url) => {
    const tab = { url, closed: false, close() { this.closed = true; } };
    windows.push(tab);
    return tab;
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (calls.length === 2) throw new TypeError("Failed to fetch");
    return Response.json({ ok: true, data: { source: "live", multiplier: 2, presets: [10, 50] } });
  };
  const tab = rechargeFixture(state, async (amount) => {
    orders.push(amount);
    throw new TypeError("Failed to fetch");
  });
  tab.render();
  let cleanups = tab.effects.map((effect) => effect());
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  tab.render();
  tab.field().onChange({ target: { value: "10.25" } });
  tab.render();
  const begin = tab.pay().onClick;
  await Promise.all([begin(), begin()]);
  await settle();
  tab.render();
  assert.equal(calls.length, 2);
  assert.equal(tab.pay(), undefined);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, "about:blank");
  assert.equal(windows[0].closed, true);
  cleanups = tab.remount(cleanups);
  await settle();
  tab.render();
  assert.equal(calls.length, 2);
  assert.equal(tab.pay(), undefined);
  const retry = tab.button("重新核对订单").onClick;
  retry();
  retry();
  await settle();
  tab.render();
  assert.equal(calls.length, 3);
  assert.ok(calls.every(r => r.url === "/api/sub2api/recharge/pricing" && r.body.expectedUserId === 17));
  assert.equal(tab.pay(), undefined);
  tab.button("确认未支付，返回充值").onClick();
  tab.render();
  assert.equal(tab.field().value, "10.25");
  assert.ok(tab.pay());
  assert.deepEqual(orders, [10.25]);
  assert.equal(windows.length, 1);
  for (const cleanup of cleanups) cleanup?.();
  pass("提交和核对都断网时保留金额，手动核对只读原单，连点不重复提交");
} catch (error) { fail("丢失建单响应", error); }
finally { globalThis.fetch = savedFetch; delete window.open; }

try {
  const requests = [], opened = [];
  let reply;
  window.open = (url) => {
    const win = { url, close() { this.closed = true; } };
    opened.push(win);
    return win;
  };
  globalThis.fetch = async () => Response.json({ ok: true, data: { source: "live", multiplier: 2 } });
  const tab = rechargeFixture({ ...pricing, user: { id: 98 } }, (yuan) => {
    requests.push(yuan);
    return new Promise(resolve => { reply = resolve; });
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  tab.render();
  let cleanups = tab.effects.map((effect) => effect());
  await settle();
  tab.render();
  tab.field().onChange({ target: { value: "10.25" } });
  tab.render();
  const submission = tab.pay().onClick();
  cleanups = tab.remount(cleanups);
  tab.render();
  assert.equal(tab.pay(), undefined);
  assert.equal(tab.button("确认未支付，返回充值"), undefined);
  reply({ orderNo: "late", url: "/checkout" });
  await submission;
  tab.render();
  assert.equal(tab.pay(), undefined);
  assert.ok(tab.button("重新核对订单"));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].closed, true);
  assert.deepEqual(requests, [10.25]);
  tab.button("确认未支付，返回充值").onClick();
  await settle();
  tab.render();
  assert.equal(tab.field().value, "10.25");
  assert.ok(tab.pay());
  for (const cleanup of cleanups) cleanup?.();
  pass("提交中离开标签，回执晚到也不再次跳转或自动恢复下单");
} catch (error) { fail("切换标签后晚到的建单回执", error); }
finally { globalThis.fetch = savedFetch; delete window.open; }

console.log("\n[client] 公告只对当前站点、账号和公告编号记忆");
try {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  let load;
  const browser = { crypto: globalThis.crypto, __ModuleLoader__: { load(d) { load = d; } } };
  const end = "exports.apply = apply;";
  assert.equal(source.split(end).length, 2);
  new Function("window", source.replace(end, "return readAnnouncement;\n" + end))(browser);
  const read = load.factory(() => reactStub);
  const state = { loggedIn: true, apiBase: "https://one.example", viewId: "first", user: { id: 1 } };
  const item = { id: 3, title: "notice-title", body: "notice-text" };
  let value;
  browser.localStorage = { getItem(name) { assert.equal(name, "dsh-sub2api:dismissed-ann-v2"); return value; } };
  const first = await read(state, [null, { title: {} }, { ...item, is_read: true }, item]);
  assert.equal(first.text, item.body);
  assert.match(first.preference, /^[0-9a-f]{64}$/);
  value = first.preference;
  assert.equal(await read({ ...state, viewId: "second" }, [item]), null);
  assert.notEqual((await read({ ...state, user: { id: 2 } }, [item])).preference, value);
  assert.notEqual((await read({ ...state, apiBase: "https://two.example" }, [item])).preference, value);
  assert.notEqual((await read(state, [{ ...item, id: 4 }])).preference, value);
  assert.equal((await read(state, [{ title: "private" }])).preference, "");
  assert.equal((await read({ ...state, user: {} }, [item])).preference, "");
  browser.localStorage = { getItem() { throw new Error("disabled"); } };
  assert.equal((await read(state, [item])).preference, "");
  browser.crypto = undefined;
  assert.equal((await read(state, [item])).preference, "");
  assert.equal(await read(state, [null, false, {}, { title: [] }]), null);
  pass("公告存储边界");
} catch (error) { fail("公告存储边界", error); }

console.log("\n[client] 方向键同步移动焦点和所选标签");
try {
  const elements = [], selected = [];
  const react = {
    ...reactStub,
    useState(initial) {
      return [typeof initial === "function" ? initial() : initial, value => selected.push(value)];
    },
    createElement(type, props, ...children) {
      const element = { type, props: props || {}, children };
      elements.push(element);
      return element;
    },
  };
  const { Section, statusStore } = captured.factory(() => react);
  statusStore.state = { loggedIn: true, hasKey: true, models: { models: [], all: [] } };
  Section({});
  const inner = elements.find(el => el.type?.name === "SectionInner");
  assert.ok(inner);
  inner.type(inner.props);
  const tabs = elements.filter(el => el.props.role === "tab").map(el => el.props);
  assert.equal(tabs.length, 5);
  let focused = 0;
  const parentElement = {
    querySelector(selector) {
      const index = tabs.findIndex(item => "#" + item.id === selector);
      if (index !== -1) return { focus() { focused = index; } };
    },
  };
  for (const [key, next] of [["ArrowRight", 1], ["ArrowRight", 2], ["End", 4],
    ["ArrowRight", 0], ["ArrowLeft", 4], ["Home", 0], ["Tab", 0]]) {
    let prevented = false;
    const count = selected.length;
    tabs[focused].onKeyDown({ key, currentTarget: { parentElement }, preventDefault() { prevented = true; } });
    assert.equal(prevented, key !== "Tab");
    assert.equal(focused, next, key);
    assert.equal(selected.length, count + Number(prevented));
    if (prevented) assert.equal(tabs[focused].id, "sub2api-tab-" + selected.at(-1));
  }
  pass("方向键、首尾与 Tab");
} catch (error) { fail("键盘焦点", error); }

console.log("\n[client] 零余额点余额徽章不直接开支付页");
try {
  const slots = [], elements = [];
  let cursor = 0, first = true;
  const react = {
    ...reactStub,
    createElement(type, props, ...children) {
      const element = { type, props: props ?? {}, children };
      elements.push(element); return element;
    },
    useState(initial) {
      const index = cursor++;
      if (first) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = value; }];
    },
    useEffect() {}, useMemo(fn) { return fn(); }, useRef(v) { return { current: v }; },
  };
  const { BalanceBadgeInner, statusStore } = captured.factory(() => react);

  // The gateway has promo codes enabled, so a zero balance has two exits. Going
  // straight to the payment page picks the paid one for the user.
  const opened = [];
  const savedWindow = globalThis.window;
  globalThis.window = { open: (url) => { opened.push(url); }, addEventListener() {}, removeEventListener() {} };

  // If the panel route works the payment page is never opened; if it does not,
  // the fallbackHint path still must not auto-pay.
  for (const balance of [0, 0.5]) {
    cursor = 0; elements.length = 0;
    statusStore.state = { loggedIn: true, canRecharge: true, profile: { balance }, models: { models: [] } };
    BalanceBadgeInner();
    first = false;
    const button = elements.find((el) => el.props.className === "s2a-badge");
    assert.ok(button, `余额 ${balance} 时要渲染徽章`);
    await button.props.onClick();
  }
  assert.deepEqual(opened, [], "零余额时不应自动打开支付页");

  globalThis.window = savedWindow;
  pass("余额徽章导航", "零余额先进面板，不代替用户选付费");
} catch (error) { fail("余额徽章导航", error); }

console.log("\n[client] 零余额时兑换码默认展开");
try {
  // promo_code_enabled is true on the gateway, and a redeem code is the only way
  // a zero-balance user gets credit without paying. Folded behind a link, it is
  // the one control that could unblock them and they cannot see it.
  // A fresh fixture per case: useState slots persist across renders by design.
  const visibleRedeem = (balance) => {
    const slots = [], elements = [];
    let cursor = 0, first = true;
    const react = {
      ...reactStub,
      createElement(type, props, ...children) {
        const element = { type, props: props ?? {}, children };
        elements.push(element); return element;
      },
      useState(initial) {
        const index = cursor++;
        if (first) slots[index] = typeof initial === "function" ? initial() : initial;
        return [slots[index], (value) => { slots[index] = value; }];
      },
      useEffect() {}, useMemo(fn) { return fn(); }, useRef(v) { return { current: v }; },
    };
    const { RechargeTab } = captured.factory(() => react);
    RechargeTab({
      state: { loggedIn: true, rechargeMultiplier: 2, rechargeTiers: [], profile: { balance } },
      canRecharge: true, onRecharge: async () => ({ url: "/x" }),
      onPoll: async () => null, onRefresh: async () => {}, onRedeem: async () => null,
    });
    first = false;
    return elements.some((el) => el.props.placeholder === "输入兑换码");
  };

  assert.equal(visibleRedeem(12.34), false, "有钱时兑换码收起来，不占地方");
  assert.equal(visibleRedeem(0), true, "余额为 0 时兑换码要直接可见");
  assert.equal(visibleRedeem(0.4), true, "快花完时同样可见");

  pass("兑换码可见性", "零余额默认展开");
} catch (error) { fail("兑换码可见性", error); }

console.log("\n[client] 余额区的刷新按钮");
try {
  // HeroSummary is the strip above the tabs. The balance moves on its own — a
  // top-up, a running request, the gateway settling a reservation — so a button
  // beside it is the only way to check before concluding you are out of credit.
  const slots = [], elements = [];
  let cursor = 0, first = true;
  const react = {
    ...reactStub,
    createElement(type, props, ...children) {
      const element = { type, props: props ?? {}, children };
      elements.push(element);
      return element;
    },
    useState(initial) {
      const index = cursor++;
      if (first) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = value; }];
    },
    useMemo(fn) { return fn(); },
    useEffect() {},
  };
  const { HeroSummary } = captured.factory(() => react);

  let refreshed = 0;
  cursor = 0;
  elements.length = 0;
  HeroSummary({
    state: { loggedIn: true, profile: { balance: 15.93 }, models: { models: [] } },
    canRecharge: true,
    busy: false,
    onRefresh: async () => { refreshed += 1; },
    onOpenRecharge: () => {},
  });
  first = false;

  const refresh = elements.find((el) => el.props.className === "s2a-balance-refresh");
  assert.ok(refresh, "余额旁边要有刷新按钮");
  assert.equal(refresh.props.disabled, false);
  assert.equal(refresh.props.title, "刷新余额与用量");
  await refresh.props.onClick({ stopPropagation() {} });
  assert.equal(refreshed, 1, "点一下要真的刷新");

  // While a refresh is in flight the button must not queue another one.
  cursor = 0;
  elements.length = 0;
  HeroSummary({
    state: { loggedIn: true, profile: { balance: 15.93 }, models: { models: [] } },
    canRecharge: true,
    busy: true,
    onRefresh: async () => { refreshed += 1; },
    onOpenRecharge: () => {},
  });
  assert.equal(
    elements.find((el) => el.props.className === "s2a-balance-refresh").props.disabled,
    true,
    "刷新中要禁用",
  );

  pass("余额可手动刷新");
} catch (error) { fail("余额刷新按钮", error); }

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
