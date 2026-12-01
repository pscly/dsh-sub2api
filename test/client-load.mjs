/**
 * Client-module load test.
 *
 * The browser entry is not a normal module: DSH loads it through
 * `window.__ModuleLoader__.load({id, factory})` and hands the factory a
 * `require` for the host's shared React. This test reproduces exactly that
 * contract, so a broken bundle fails here instead of in the settings page.
 */

import assert from "node:assert/strict";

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

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
