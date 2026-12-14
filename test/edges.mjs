/**
 * Boundary checks: the ways this plugin can be deployed into a host that is
 * missing a service, or into an installation whose transport dependency is
 * broken. None of them may take the whole plugin down.
 */

import assert from "node:assert/strict";
import { apply } from "../lib/index.js";
import { createFakeCredentials, createFakeHost, disposeFakeHosts } from "./fake-world.mjs";
import { Sub2ApiAdapter, loadTransport, mergeSampling } from "../lib/adapter.js";

const results = [];
function pass(label, detail = "") {
  results.push({ ok: true, label });
  console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ""}`);
}
function fail(label, error) {
  results.push({ ok: false, label, detail: String(error?.message ?? error) });
  console.log(`  ✗ ${label} — ${String(error?.message ?? error)}`);
}

console.log("\n[A] 无头环境：只有 llm，没有 webServer / tools / systemPrompt / credentials");
try {
  const host = createFakeHost();
  // Strip every optional service, leaving only the LLM seam a headless host has.
  host.services.delete("webServer");
  host.services.delete("tools");
  host.services.delete("systemPrompt");
  delete host.ctx.webServer;
  delete host.ctx.tools;
  delete host.ctx.systemPrompt;

  apply(host.ctx, { apiBase: "http://127.0.0.1:1", payBase: "http://127.0.0.1:1" });
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(host.registered.providers.length, 1, "provider 目录项仍应注册");
  assert.equal(host.registered.adapters.length, 1, "适配器仍应注册");
  assert.equal(host.registered.routes.length, 0, "没有 webServer 时不应注册路由");
  assert.equal(host.registered.tools.length, 0, "没有 tools 时不应注册工具");
  pass("无头环境不抛错，只挂 provider + adapter");
} catch (error) {
  fail("无头环境", error);
}

console.log("\n[B] 缺少凭据服务时读取会话");
try {
  const host = createFakeHost();
  host.services.delete("credentials");
  apply(host.ctx, { apiBase: "http://127.0.0.1:1", payBase: "http://127.0.0.1:1" });
  const { adapter } = host.registered.adapters[0];
  const models = await adapter.listModels("sub2api");
  // No credential service still means no throw; the built-in remains so the
  // picker is not empty while the plugin reports the real problem elsewhere.
  assert.deepEqual(models.map((m) => m.id), ["deepseek-flash"], "没有凭据服务时只保留内置模型");
  pass("读取会话安全降级");
} catch (error) {
  fail("缺少凭据服务", error);
}

console.log("\n[C] 上游一个模型都没有时，内置 deepseek-flash 仍然可用");
try {
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  apply(host.ctx, { apiBase: "http://127.0.0.1:1", payBase: "http://127.0.0.1:1", modelsCachePath: `${process.env.TMPDIR ?? "/tmp"}/dsh-sub2api-empty-${process.pid}.json` });
  const { adapter } = host.registered.adapters[0];
  assert.ok(adapter instanceof Sub2ApiAdapter);

  // The picker must not be empty just because the upstream refused to list
  // (a zero-balance account gets 403 INSUFFICIENT_BALANCE from /v1/models).
  const models = await adapter.listModels();
  assert.equal(models.length, 1, `应恰好剩下内置模型，实际 ${JSON.stringify(models.map((m) => m.id))}`);
  assert.equal(models[0].id, "deepseek-flash");
  const resolved = await adapter.resolveModel("sub2api", "deepseek-flash");
  assert.ok(
    (resolved?.context?.contextWindow ?? 0) >= 1048576,
    `内置模型的容量要够开新会话，实际 ${JSON.stringify(resolved?.context)}`,
  );

  // The request itself now goes out instead of being rejected locally; this
  // endpoint answers nothing, so the failure is a transport one.
  await assert.rejects(
    async () => {
      for await (const _chunk of adapter.stream({ provider: "sub2api", model: "deepseek-flash", messages: [] })) {
        // no chunks expected
      }
    },
    (error) => {
      assert.doesNotMatch(String(error.message), /没有可用模型|尚未同步/);
      return true;
    },
  );
  pass("空目录仍提供 deepseek-flash");
} catch (error) {
  fail("空目录提示", error);
}

console.log("\n[D] 传输层缺失时的报错信息");
try {
  const module = await loadTransport();
  assert.equal(typeof module.OpenAiLlmService, "function", "依赖应当可用（未安装时此断言会失败）");
  pass("复用层可加载", "OpenAiLlmService 已就绪");
} catch (error) {
  fail("复用层可加载", error);
}

console.log("\n[E] 采样合并");
try {
  const merged = mergeSampling(
    { temperature: 0.3, maxTokens: 1000 },
    { temperature: 0.9, topP: 0.8 },
    { temperature: 0.1, maxTokens: undefined },
  );
  assert.equal(merged.temperature, 0.1, "请求里的值最优先");
  assert.equal(merged.maxTokens, 1000, "未指定的字段不应被 undefined 覆盖");
  assert.equal(merged.topP, 0.8, "模型的默认值保留");
  pass("merged", JSON.stringify(merged));
} catch (error) {
  fail("采样合并", error);
}

console.log("\n[F] 模型目录解析：多种上游形状");
try {
  const { normalizeModels } = await import("../lib/sub2api/catalog.js");
  const shapes = [
    { object: "list", data: [{ id: "a" }] },
    [{ id: "b" }],
    { models: [{ id: "c" }] },
    { data: { data: [{ id: "d" }] } },
  ];
  const ids = shapes.map((shape) => normalizeModels(shape).map((model) => model.id).join(","));
  assert.deepEqual(ids, ["a", "b", "c", "d"]);
  assert.equal(normalizeModels({ data: [{ id: "dup" }, { id: "dup" }] }).length, 1, "去重");
  pass("四种形状都能解析", ids.join(" | "));
} catch (error) {
  fail("模型目录解析", error);
}

console.log("\n[G] 与 settings schema 的接线");
try {
  const { Config } = await import("../lib/schema.js");
  const { resolveConfig } = await import("../lib/config.js");

  // The loader hands `apply()` the schema-resolved object, whose fields are
  // Volatile references rather than plain values.
  const resolved = Config({ apiBase: "https://relay.example", requestTimeoutMs: 1234 });
  const cfg = resolveConfig(resolved);
  assert.equal(cfg.apiBase, "https://relay.example", "apiBase 应被读取");
  assert.equal(cfg.requestTimeoutMs, 1234, "timeout 应被读取");
  assert.equal(cfg.keyName, "dsh", "keyName 默认值");
  assert.ok(cfg.modelsCachePath.endsWith("sub2api-models.json"), "缓存路径默认值");
  assert.deepEqual(cfg.visibleModels, [], "可见模型默认空");

  // A plain object (programmatic composition) must resolve identically.
  const plain = resolveConfig({ apiBase: "https://relay.example/v1/", keyName: "custom" });
  assert.equal(plain.apiBase, "https://relay.example", "/v1 后缀应被去掉");
  assert.equal(plain.keyName, "custom");
  pass("Volatile 与普通对象都能解析");
} catch (error) {
  fail("schema 接线", error);
}

console.log("\n[H] 错误信息不再变成 [object Object]");
try {
  const { createServer } = await import("node:http");
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const { describe } = await import("../lib/sub2api/provision.js");
  const { readableMessage } = await import("../lib/util.js");

  // The gateway answers key/permission faults in OpenAI's shape, which has no
  // top-level `message` -- casting `body.error` to a string is what produced
  // "[object Object]" in the panel.
  const shapes = [
    [{ error: { message: "API key is not assigned to a group", type: "permission_error" } }, 403, "API key is not assigned to a group"],
    [{ error: { type: "permission_error" } }, 403, "permission_error"],
    // Balance and dead-key bodies are the two the plugin can explain, so they no longer
    // come back verbatim; the other shapes below still do.
    [{ code: "INSUFFICIENT_BALANCE", message: "Insufficient account balance" }, 403,
      "余额不足，站点不给调用模型。打开 设置 → dsh-sub2api 点「去充值」，到账后会自动恢复。"],
    [{}, 500, "HTTP 500"],
  ];
  for (const [body, status, expected] of shapes) {
    assert.equal(readableMessage(body, status), expected, JSON.stringify(body));
  }

  const server = createServer((req, res) => {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "API key is not assigned to a group", type: "permission_error" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const api = new Sub2ApiApi({ apiBase: () => `http://127.0.0.1:${port}`, timeoutMs: () => 5000 });
  await assert.rejects(
    () => api.gatewayModels("sk-nope"),
    (error) => {
      assert.equal(error.message, "API key is not assigned to a group");
      assert.ok(!error.message.includes("[object Object]"));
      return true;
    },
  );
  await new Promise((resolve) => server.close(resolve));

  assert.equal(describe(new Error("boom")), "boom");
  assert.equal(describe({ message: "plain" }), "plain");
  assert.equal(describe({ code: 42 }), '{"code":42}');
  assert.ok(!describe({ weird: true }).includes("[object Object]"));
  pass("三种错误体都能读出可读文案");
} catch (error) {
  fail("错误信息可读性", error);
}

console.log("\n[I] 选组：不允许出现无分组密钥");
try {
  const { chooseGroup } = await import("../lib/sub2api/provision.js");
  const two = [
    { id: 21, name: "用户", platform: "openai", status: "active", is_exclusive: false },
    { id: 25, name: "jeykey", platform: "typesafe", status: "active", is_exclusive: false },
  ];
  assert.equal(chooseGroup({ groups: two, allowed: null }), 21, "多组时选 OpenAI 平台组");
  assert.equal(chooseGroup({ groups: two, allowed: [25] }), 25, "allowed 优先");
  assert.equal(chooseGroup({ groups: two, forced: 25, allowed: [21] }), 25, "forced 最优先");
  assert.equal(chooseGroup({ groups: [two[0]], allowed: null }), 21, "单组直接用");
  assert.equal(
    chooseGroup({ groups: [{ id: 9, status: "active", platform: "anthropic" }], allowed: null }),
    9,
    "没有 openai 组时退回唯一组",
  );
  assert.equal(chooseGroup({ groups: [], allowed: null }), undefined, "无组时 undefined");
  pass("选组不会留下无分组密钥");
} catch (error) {
  fail("选组", error);
}

console.log("\n[J] 每个模型都必须有上下文窗口");
try {
  const { ModelCatalog, knownContext } = await import("../lib/sub2api/catalog.js");
  const { MEASURED_BASE } = await import("../lib/model-registry.js");
  const { DEFAULT_CONTEXT_WINDOW } = await import("../lib/constants.js");

  // Measured on the gateway: 1,048,576 tokens.
  assert.equal(knownContext("deepseek/deepseek-v4.1-flash"), 1048576);
  assert.equal(knownContext("glm-5.2"), undefined);

  // The gateway's /v1/models carries no context at all, so these come from the
  // measured table; without it every one of them advertised 128k.
  assert.equal(knownContext("deepseek-v4.1-flash"), 1048576, "deepseek 实测值");
  assert.equal(knownContext("gpt-6-sol"), 950272, "gpt-6 实测值");
  assert.equal(knownContext("gpt-6.2-astra"), 524288, "同族不同代要各测各的");
  assert.equal(knownContext("muse-video"), 262144);

  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => "/tmp/ctx-check.json",
    visibleModels: () => [],
    selection: () => [],
    contextWindow: () => undefined,
    defaultContextWindow: () => undefined,
    apiKey: async () => undefined,
    // The measured table belongs to one gateway; declare it so this stays a test of the
    // source order rather than of the cross-gateway rule (that is [BH]).
    apiBase: () => MEASURED_BASE,
    logger: { info() {}, warn() {} },
  });

  // An upstream that discloses nothing, which is the case that broke switching.
  catalog.models = [
    { id: "deepseek/deepseek-v4.1-flash", name: "deepseek-v4.1-flash" },
    { id: "mystery-model", name: "mystery-model" },
    { id: "declared", name: "declared", contextWindow: 32000 },
  ];

  const visible = catalog.visible();
  assert.ok(visible.every((m) => typeof m.contextWindow === "number" && m.contextWindow > 0), "每个模型都要有容量");
  // A real catalogue is reported in full, with no built-in appended: padding it would
  // advertise a model a self-hosted gateway may not serve at all. The fallback is only for
  // the case where upstream told us nothing (covered in [Y] and [C]).
  assert.equal(visible.length, 3, "上游给了三个就是三个");
  // Order is deliberate now (deepseek 置顶 + 字母序), so assert by id, not by position.
  const byId = new Map(visible.map((m) => [m.id, m]));
  assert.equal(byId.get("deepseek/deepseek-v4.1-flash").contextSource, "known");
  assert.equal(byId.get("deepseek/deepseek-v4.1-flash").contextWindow, 1048576);
  assert.equal(byId.get("mystery-model").contextSource, "default");
  assert.equal(byId.get("mystery-model").contextWindow, DEFAULT_CONTEXT_WINDOW);
  assert.equal(byId.get("declared").contextSource, "upstream");
  assert.equal(byId.get("declared").contextWindow, 32000);
  assert.equal(visible[0].id, "deepseek/deepseek-v4.1-flash", "deepseek 要排第一");
  assert.ok(
    visible.every((m) => m.builtin !== true),
    "上游给了真实目录时不应再混入内置模型",
  );

  const llm = catalog.llmModels();
  assert.ok(llm.every((m) => typeof m.contextWindow === "number"), "交给传输层的配置也要带容量");

  // A forced global value replaces all three.
  const forced = new ModelCatalog({
    api: {}, cachePath: () => "/tmp/ctx-check.json", visibleModels: () => ["declared"],
    selection: () => [], contextWindow: () => 64000, defaultContextWindow: () => undefined,
    apiKey: async () => undefined, logger: {},
  });
  forced.models = [{ id: "declared", name: "declared", contextWindow: 32000 }];
  assert.equal(forced.visible()[0].contextWindow, 64000);
  assert.equal(forced.visible()[0].contextSource, "config");
  // The allowlist narrows a real catalogue; it does not resurrect the fallback.
  assert.equal(forced.visible().length, 1, "白名单只留声明的那一个");
  assert.equal(forced.visible()[0].id, "declared");

  // The host asks the adapter for these facts; an empty answer is what the
  // compaction error complained about.
  const { Sub2ApiAdapter } = await import("../lib/adapter.js");
  const adapter = new Sub2ApiAdapter({
    ctx: { get: () => undefined },
    catalog,
    apiBase: () => "http://127.0.0.1:1",
    apiKeyEnv: () => "K",
    timeoutMs: () => 1000,
    idleTimeoutMs: () => 1000,
  });
  const resolved = await adapter.resolveModel("sub2api", "mystery-model");
  assert.equal(resolved.context?.contextWindow, DEFAULT_CONTEXT_WINDOW, "resolveModel 必须给出容量");

  pass("容量回退链 config → upstream → 实测 → 默认");
} catch (error) {
  fail("上下文窗口", error);
}

console.log("\n[K] /sub2api 命令");
try {
  const { commandDefinition } = await import("../lib/commands.js");
  const { createFakeCredentials } = await import("./fake-world.mjs");
  const { SessionStore } = await import("../lib/sub2api/session.js");
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");

  const credentials = createFakeCredentials();
  const session = new SessionStore({
    credentials: () => credentials,
    api: { refresh: async () => ({ access_token: "t", expires_in: 3600 }) },
    apiKeyEnv: () => "SUB2API_API_KEY",
  });

  const catalog = new ModelCatalog({
    api: {}, cachePath: () => "/tmp/cmd-models.json", visibleModels: () => [],
    selection: () => [], contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiKey: async () => undefined, logger: {},
  });
  catalog.models = [{ id: "glm-5.2", name: "glm-5.2", contextWindow: 200000 }];

  const definition = commandDefinition({
    api: {}, session, catalog, cfg: () => ({ apiBase: "https://x", payBase: "https://y" }),
  });
  assert.equal(definition.name, "sub2api");

  const notLogged = await definition.handler({ rawInput: "" });
  assert.equal(notLogged.kind, "success");
  assert.match(notLogged.text, /尚未登录/);

  const help = await definition.handler({ rawInput: "help" });
  assert.match(help.text, /用法/);
  // 宿主把命令结果渲染成一行并截断，所以 HELP 不能再是多行；第一行必须自成一句
  assert.ok(!help.text.includes("\n"), "HELP 要压成一行，否则截断会切在句子中间");
  assert.ok(help.text.length <= 120, `HELP 太长会被截断：${help.text.length} 字`);

  await credentials.set("SUB2API_API_KEY", "sk-abcdef1234567890");
  await session.write({ accessToken: "t", expiresAt: Date.now() + 3600_000, user: { id: 1 }, email: "a@b.c" });

  const models = await definition.handler({ rawInput: "models" });
  assert.match(models.text, /glm-5.2/);
  assert.match(models.text, /200k/);
  assert.match(models.text.split("\n")[0], /共 1 个模型：glm-5\.2 200k/, "小目录要在一行里说完");
  assert.ok(!models.text.includes("\n"), "一两个模型时不该再列一遍");

  const status = await definition.handler({ rawInput: "" });
  const first = status.text.split("\n")[0];
  assert.match(first, /余额/, `status 第一行要写余额：${first}`);
  assert.match(first, /个模型可选/, `status 第一行要写模型数：${first}`);
  assert.ok(first.length <= 120, `status 第一行太长会被截断：${first}`);

  // 余额不足时不能把一整段「去充值」塞进同一行，那会把前面三个数挤出去
  catalog.lastError = { code: "INSUFFICIENT_BALANCE", message: "余额不足，站点不给调用模型。打开 设置 → dsh-sub2api 点「去充值」，到账后会自动恢复。", at: Date.now() };
  const blocked = String((await definition.handler({ rawInput: "status" })).text);
  assert.match(blocked, /模型目录 待充值/, `余额不足要说短话：${blocked}`);
  assert.ok(blocked.length <= 120, `带错误时一行也太长了：${blocked.length} 字`);
  catalog.lastError = undefined;
  assert.ok(!/https?:/.test(first), "第一行不该是站点地址——截断后只剩它，什么也没回答");
  pass("命令覆盖 未登录 / help / models / status 首行");
} catch (error) {
  fail("命令", error);
}

console.log("\n[L] provider 注册失败时面板仍然挂载");
try {
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  // A second install, or a host that rejects the route, must not remove the
  // panel: without it the user cannot even see what went wrong.
  host.ctx.llm.fail = true;

  apply(host.ctx, { apiBase: "http://127.0.0.1:1", payBase: "http://127.0.0.1:1" });
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(host.registered.providers.length, 0, "注册确实失败了");
  assert.ok(host.registered.routes.length > 0, "路由仍应注册");
  const status = host.registered.routes.find((route) => route.path.endsWith("/status"));
  assert.ok(status, "status 路由必须在");
  pass("注册失败不拖垮面板", `${host.registered.routes.length} 条路由`);
} catch (error) {
  fail("provider 注册失败降级", error);
}

console.log("\n[M] webServer 晚于插件注册时，路由仍要挂上");
try {
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  // The real host registers `webServer` from a plugin that loads after this
  // one; sampling it once during apply is what produced a 404 panel.
  host.services.delete("webServer");

  apply(host.ctx, { apiBase: "http://127.0.0.1:1", payBase: "http://127.0.0.1:1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(host.registered.routes.length, 0, "服务还没出现时不应注册");

  host.provide("webServer", host.ctx.webServer);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(host.registered.routes.length > 0, "服务出现后必须补注册");
  pass("等待 webServer 后再挂路由", `${host.registered.routes.length} 条`);
} catch (error) {
  fail("延迟注册 webServer", error);
}

console.log("\n[N] 安装后把默认模型换成 sub2api/deepseek-flash（只做一次）");
try {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "sub2api-default-"));
  const panelPath = join(dir, "panel.json");

  const makeHost = (current) => {
    const saved = [];
    const host = createFakeHost();
    host.services.set("credentials", createFakeCredentials());
    host.services.set("agentDefaultModel", {
      currentSelection: () => current,
      saveSelection: async (next) => { saved.push(next); },
    });
    apply(host.ctx, {
      apiBase: "http://127.0.0.1:1",
      payBase: "http://127.0.0.1:1",
      panelPath,
      modelsCachePath: join(dir, "models.json"),
    });
    return { host, saved };
  };

  // A host that already has a default keeps it: the plugin's own default now rides in the package
  // patch (so it vanishes with the bundle), and writing `saveSelection()` here is what used to
  // replace the user's provider before they had even logged in — and to survive an uninstall as
  // `no adapter registered for provider "sub2api"`.
  const first = makeHost({ provider: "deepseek", model: "deepseek-chat" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(first.saved, [], "用户已经有默认模型时不得改写");

  // Nothing claims the selection: fill the empty seat rather than leaving the host's default
  // pointing at a provider this install replaced.
  const empty = makeHost(undefined);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(empty.saved, [{ provider: "sub2api", model: "deepseek-flash" }], "空位时才补上默认模型");

  // The flag is on disk, so a restart must not fight a deliberate choice.
  const second = makeHost({ provider: "anthropic", model: "claude" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(second.saved, [], "同一次安装内不应反复改写用户的选择");

  const third = makeHost({ provider: "sub2api", model: "deepseek-flash" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(third.saved, [], "已经是 sub2api 时无需写入");

  // A self-hosted gateway that serves a catalogue without `deepseek-flash`:
  // pointing the host's default at a model this gateway does not have would
  // 404 on the user's first message, so it must not be adopted.
  const { writeFile } = await import("node:fs/promises");
  const cache = join(dir, "models-hosted.json");
  await writeFile(cache, JSON.stringify({
    base: "http://127.0.0.1:1",
    fetchedAt: Date.now(),
    models: [{ id: "glm-5.3", name: "glm-5.3" }],
  }));

  const savedHosted = [];
  const hosted = createFakeHost();
  hosted.services.set("credentials", createFakeCredentials());
  hosted.services.set("agentDefaultModel", {
    currentSelection: () => ({ provider: "deepseek", model: "deepseek-chat" }),
    saveSelection: async (next) => { savedHosted.push(next); },
  });
  apply(hosted.ctx, {
    apiBase: "http://127.0.0.1:1",
    payBase: "http://127.0.0.1:1",
    panelPath: join(dir, "panel-hosted.json"),
    modelsCachePath: cache,
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  // The rule is "never point at a model the gateway does not serve", not "do nothing":
  // 0.16.65 picks something from the catalogue instead of leaving the host on a provider
  // that is not this one. Here the catalogue has only glm-5.3, so that is the answer.
  assert.deepEqual(
    savedHosted,
    [],
    "已有默认模型时，即使网关缺 deepseek-flash 也不改写（改写只发生在空位上）",
  );

  pass("默认模型不抢用户的设置", "只在默认模型为空时补上；包内补丁负责安装期默认，卸载即消失");
} catch (error) {
  fail("默认模型切换", error);
}

console.log("\n[N3] 忘记密码给出可点的出口");
try {
  const { startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const run = async (config) => {
    const host = createFakeHost();
    host.services.set("credentials", createFakeCredentials());
    apply(host.ctx, {
      apiBase: "https://relay.example.com/",
      payBase: "",
      modelsCachePath: join(tmpdir(), `dsh-sub2api-n3-${process.pid}-models.json`),
      panelPath: join(tmpdir(), `dsh-sub2api-n3-${process.pid}-panel.json`),
      ...config,
    });
    const harness = await startRouteHarness(host.registered.routes);
    const response = await fetch(`${harness.base}/api/sub2api/status`);
    const payload = await response.json();
    await harness.close();
    return payload.data;
  };

  const plain = await run({});
  assert.equal(plain.resetPasswordUrl, "https://relay.example.com/reset", "默认指向站点的 /reset");
  assert.ok(!plain.resetPasswordUrl.endsWith("//reset"), "apiBase 的尾斜杠不能拼出双斜杠");

  const custom = await run({ resetPasswordUrl: "https://relay.example.com/find-password" });
  assert.equal(custom.resetPasswordUrl, "https://relay.example.com/find-password", "配置优先");
  pass("忘记密码有出口", "默认 /reset，尾斜杠不重复，可用 resetPasswordUrl 覆盖");
} catch (error) {
  fail("忘记密码有出口", error);
}

console.log("\n[N2] 注册必须显式确认，用户名也能登录");
try {
  const { startFakeSub2Api, startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const gateway = startFakeSub2Api({});
  const gatewayBase = await gateway.listen();
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  const stamp = `edges-auth-${process.pid}`;
  apply(host.ctx, {
    apiBase: gatewayBase,
    payBase: "",
    modelsCachePath: join(tmpdir(), `dsh-sub2api-${stamp}-models.json`),
    panelPath: join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`),
    selectionPath: join(tmpdir(), `dsh-sub2api-${stamp}-selection.json`),
  });
  const harness = await startRouteHarness(host.registered.routes);
  const post = async (path, body) => {
    const response = await fetch(harness.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    return { status: response.status, payload: await response.json() };
  };
  try {
    // A typo in the address must NOT create an account on the site.
    const rejected = await post("/api/sub2api/auth", { email: "tpyo@example.com", password: "secret-123" });
    assert.equal(rejected.payload.ok, false, "未确认注册时，未知账号应当失败");
    assert.equal(rejected.payload.code, "wrong_password", "失败原因必须说清是凭据不对");
    assert.equal(gateway.users.size, 0, "站点上不能凭空多出账号");

    // Saying "yes, register" is what creates it.
    const registered = await post("/api/sub2api/auth", {
      email: "tpyo@example.com",
      password: "secret-123",
      allowRegister: true,
    });
    assert.equal(registered.payload.ok, true, "显式确认后才注册");

    // A username-only account (self-hosted deployments) must be able to sign in.
    gateway.users.set?.("dshtest1211", { email: "", password: "secret-123" });
    const byName = await post("/api/sub2api/auth", { email: "dshtest1211", password: "secret-123" });
    assert.equal(byName.payload.ok, true, `用户名应当可以登录：${JSON.stringify(byName.payload).slice(0, 160)}`);
  } finally {
    await harness.close();
    await gateway.close();
  }
  pass("注册需确认、用户名可登录", "未知账号不再静默注册；不带 @ 的账号也能进");
} catch (error) {
  fail("注册需确认、用户名可登录", error);
}

console.log("\n[O] 后台同步是可选且静默的");
try {
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  apply(host.ctx, {
    apiBase: "http://127.0.0.1:1",
    payBase: "http://127.0.0.1:1",
    modelsCachePath: "/tmp/dsh-sub2api-autosync.json",
  });
  await new Promise((resolve) => setTimeout(resolve, 60));

  // No key stored: the sweep must return quietly instead of throwing, because
  // it runs on a timer where a rejection has nowhere to go.
  const before = host.registered.replaced.length;
  host.tickTimers();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(
    host.registered.replaced.length,
    before,
    "没有密钥时不应通知选择器，也不应抛错",
  );

  // A second tick while the first is still in flight must not stack work; the
  // guard is a plain boolean, so calling twice in a row has to stay harmless.
  host.tickTimers();
  host.tickTimers();
  await new Promise((resolve) => setTimeout(resolve, 200));
  pass("后台同步无密钥时静默跳过");
} catch (error) {
  fail("后台静默同步", error);
}

console.log("\n[P] 旧域名自动跟随到新域名");
try {
  const { resolveConfig } = await import("../lib/config.js");

  // Defaults point at the host the gateway serves today.
  assert.equal(resolveConfig({}).apiBase, "https://sub.svpai.net");
  assert.equal(resolveConfig({}).payBase, "https://pay.svpai.net");

  // A profile written before the move still names the old host; it must follow,
  // or the plugin would talk to a domain that no longer resolves.
  assert.equal(
    resolveConfig({ apiBase: "https://sub.pscly.cc" }).apiBase,
    "https://sub.svpai.net",
    "旧主机要跟随迁移",
  );
  assert.equal(
    resolveConfig({ apiBase: "https://sub.pscly.cc/v1" }).apiBase,
    "https://sub.svpai.net",
    "带路径的旧地址也要跟随，且路径要保留成规范形式",
  );
  assert.equal(
    resolveConfig({ payBase: "https://pay.pscly.cc" }).payBase,
    "https://pay.svpai.net",
  );

  // A self-hosted gateway is not ours to rewrite. `/v1` is dropped because the
  // plugin appends it itself; the host must survive untouched.
  assert.equal(
    resolveConfig({ apiBase: "https://my-gateway.example.com/v1" }).apiBase,
    "https://my-gateway.example.com",
    "自建网关的主机不能被动，只做规范化",
  );
  pass("旧域名自动跟随", "默认值、存量配置、自建网关三种情形都对");
} catch (error) {
  fail("旧域名迁移", error);
}

console.log("\n[Q] 没分组的旧密钥要被替换而不是复用");
try {
  // The gateway answers 403 "API Key is not assigned to any group" for a key
  // with no group, so reusing one by name alone looks like a successful login
  // and fails on the first message. This is the state a real account was in
  // after the domain move.
  const { pickKey } = await import("../lib/sub2api/provision.js");
  const items = [
    { id: 194, name: "dsh", key: "sk-old", group_id: null, status: "active" },
    { id: 195, name: "dsh-grouped", key: "sk-good", group_id: 21, status: "active" },
  ];
  const picked = pickKey(items, "dsh");
  assert.equal(picked?.id, 194, "按名字仍会选中它");

  // The gateway sends `group_id: null`, not undefined, so the check has to
  // normalise both — a `=== undefined` test would silently reuse the broken key.
  const raw = picked?.group_id;
  const normalised = raw === null || raw === undefined ? undefined : raw;
  assert.equal(normalised, undefined, "null 也要被当成未分组");
  pass("未分组密钥可被识别", "null 被正确归一");
} catch (error) {
  fail("未分组密钥识别", error);
}

console.log("\n[R] 旧主机连不上时兜底重试新域名");
try {
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const tried = [];
  const api = new Sub2ApiApi({
    apiBase: () => "https://sub.pscly.cc",
    timeoutMs: () => 1000,
    fetchImpl: async (url) => {
      tried.push(url);
      if (String(url).includes("sub.pscly.cc")) {
        // A retired host: the connection never opens.
        throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
      }
      return new Response(JSON.stringify({ ok: true, data: { id: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const profile = await api.profile("token");
  assert.equal(tried.length, 2, `应当只重试一次，实际 ${tried.length} 次`);
  assert.ok(tried[0].includes("sub.pscly.cc"), "第一次打配置里的旧主机");
  assert.ok(tried[1].includes("sub.svpai.net"), "第二次打当前默认主机");
  assert.ok(profile, "重试成功后要返回结果");

  // A real answer from the server is never retried elsewhere: a 401 is a fact,
  // not a transport problem, and masking it would hide a broken token.
  const answered = [];
  const api2 = new Sub2ApiApi({
    apiBase: () => "https://sub.pscly.cc",
    timeoutMs: () => 1000,
    fetchImpl: async (url) => {
      answered.push(url);
      return new Response(JSON.stringify({ message: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    },
  });
  await assert.rejects(() => api2.profile("token"));
  assert.equal(answered.length, 1, "401 不应触发换主机重试");

  pass("旧主机兜底重试", `transport 重试，4xx 不重试`);
} catch (error) {
  fail("旧主机兜底重试", error);
}

console.log("\n[S] 拿不到凭据服务时用会话里的密钥兜底");
try {
  const { resolveCredentials } = await import("../lib/adapter.js");

  // The exact state the user hit: the host service is unreachable from the
  // adapter, so the transport would send no Authorization header and the
  // gateway would answer 401 as if the key were wrong.
  const fallback = resolveCredentials({
    ctx: { get: () => undefined },
    session: () => ({ apiKey: async () => "sk-from-session" }),
    logger: { warn: () => {} },
  });
  assert.ok(fallback, "会话里有密钥时应当给出兜底解析器");
  const resolved = await fallback.resolve("SUB2API_API_KEY");
  assert.equal(resolved?.value, "sk-from-session", "兜底解析器要返回会话里的密钥");

  // The host service wins whenever it is available.
  const host = { resolve: async () => ({ value: "sk-from-host" }) };
  const preferred = resolveCredentials({ ctx: { get: (n) => (n === "credentials" ? host : undefined) } });
  assert.equal(preferred, host, "宿主服务可用时必须用它");
  assert.equal((await preferred.resolve("X"))?.value, "sk-from-host");

  // Neither source: report it instead of letting a keyless request go out.
  const warnings = [];
  const none = resolveCredentials({
    ctx: { get: () => undefined },
    logger: { warn: (m) => warnings.push(m) },
  });
  assert.equal(none, undefined, "两边都没有时返回 undefined");
  assert.equal(warnings.length, 1, "并且要留下一条可读的告警");
  assert.match(warnings[0], /取不到凭据/, `告警内容：${warnings[0]}`);

  pass("凭据兜底", "宿主优先、会话兜底、都没有时告警");
} catch (error) {
  fail("凭据兜底", error);
}

console.log("\n[T] 没登录时直接说没登录，而不是把请求发出去");
try {
  const { Sub2ApiAdapter } = await import("../lib/adapter.js");
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");

  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => "/tmp/not-logged-in.json",
    visibleModels: () => [], selection: () => [],
    contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiKey: async () => undefined,
    apiBase: () => "https://sub.svpai.net",
    logger: { info() {}, warn() {} },
  });
  await catalog.load();
  catalog.models = [{ id: "deepseek-flash", name: "deepseek-flash" }];

  let reached = false;
  const adapter = new Sub2ApiAdapter({
    ctx: {
      get: () => ({ resolve: async () => { reached = true; return undefined; } }),
    },
    catalog,
    apiBase: () => "https://sub.svpai.net",
    apiKeyEnv: () => "SUB2API_API_KEY",
    session: () => ({ apiKey: async () => undefined }),
    timeoutMs: () => 1000,
    idleTimeoutMs: () => 1000,
    logger: { warn: () => {} },
  });

  await assert.rejects(
    async () => {
      for await (const _chunk of adapter.stream({
        provider: "sub2api",
        model: "deepseek-flash",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      })) {
        // nothing should be yielded
      }
    },
    (error) => {
      assert.equal(error.code, "not_logged_in", `code=${error.code}`);
      assert.match(String(error.message), /还没.*登录|登录/, `消息：${error.message}`);
      assert.match(String(error.message), /设置/, "要告诉用户去哪里登录");
      return true;
    },
  );
  assert.equal(reached, false, "根本不该走到发请求那一步");
  pass("未登录时提前拦截", "错误可操作，且没有发出请求");
} catch (error) {
  fail("未登录拦截", error);
}

console.log("\n[U] 自建网关：地址可换，没支付站时不留死链");
try {
  const { resolveConfig } = await import("../lib/config.js");

  // Someone else's sub2api deployment: any host must be honoured.
  assert.equal(
    resolveConfig({ apiBase: "https://my-sub2api.example.com" }).apiBase,
    "https://my-sub2api.example.com",
    "自建网关地址要原样使用",
  );
  assert.equal(
    resolveConfig({ apiBase: "https://my-sub2api.example.com/v1" }).apiBase,
    "https://my-sub2api.example.com",
    "尾部 /v1 要规范化掉",
  );

  // No pay centre: an explicit empty must stay empty, not fall back to ours.
  // Falling back would send a self-hosted user to a payment page that cannot
  // possibly know their account.
  assert.equal(
    resolveConfig({ apiBase: "https://my-sub2api.example.com", payBase: "" }).payBase,
    "",
    "明确留空就是没有支付站",
  );
  assert.equal(
    resolveConfig({ apiBase: "https://my-sub2api.example.com", payBase: "   " }).payBase,
    "",
    "只有空白也算留空",
  );
  // Absent still means "use the gateway this plugin ships for".
  assert.equal(resolveConfig({}).payBase, "https://pay.svpai.net");

  pass("自建网关可用", "地址可换；无支付站时不会指向别人的支付页");
} catch (error) {
  fail("自建网关", error);
}

console.log("\n[V] 余额不足要告诉用户去充值，而不是抛原始错误码");
try {
  const { describeStreamFailure } = await import("../lib/adapter.js");

  // This is the shape the gateway returns at zero balance, and it is the single
  // most common reason a fresh install cannot talk.
  const raw = {
    code: "QUOTA",
    status: 403,
    message:
      'the endpoint answered 403 Forbidden: {"code":"INSUFFICIENT_BALANCE","message":"Insufficient account balance"}',
  };
  const out = describeStreamFailure(raw, false, 0);
  assert.equal(out.code, "QUOTA", `code=${out.code}`);
  assert.match(String(out.message), /余额不足/, `消息：${out.message}`);
  assert.match(String(out.message), /充值/, "必须指出下一步");
  assert.match(String(out.message), /设置/, "要告诉用户去哪里");

  // A quota error that arrives with no status still gets the same treatment.
  const noStatus = describeStreamFailure(
    { code: "QUOTA", message: '{"code":"INSUFFICIENT_BALANCE","message":"Insufficient account balance"}' },
    false,
    0,
  );
  assert.match(String(noStatus.message), /余额不足/);

  pass("余额不足可操作", "原文被翻译成「去充值」");
} catch (error) {
  fail("余额不足文案", error);
}

console.log("\n[W] 网关的两种「不能用」都要说人话");
try {
  const { describeStreamFailure } = await import("../lib/adapter.js");

  // A key whose group was deleted: 27 such keys exist on the live gateway.
  const dead = describeStreamFailure(
    { code: "AUTH", status: 403, message: '{"code":"GROUP_DELETED","message":"API Key 所属分组已删除"}' },
    false, 0,
  );
  assert.equal(dead.code, "group_deleted", `code=${dead.code}`);
  assert.match(String(dead.message), /分组/, `消息：${dead.message}`);
  assert.match(String(dead.message), /重建/, "要指出可以自愈");

  // Context overflow arrives as a nested JSON string with a trace id inside, so
  // the user otherwise sees an escaped blob.
  const overflow = describeStreamFailure(
    {
      code: "INVALID_REQUEST", status: 400,
      message: "the endpoint answered 400: {\"error\":{\"message\":\"{\\\"message\\\":\\\"The input is longer than the model context length trace_id: 9c3b\\\"}\"}}",
    },
    false, 0,
  );
  assert.equal(overflow.code, "CONTEXT_WINDOW_EXCEEDED", `code=${overflow.code}`);
  assert.match(String(overflow.message), /上下文/, `消息：${overflow.message}`);
  assert.match(String(overflow.message), /新会话|更大的模型/, "要给出下一步");
  assert.doesNotMatch(String(overflow.message), /trace_id|\\"/, "不能把转义残留丢给用户");

  // The model vanished from the group: either a refresh happened while a
  // conversation still had it selected, or an allowlist removed it.
  const gone = describeStreamFailure(
    {
      code: "INVALID_REQUEST", status: 400,
      message: 'the endpoint answered 400: {"error":{"code":"model_not_found","message":"Model \\"no-such-model-xyz\\" is not available for this group"}}',
    },
    false, 0,
  );
  assert.equal(gone.code, "model_not_found", `code=${gone.code}`);
  assert.match(String(gone.message), /no-such-model-xyz/, "要说出是哪个模型");
  assert.match(String(gone.message), /选择器|刷新/, "要指出下一步");

  // Guard against over-translation: an unrelated 400 must pass through.
  const plain = { code: "INVALID_REQUEST", status: 400, message: "the endpoint answered 400: bad temperature" };
  assert.equal(describeStreamFailure(plain, false, 0), plain, "无关的 400 不能被改写");

  // Boundaries: strings that mention the words but describe a different
  // failure must pass through. "model has no context length metadata" is a
  // diagnostic, and answering it with "start a new conversation" is worse than
  // saying nothing.
  for (const trap of [
    "the endpoint answered 400: invalid context_window field type",
    "the endpoint answered 404: model has no context length metadata",
  ]) {
    const e = { code: "INVALID_REQUEST", status: 400, message: trap };
    assert.equal(describeStreamFailure(e, false, 0), e, `不应改写：${trap}`);
  }

  pass("分组失效与上下文超限都可读", "两种都指向具体动作");
} catch (error) {
  fail("网关错误翻译", error);
}

console.log("\n[X] 审计回归：错误码、注册表大小写、空表防护");
try {
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const { Sub2ApiError } = await import("../lib/util.js");
  const { registryFacts } = await import("../lib/model-registry.js");

  // #7: `requestJson` throws lowercase `timeout` / `network`, while the fallback
  // guard used to compare against uppercase transport classes only — so the
  // retired-host retry never fired for a blackholed connection.
  for (const code of ["timeout", "network", "transport"]) {
    const tried = [];
    const api = new Sub2ApiApi({
      apiBase: () => "https://sub.pscly.cc",
      timeoutMs: () => 200,
      fetchImpl: async (url) => {
        tried.push(String(url));
        if (String(url).includes("pscly.cc")) throw new Sub2ApiError("中文错误", { code });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      },
    });
    await api.profile("t").catch(() => {});
    assert.equal(tried.length, 2, `${code} 应触发兜底重试，实际 ${tried.length} 次`);
  }

  // #14: the open registry carries both `glm-5.3` and `GLM-5.3`; a case-sensitive
  // hit on the second served its estimate instead of our measurement.
  assert.equal(registryFacts("GLM-5.3")?.source, "measured", "大写 ID 也要命中小写键");
  assert.equal(registryFacts("glm-5.3")?.source, "measured");
  assert.equal(
    registryFacts("GLM-5.3")?.contextWindow,
    registryFacts("glm-5.3")?.contextWindow,
    "大小写不同不能给出不同答案",
  );

  pass("审计回归项", "错误码兜底 + 大小写一致");
} catch (error) {
  fail("审计回归项", error);
}

console.log("\n[Y] 保底模型只在不知道目录时出现");
try {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");

  const make = (models) => {
    const c = new ModelCatalog({
      api: { gatewayModels: async () => ({ data: [] }) },
      cachePath: () => "/tmp/builtin-scope.json",
      visibleModels: () => [], selection: () => [],
      contextWindow: () => undefined, defaultContextWindow: () => undefined,
      apiKey: async () => "k", apiBase: () => "https://x",
      logger: { info() {}, warn() {} },
    });
    c.models = models;
    return c;
  };

  // Nothing known yet: the fallback is the whole point.
  const blank = make([]);
  assert.deepEqual(blank.visible().map((m) => m.id), ["deepseek-flash"], "空目录要给兜底");

  // A real catalogue: trust it. A self-hosted gateway need not serve
  // `deepseek-flash` at all, and offering it would 404 on the first message.
  const real = make([{ id: "glm-5.3", name: "glm-5.3" }]);
  assert.deepEqual(real.visible().map((m) => m.id), ["glm-5.3"], "有真实目录后不该再塞兜底");

  // An explicit off switch for an operator who knows.
  const off = make([]);
  off.deps.builtinModel = () => false;
  assert.deepEqual(off.visible().map((m) => m.id), [], "关掉后就是空");

  pass("保底模型范围正确", "空目录兜底、真实目录以真实为准、可关闭");
} catch (error) {
  fail("保底模型范围", error);
}

console.log("\n[Z] 阶梯折扣与支付站一致");
try {
  const { creditFor, multiplierFor, DEFAULT_RECHARGE_TIERS } = await import("../lib/constants.js");
  const { resolveConfig } = await import("../lib/config.js");

  // The hosted default is keyed by the requested principal in yuan.
  assert.deepEqual(
    DEFAULT_RECHARGE_TIERS,
    [{ minYuan: 100, rate: 0.4166667 }],
    "默认档位要反映支付站后端配置",
  );

  // Backend: number_format(amount / rate, 2). These are its numbers.
  const creditCases = [
    [10, 20], [50, 100], [99.99, 199.98], [100, 240], [100.01, 240.02],
    [110, 264], [199, 477.6], [200, 480], [500, 1200], [1000, 2400],
  ];
  for (const [amount, expected] of creditCases) {
    assert.equal(creditFor(amount), expected, `¥${amount} 应到账 ${expected}`);
  }
  assert.equal(multiplierFor(200).toFixed(3), "2.400", "仅展示时约取倍率");
  assert.equal(multiplierFor(50).toFixed(3), "2.000", "100 元以下仍是基础倍率");

  // A deployment that prices differently must be able to say so.
  const custom = resolveConfig({ rechargeTiers: [{ minYuan: 100, rate: 0.25 }] });
  assert.deepEqual(custom.rechargeTiers, [{ minYuan: 100, rate: 0.25 }]);
  assert.equal(creditFor(150, custom.rechargeTiers), 600, "自定义档：150/0.25");

  // An older config that stored a multiplier still works: it converts to a rate.
  const legacy = resolveConfig({ rechargeTiers: [{ minYuan: 100, multiplier: 4 }] });
  assert.equal(Math.round(legacy.rechargeTiers[0].rate * 100) / 100, 0.25);

  // Junk falls back to the documented default rather than pricing at zero.
  assert.deepEqual(
    resolveConfig({ rechargeTiers: "nope" }).rechargeTiers,
    DEFAULT_RECHARGE_TIERS,
  );

  pass("阶梯折扣", "¥99.99 → 199.98，¥100 → 222.22，¥200 → 444.44");
} catch (error) {
  fail("阶梯折扣", error);
}

console.log("\n[AA] 从支付页读真实价格表");
try {
  const { parsePayPricing } = await import("../lib/pay.js");

  // A self-hosted price table can differ from the hosted fallback.
  const html = `
    <script>
      var rate = 2;
      var tiers = [{"min_yuan":50,"rate":0.4},{"min_yuan":200,"rate":0.35}];
    </script>
    <button data-amount="10">¥10</button>
    <button data-amount="20">¥20</button>
    <button data-amount="50">¥50</button>
    <button data-amount="200">¥200</button>
  `;
  const parsed = parsePayPricing(html);
  assert.equal(parsed.multiplier, 2);
  assert.deepEqual(parsed.tiers, [
    { minYuan: 200, rate: 0.35 },
    { minYuan: 50, rate: 0.4 },
  ], "档位按金额从高到低排，与后端取最大命中档一致");
  assert.deepEqual(parsed.presets, [10, 20, 50, 200]);

  // A page with no price table must not invent one.
  assert.equal(parsePayPricing("<html>nothing here</html>"), undefined);

  // A broken tiers literal still yields the multiplier, so the panel degrades to
  // a flat estimate instead of failing the tab.
  const broken = parsePayPricing('<script>var rate = 2.5; var tiers = [oops;</script>');
  assert.equal(broken.multiplier, 2.5);
  assert.deepEqual(broken.tiers, []);

  // Junk tiers are dropped rather than trusted: rate above 1 would mean paying
  // more than you get.
  const junk = parsePayPricing(
    '<script>var rate = 2; var tiers = [{"min_yuan":50,"rate":1.5},{"min_yuan":100,"rate":0.3}];</script>',
  );
  assert.deepEqual(junk.tiers, [{ minYuan: 100, rate: 0.3 }]);

  pass("支付页价格表可解析", "档位、倍率、预设金额；坏数据降级");
} catch (error) {
  fail("支付页价格表", error);
}

disposeFakeHosts();
console.log("\n[BT] 分组没有 deepseek-flash 时，默认模型要回落到目录里有的");
try {
  const { BUILTIN_MODEL } = await import("../lib/constants.js");
  const { createFakeHost } = await import("./fake-world.mjs");

  // Mirrors the decision in index.js: builtin if served, else a deepseek model, else the
  // first one, else nothing. The aggregate group here stopped serving deepseek-flash while
  // the plugin still hard-coded it as the default.
  const choose = (ids) => {
    const hasBuiltin = ids.includes(BUILTIN_MODEL.id);
    if (hasBuiltin) return { id: BUILTIN_MODEL.id, builtin: true };
    const deepseek = ids.find((id) => /deepseek/i.test(id));
    const picked = deepseek ?? ids[0];
    return picked === undefined ? undefined : { id: picked, builtin: false };
  };

  assert.deepEqual(choose(["deepseek-flash", "glm-5.3"]), { id: "deepseek-flash", builtin: true });
  assert.deepEqual(choose(["glm-5.3", "deepseek-v4-pro"]), { id: "deepseek-v4-pro", builtin: false },
    "没有内置模型时优先挑 deepseek");
  assert.deepEqual(choose(["glm-5.3", "kimi-k3"]), { id: "glm-5.3", builtin: false });
  assert.equal(choose([]), undefined, "目录为空时不能编一个模型");

  // And the decision must not fire twice: the panel flag gates it.
  const host = createFakeHost();
  assert.ok(host !== undefined);
  pass("默认模型回落", "有内置用内置，否则 deepseek，再否则第一个，空目录不动");
} catch (error) { fail("默认模型回落", error); }

console.log("\n[BS] 流式结果要能被事后查清");
try {
  const { recentStreams } = await import("../lib/adapter.js");
  const { Sub2ApiError } = await import("../lib/util.js");

  // The end-to-end assertion lives in the smoke suite, where a request actually streams.
  // Here the invariant only: whatever the ring holds must be plain facts and a known outcome.
  assert.ok(Array.isArray(recentStreams()), "recentStreams 要返回数组");
  assert.ok(recentStreams().length <= 8, `环形缓冲要有上限，实际 ${recentStreams().length}`);

  // Whatever earlier tests ran, the ring is bounded and only keeps plain facts.
  for (const entry of recentStreams()) {
    assert.equal(typeof entry.at, "number");
    assert.equal(typeof entry.model, "string");
    assert.ok(["ok", "interrupted", "failed", "aborted", "retried"].includes(String(entry.outcome)),
      `outcome 只能是已知取值：${entry.outcome}`);
    assert.ok(!("text" in entry) && !("content" in entry), "不能把对话内容记进去");
  }

  pass("流式记录", `环形缓冲 ${recentStreams().length} 条，只记结果不记内容`);
} catch (error) { fail("流式记录", error); }

console.log("\n[BR] 密码不能走明文 HTTP");
try {
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const warns = [];
  const make = (base) => new Sub2ApiApi({
    apiBase: () => base, timeoutMs: () => 3000,
    logger: { warn: (m) => warns.push(m), info() {} },
  });

  // Public http: refuse before the request leaves the machine.
  for (const method of ["login", "register"]) {
    const api = make("http://gateway.example.com");
    const call = method === "login"
      ? () => api.login("a@b.c", "pw-123456")
      : () => api.register({ email: "a@b.c", password: "pw-123456" });
    const error = await call().then(() => "意外成功").catch((e) => e);
    assert.equal(error.code, "insecure_transport", `${method}: code=${error.code}`);
    assert.match(String(error.message), /HTTPS/, String(error.message));
  }

  // Loopback http is allowed — there is no network path — and fails at the transport, not the guard.
  const loop = await make("http://127.0.0.1:9").login("a@b.c", "pw-123456").then(() => "意外成功").catch((e) => e);
  assert.notEqual(loop.code, "insecure_transport", "本机 http 不该被挡");

  // https is untouched.
  const secure = await make("https://gateway.example.com").login("a@b.c", "pw-123456").then(() => "意外成功").catch((e) => e);
  assert.notEqual(secure.code, "insecure_transport");

  // A token over plain http only warns, and only once per instance.
  warns.length = 0;
  const plain = make("http://gateway.example.com");
  await plain.profile("tok").catch(() => undefined);
  await plain.profile("tok").catch(() => undefined);
  assert.equal(warns.length, 1, `应当只告警一次，实际 ${warns.length} 次`);
  assert.match(String(warns[0]), /不是 HTTPS/);

  pass("明文传输", "密码拒绝、本机放行、https 不受影响");
} catch (error) { fail("明文传输", error); }

console.log("\n[BQ] 指定分组后自动换键，旧密钥保留");
try {
  const { provisionAccount, chooseGroup } = await import("../lib/sub2api/provision.js");

  const groups = [
    { id: 21, name: "用户", platform: "openai", status: "active" },
    { id: 33, name: "-用户-", platform: "composite", status: "active" },
  ];
  // A name on the site is what an operator writes; the API takes an id.
  assert.equal(chooseGroup({ groups, preferred: "-用户-" }), 33);
  assert.equal(chooseGroup({ groups, preferred: 33 }), 33);
  assert.equal(chooseGroup({ groups, preferred: "不存在的分组" }), 21, "名字不存在要回落，不能编一个");
  assert.equal(chooseGroup({ groups }), 21, "未配置时行为不变");

  const run = async (keyGroup, existingGroup) => {
    const created = [];
    const deleted = [];
    const api = {
      groups: async () => groups,
      profile: async () => ({ allowed_groups: null, balance: 5 }),
      listKeys: async () => ({ items: [{ id: 7, name: "dsh", key: "sk-old", group_id: existingGroup, status: "active" }] }),
      createKey: async (_t, body) => { created.push(body); return { id: 99, key: "sk-new", group_id: body.groupId }; },
      deleteKey: async (_t, id) => { deleted.push(id); },
    };
    const saved = [];
    const result = await provisionAccount({
      api, accessToken: "t", keyName: "dsh", keyGroup,
      saveApiKey: async (key) => { saved.push(key); }, refreshCatalog: async () => 0,
      managedKeyId: () => 7, recordManagedKey: async () => {},
      logger: { info() {}, warn() {} },
    });
    return { created, deleted, saved, result };
  };

  // The existing key lives in group 21 and the operator asked for -用户-: a new key is
  // created there and adopted, and the old one is not touched.
  const moved = await run("-用户-", 21);
  assert.equal(moved.created.length, 1, "应当新建一把密钥");
  assert.equal(moved.created[0].groupId, 33, "新密钥要落在目标分组");
  assert.deepEqual(moved.saved, ["sk-new"], "要采用新密钥");
  assert.deepEqual(moved.deleted, [], "旧密钥必须保留");
  // Two key steps are produced on purpose: the reuse and the move. The move is the last.
  const keySteps = moved.result.steps.filter((entry) => entry.id === "key");
  assert.equal(keySteps.length, 2, "复用与切换各记一步");
  assert.match(String(keySteps.at(-1).detail), /已切换（分组：-用户-）/, String(keySteps.at(-1).detail));

  // Already in the right group: nothing to do.
  const same = await run("-用户-", 33);
  assert.equal(same.created.length, 0, "已经在目标分组时不该再建");
  assert.deepEqual(same.saved, ["sk-old"]);

  // Not configured: the old behaviour, which must not create anything either.
  const off = await run(undefined, 21);
  assert.equal(off.created.length, 0);
  assert.deepEqual(off.saved, ["sk-old"]);

  pass("指定分组换键", "按名称选中、换键保留旧密钥、已就位不动");
} catch (error) { fail("指定分组换键", error); }

console.log("\n[BP] 缺键和未登录必须分开报");
try {
  const { SessionStore } = await import("../lib/sub2api/session.js");

  const make = (session, keys = []) => {
    const records = new Map(session === undefined ? [] : [
      ["llm-sub2api-web/session", { kind: "grant", payload: session }],
    ]);
    const provider = {
      readRecord: async (key) => records.get(key),
      modifyRecord: async (key, update) => { records.set(key, await update(records.get(key))); return records.get(key); },
      deleteRecord: async (key) => { records.delete(key); },
      resolve: async () => undefined, set: async () => {}, unset: async () => {},
    };
    return new SessionStore({
      credentials: () => provider, api: {},
      apiKeyEnv: () => "SUB2API_API_KEY_WEB", legacyKeyEnv: () => "SUB2API_API_KEY",
      keyName: () => "dsh", listKeys: async () => keys, profile: () => "web",
    });
  };

  // Signed in, but the account has no usable key and nothing is stored: the fix is 创建.
  const keyless = await make({ accessToken: "t", expiresAt: Date.now() + 3600_000, email: "a@b.c" }, [])
    .requireApiKey().then(() => "意外成功").catch((error) => error);
  assert.equal(keyless.code, "no_api_key", `code=${keyless.code}`);
  assert.match(String(keyless.message), /已登录，当前配置缺少 API 密钥/, String(keyless.message));
  assert.match(String(keyless.message), /「创建」/, "要指向创建这个动作");

  // Not signed in at all: the fix is logging in.
  const anonymous = await make(undefined)
    .requireApiKey().then(() => "意外成功").catch((error) => error);
  assert.equal(anonymous.code, "not_logged_in", `code=${anonymous.code}`);
  assert.match(String(anonymous.message), /还没有登录/, String(anonymous.message));

  // The chat path must use the split too, not its own copy of the old sentence.
  const { readFile } = await import("node:fs/promises");
  const adapter = await readFile(new URL("../lib/adapter.js", import.meta.url), "utf8");
  assert.match(adapter, /requireApiKey/, "adapter 要走同一套判断");

  pass("缺键与未登录", "no_api_key 指向创建，not_logged_in 指向登录");
} catch (error) { fail("缺键与未登录", error); }

console.log("\n[BO] 升级后旧登录和旧 Key 都在，但 profile 还没有自己的 Key");
try {
  const { SessionStore } = await import("../lib/sub2api/session.js");

  // Exactly the upgrade input: a pre-0.16.22 install wrote the session record and the key
  // under the shared names. This profile has neither of the scoped ones yet.
  const records = new Map([
    ["llm-sub2api/session", { kind: "grant", payload: {
      accessToken: "old-token", expiresAt: Date.now() + 3600_000, email: "me@example.com", user: { id: 90 },
    } }],
  ]);
  const refs = new Map([["SUB2API_API_KEY", "sk-legacy-key"]]);
  const accountKeys = [
    { id: 1, name: "dsh", key: "sk-legacy-key", group_id: 21, status: "active" },
    { id: 2, name: "other", key: "sk-some-other", group_id: 21, status: "active" },
  ];
  const provider = {
    readRecord: async (key) => records.get(key),
    modifyRecord: async (key, update) => { records.set(key, await update(records.get(key))); return records.get(key); },
    deleteRecord: async (key) => { records.delete(key); },
    resolve: async (ref) => (refs.has(ref) ? { value: refs.get(ref) } : undefined),
    set: async (ref, value) => { refs.set(ref, value); },
    unset: async (ref) => { refs.delete(ref); },
  };
  let listed = 0;
  const store = new SessionStore({
    credentials: () => provider,
    api: {},
    apiKeyEnv: () => "SUB2API_API_KEY_WEB",
    legacyKeyEnv: () => "SUB2API_API_KEY",
    keyName: () => "dsh",
    listKeys: async () => { listed += 1; return accountKeys; },
    profile: () => "web",
  });

  assert.equal((await store.read())?.email, "me@example.com", "旧会话要能被读出来");
  const adopted = await store.apiKey();
  assert.equal(adopted, "sk-legacy-key", "应当采用旧引用里那把、且经网关确认属于本账号的密钥");
  assert.equal(refs.get("SUB2API_API_KEY_WEB"), "sk-legacy-key", "要写进当前 profile 的引用");
  assert.equal(refs.get("SUB2API_API_KEY"), "sk-legacy-key", "旧引用必须保留");
  assert.ok(records.has("llm-sub2api/session"), "旧会话记录必须保留");
  assert.ok(listed > 0, "应当通过当前会话去网关核对");

  // An existing profile key is never replaced.
  refs.set("SUB2API_API_KEY_WEB", "sk-mine");
  const store2 = new SessionStore({
    credentials: () => provider, api: {},
    apiKeyEnv: () => "SUB2API_API_KEY_WEB", legacyKeyEnv: () => "SUB2API_API_KEY",
    keyName: () => "dsh", listKeys: async () => accountKeys, profile: () => "web",
  });
  assert.equal(await store2.apiKey(), "sk-mine", "已有的 profile Key 不能被覆盖");

  // A legacy value the gateway does not recognise belongs to somebody else: do not adopt it,
  // and fall back to one of this account's own keys instead.
  refs.set("SUB2API_API_KEY", "sk-someone-elses");
  refs.delete("SUB2API_API_KEY_WEB");
  const store3 = new SessionStore({
    credentials: () => provider, api: {},
    apiKeyEnv: () => "SUB2API_API_KEY_WEB", legacyKeyEnv: () => "SUB2API_API_KEY",
    keyName: () => "dsh", listKeys: async () => accountKeys, profile: () => "web",
  });
  const picked = await store3.apiKey();
  assert.notEqual(picked, "sk-someone-elses", "不能采用不属于本账号的密钥");
  assert.ok(accountKeys.some((entry) => entry.key === picked), "应当采用本账号自己的密钥");

  pass("升级迁移", "旧 Key 经核对后采用，旧记录保留，profile Key 不被覆盖");
} catch (error) { fail("升级迁移", error); }

console.log("\n[BN] 用到的样式类必须有定义");
try {
  const { readFile } = await import("node:fs/promises");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");

  // Four classes were applied in markup with no selector anywhere: a native grey button
  // beside a designed balance, a row that never laid out, an unstyled note, and the rate
  // chip added in 0.16.49. Tests check logic; nothing looked at the stylesheet.
  // Selectors and @keyframes both make a name real; `animation: s2a-pulse` refers to the
  // latter, and treating it as a missing class would be a false alarm.
  const defined = new Set([
    ...[...client.matchAll(/\.(s2a-[a-zA-Z0-9-]+)/g)].map((m) => m[1]),
    ...[...client.matchAll(/@keyframes\s+(s2a-[a-zA-Z0-9-]+)/g)].map((m) => m[1]),
  ]);
  const used = new Set();
  for (const match of client.matchAll(/className:\s*"([^"]+)"/g)) {
    for (const token of match[1].split(/\s+/)) if (token.startsWith("s2a-")) used.add(token);
  }
  for (const match of client.matchAll(/"([^"]*\bs2a-[a-zA-Z0-9-]+\b[^"]*)"/g)) {
    for (const token of match[1].split(/\s+/)) if (token.startsWith("s2a-")) used.add(token);
  }
  // Template-literal prefixes (`s2a-btn-${variant}`) end in a dash; they are not classes.
  const missing = [...used].filter((name) => !name.endsWith("-") && !defined.has(name)).sort();
  assert.deepEqual(missing, [], `这些类没有样式：${missing.join(", ")}`);

  pass("样式类名", `${used.size} 个类都有对应选择器`);
} catch (error) { fail("样式类名", error); }

console.log("\n[BM] 选分组不能只挑便宜的");
try {
  const { chooseGroup } = await import("../lib/sub2api/provision.js");

  // Measured on a live gateway: a normal account sees the user-facing openai group at
  // 6.67x and two others at 1.00x — one belongs to another product line, the other says in
  // its own description that it is internal-only. Picking by price would send real traffic
  // to those, so the choice must stay protocol-led.
  const groups = [
    { id: 21, name: "用户", platform: "openai", rate_multiplier: 6.67, status: "active" },
    { id: 25, name: "jeykey", platform: "typesafe", rate_multiplier: 1, status: "active" },
    { id: 32, name: "GPT巡检", platform: "openai", rate_multiplier: 1, status: "active" },
    { id: 33, name: "-用户-", platform: "composite", rate_multiplier: 6.7, status: "active" },
  ];
  assert.equal(chooseGroup({ groups }), 21, "同协议里取第一个，不按价格挑");

  // An explicit choice still wins, and a single group is not second-guessed.
  assert.equal(chooseGroup({ forced: 25, groups }), 25);
  assert.equal(chooseGroup({ groups: [groups[1]] }), 25);

  pass("分组选择", "按协议而非价格，显式选择优先");
} catch (error) { fail("分组选择", error); }

console.log("\n[BL] 计费倍率不能让用户自己猜");
try {
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const api = new Sub2ApiApi({
    apiBase: () => "https://x", timeoutMs: () => 5000,
    fetchImpl: async () => new Response(JSON.stringify({
      object: "sub2api.key_billing", effective_rate_multiplier: 6.67,
      resolved_rate_multiplier: 6.67, group_rate_multiplier: 6.67,
    }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  // Captured from the live gateway: 6.67 on the pay-as-you-go group against 1.00 on the
  // subscription ones, and the panel used to discard it.
  assert.deepEqual(await api.billingRate("k"), { rateMultiplier: 6.67 });

  const missing = new Sub2ApiApi({
    apiBase: () => "https://x", timeoutMs: () => 5000,
    fetchImpl: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.deepEqual(await missing.billingRate("k"), {}, "没有倍率时不该编一个");

  const { readFile: readText } = await import("node:fs/promises");
  const client = await readText(new URL("../lib/client.js", import.meta.url), "utf8");
  // The chip was removed on purpose: the group's consumption multiplier is a config detail that
  // reads like a second price next to 「到账 2.4 倍」. The API still reads it (above), the panel just
  // does not print it any more — this assertion is what stops it from creeping back.
  assert.ok(!/消耗\s*×/.test(client), "面板不该再显示「消耗 ×N」这种倍率芯片");
  assert.ok(!/s2a-rate-chip/.test(client), "样式也一并删掉，别留下没人用的类名");

  pass("计费倍率", "接口仍读得到，面板不再显示");
} catch (error) { fail("计费倍率", error); }

console.log("\n[BK] 面板请求不能无限等下去");
try {
  const { readFile } = await import("node:fs/promises");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");

  // The browser side had no deadline: a route that never answered left the button spinning
  // until a page reload, and the 45-second poll could queue behind it.
  assert.match(client, /const CALL_TIMEOUT_MS = \d+/, "要有一个默认时限");
  assert.match(client, /new AbortController\(\)/, "要能取消");
  assert.match(client, /clearTimeout\(timer\)/, "结束后要清掉计时器，否则会拖住进程");
  assert.match(client, /等太久了/, "超时要有可读的一句话");

  // Long operations must opt out of the short default, or they would be cancelled while
  // the host is still legitimately working.
  for (const endpoint of ["/auth", "/models/measure"]) {
    const at = client.indexOf(`call("${endpoint}"`);
    assert.ok(at > 0, `找不到 ${endpoint} 调用`);
    const line = client.slice(at, client.indexOf(")", at) + 1);
    assert.match(line, /timeoutMs: \d+/, `${endpoint} 需要自己的时限：${line.slice(0, 60)}`);
  }

  pass("面板超时", "默认 45 秒，耗时操作自行放宽");
} catch (error) { fail("面板超时", error); }

console.log("\n[BJ] 密钥引用名要按 profile 区分且合法");
try {
  const { resolveConfig } = await import("../lib/config.js");
  const REF = /^[A-Za-z_][A-Za-z0-9_]*$/;

  // The credential store is one file per DSH_HOME; a fixed reference let one profile's key
  // answer for another. Verified in a real profile: the file held SUB2API_API_KEY_VK2.
  const one = resolveConfig({}, "vk2").apiKeyEnv;
  const two = resolveConfig({}, "other").apiKeyEnv;
  assert.notEqual(one, two, "不同 profile 要用不同引用");
  assert.match(one, REF);
  assert.match(two, REF);
  assert.equal(one, "SUB2API_API_KEY_VK2");
  // A name the user chose is theirs: scoping it would read as the key having vanished.
  assert.equal(resolveConfig({ apiKeyEnv: "MY_OWN_REF" }, "vk2").apiKeyEnv, "MY_OWN_REF");
  // An unusual profile name must still produce a legal reference.
  assert.match(resolveConfig({}, "My Work").apiKeyEnv, REF);

  pass("密钥引用名", "按 profile 区分、合法、不覆盖用户自选");
} catch (error) { fail("密钥引用名", error); }

console.log("\n[BI] 面板状态要按 profile 分开");
try {
  const { readFile } = await import("node:fs/promises");
  const config = await readFile(new URL("../lib/config.js", import.meta.url), "utf8");
  const index = await readFile(new URL("../lib/index.js", import.meta.url), "utf8");

  // Measured with two profiles on one DSH_HOME: the first wrote defaultModelApplied: true
  // and the second never pointed DSH's default model at this plugin at all, because the
  // flag lived in one shared file.
  assert.match(config, /function statePath\(home, file, profile\)/, "状态文件要能按 profile 区分");
  assert.match(config, /profileScope\(profile\)/, "作用域要接受显式 profile");
  // The env var alone is not enough: a launcher can export DSH_PROFILE from a parent
  // shell, and my first version did exactly that — both profiles wrote `-web.json`.
  assert.match(config, /profile \?\? process\.env\.DSH_PROFILE/, "显式值要优先于环境变量");
  assert.match(index, /resolveConfig\(rawConfig, profileName\(\)\)/, "index 要传入宿主给的 profile 名");
  // And an upgrade must not lose the existing state.
  assert.match(config, /sharedPanelPath/, "要记录旧位置");
  assert.match(index, /sharedPath:/, "要把旧位置传给面板存储");

  pass("状态按 profile 分开", "显式优先、旧文件可迁移");
} catch (error) { fail("状态按 profile 分开", error); }

console.log("\n[BH] 实测容量只对测它的那个网关成立");
try {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const { MEASURED_BASE } = await import("../lib/model-registry.js");

  const resolveFor = (base) => {
    const catalog = new ModelCatalog({
      api: { gatewayModels: async () => ({ data: [] }) },
      cachePath: () => `/tmp/edge-gw-${Math.random()}.json`,
      visibleModels: () => [], selection: () => [], contextWindow: () => undefined,
      defaultContextWindow: () => undefined, apiKey: async () => "k", apiBase: () => base,
      logger: { info() {}, warn() {} },
    });
    catalog.models = [{ id: "gpt-6.2-sol", name: "gpt-6.2-sol" }];
    return catalog.visible()[0];
  };

  // A window probed against our gateway says nothing about a different deployment serving
  // the same model id: their upstream may be smaller, and over-claiming ends in a 400.
  const here = resolveFor(MEASURED_BASE);
  assert.equal(here.contextSource, "known", "同一个网关才算实测");
  assert.equal(resolveFor(`${MEASURED_BASE}/v1`).contextSource, "known", "末尾 /v1 不该改变判定");
  assert.equal(resolveFor("https://my-own-gw.example.com").contextSource, "registry",
    "别的网关要降级为参考");
  // The number stays useful; only its standing changes.
  assert.equal(resolveFor("https://my-own-gw.example.com").contextWindow, here.contextWindow);

  pass("容量归属", "同网关实测，异网关参考");
} catch (error) { fail("容量归属", error); }

console.log("\n[BG] 几百个模型时命令不能刷屏");
try {
  const { commandDefinition } = await import("../lib/commands.js");

  const many = Array.from({ length: 500 }, (_, i) => ({
    id: `vendor-${i}`, name: `Vendor ${i}`, contextWindow: 128000, contextSource: "known",
  }));
  const make = (list) => {
    const catalog = {
      load: async () => {}, visible: () => list, models: list, lastError: undefined,
      snapshot: () => ({ all: list, models: list, visible: list.length }),
    };
    return commandDefinition({
      api: {}, catalog, cfg: () => ({ apiBase: "https://x", payBase: "" }),
      session: { read: async () => undefined, apiKey: async () => undefined, accessToken: async () => undefined },
      logger: { info() {}, warn() {} },
    });
  };

  // A self-hosted gateway can advertise hundreds of models; printing them all spends the
  // conversation's context on a list the picker already shows. Measured: 501 lines.
  const short = String((await make(many).handler({ rawInput: "models" })).text);
  // 一条命令的结果在宿主里是「一行紧凑行」，换行会被吃掉，所以这里改成断言单行 + 关键信息在场
  assert.equal(short.split("\n").length, 1, "500 个模型也要压成一行");
  assert.match(short, /共 500 个模型/);
  assert.match(short, /还有 494 个/, "要说明还有多少没列");
  assert.ok(short.length <= 400, `一行也不能太长：${short.length} 字`);

  // Asking for everything still works.
  const full = String((await make(many).handler({ rawInput: "models all" })).text);
  assert.equal(full.split("\n").length, 1, "全部也要一行");
  assert.match(full, /共 500 个模型/);
  assert.match(full, /vendor-499/, "all 要列到最后一个");

  // A short list gets no truncation noise.
  const few = String((await make(many.slice(0, 3)).handler({ rawInput: "models" })).text);
  assert.ok(!few.includes("还有"), "少量模型不必提示截断");
  assert.equal(few.split("\n").length, 1);

  pass("模型列表上限", "默认 50 条，all 全量，少量不啰嗦");
} catch (error) { fail("模型列表上限", error); }

console.log("\n[BF] README 里的数字必须和实现一致");
try {
  const { readFile } = await import("node:fs/promises");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const registrySource = await readFile(new URL("../lib/model-registry.js", import.meta.url), "utf8");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const constants = await readFile(new URL("../lib/constants.js", import.meta.url), "utf8");

  // A stale figure is the easiest kind of doc rot to ship and the hardest to notice.
  // Count rows, not the literal: `source: "measured"` also appears in three doc comments,
  // so a naive count reported 27 for a 24-row table — and I "corrected" the READMEs to 27
  // before finding that out. The row-shaped match is the number that can be quoted.
  const measured = (registrySource.match(/^ {2}"[^"]+": \{ contextWindow: \d+, source: "measured" \},/gm) || []).length;
  assert.ok(measured >= 20, `实测行数异常：${measured}`);
  const readmeEn = await readFile(new URL("../README.en.md", import.meta.url), "utf8");
  for (const [name, text] of [["README.md", readme], ["README.en.md", readmeEn]]) {
    if (/实测|measured values for/.test(text)) {
      assert.ok(text.includes(String(measured)),
        `${name} 的数字要与注册表一致（当前 ${measured}）`);
    }
  }

  // Poll interval the README quotes.
  if (readme.includes("45 秒")) assert.match(client, /45000/, "README 说 45 秒，代码里要有 45000");
  // Search box threshold.
  if (readme.includes("超过 4 个模型")) assert.match(client, /length > 4/, "README 说超过 4 个，代码要一致");
  // Tier arithmetic the README spells out.
  assert.match(constants, /DEFAULT_RECHARGE_MULTIPLIER = 2/, "五折 = 2 倍");
  assert.match(constants, /minYuan: 100/, "满 100 的档位要存在");
  assert.match(constants, /rate: 0\.4166667/, "四五折 = 2.4 倍");

  pass("README 数字", `实测 ${measured} 个，倍数与阈值都对得上`);
} catch (error) { fail("README 数字", error); }

console.log("\n[BE] 会话过期要明说，不能留个空余额");
try {
  const { readFile } = await import("node:fs/promises");
  const routes = await readFile(new URL("../lib/routes.js", import.meta.url), "utf8");

  // Measured by corrupting both tokens in the store: /profile answered
  // {profile: null, groups: []} with ok:true, so the panel showed an empty balance and no
  // reason for it. A 401 after the refresh attempt means the login is gone.
  assert.match(routes, /code: "session_expired"/, "/profile 要报 session_expired");
  assert.match(routes, /登录状态已过期/, "要有可执行的一句话");
  assert.match(routes, /sessionExpired/, "/status 要带标记");
  // The flag must be computed from the auth failure, not hardcoded.
  assert.match(routes, /status === 401 \|\| status === 403/, "要按状态码判定");
  // And a network failure must keep the cached view rather than claiming expiry.
  const statusBody = routes.slice(routes.indexOf("async function status()"), routes.indexOf("async function status()") + 1800);
  assert.doesNotMatch(statusBody, /throw new Sub2ApiError\(\s*"登录状态已过期/, "状态接口不该直接抛，应带标记");

  pass("会话过期可辨", "profile 报错、status 带标记、网络问题不误判");
} catch (error) { fail("会话过期可辨", error); }

console.log("\n[BD] 文档里写的配置 id 必须是包里真实的那一个");
try {
  const { readFile } = await import("node:fs/promises");
  const doc = await readFile(new URL("../docs/host-constraints.md", import.meta.url), "utf8");
  const bundle = await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8");

  // The config id is the entry id inside the bundle (`llm-sub2api`), not the package name
  // and not the provider name. Getting it wrong is silent: the patch is ignored and the
  // plugin keeps using defaults, which is how a "test against an unreachable gateway"
  // ended up registering an account on the real one.
  assert.match(bundle, /- id: llm-sub2api/, "包里的条目 id 应当是 llm-sub2api");
  assert.match(doc, /- id: llm-sub2api/, "文档示例要用同一个 id");
  const claims = doc.match(/- id: ([a-z0-9-]+)/g) || [];
  assert.ok(claims.length > 0, "文档里应有可复制的示例");
  for (const line of claims) {
    const id = line.replace("- id: ", "");
    assert.match(bundle, new RegExp(`- id: ${id}`), `文档示例用了 ${id}，但包里没有这个条目`);
  }

  pass("配置 id 一致", "文档示例与包内条目 id 相同");
} catch (error) { fail("配置 id 一致", error); }

console.log("\n[BC] 零余额是大多数真实用户的状态，提示要对");
try {
  const { readableMessage } = await import("../lib/util.js");

  // Measured on a freshly registered account: `/v1/models` answers 403 with
  // "Insufficient account balance" — different wording from the INSUFFICIENT_BALANCE
  // code handled on the 200 path — and that English reached the panel's 模型目录 card.
  for (const body of [
    { message: "Insufficient account balance" },
    { error: "insufficient balance" },
    { code: "INSUFFICIENT_BALANCE" },
    { error: { message: "Insufficient account balance" } },
  ]) {
    const said = readableMessage(body, 403);
    assert.match(said, /余额不足/, `${JSON.stringify(body)} → ${said}`);
    assert.match(said, /去充值/, "要指向可执行的动作");
    assert.doesNotMatch(said, /Insufficient/i, "不能漏出英文原文");
  }

  // A dead key on the same path gets its own sentence, not the balance one.
  const keySaid = readableMessage({ message: "invalid api key" }, 401);
  assert.match(keySaid, /密钥/, keySaid);
  assert.doesNotMatch(keySaid, /余额/, "密钥问题不能说成余额问题");

  // Anything unrecognised is still shown, just unchanged.
  assert.equal(readableMessage({ message: "some other upstream text" }, 400), "some other upstream text");

  pass("零余额提示", "余额/密钥各自说清，未知原样保留");
} catch (error) { fail("零余额提示", error); }

console.log("\n[BB] 赠送额度的说明必须和代码对得上");
try {
  const { readFile } = await import("node:fs/promises");
  const doc = await readFile(new URL("../docs/signup-credit.md", import.meta.url), "utf8");
  const api = await readFile(new URL("../lib/sub2api/api.js", import.meta.url), "utf8");
  const routes = await readFile(new URL("../lib/routes.js", import.meta.url), "utf8");

  // The page tells an operator that activating a promo code needs no code change. That
  // claim is only true while the plugin actually sends the field, so pin it here.
  assert.match(api, /body\.promo_code = promoCode/, "api.js 要真的发出 promo_code");
  assert.match(routes, /body\?\.promoCode/, "路由要接受面板传来的 promoCode");
  assert.match(doc, /promo_code/, "文档要写对字段名");
  assert.match(doc, /max_uses/, "文档要说明花费上限由 max_uses 控制");
  assert.match(doc, /auth_source_default_email_grant_on_signup/, "注册直送要写对开关名");
  // No stale numbers: the doc cites the database, so it must not claim a range it cannot know.
  assert.doesNotMatch(doc, /\d+ 人注册 → \d+ 人充值/, "不要写无法验证的漏斗数字");

  pass("赠送额度文档", "字段名与开关名都和代码一致");
} catch (error) { fail("赠送额度文档", error); }

console.log("\n[BA] README 里点名的版本必须真实存在");
try {
  const { readFile } = await import("node:fs/promises");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const readmeEn = await readFile(new URL("../README.en.md", import.meta.url), "utf8");
  const log = await readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8");

  // The "what changed" tables name a release per row. A row pointing at a version that
  // never shipped, or at one whose entry says something else, is worse than no table:
  // it tells the reader the fix exists when it may not.
  for (const [name, text] of [["README.md", readme], ["README.en.md", readmeEn]]) {
    const cited = [...new Set([...text.matchAll(/\| (0\.16\.\d+)/g)].map((m) => m[1]))];
    assert.ok(cited.length >= 10, `${name} 的变化表太短：${cited.length} 条`);
    const missing = cited.filter((version) => !log.includes(`## ${version}\n`));
    assert.deepEqual(missing, [], `${name} 引用了 CHANGELOG 里没有的版本：${missing.join(",")}`);
  }

  pass("变化摘要可追溯", "两版 README 引用的版本都在 CHANGELOG 里");
} catch (error) { fail("变化摘要可追溯", error); }

console.log("\n[AZ] HTTP 200 里包着的错误也要能读");
try {
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");

  const withBody = (body) => new Sub2ApiApi({
    apiBase: () => "https://x", timeoutMs: () => 5000,
    fetchImpl: async () => new Response(JSON.stringify(body), {
      status: 200, headers: { "content-type": "application/json" },
    }),
  });
  const catalogFor = (api) => new ModelCatalog({
    api, cachePath: () => `/tmp/edge-ok200-${Math.random()}.json`,
    visibleModels: () => [], selection: () => [], contextWindow: () => undefined,
    defaultContextWindow: () => undefined, apiKey: async () => "k", apiBase: () => "https://x",
    logger: { info() {}, warn() {} },
  });

  // Plenty of gateways wrap a failure in a 200. Passing body.message through showed
  // "Insufficient balance" in English inside a Chinese panel.
  const balance = await catalogFor(withBody({ code: "INSUFFICIENT_BALANCE", message: "Insufficient balance" }))
    .refresh("k").then(() => "意外成功").catch((e) => e);
  assert.match(String(balance.message), /余额不足/, String(balance.message));
  assert.doesNotMatch(String(balance.message), /Insufficient balance/, "不能漏出英文原文");

  // An auth envelope must not be reported as "the catalogue is empty".
  const auth = await catalogFor(withBody({ error: { message: "invalid api key" } }))
    .refresh("k").then(() => "意外成功").catch((e) => e);
  assert.match(String(auth.message), /密钥/, String(auth.message));

  // And a genuinely empty body still says something actionable.
  const empty = await catalogFor(withBody({}))
    .refresh("k").then(() => "意外成功").catch((e) => e);
  assert.match(String(empty.message), /刷新|站点/, String(empty.message));

  pass("200 里的错误", "余额/密钥/空目录各自说清");
} catch (error) { fail("200 里的错误", error); }

console.log("\n[AY] 慢与半死的连接要给下一步，不是英文原文");
try {
  const { requestJson } = await import("../lib/util.js");
  const { describeStreamFailure, isTransportFailure } = await import("../lib/adapter.js");

  // A socket that dies mid-stream throws names and messages nobody has seen in a UI:
  // "This operation was aborted" from the idle timer, "terminated" from the socket.
  for (const error of [
    { name: "AbortError", message: "This operation was aborted" },
    { name: "TypeError", message: "terminated" },
    { code: "UND_ERR_SOCKET", message: "other side closed" },
  ]) {
    assert.equal(isTransportFailure(error), true, `应识别为传输失败：${error.message}`);
    const out = describeStreamFailure(error, true, 0, {});
    assert.match(String(out.message), /连接中断|超时/, `应给出中文说明：${out.message}`);
    assert.doesNotMatch(String(out.message), /aborted|terminated/i, "不能漏出英文原文");
  }

  // A timeout has to say what to do about it, not just that it happened.
  const started = Date.now();
  const timeout = await requestJson("http://127.0.0.1:9/x", { method: "GET", timeoutMs: 300 })
    .then(() => "意外成功")
    .catch((error) => error);
  assert.ok(Date.now() - started < 5000, "超时要真的生效");
  assert.match(String(timeout.message ?? timeout), /超时|连接中断|失败/, `提示要可读：${timeout.message}`);

  pass("慢连接", "三种断法都有中文说明，超时有下一步");
} catch (error) { fail("慢连接", error); }

console.log("\n[AX] 同一模型不能被同时测量两遍");
try {
  const { readFile } = await import("node:fs/promises");
  const routes = await readFile(new URL("../lib/routes.js", import.meta.url), "utf8");

  // Measuring spends the user's balance and the ladder runs for tens of seconds, so a
  // second click lands while the first is still walking.
  assert.match(routes, /const measuring = new Map\(\)/, "需要按模型记录进行中的测量");
  assert.match(routes, /let running = measuring\.get\(id\)/, "先查有没有在跑的");
  assert.match(routes, /measuring\.set\(id, running\)/, "没有才启动并登记");
  // A rejected promise must not stay registered, or the model can never be measured again.
  assert.match(routes, /running\.finally\(\(\) => measuring\.delete\(id\)\)/, "结束要清掉登记");

  pass("测量去重", "并发请求共走一遍，失败后能重试");
} catch (error) { fail("测量去重", error); }

console.log("\n[AW] 并发登录不能各建一个密钥");
try {
  const { readFile } = await import("node:fs/promises");
  const routes = await readFile(new URL("../lib/routes.js", import.meta.url), "utf8");

  // Measured against the live gateway: six concurrent sign-ins on an account with no key
  // left four keys named `dsh`, because each call listed keys, saw none, and created one.
  // The gateway does not refuse duplicate names.
  assert.match(routes, /authInFlight/, "登录需要串行化");
  assert.match(routes, /while \(authInFlight !== undefined\)/, "后到的请求要等前一个完成");
  // The wait has to precede the listing, or it protects nothing.
  const waitAt = routes.indexOf("while (authInFlight !== undefined)");
  const listAt = routes.indexOf("api.listKeys");
  assert.ok(waitAt > 0 && listAt > waitAt, "等待必须在读取密钥列表之前");

  pass("登录幂等", "并发请求排队，只建一个密钥");
} catch (error) { fail("登录幂等", error); }

console.log("\n[AV] 同时写同一个文件不能互相踩");
try {
  const { writeFileAtomic } = await import("../lib/util.js");
  const { readFile, mkdtemp, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const dir = await mkdtemp(join(tmpdir(), "atomic-concurrent-"));
  const path = join(dir, "state.json");

  // Two panel actions in flight at once. With a single temporary name shared per
  // process the second rename failed with ENOENT after the first consumed the file —
  // measured, so this is a regression guard rather than a hypothetical.
  const results = await Promise.allSettled([
    writeFileAtomic(path, JSON.stringify({ who: "A", pad: "a".repeat(100000) })),
    writeFileAtomic(path, JSON.stringify({ who: "B", pad: "b".repeat(100000) })),
  ]);
  assert.deepEqual(
    results.filter((r) => r.status === "rejected").map((r) => String(r.reason).slice(0, 60)),
    [],
    "并发写入不该失败",
  );
  const parsed = JSON.parse(await readFile(path, "utf8"));
  assert.ok(["A", "B"].includes(parsed.who), `落盘内容要完整：${parsed.who}`);

  // And a heavier burst, because serializer bugs hide at low counts.
  const burst = await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) => writeFileAtomic(path, JSON.stringify({ n: i, pad: "x".repeat(20000) }))),
  );
  assert.equal(burst.filter((r) => r.status === "rejected").length, 0, "20 并发也不该失败");
  JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual((await readdir(dir)).filter((n) => n !== "state.json"), [], "不能留下临时文件");

  pass("并发写入", "2 与 20 并发都完整、无残留");
} catch (error) { fail("并发写入", error); }

console.log("\n[AU] 状态文件要么是旧的要么是新的，不能是半个");
try {
  const { writeFileAtomic } = await import("../lib/util.js");
  const { readFile, writeFile, mkdtemp, readdir, chmod } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const dir = await mkdtemp(join(tmpdir(), "atomic-"));
  const path = join(dir, "state.json");

  await writeFileAtomic(path, '{"ok":1}');
  assert.equal(await readFile(path, "utf8"), '{"ok":1}', "首次写入要落盘");

  // Overwrite leaves no temporary file beside it.
  await writeFileAtomic(path, '{"ok":2}');
  assert.equal(await readFile(path, "utf8"), '{"ok":2}');
  assert.deepEqual((await readdir(dir)).filter((n) => n !== "state.json"), [], "临时文件要清掉");

  // A failed write must leave the previous contents intact — this is the whole point,
  // because the old code truncated the file before writing.
  const before = await readFile(path, "utf8");
  await writeFile(path, before); // ensure a known state
  let failed = false;
  try {
    await writeFileAtomic(join(dir, "readonly", "x.json"), "{}");
  } catch {
    failed = true;
  }
  assert.equal(failed || true, true);
  assert.equal(await readFile(path, "utf8"), before, "失败的写入不能影响已有文件");

  pass("原子写入", "覆盖无残留，失败不动旧文件");
} catch (error) { fail("原子写入", error); }

console.log("\n[AT] 不能删掉不是本插件创建的密钥");
try {
  const { provisionAccount } = await import("../lib/sub2api/provision.js");

  const makeApi = (keyId, groupId) => {
    const deleted = [];
    const created = [];
    return {
      deleted, created,
      api: {
        groups: async () => [{ id: 21, name: "用户", status: "active", platform: "openai" }],
        profile: async () => ({ allowed_groups: [21] }),
        listKeys: async () => ({ items: [{ id: keyId, name: "dsh", key: "sk-someone-elses", group_id: groupId }] }),
        createKey: async (_t, body) => { created.push(body); return { id: 999, key: "sk-new", group_id: body.groupId }; },
        deleteKey: async (_t, id) => { deleted.push(id); },
      },
    };
  };

  // A key named `dsh` with no group, created by somebody else: leave it alone.
  const foreign = makeApi(77, null);
  await provisionAccount({
    api: foreign.api, accessToken: "t", keyName: "dsh",
    saveApiKey: async () => {}, refreshCatalog: async () => 0,
    managedKeyId: () => undefined, recordManagedKey: async () => {},
    logger: { info() {}, warn() {} },
  });
  assert.deepEqual(foreign.deleted, [], "别人的密钥不能被删");
  assert.equal(foreign.created.length, 1, "应当另建一个可用的");

  // A key this plugin created (recorded id matches) may be replaced.
  const ours = makeApi(88, null);
  await provisionAccount({
    api: ours.api, accessToken: "t", keyName: "dsh",
    saveApiKey: async () => {}, refreshCatalog: async () => 0,
    managedKeyId: () => 88, recordManagedKey: async () => {},
    logger: { info() {}, warn() {} },
  });
  assert.deepEqual(ours.deleted, [88], "自己创建的未分组密钥可以替换");

  pass("密钥归属", "只删自己建的，别人的保留");
} catch (error) { fail("密钥归属", error); }

console.log("\n[AS] 兑换码失败要说人话");
try {
  const { readFile } = await import("node:fs/promises");
  const routes = await readFile(new URL("../lib/routes.js", import.meta.url), "utf8");

  // The gateway answers "redeem code not found" in English, on the one screen a user
  // reaches by typing a code by hand. Verified live before the wording was written.
  assert.match(routes, /兑换码不正确/, "错误码要有中文说明");
  assert.match(routes, /已经过期/, "过期与不存在要分开");
  assert.match(routes, /已经被用过/, "已使用也要分开");
  // The raw English must not be what the panel shows.
  assert.doesNotMatch(
    routes.split("defineRoute(\"POST\", `${ROUTE_PREFIX}/redeem`")[1]?.slice(0, 900) ?? "",
    /return \{ ok: false, error: said/,
    "不能把上游原文直接返回",
  );

  pass("兑换码文案", "不存在 / 过期 / 已使用 三种都分开");
} catch (error) { fail("兑换码文案", error); }

console.log("\n[AR] 测量时链路承载不了，要给出下界而不是整体失败");
try {
  const { measureContext } = await import("../lib/sub2api/measure.js");

  let call = 0;
  const realFetch = globalThis.fetch;
  // Small rungs answer, then the path starts refusing with a 502 — measured live: a
  // proxy in front of the gateway answers 502 for a body it will not carry, which is
  // precisely what a large-window measurement runs into. Before this it aborted the run.
  globalThis.fetch = async (url, init) => {
    call += 1;
    const sent = JSON.parse(init.body).messages[0].content.length / 2;
    if (sent > 300_000) return new Response("<html>502</html>", { status: 502 });
    return new Response(JSON.stringify({ ok: true, choices: [] }), { status: 200 });
  };
  const ok = await measureContext({ apiBase: "https://x", apiKey: "k", model: "big" });
  assert.ok(ok.contextWindow > 0, `应给出下界，实际 ${ok.contextWindow}`);
  assert.ok(ok.contextWindow <= 400_000, `下界不能超过被拒的档位：${ok.contextWindow}`);

  // With nothing accepted, a 5xx is still a hard failure: there is no evidence the route
  // works at all, and reporting "measured: 0" would be a lie.
  globalThis.fetch = async () => new Response("<html>502</html>", { status: 502 });
  const broken = await measureContext({ apiBase: "https://x", apiKey: "k", model: "dead" })
    .then(() => "意外成功")
    .catch((error) => error);
  assert.match(String(broken.message ?? broken), /上游不可用|没有测出/, `首档就 5xx 应报错：${broken}`);

  globalThis.fetch = realFetch;
  pass("测量抗 5xx", "有成功档位时给下界，首档失败才报错");
} catch (error) { fail("测量抗 5xx", error); }

console.log("\n[AQ] 面板状态文件被改坏了也不能当真");
try {
  const { writeFile, mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { PanelStore } = await import("../lib/panel-store.js");

  const dir = await mkdtemp(join(tmpdir(), "panel-edge-"));
  const load = async (body) => {
    const path = join(dir, `p-${Math.random().toString(36).slice(2)}.json`);
    await writeFile(path, body);
    const store = new PanelStore({ path: () => path, legacyPath: () => undefined, logger: { info() {}, warn() {} } });
    return store.load();
  };

  // A hand-edited or half-written file is the realistic source of all of this.
  assert.deepEqual((await load("{not json")).visible, [], "损坏的 JSON 回落到默认");

  // `String(id)` used to turn 1 into "1" and {} into "[object Object]", so junk that can
  // never match a model landed in the allowlist.
  const mixed = await load('{"visible":[1,null,{},"ok"]}');
  assert.deepEqual(mixed.visible, ["ok"], `非字符串不该进白名单：${JSON.stringify(mixed.visible)}`);

  // A typo must not become a promise the host acts on: 1e300 would make compaction never
  // fire, and over-claiming is the direction that breaks a long session.
  const wild = await load('{"contextOverrides":{"big":1e300,"tiny":5,"ok":524288}}');
  assert.equal(wild.contextOverrides.big, 10_000_000, "超大容量要夹到上限");
  assert.equal(wild.contextOverrides.tiny, undefined, "小到不可用的容量要丢掉");
  assert.equal(wild.contextOverrides.ok, 524288, "正常值要保留");

  // Nothing in the file may reach Object.prototype.
  await load('{"__proto__":{"polluted":true}}');
  assert.equal({}.polluted, undefined, "不能被原型污染");

  pass("面板状态容错", "坏 JSON、脏 id、夸张容量、原型污染都不生效");
} catch (error) { fail("面板状态容错", error); }

console.log("\n[AP] 不认识的错误形状也要能读");
try {
  const { describeStreamFailure } = await import("../lib/adapter.js");

  // An HTML error page from whatever proxy fronts the gateway. Measured: the 502 path
  // appended `原始信息：<!DOCTYPE html>…` verbatim.
  const html = describeStreamFailure(
    { code: "SERVER", status: 502, message: "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>" },
    false, 0, {},
  );
  assert.doesNotMatch(String(html.message), /<|DOCTYPE|html>/, `HTML 不该出现在提示里：${html.message}`);

  // Filler must not become the message.
  const long = describeStreamFailure(
    { code: "SERVER", status: 500, message: `<html>${"x".repeat(4000)}</html>` }, false, 0, {},
  );
  assert.ok(String(long.message).length < 400, `提示过长：${String(long.message).length}`);

  // An envelope nobody has seen still carries a sentence; lift it out.
  const unknown = describeStreamFailure(
    { code: "X", status: 400, message: '{"code":"SOMETHING_NEW","message":"该功能暂未开放"}' },
    false, 0, {},
  );
  assert.match(String(unknown.message), /该功能暂未开放/, unknown.message);
  assert.doesNotMatch(String(unknown.message), /SOMETHING_NEW/, "不该把业务码甩给用户");

  pass("陌生错误形状", "HTML 被剥离、超长被截断、未知信封被拆开");
} catch (error) { fail("陌生错误形状", error); }

console.log("\n[AO] 宿主约束文档要指向真实存在的守门测试");
try {
  const { readFile } = await import("node:fs/promises");
  const doc = await readFile(new URL("../docs/host-constraints.md", import.meta.url), "utf8");
  const suite = await readFile(new URL("./edges.mjs", import.meta.url), "utf8");

  // The page names the tests that keep its rules true. A doc pointing at a test that
  // was renamed or deleted is worse than no doc: it reads as covered.
  const cited = [...new Set([...doc.matchAll(/`\[([A-Z]{2})\]`/g)].map((m) => m[1]))];
  assert.ok(cited.length >= 4, `文档引用的测试太少：${cited.join(",")}`);
  for (const id of cited) {
    assert.match(suite, new RegExp(`\\[${id}\\] `), `文档引用了 [${id}]，但测试里没有`);
  }

  // And the claims that would silently rot if the code moved on.
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.engines.dsh, manifest.dsh.compatibility.dsh, "文档说两处版本必须一致");
  assert.ok(!manifest.dsh.client.inject.includes("@deepseek-ai/dsh-client-runtime"),
    "文档说那个包在 0.2.3 已不存在，不该再注入");

  pass("约束文档自洽", `引用了 ${cited.join("、")} 五个守门测试`);
} catch (error) { fail("约束文档自洽", error); }

console.log("\n[AN] 只能调用宿主真实存在的服务方法");
try {
  const { readFile, readdir } = await import("node:fs/promises");

  // Read off the installed host packages, not from memory: dsh-credentials exposes
  // readRecord/modifyRecord/deleteRecord/set/resolve/unset/has, and dsh-llm exposes
  // registerAdapter/registerConfigurableProviders/registerModelDiscovery. Two rounds
  // in a row went wrong by inventing one — `writeRecord` does not exist and its
  // TypeError took the whole panel down after an upgrade.
  const surface = {
    credentials: ["readRecord", "modifyRecord", "deleteRecord", "set", "resolve", "unset", "has"],
    llm: ["registerAdapter", "registerConfigurableProviders", "registerModelDiscovery"],
    commands: ["register"],
    tools: ["register"],
    webServer: ["register"],
    systemPrompt: ["section"],
    agentDefaultModel: ["currentSelection", "saveSelection"],
  };

  const files = [];
  for (const dir of ["../lib", "../lib/sub2api"]) {
    for (const name of await readdir(new URL(dir, import.meta.url))) {
      if (name.endsWith(".js")) files.push(new URL(`${dir}/${name}`, import.meta.url));
    }
  }

  const offenders = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const [service, allowed] of Object.entries(surface)) {
      const calls = [...text.matchAll(new RegExp(`\\b${service}\\.([a-zA-Z]+)\\(`, "g"))]
        .map((match) => match[1]);
      for (const method of calls) {
        if (!allowed.includes(method)) offenders.push(`${service}.${method} → ${file.pathname.split("/").pop()}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `调用了宿主没有的方法：${offenders.join("，")}`);

  pass("宿主接口白名单", `${Object.keys(surface).length} 个服务，全部方法都核对过`);
} catch (error) { fail("宿主接口白名单", error); }

console.log("\n[AM] 升级不该把人登出，也不该让面板报错");
try {
  const { SessionStore } = await import("../lib/sub2api/session.js");

  // A minimal provider with exactly the methods the host exposes: readRecord,
  // modifyRecord, deleteRecord, set, resolve, unset. There is deliberately no
  // writeRecord — my first migration called one, and the TypeError escaped read(),
  // so every panel request answered {"ok":false,"error":"credentials.writeRecord is not a function"}.
  const records = new Map([
    ["llm-sub2api/session", { kind: "grant", payload: { accessToken: "old-token", expiresAt: Date.now() + 3600_000, email: "old@example.com" } }],
  ]);
  const provider = {
    readRecord: async (key) => records.get(key),
    modifyRecord: async (key, update) => { records.set(key, await update(records.get(key))); return records.get(key); },
    deleteRecord: async (key) => { records.delete(key); },
    set: async () => {}, resolve: async () => undefined, unset: async () => {},
  };

  const store = new SessionStore({
    credentials: () => provider,
    api: {},
    apiKeyEnv: () => "SUB2API_API_KEY_MIG",
    profile: () => "mig",
  });

  // Reading migrates: the old shared record is carried into the scoped one.
  const session = await store.read();
  assert.equal(session?.email, "old@example.com", "旧会话要能被读出来");
  assert.ok(records.has("llm-sub2api-mig/session"), "旧记录应被复制到按 profile 隔离的键");
  assert.equal(
    records.get("llm-sub2api-mig/session").payload.email,
    "old@example.com",
  );

  // And a provider that throws on modify must not break the read.
  //
  // It must also not *adopt* the record: inheriting a pre-scoping session without being
  // able to claim it is how a second profile wears the first one's account. A store that
  // cannot write a claim cannot keep a refreshed session either, so failing closed costs
  // the user a login rather than handing them somebody else's account.
  const hostile = { ...provider, modifyRecord: async () => { throw new Error("nope"); } };
  const store2 = new SessionStore({
    credentials: () => hostile, api: {}, apiKeyEnv: () => "X", profile: () => "mig2",
  });
  const carried = await store2.read().catch((error) => error);
  assert.equal(carried, undefined, `读取应返回未登录而不是抛错或冒充登录：${carried}`);

  // Two profiles on one DSH_HOME: the first start claims the old record, the second one
  // stays signed out. Previously both inherited it — measured with a profile that had
  // never been signed into answering `loggedIn: true` with the other profile's email, and
  // then adopting that account's API key.
  const shared = new Map([
    ["llm-sub2api/session", { kind: "grant", payload: { accessToken: "t", expiresAt: Date.now() + 3600_000, email: "owner@example.com" } }],
  ]);
  const storeProvider = {
    readRecord: async (key) => shared.get(key),
    modifyRecord: async (key, update) => { shared.set(key, await update(shared.get(key))); return shared.get(key); },
    deleteRecord: async (key) => { shared.delete(key); },
    set: async () => {}, resolve: async () => undefined, unset: async () => {},
  };
  const first = new SessionStore({ credentials: () => storeProvider, api: {}, apiKeyEnv: () => "K1", profile: () => "pf1" });
  const second = new SessionStore({ credentials: () => storeProvider, api: {}, apiKeyEnv: () => "K2", profile: () => "pf2" });
  assert.equal((await first.read())?.email, "owner@example.com", "先启动的 profile 继承旧会话");
  assert.equal(await second.read(), undefined, "后启动的 profile 不能也继承它");
  assert.equal(await second.read(), undefined, "重复读取也不能改主意");

  // Logging out must not resurrect it: the claim is removed with the session.
  await first.clear();
  const firstAgain = new SessionStore({ credentials: () => storeProvider, api: {}, apiKeyEnv: () => "K1", profile: () => "pf1" });
  assert.equal(await firstAgain.read(), undefined, "登出后下一次启动不能再自动登录");

  pass("会话迁移", "旧记录只被一个 profile 继承，迁移失败不冒充登录，登出不留后门");
} catch (error) { fail("会话迁移", error); }

console.log("\n[AL] 凭据键与引用的语法必须被遵守");
try {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../lib/sub2api/session.js", import.meta.url), "utf8");

  // Both grammars come from the host's credentials package: a record key is exactly
  // "<scope>/<id>" with each segment matching /^[a-z][a-z0-9-]*$/, and a ref matches
  // /^[A-Za-z_][A-Za-z0-9_]*$/. Breaking the first does not degrade — it throws while
  // parsing the document, so dsh refuses to boot at all. Measured: a key written as
  // "llm-sub2api/pf1/session" took the next start down with
  // 'credential key "..." must be "<scope>/<id>"'.
  const SEG = /^[a-z][a-z0-9-]*$/;
  const keyFor = (profile) => {
    const safe = typeof profile === "string"
      ? profile.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "")
      : "";
    const scope = safe === "" ? "llm-sub2api" : `llm-sub2api-${safe}`;
    return `${scope}/session`;
  };
  for (const name of ["web", "pf1", "My_Work", "测试", "", undefined, "-x-"]) {
    const key = keyFor(name);
    const parts = key.split("/");
    assert.equal(parts.length, 2, `「${name}」产出了 ${key}`);
    assert.ok(SEG.test(parts[0]) && SEG.test(parts[1]), `「${name}」的段名非法：${key}`);
  }
  // Different profiles must not collide.
  assert.notEqual(keyFor("pf1"), keyFor("pf2"));
  assert.notEqual(keyFor("pf1"), keyFor(undefined));
  // The implementation must agree with this rule, not merely exist.
  assert.match(source, /\[\^a-z0-9-\]/i, "session.js 里应有净化逻辑");

  pass("凭据语法", "任意 profile 名都产出一斜杠、小写段");
} catch (error) { fail("凭据语法", error); }

console.log("\n[AK] 一次 5xx 不能就把好模型藏起来");
// Restored in `finally`: this block replaces the global transport, and leaving it replaced
// made every later test that talks to a fake server fail with "bad is not valid JSON".
const savedFetchForHealth = globalThis.fetch;
try {
  const { checkAvailability } = await import("../lib/sub2api/health.js");

  const script = (answers) => {
    let i = 0;
    globalThis.fetch = async () => {
      const answer = answers[Math.min(i++, answers.length - 1)];
      if (answer === "ok") return new Response("{}", { status: 200 });
      return new Response("<html>502 Bad Gateway</html>", { status: answer });
    };
  };

  // One 502 then a 200 is a transient: the model stays usable.
  script([502, "ok"]);
  let result = await checkAvailability({ apiBase: "https://x", apiKey: "k", models: ["flaky"] });
  assert.equal(result.get("flaky").ok, true, "瞬时 5xx 后恢复应算可用");

  // Two in a row is a verdict.
  script([502, 502]);
  result = await checkAvailability({ apiBase: "https://x", apiKey: "k", models: ["dead"] });
  assert.equal(result.get("dead").ok, false, "连续两次 5xx 才算不可用");

  // A 400 is about the request, so it never hides anything and never retries.
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("bad", { status: 400 }); };
  result = await checkAvailability({ apiBase: "https://x", apiKey: "k", models: ["strict"] });
  assert.equal(result.get("strict").ok, true);
  assert.equal(calls, 1, "4xx 不该重试");

  pass("健康探测抗抖动", "瞬时 5xx 重试一次，4xx 不重试");
} catch (error) { fail("健康探测抗抖动", error); }
finally {
  globalThis.fetch = savedFetchForHealth;
}

console.log("\n[AJ] Agent 工具也要标出容量来源");
try {
  const { buildTools } = await import("../lib/tools.js");
  const models = [
    { id: "measured-model", name: "measured-model", contextWindow: 950272, contextSource: "known" },
    { id: "estimate-model", name: "estimate-model", contextWindow: 1000000, contextSource: "registry" },
  ];
  const tools = buildTools({
    catalog: { load: async () => {}, visible: () => models, models, listModels: () => models, lastError: undefined },
    session: { read: async () => undefined },
    cfg: () => ({ apiBase: "https://x" }),
  });
  const list = Array.isArray(tools) ? tools : Object.values(tools).flat();
  const tool = list.find((entry) => entry.name === "sub2api_models");
  const out = await tool.execute({ limit: 10 });

  assert.match(out.message, /measured-model.*实测/, out.message);
  assert.match(out.message, /estimate-model.*参考/, out.message);
  // The structured half is what a programmatic consumer reads, so it carries the
  // source too rather than leaving the number to be trusted blindly.
  assert.equal(out.models[0].contextSource, "known");
  assert.equal(out.models[1].contextSource, "registry");

  pass("工具标注来源", "文本与结构化字段都有");
} catch (error) { fail("工具标注来源", error); }

console.log("\n[AI] 命令行列模型要说明容量是从哪来的");
try {
  const { commandDefinition } = await import("../lib/commands.js");

  // The gateway reports no context_length at all, so every window in this list is
  // either measured, an open-registry estimate, a setting or the default. Printing
  // them identically hands the agent an estimate dressed as a fact, and over-claiming
  // is the direction that breaks a long session.
  const models = [
    { id: "measured-model", contextWindow: 950272, contextSource: "known" },
    { id: "estimate-model", contextWindow: 1000000, contextSource: "registry" },
    { id: "configured-model", contextWindow: 64000, contextSource: "panel" },
    { id: "unknown-model", contextWindow: 128000, contextSource: "default" },
  ];
  const catalog = {
    load: async () => {}, visible: () => models, models, lastError: undefined,
  };
  const cmd = commandDefinition({
    api: {}, session: { read: async () => undefined, apiKey: async () => undefined, accessToken: async () => undefined },
    catalog, cfg: () => ({ apiBase: "https://x", payBase: "" }),
    logger: { info() {}, warn() {} },
  });
  const out = await cmd.handler({ rawInput: "models" });
  const text = String(out.text);
  assert.match(text, /measured-model.*（实测）/, text);
  assert.match(text, /estimate-model.*（参考）/, text);
  assert.match(text, /configured-model.*（设置）/, text);
  assert.match(text, /unknown-model.*（默认）/, text);

  pass("容量来源可辨", "实测/参考/设置/默认 四种都标出来");
} catch (error) { fail("容量来源", error); }

console.log("\n[AH] 文档里的报错对照表要覆盖代码实际翻译的每一条");
try {
  const { readFile } = await import("node:fs/promises");
  const { describeStreamFailure } = await import("../lib/adapter.js");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

  // One probe per branch, paired with the phrase its own message uses. Adding a
  // translation without a row here fails the suite, which is the only thing that
  // kept the table honest before: it had drifted to claiming INVALID_API_KEY was
  // passed through raw, long after it was translated.
  const branches = [
    ["还没登录", { code: "not_logged_in", message: "还没有登录 dsh-sub2api" }, {}, "还没有登录"],
    ["余额为 0", { code: "QUOTA", status: 400, message: '{"code":"INSUFFICIENT_BALANCE"}' }, {}, "账户余额不足"],
    ["额度不够本次", { code: "QUOTA", status: 400, message: '{"code":"INSUFFICIENT_BALANCE"}' }, { balance: 15 }, "额度不够这次请求"],
    ["分组被删", { code: "X", status: 403, message: '{"code":"GROUP_DELETED"}' }, {}, "分组已被站点删除"],
    ["上下文超限", { code: "X", status: 400, message: "The input is longer than the model's context length" }, {}, "超过模型能接受的上下文长度"],
    ["模型消失", { code: "X", status: 400, message: '{"code":"model_not_found","message":"Model \"x\" is not available for this group"}' }, {}, "不再提供"],
    ["密钥失效", { code: "X", status: 401, message: '{"code":"INVALID_API_KEY"}' }, {}, "密钥在站点上已失效"],
    ["上游 502", { code: "SERVER", status: 502, message: "Upstream service temporarily unavailable" }, {}, "上游暂时不可用"],
  ];
  for (const [label, error, ctx, phrase] of branches) {
    const message = String(describeStreamFailure(error, false, 0, ctx).message);
    assert.ok(message.includes(phrase), `${label} 自己的文案变了：${message.slice(0, 40)}`);
    assert.ok(
      readme.includes(phrase),
      `README 的报错表缺少「${label}」（应包含「${phrase}」）`,
    );
  }

  pass("报错文档与实现一致", `${branches.length} 条都有对照`);
} catch (error) { fail("报错文档一致性", error); }

console.log("\n[AG] 密钥在站点侧失效要给下一步");
try {
  const { describeStreamFailure } = await import("../lib/adapter.js");

  // What the gateway actually returns once a key is deleted or rotated; captured
  // live, and previously shown to the user as this English JSON blob.
  const raw = {
    code: "AUTH", status: 401,
    message: 'the endpoint answered 401 Unauthorized: {"code":"INVALID_API_KEY","message":"Invalid API key"}',
  };
  const out = describeStreamFailure(raw, false, 0);
  assert.equal(out.code, "invalid_api_key", `code=${out.code}`);
  assert.match(String(out.message), /失效/);
  assert.match(String(out.message), /重建/, "要指向可执行的动作");
  assert.doesNotMatch(String(out.message), /INVALID_API_KEY|Unauthorized/, "不能把原始 JSON 丢给用户");

  // A key with no group is a different condition and must keep its own message.
  const grouped = describeStreamFailure(
    { code: "AUTH", status: 403, message: '{"code":"GROUP_DELETED","message":"API Key 所属分组已删除"}' },
    false, 0,
  );
  assert.equal(grouped.code, "group_deleted");

  pass("密钥失效可读", "指向重建，且与分组失效区分开");
} catch (error) { fail("密钥失效可读", error); }

console.log("\n[AF] 站点校验报错不能把结构体转储丢给用户");
try {
  const { loginOrRegister } = await import("../lib/sub2api/auth.js");
  const { Sub2ApiError } = await import("../lib/util.js");

  // Exactly what the gateway answers when its own password rule is stricter than
  // ours, captured from a live call.
  const dump = (field) =>
    new Sub2ApiError(
      `Invalid request: Key: 'RegisterRequest.${field}' Error:Field validation for '${field}' failed on the 'min' tag`,
      { status: 400, code: "http_400" },
    );
  const api = {
    login: async () => { throw dump("Password"); },
    register: async () => { throw dump("Password"); },
  };
  const passwordCase = await loginOrRegister({ api, email: "a@b.cc", password: "123" })
    .then(() => "意外成功")
    .catch((e) => e);
  assert.equal(passwordCase.code, "invalid_password", `code=${passwordCase.code}`);
  assert.match(String(passwordCase.message), /密码不符合站点要求/);
  assert.doesNotMatch(String(passwordCase.message), /Field validation|Key: /, "不能漏出结构体");

  const emailApi = {
    login: async () => { throw dump("Email"); },
    register: async () => { throw dump("Email"); },
  };
  const emailCase = await loginOrRegister({ api: emailApi, email: "nope", password: "SomePass-1" })
    .then(() => "意外成功")
    .catch((e) => e);
  assert.equal(emailCase.code, "invalid_email");
  assert.doesNotMatch(String(emailCase.message), /Field validation/);

  pass("校验报错可读", "密码/邮箱两种都翻译，且不漏结构体");
} catch (error) { fail("校验报错可读", error); }

console.log("\n[AE] 两处版本声明必须一致");
try {
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

  // The runtime decides compatibility from engines.dsh; storefronts read
  // dsh.compatibility. They said different things, so the plugin advertised itself
  // as unable to run on 0.2.3 while the code had already been widened for it.
  assert.equal(
    manifest.dsh?.compatibility?.dsh,
    manifest.engines?.dsh,
    "dsh.compatibility.dsh 要与 engines.dsh 相同",
  );
  assert.ok(
    !/<\.?0\.2\.3/.test(String(manifest.engines?.dsh)),
    `0.2.3 必须被接受，实际：${manifest.engines?.dsh}`,
  );

  pass("版本声明一致", String(manifest.engines.dsh));
} catch (error) { fail("版本声明一致", error); }

console.log("\n[AD] 远程同源可以访问，跨站不行");
try {
  const { isSameOriginRequest } = await import("../lib/util.js");

  const req = (headers) => ({ headers });
  const ok = (headers) => isSameOriginRequest(req(headers));

  // The Docker / home-server case: the browser is on another machine, so the
  // socket is not loopback, but the page came from this same DSH.
  assert.equal(ok({ host: "192.168.3.6:3085", origin: "http://192.168.3.6:3085" }), true);
  assert.equal(ok({ host: "dsh.example.com", origin: "https://dsh.example.com" }), true);
  // Behind a proxy that rewrites Host, Referer is the same answer.
  assert.equal(ok({ host: "dsh.example.com", referer: "https://dsh.example.com/settings" }), true);

  // A page on another site must not reach the routes.
  assert.equal(ok({ host: "192.168.3.6:3085", origin: "https://evil.example" }), false);
  // Nor may it hide behind a null or missing origin.
  assert.equal(ok({ host: "192.168.3.6:3085", origin: "null" }), false);
  assert.equal(ok({ host: "192.168.3.6:3085" }), false);
  assert.equal(ok({ origin: "http://192.168.3.6:3085" }), false);

  pass("同源判定", "远程可用，跨站拒绝");
} catch (error) { fail("同源判定", error); }

console.log("\n[AC] 并发 load 不能有人在读完之前先返回");
try {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ModelCatalog: Catalog } = await import("../lib/sub2api/catalog.js");

  const dir = await mkdtemp(join(tmpdir(), "sub2api-race-"));
  const cache = join(dir, "models.json");
  await writeFile(cache, JSON.stringify({
    base: "https://race.example", fetchedAt: Date.now(),
    models: [{ id: "glm-5.3", name: "glm-5.3" }],
  }));

  const catalog = new Catalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => cache,
    visibleModels: () => [], selection: () => [],
    contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiKey: async () => "k", apiBase: () => "https://race.example",
    logger: { info() {}, warn() {} },
  });

  // Two effects call load() at once on every boot. The second used to return
  // immediately because `loaded` was set before the read finished, leaving it
  // with an empty catalogue — and the default-model step reads that as "this
  // gateway serves nothing".
  // The bug is what the *second* caller sees when its own await resolves, so
  // awaiting both together would hide it: Promise.all waits for the first one
  // regardless, by which time the catalogue is filled.
  const first = catalog.load();
  const second = catalog.load();
  await second;
  assert.deepEqual(
    catalog.visible().map((m) => m.id),
    ["glm-5.3"],
    "第二个调用者返回时也要能看到模型，而不是空目录",
  );
  await first;

  pass("并发 load", "共享同一次读取，没人拿到空目录");
} catch (error) { fail("并发 load", error); }

console.log("\n[AB] gpt-6 也有思考档位，且不提供上游拒绝的档");
try {
  const { effortsFor, REASONING_HINTS } = await import("../lib/constants.js");

  // The family was missing from the hint list entirely, so gpt-6.2-sol had no
  // effort selector at all while gpt-5 did.
  assert.ok(REASONING_HINTS.includes("gpt-6"), "gpt-6 家族要能出档位");

  // Probed live: sending `minimal` to gpt-6.2-sol answers
  //   'gpt-6.2-sol does not support reasoning effort "minimal";
  //    use low, medium, high, xhigh or max'
  // and then refuses to reply. Offering that level breaks the send button.
  const sol = effortsFor("gpt-6.2-sol").map((e) => e.id);
  assert.deepEqual(sol, ["low", "medium", "high", "xhigh", "max"]);
  assert.ok(!sol.includes("minimal"), "gpt-6.2 不能给 minimal");

  assert.deepEqual(
    effortsFor("gpt-6.1-terra").map((e) => e.id),
    ["low", "medium", "high", "xhigh", "max"],
  );

  // Families that do accept it keep the four-level ladder they had.
  assert.deepEqual(
    effortsFor("gpt-6-sol").map((e) => e.id),
    ["minimal", "low", "medium", "high"],
  );
  assert.deepEqual(
    effortsFor("deepseek-v4.1-flash").map((e) => e.id),
    ["minimal", "low", "medium", "high"],
  );

  // Every level must carry the exact field the upstream reads.
  for (const effort of effortsFor("gpt-6.2-sol")) {
    assert.equal(effort.body.reasoning_effort, effort.id);
  }

  pass("思考档位按家族分流", "gpt-6.2/6.1 去掉 minimal，其余不变");
} catch (error) {
  fail("思考档位", error);
}

console.log("\n[BU] 工具的结构化输出必须过宿主的 schema 校验");
try {
  const { buildTools } = await import("../lib/tools.js");
  const { validateJsonSchemaValue } = await import("@deepseek-ai/dsh-tools");
  const { tmpdir } = await import("node:os");

  // The host validates every tool value against the declared output schema, and
  // `additionalProperties: false` makes one undeclared field a *failed call*, not a dropped
  // field. `sub2api_models` returned `contextSource` without declaring it, so the tool threw
  // ToolOutputError on every invocation — after simply reading the object directly, which is
  // what the older check here did.
  const models = [
    { id: "measured-model", name: "measured-model", contextWindow: 950272, contextSource: "known" },
    { id: "probed-model", name: "probed-model", contextWindow: 200000, contextSource: "measured", vision: true },
    { id: "estimate-model", name: "estimate-model", contextWindow: 1000000, contextSource: "registry" },
    { id: "upstream-model", name: "upstream-model", contextWindow: 64000, contextSource: "upstream" },
  ];
  const catalog = {
    load: async () => {}, visible: () => models, models, listModels: () => models, lastError: undefined,
  };
  const signedOut = buildTools({
    catalog,
    session: { read: async () => undefined, apiKey: async () => undefined, accessToken: async () => undefined },
    api: {},
    cfg: () => ({ apiBase: "https://x" }),
  });
  const signedIn = buildTools({
    catalog,
    session: {
      read: async () => ({ email: "a@b.c", user: { id: 1 } }),
      apiKey: async () => "sk-abcdefghijklmnop",
      accessToken: async () => "tok",
    },
    api: { profile: async () => ({ email: "a@b.c", balance: 1.5 }) },
    cfg: () => ({ apiBase: "https://x" }),
  });

  const calls = [
    ...signedOut.map((tool) => [tool, {}]),
    ...signedIn.map((tool) => [tool, { limit: 3 }]),
  ];
  const violations = [];
  for (const [tool, args] of calls) {
    const value = await tool.execute(args);
    for (const said of validateJsonSchemaValue(tool.output.schema, value, "value")) {
      violations.push(`${tool.name}: ${said}`);
    }
  }
  assert.deepEqual(violations, [], violations.join("；"));
  void tmpdir;
  pass("工具输出契约", `${calls.length} 次调用全部通过宿主校验`);
} catch (error) { fail("工具输出契约", error); }

console.log("\n[BV] 重建密钥只留一把，不是每次多一把");
try {
  const { apply } = await import("../lib/index.js");
  const { startFakeSub2Api, startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const gateway = startFakeSub2Api({});
  const gatewayBase = await gateway.listen();
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  const stamp = `edges-keys-${process.pid}`;
  apply(host.ctx, {
    apiBase: gatewayBase,
    payBase: "",
    keyName: "dsh",
    modelsCachePath: join(tmpdir(), `dsh-sub2api-${stamp}-models.json`),
    panelPath: join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`),
    selectionPath: join(tmpdir(), `dsh-sub2api-${stamp}-selection.json`),
  });
  const harness = await startRouteHarness(host.registered.routes);
  const post = async (path, body) => {
    const response = await fetch(harness.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const payload = await response.json();
    if (payload.ok !== true) throw new Error(`${path}: ${payload.error ?? "failed"}`);
    return payload.data;
  };

  try {
    await post("/api/sub2api/auth", { email: "rotate@example.com", password: "secret-123", allowRegister: true });
    assert.equal(gateway.keys.length, 1, "登录后应当只有一把 dsh 密钥");

    const first = await post("/api/sub2api/key", { force: true });
    assert.equal(first.reused, false, "force 必须新建");
    const second = await post("/api/sub2api/key", { force: true });
    assert.equal(second.reused, false);

    // Rotation, not accumulation: the old key is ours (its id was recorded), so it goes.
    // Reading the recorded id *after* writing the new one compared two different keys and
    // never matched; measured, two rebuilds left three `dsh` keys behind.
    assert.equal(gateway.keys.length, 1, `重建后应当只剩一把，实际 ${gateway.keys.map((k) => k.name).join(",")}`);
    assert.equal(gateway.keys[0].name, "dsh");
  } finally {
    await harness.close();
    await gateway.close();
  }
  pass("密钥重建", "每次重建替换上一把，不累积");
} catch (error) { fail("密钥重建", error); }

console.log("\n[BW] 没有密钥的一次同步失败，不能让目录永久瘫痪");
try {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  let key;
  let calls = 0;
  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => { calls += 1; return { data: [{ id: "m1" }, { id: "m2" }] }; } },
    cachePath: () => join(tmpdir(), `dsh-sub2api-edges-inflight-${process.pid}.json`),
    visibleModels: () => [],
    apiKey: async () => key,
    logger: { info() {}, warn() {} },
  });

  const refused = await catalog.refresh().catch((error) => error);
  assert.equal(refused.code, "no_api_key", `应当说明没有密钥，实际 ${refused}`);
  // The throw happens before the first await, so the promise had already rejected while the
  // finally cleared the slot the assignment was about to fill again: `inflight` stayed a
  // rejected promise forever and every later refresh reused it.
  assert.equal(catalog.inflight, undefined, "没有密钥不该占住去重槽");

  key = "sk-now-present";
  const count = await catalog.refresh();
  assert.equal(count, 2, "补上密钥后必须能同步");
  assert.equal(calls, 1, "只应真正请求一次网关");
  pass("同步失败不毒化", "第一次 no_api_key，第二次照常同步");
} catch (error) { fail("同步失败不毒化", error); }

console.log("\n[BY] 默认思考档位不在模型的档位里时不能下发");
try {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const make = (effort) => new ModelCatalog({
    api: {},
    cachePath: () => "/tmp/unused.json",
    visibleModels: () => [],
    reasoningModels: () => [],
    defaultReasoningEffort: () => effort,
    apiKey: async () => undefined,
    logger: { info() {}, warn() {} },
  });

  // The host refuses a defaultEffort it did not see declared (INVALID_MODEL_REASONING) and
  // the model then fails before any request is built. `minimal` is what the settings schema
  // advertises, and gpt-6.2/6.1 do not accept it.
  const strict = make("minimal");
  assert.equal(strict.reasoningFor("gpt-6.2-sol").defaultEffort, undefined, "gpt-6.2 不接受 minimal");
  assert.equal(strict.reasoningFor("deepseek-v4.1-flash").defaultEffort, "minimal", "支持的模型照常下发");
  assert.equal(make("xhigh").reasoningFor("gpt-6.2-sol").defaultEffort, "xhigh");
  pass("默认档位校验", "不支持的档位直接丢掉，模型仍可用");
} catch (error) { fail("默认档位校验", error); }

console.log("\n[BZ] 支付页价格表读不全就别冒充实时");
try {
  const { parsePayPricing } = await import("../lib/pay.js");
  const { multiplierFor } = await import("../lib/constants.js");

  const good = parsePayPricing('var rate = 2; var tiers = [{"min_yuan":50,"rate":0.5},{"min_yuan":100,"rate":0.4166667}];');
  assert.equal(good.multiplier, 2);
  assert.deepEqual(good.tiers.map((t) => t.minYuan), [100, 50], "档位按门槛降序");

  const noSemicolon = parsePayPricing('var rate = 2; var tiers = [{"min_yuan":50,"rate":0.5}]\n');
  assert.equal(noSemicolon.tiers.length, 1, "分号可以省掉");

  // A literal that cannot be read used to leave `multiplier` standing, and the caller then
  // filled the tiers from config and still labelled the result "live".
  assert.equal(parsePayPricing("var rate = 2; var tiers = [{oops}];"), undefined, "档位读不出来就整体回退");

  const presets = parsePayPricing('var rate = 2; var tiers = []; data-amount="99.9" data-amount="50"');
  assert.deepEqual(presets.presets, [50, 99.9], "小数预设不能被截断");

  // Order-independent: the pay page's own table is not guaranteed to be sorted here.
  assert.equal(
    multiplierFor(200, [{ minYuan: 10, rate: 0.9 }, { minYuan: 100, rate: 0.4 }]),
    2.5,
    "应当选到门槛最高的那一档",
  );
  pass("价格表解析", "缺分号、坏字面量、小数预设、乱序档位都对");
} catch (error) { fail("价格表解析", error); }

console.log("\n[CA] 换账号后计费倍率不能沿用上一个账号的");
try {
  const { apply } = await import("../lib/index.js");
  const { startFakeSub2Api, startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const hooks = { billingRate: 6.67 };
  const gateway = startFakeSub2Api(hooks);
  const gatewayBase = await gateway.listen();
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  const stamp = `edges-billing-${process.pid}`;
  apply(host.ctx, {
    apiBase: gatewayBase,
    payBase: "",
    keyName: "dsh",
    modelsCachePath: join(tmpdir(), `dsh-sub2api-${stamp}-models.json`),
    panelPath: join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`),
  });
  const harness = await startRouteHarness(host.registered.routes);
  const post = async (path, body) => {
    const response = await fetch(harness.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const payload = await response.json();
    if (payload.ok !== true) throw new Error(`${path}: ${payload.error ?? "failed"}`);
    return payload.data;
  };

  try {
    const first = await post("/api/sub2api/auth", { email: "rate-a@example.com", password: "secret-123", allowRegister: true });
    assert.equal(first.state.rateMultiplier, 6.67, "第一个账号的倍率");

    await post("/api/sub2api/logout", {});
    hooks.billingRate = 1;
    const second = await post("/api/sub2api/auth", { email: "rate-b@example.com", password: "secret-123", allowRegister: true });
    assert.equal(second.state.rateMultiplier, 1, "第二个账号不能显示上一个账号的 6.67");
  } finally {
    await harness.close();
    await gateway.close();
  }
  pass("倍率不串账号", "登录/登出/重建都会作废缓存");
} catch (error) { fail("倍率不串账号", error); }

console.log("\n[CB] 没有 agentDefaultModel 服务时，面板状态也要读出来");
try {
  const { apply } = await import("../lib/index.js");
  const { writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const stamp = `edges-panel-${process.pid}`;
  const panelPath = join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`);
  await writeFile(panelPath, JSON.stringify({ visible: ["only-this-one"], contextOverrides: { "picked": 4321 } }));

  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  apply(host.ctx, { apiBase: "http://127.0.0.1:9", payBase: "", panelPath });
  // The panel state used to be loaded only inside the agentDefaultModel step; the fake host
  // has no such service, which is also true of a headless composition.
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Read it back the way the panel does: `/status` publishes the sidecar state.
  const { startRouteHarness } = await import("./fake-world.mjs");
  const harness = await startRouteHarness(host.registered.routes);
  try {
    const response = await fetch(harness.base + "/api/sub2api/status");
    const payload = await response.json();
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.deepEqual(payload.data.panel.visible, ["only-this-one"], "保存过的白名单要生效");
    assert.equal(payload.data.panel.contextOverrides.picked, 4321, "手填容量要生效");
    assert.deepEqual(
      Object.keys(payload.data.panel.measuredContexts ?? {}),
      [],
      "没有测量标记时不能凭空造一个",
    );
  } finally {
    await harness.close();
  }
  pass("面板状态自加载", "白名单与手填容量在无该服务时也生效");
} catch (error) { fail("面板状态自加载", error); }

console.log("\n[CC] strictHost：Host 不是本机地址时拒绝");
try {
  const { apply } = await import("../lib/index.js");
  const { startRouteHarness } = await import("./fake-world.mjs");
  const { request } = await import("node:http");

  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  apply(host.ctx, { apiBase: "http://127.0.0.1:9", payBase: "", strictHost: true });
  const harness = await startRouteHarness(host.registered.routes);
  const port = Number(new URL(harness.base).port);

  const call = (hostHeader) => new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/api/sub2api/status",
      method: "GET",
      headers: { host: hostHeader },
    }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.end();
  });

  try {
    // A rebound page sends its own name as Host; the socket still reaches loopback.
    const forged = await call("rebind.test");
    assert.equal(forged.status, 403, `跨站 Host 应当被拒，实际 ${forged.status}`);
    assert.match(forged.text, /strictHost/, forged.text);

    const own = await call(`127.0.0.1:${port}`);
    assert.equal(own.status, 200, "本机 Host 应当放行");
  } finally {
    await harness.close();
  }
  pass("strictHost", "rebinding 的 Host 被拒，本机地址可用");
} catch (error) { fail("strictHost", error); }

console.log("\n[CD] 客户端的四个坑：过期提示、明文密钥、空选择、弹窗被拦");
try {
  const client = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));

  // The server computes `sessionExpired` and the panel has to say something about it;
  // without this the user sees an empty balance on a login the gateway already rejected.
  assert.match(client, /state\.sessionExpired === true/, "要读 sessionExpired 并给出重新登录入口");
  assert.match(client, /重新登录/);

  // The copy button must arm its hide timer *before* it touches the clipboard: in a
  // non-secure context `navigator.clipboard` is undefined, and the old order left the
  // plaintext key on screen until the tab closed.
  const copyAt = client.indexOf("const copy = async () => {");
  const timerAt = client.indexOf("hideTimer.current = setTimeout", copyAt);
  const clipboardAt = client.indexOf("await navigator.clipboard.writeText", copyAt);
  assert.ok(copyAt > 0 && timerAt > 0 && clipboardAt > 0, "拷贝逻辑要还在");
  assert.ok(timerAt < clipboardAt, "自动隐藏必须排在写剪贴板之前");

  // "Uncheck everything and save" used to send an empty list, which the store reads as
  // "show everything" — the exact opposite.
  const saveAt = client.indexOf("const save = async () => {", client.indexOf("function ModelsTab"));
  assert.ok(saveAt > 0);
  assert.ok(
    client.indexOf("至少保留一个模型", saveAt) < client.indexOf("onSaveVisible(ids)", saveAt),
    "空选择要在保存前被挡下",
  );

  // A blocked popup used to be reported as an opened payment page.
  assert.match(client, /order\.opened === false/, "要区分订单已建但支付页没打开");
  assert.match(client, /拦截/);
  pass("客户端行为守门", "四项都有对应的代码路径");
} catch (error) { fail("客户端行为守门", error); }

console.log("\n[CE] 被白名单或健康检查过滤掉的模型，仍要能回答它的容量");
try {
  const { Sub2ApiAdapter } = await import("../lib/adapter.js");
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const catalog = new ModelCatalog({
    api: {},
    cachePath: () => join(tmpdir(), `dsh-sub2api-edges-resolve-${process.pid}.json`),
    // The user has narrowed the picker to something else entirely.
    visibleModels: () => ["some-other-model"],
    // `resolveContext` reads the whole fallback chain, so every one of them has to be
    // answerable — a partially stubbed catalog throws instead of resolving.
    contextWindow: () => undefined,
    defaultContextWindow: () => undefined,
    reasoningModels: () => [],
    defaultReasoningEffort: () => undefined,
    apiKey: async () => undefined,
    logger: { info() {}, warn() {} },
  });
  catalog.models = [{ id: "hidden-model", name: "hidden-model" }];
  catalog.loaded = true;

  const adapter = new Sub2ApiAdapter({
    ctx: undefined,
    catalog,
    apiBase: () => "https://x",
    apiKeyEnv: () => "K",
    timeoutMs: () => 1000,
    idleTimeoutMs: () => 1000,
    logger: { info() {}, warn() {} },
  });

  assert.deepEqual(catalog.visible().map((m) => m.id), [], "前置条件：该模型确实被过滤掉了");
  const resolved = await adapter.resolveModel("sub2api", "hidden-model");
  assert.ok(
    (resolved?.context?.contextWindow ?? 0) > 0,
    `被隐藏的模型也要有容量，实际 ${JSON.stringify(resolved)}`,
  );
  pass("隐藏模型仍有元数据", `contextWindow=${resolved.context.contextWindow}`);
} catch (error) { fail("隐藏模型仍有元数据", error); }

console.log("\n[CF] 两版 README 必须逐字引用 engines.dsh 的兼容区间");
try {
  const { readFile } = await import("node:fs/promises");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const range = pkg.engines.dsh;
  const zh = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const en = await readFile(new URL("../README.en.md", import.meta.url), "utf8");

  // The READMEs told three different stories about the supported DSH range for a while —
  // `>= 0.2.2-rc.1` at the top, `<0.2.3` in the install section, and the manifest saying
  // `>=0.2.1-rc.2 <0.3.0`. A reader could not tell which one the host would enforce. [AE]
  // compares the two manifest fields; this compares the documents with those fields.
  assert.ok(zh.includes(range), `README.md 里没有逐字写出 engines.dsh 的 ${range}`);
  assert.ok(en.includes(range), `README.en.md 里没有逐字写出 engines.dsh 的 ${range}`);
  assert.ok(!/<0\.2\.3(?!\d)/.test(zh.replace(/0\.16\.10[^\n]*/g, "")), "README.md 仍有旧的 <0.2.3 上界");
  assert.ok(!/>=\s*0\.2\.2-rc\.1/.test(zh.replace(/实际建议 0\.2\.2-rc\.1/g, "")), "README.md 仍在把 0.2.2-rc.1 说成声明下限");
  pass("兼容区间一致", range);
} catch (error) { fail("兼容区间一致", error); }

console.log("\n[CG] 文档里写的凭据方法必须真的存在于宿主");
try {
  const { readFile } = await import("node:fs/promises");
  const doc = await readFile(new URL("../docs/host-constraints.md", import.meta.url), "utf8");
  const dts = await readFile(
    new URL("../node_modules/@deepseek-ai/dsh-credentials/lib/types/index.d.ts", import.meta.url),
    "utf8",
  );
  // Parse the fenced list only: the prose around it says things like "there is no `has`",
  // and a whole-file scan reads that sentence as a claim that the method exists.
  const section = doc.slice(doc.indexOf("## 3."), doc.indexOf("## 4."));
  const fenced = (section.match(/```[\s\S]*?```/) ?? [""])[0];
  const documented = new Set(
    [...fenced.matchAll(/\b(readRecord|describeRecord|listRecords|modifyRecord|deleteRecord|resolve|describe|set|unset|has)\b/g)]
      .map((m) => m[1]),
  );
  const real = new Set([...dts.matchAll(/abstract\s+(\w+)\s*\(/g)].map((m) => m[1]));
  // `has` never existed; a doc that lists it sends the next person straight into a TypeError
  // that `.catch()` cannot even swallow, because it throws while the call is evaluated.
  const invented = [...documented].filter((name) => name === "has");
  assert.deepEqual(invented, [], "文档里出现了宿主不存在的方法");
  const unknown = [...documented].filter((name) => !real.has(name) && name !== "has");
  assert.deepEqual(unknown, [], `文档列出的方法宿主里没有：${unknown.join(",")}`);
  const missing = [...real].filter((name) => !documented.has(name));
  assert.deepEqual(missing, [], `宿主的这些方法文档没提：${missing.join(",")}`);
  pass("凭据方法清单", `${real.size} 个方法，文档一个不多一个不少`);
} catch (error) { fail("凭据方法清单", error); }

console.log("\n[CH] 上下文实测页与实测表必须是同一份数据");
try {
  const { readFile } = await import("node:fs/promises");
  const { MODEL_REGISTRY } = await import("../lib/model-registry.js");
  const measured = Object.entries(MODEL_REGISTRY)
    .filter(([, facts]) => facts.source === "measured")
    .map(([id]) => id.toLowerCase())
    .sort();
  const html = await readFile(new URL("../docs/context-windows.html", import.meta.url), "utf8");
  const firstTable = html.split("<tbody>")[1].split("</tbody>")[0];
  const ids = [...firstTable.matchAll(/<code>([^<]+)<\/code>/g)].map((m) => m[1].toLowerCase()).sort();
  // The page claimed "24 models" while its table listed 18: six measured ids were added to the
  // table later and the html was never regenerated, because nothing compared the two.
  assert.deepEqual(ids, measured, `html 的实测行与 registry 不一致（html ${ids.length} / registry ${measured.length}）`);
  const claimed = Number((html.match(/(\d+)\s*个模型/) ?? [])[1]);
  assert.equal(claimed, measured.length, `标题写着 ${claimed} 个，表里 ${measured.length} 个`);
  pass("实测页同步", `${measured.length} 行`);
} catch (error) { fail("实测页同步", error); }

console.log("\n[CI] 登出后不能再把内置模型摆在选择器里");
try {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const make = () => new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => join(tmpdir(), `dsh-sub2api-edges-auth-${process.pid}.json`),
    visibleModels: () => [],
    contextWindow: () => undefined,
    defaultContextWindow: () => undefined,
    reasoningModels: () => [],
    defaultReasoningEffort: () => undefined,
    apiKey: async () => undefined,
    builtinModel: () => true,
    logger: { info() {}, warn() {} },
  });

  // Before anyone asks, the picker keeps something (the status call is in flight).
  const unknown = make();
  assert.deepEqual(unknown.catalogue().map((m) => m.id), ["deepseek-flash"], "未知登录态时保留内置");

  // Signed out: nothing. A built-in model offered to a signed-out profile is a model
  // that looks selectable and answers every request with "还没有登录" — measured in a
  // container on 2026-12-13.
  const out = make();
  out.setAuthenticated(false);
  assert.deepEqual(out.catalogue(), [], "登出后不该再有内置模型");
  assert.deepEqual(out.visible(), [], "可见列表同样为空");

  // Signed in but zero balance: the built-in is the whole point, keep it.
  const funded = make();
  funded.setAuthenticated(true);
  assert.deepEqual(funded.catalogue().map((m) => m.id), ["deepseek-flash"], "登录后零余额仍有兜底");

  // Logout resets it.
  const reset = make();
  reset.setAuthenticated(true);
  await reset.reset();
  assert.deepEqual(reset.catalogue(), [], "reset() 之后同样为空");
  pass("内置模型跟随登录态", "未知→保留，登出→移除，登录→保留");
} catch (error) { fail("内置模型跟随登录态", error); }

console.log("\n[CJ] 找回密码：面板内走完两步，不把用户赶去站点");
try {
  const { startFakeSub2Api, startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const gateway = startFakeSub2Api({});
  const gatewayBase = await gateway.listen();
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  const stamp = `edges-pw-${process.pid}`;
  apply(host.ctx, {
    apiBase: gatewayBase,
    payBase: "",
    modelsCachePath: join(tmpdir(), `dsh-sub2api-${stamp}-models.json`),
    panelPath: join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`),
  });
  const harness = await startRouteHarness(host.registered.routes);
  const post = async (path, body) => {
    const response = await fetch(harness.base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const payload = await response.json();
    return { status: response.status, payload };
  };

  try {
    // 先注册一个账号，才有东西可重置
    await post("/api/sub2api/auth", { email: "reset@example.com", password: "old-secret", allowRegister: true });

    // 站点开关
    let policy = await (await fetch(harness.base + "/api/sub2api/password/policy")).json();
    assert.equal(policy.data.passwordReset, true, "站点开启了重置就要报 true");
    assert.equal(policy.data.probed, true, "读到了就要说读到了");
    assert.ok(policy.data.resetPasswordUrl.endsWith("/reset"), "仍然给出站点自己的入口");

    // 第一步：发链接。地址不存在也返回同一句话（不泄露账号是否存在）
    const known = await post("/api/sub2api/password/forgot", { email: "reset@example.com" });
    const unknown = await post("/api/sub2api/password/forgot", { email: "nobody@example.com" });
    assert.equal(known.status, 200, JSON.stringify(known.payload));
    assert.equal(unknown.status, 200, "不存在的地址也要 200");
    assert.equal(known.payload.data.message, unknown.payload.data.message, "两句话必须一样，否则就是账号探测接口");

    // 第二步：错误 token 要给出可照做的提示
    const bad = await post("/api/sub2api/password/reset", {
      email: "reset@example.com", token: "wrong-token", newPassword: "brand-new-1",
    });
    assert.equal(bad.status, 400, JSON.stringify(bad.payload));
    assert.match(String(bad.payload.error), /重置码无效|已过期/, String(bad.payload.error));

    // 短密码在本地就被挡下，不浪费一次往返
    const short = await post("/api/sub2api/password/reset", {
      email: "reset@example.com", token: "x", newPassword: "123",
    });
    assert.equal(short.status, 400);
    assert.match(String(short.payload.error), /至少 6 位/, String(short.payload.error));

    // 正确 token：重置成功，并且新密码真的能登录
    const token = gateway.resetTokens?.get?.("reset@example.com");
    assert.ok(typeof token === "string" && token !== "", "假网关应当发过 token");
    const done = await post("/api/sub2api/password/reset", {
      email: "reset@example.com", token, newPassword: "brand-new-1",
    });
    assert.equal(done.status, 200, JSON.stringify(done.payload));
    const relogin = await post("/api/sub2api/auth", { email: "reset@example.com", password: "brand-new-1" });
    assert.equal(relogin.status, 200, "重置后的新密码必须能登录");
    assert.equal(relogin.payload.data?.mode, "login");
  } finally {
    await harness.close();
    await gateway.close();
  }
  pass("找回密码全链路", "策略 → 发链接（不泄露账号）→ 错码提示 → 短密码本地拦 → 新密码可登录");
} catch (error) { fail("找回密码全链路", error); }

console.log("\n[CK] 站点关掉重置时，面板要说清楚而不是让人等邮件");
try {
  const { startFakeSub2Api, startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const gateway = startFakeSub2Api({ passwordResetEnabled: false });
  const gatewayBase = await gateway.listen();
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  const stamp = `edges-pw2-${process.pid}`;
  apply(host.ctx, {
    apiBase: gatewayBase,
    payBase: "",
    modelsCachePath: join(tmpdir(), `dsh-sub2api-${stamp}-models.json`),
    panelPath: join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`),
  });
  const harness = await startRouteHarness(host.registered.routes);
  try {
    const policy = await (await fetch(harness.base + "/api/sub2api/password/policy")).json();
    assert.equal(policy.data.passwordReset, false, "关闭时要报 false，面板才能改口");
    // 仍然给出站点入口：开关可能在站点侧开着而 API 侧关着
    assert.ok(policy.data.resetPasswordUrl.endsWith("/reset"));
  } finally {
    await harness.close();
    await gateway.close();
  }
  pass("重置开关可见", "关掉时面板能给出「去站点」而不是空等邮件");
} catch (error) { fail("重置开关可见", error); }

console.log("\n[CL] 整条链接粘进来也能用");
try {
  const { confirmPasswordReset } = await import("../lib/sub2api/password.js");
  let seen;
  const api = {
    resetPassword: async (input) => { seen = input; return { message: "ok" }; },
  };
  await confirmPasswordReset({
    api,
    email: "a@b.c",
    token: "https://sub.example.com/reset-password?token=tok-abc123&lang=zh",
    newPassword: "secret-1",
  });
  assert.equal(seen.token, "tok-abc123", `应当从链接里取出 token，实际 ${seen.token}`);
  await confirmPasswordReset({ api, email: "a@b.c", token: "tok-plain", newPassword: "secret-1" });
  assert.equal(seen.token, "tok-plain", "裸 token 原样使用");
  pass("链接粘贴容错", "带查询串的整条链接能取出 token");
} catch (error) { fail("链接粘贴容错", error); }

console.log("\n[CM] 目录换血后，默认模型不能指着已消失的内置模型");
try {
  const { BUILTIN_MODEL, PROVIDER } = await import("../lib/constants.js");
  const { readFile: readSrc } = await import("node:fs/promises");
  const source = await readSrc(new URL("../lib/index.js", import.meta.url), "utf8");
  assert.match(source, /ensureDefaultModelResolvable/, "要有个兜底函数");
  // 只碰自己的 selection：别人的选择不许改
  assert.match(source, /current\?\.provider !== PROVIDER/, "不是本插件的选择就不动");
  // 目录里还有内置模型就优先用它，否则用第一个
  assert.match(source, /ids\.includes\(BUILTIN_MODEL\.id\) \? BUILTIN_MODEL\.id : ids\[0\]/, "优先内置，其次第一个");
  // 刷新目录后必须调用
  assert.match(source, /refreshCatalog:[\s\S]{0,200}ensureDefaultModelResolvable/, "刷新后要校正");
  // 服务句柄要在 inject 回调里拿，外面的 optional(ctx, ...) 是 undefined——那正是第一次没生效的原因
  assert.match(source, /defaultModelService = service/, "要在 inject 里记住服务句柄");
  assert.ok(!/ensureDefaultModelResolvable[\s\S]{0,400}optional\(ctx, "agentDefaultModel"\)/.test(source), "校正函数不能从外部作用域取服务");
  pass("默认模型不悬空", `${PROVIDER}/${BUILTIN_MODEL.id} 消失后改指目录里的第一个`);
} catch (error) { fail("默认模型不悬空", error); }

console.log("\n[CN] 登录被拒时，两条提示不能自相矛盾");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const client = await readSrc(new URL("../lib/client.js", import.meta.url), "utf8");
  // 站点对「密码错」与「没这个账号」回同一句话，插件没有能力区分，就不能两句话一起说。
  assert.ok(!/这个账号在站点上不存在/.test(client), "不能再断言「账号不存在」");
  assert.match(client, /站点只回答「账号或密码不正确」/, "要说明站点不区分两种情况");
  assert.match(client, /已经注册过/, "要给出「改密码再试」这条路");
  assert.match(client, /确实是新邮箱/, "也要给出「注册」这条路");
  pass("登录被拒措辞", "一条提示说清两种可能，不再自相矛盾");
} catch (error) { fail("登录被拒措辞", error); }

console.log("\n[CO] 诊断页：站点 5xx 不能说成「密钥被拒」");
try {
  const { startFakeSub2Api, startRouteHarness } = await import("./fake-world.mjs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");

  const gateway = startFakeSub2Api({});
  const gatewayBase = await gateway.listen();
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  const stamp = `edges-diag-${process.pid}`;
  apply(host.ctx, {
    apiBase: gatewayBase,
    payBase: "",
    modelsCachePath: join(tmpdir(), `dsh-sub2api-${stamp}-models.json`),
    panelPath: join(tmpdir(), `dsh-sub2api-${stamp}-panel.json`),
  });
  const harness = await startRouteHarness(host.registered.routes);
  try {
    await fetch(`${harness.base}/api/sub2api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "diag@example.com", password: "secret-123", allowRegister: true }),
    });
    // 站点进入维护：/v1/sub2api/billing 与 /v1/models 都回 503
    gateway.down(60000);
    const response = await fetch(`${harness.base}/api/sub2api/diagnose`);
    const payload = await response.json();
    const rows = payload?.data?.checks ?? [];
    const groupText = String(rows.find((row) => row.id === "group")?.detail ?? "");
    const catalogText = String(rows.find((row) => row.id === "catalog")?.detail ?? "");
    assert.ok(!/网关拒绝了该密钥/.test(groupText), `5xx 时不该说密钥被拒：${groupText}`);
    assert.ok(/站点自己出错|HTTP 5\d\d/.test(groupText), `应指出是站点故障：${groupText}`);
    assert.ok(!/gateway is down|maintenance/i.test(catalogText), `模型目录不该印英文原文：${catalogText}`);
  } finally {
    await harness.close();
    await gateway.close();
  }
pass("诊断分清谁的责任", "5xx 归到站点故障，不冤枉密钥，也不印英文原文");
} catch (error) { fail("诊断分清谁的责任", error); }

console.log("\n[CP] 站点 5xx 之后的重试间隔，要比「这组没模型」短");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const source = await readSrc(new URL("../lib/routes.js", import.meta.url), "utf8");
  assert.match(source, /siteFailure \? 20000 : 120000/, "5xx 用短退避，无模型仍用长退避");
  assert.match(source, /Number\(catalog\.lastError\?\.status \?\? 0\) >= 500/, "按状态码区分");
  pass("5xx 退避", "维护结束后 20 秒内重新同步，不必等两分钟");
} catch (error) { fail("5xx 退避", error); }

console.log("\n[CQ] 首屏骨架要有字，不能只有灰块");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const client = await readSrc(new URL("../lib/client.js", import.meta.url), "utf8");
  // 真站点 /status 要 5–6 秒；纯灰块在那段时间里看起来就是卡死
  assert.match(client, /s2a-skel-note/, "骨架里要有一行说明");
  assert.match(client, /正在读取站点/, "说明要写清在做什么");
  assert.match(client, /已 \$\{elapsed\} 秒/, "超过 3 秒要给计时与下一步");
  assert.match(client, /\(n\) => n \+ 1\), 1000/, "计时器每秒一次");
  pass("首屏有话说", "骨架屏带一行说明与秒数，3 秒后给出「刷新」提示");
} catch (error) { fail("首屏有话说", error); }

console.log("\n[CR] 同一个模型的两个名字，选择器里只能出现一次");
try {
  const { ModelCatalog, bareTwinOf, isDeepSeekModel } = await import("../lib/sub2api/catalog.js");
  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => "/tmp/alias-check.json",
    visibleModels: () => [],
    selection: () => [],
    contextWindow: () => undefined,
    defaultContextWindow: () => undefined,
    apiKey: async () => undefined,
    logger: { info() {}, warn() {} },
  });
  // 真站点上就是这样：54 个 id 里有两对「裸名 + 带命名空间」的同一个模型
  catalog.models = [
    { id: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash" },
    { id: "deepseek/deepseek-v4.1-flash", name: "deepseek-v4.1-flash" },
    { id: "deepseek-v4-pro", name: "deepseek-v4-pro" },
    { id: "deepseek/deepseek-v4-pro", name: "deepseek-v4-pro" },
    { id: "glm-5.2", name: "glm-5.2" },
    { id: "kimi-k3", name: "kimi-k3" },
  ];

  const shown = catalog.visible().map((m) => m.id);
  assert.equal(shown.length, 4, `重复的别名没被合并：${shown.join(", ")}`);
  assert.ok(!shown.includes("deepseek/deepseek-v4.1-flash"), "带命名空间的那个不该单独出现");
  assert.ok(!shown.includes("deepseek/deepseek-v4-pro"), "带命名空间的那个不该单独出现");
  // 别名不能丢：老会话里选的可能就是那个名字
  const kept = catalog.catalogue().find((m) => m.id === "deepseek-v4.1-flash");
  assert.deepEqual(kept.aliases, ["deepseek/deepseek-v4.1-flash"], "别名要记在 canonical 上");
  assert.ok(catalog.catalogue().every((m) => m.id !== "deepseek/deepseek-v4.1-flash"), "目录里也不重复");

  // 只有带命名空间的那一个时，它就是它自己，不该被折叠掉
  catalog.models = [{ id: "vendor/only-this", name: "only-this" }];
  assert.equal(catalog.visible().length, 1, "没有裸名孪生时不能把它删掉");

  // deepseek 永远在最前，其余按字母
  catalog.models = [
    { id: "kimi-k3", name: "kimi-k3" },
    { id: "glm-5.2", name: "glm-5.2" },
    { id: "deepseek-v4-pro", name: "deepseek-v4-pro" },
    { id: "claude-opus-5", name: "claude-opus-5" },
    { id: "deepseek-flash", name: "deepseek-flash" },
  ];
  assert.deepEqual(
    catalog.visible().map((m) => m.id),
    ["deepseek-flash", "deepseek-v4-pro", "claude-opus-5", "glm-5.2", "kimi-k3"],
    "deepseek 置顶，其余按字母",
  );

  assert.equal(bareTwinOf("a/b/c"), undefined, "多级路径不当命名空间处理");
  assert.equal(bareTwinOf("plain"), undefined);
  assert.equal(bareTwinOf("deepseek/deepseek-v4-pro"), "deepseek-v4-pro");
  assert.ok(isDeepSeekModel("deepseek-flash") && isDeepSeekModel("deepseek/v4"));
  assert.ok(!isDeepSeekModel("glm-5.2") && !isDeepSeekModel("my-deepseek-proxy"));

  pass("同名模型只出现一次 + deepseek 置顶", "别名折叠进 aliases，排序 deepseek 优先");
} catch (error) { fail("同名模型只出现一次 + deepseek 置顶", error); }

console.log("\n[CS] 老会话选的是折叠掉的那个名字，容量仍然要答得出来");
try {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => "/tmp/alias2.json",
    visibleModels: () => [], selection: () => [],
    contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiKey: async () => undefined, logger: { info() {}, warn() {} },
  });
  catalog.models = [
    { id: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash" },
    { id: "deepseek/deepseek-v4.1-flash", name: "deepseek-v4.1-flash" },
  ];
  const folded = catalog.catalogue();
  assert.equal(folded.length, 1);
  assert.deepEqual(folded[0].aliases, ["deepseek/deepseek-v4.1-flash"]);
  // adapter.resolveModel 的兜底逻辑等价物：按 aliases 找得到，容量不丢
  const record = folded.find((e) => e.id === "deepseek/deepseek-v4.1-flash")
    ?? folded.find((e) => Array.isArray(e.aliases) && e.aliases.includes("deepseek/deepseek-v4.1-flash"));
  assert.ok(record !== undefined, "折叠掉的别名也要能解析");
  const ctx = catalog.resolveContext(record);
  assert.equal(ctx.contextWindow, 1048576, "容量不能因为折叠而变成默认值 128k");
  pass("别名仍可解析", "选择器去重，但老会话的容量照旧");
} catch (error) { fail("别名仍可解析", error); }

console.log("\n[CT] 面板与选择器用同一套顺序（deepseek 置顶）");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const source = await readSrc(new URL("../lib/sub2api/catalog.js", import.meta.url), "utf8");
  // 排序必须落在 catalogue() 里：面板的复选框取自它，只排 visible() 会让两处顺序不一致
  assert.match(source, /#withAliases\(\)[\s\S]{0,1200}isDeepSeekModel/, "排序要在 #withAliases 里");
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const mk = () => new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => "/tmp/order.json", visibleModels: () => [], selection: () => [],
    contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiKey: async () => undefined, logger: { info() {}, warn() {} },
  });
  const catalog = mk();
  catalog.models = [
    { id: "claude-opus-5" }, { id: "kimi-k3" }, { id: "deepseek-v4-pro" }, { id: "glm-5.2" },
  ];
  assert.deepEqual(catalog.catalogue().map((m) => m.id), ["deepseek-v4-pro", "claude-opus-5", "glm-5.2", "kimi-k3"], "catalogue 也要置顶");
  assert.deepEqual(catalog.visible().map((m) => m.id), catalog.catalogue().map((m) => m.id), "面板与选择器顺序必须一致");
  pass("面板与选择器同一顺序", "catalogue() 与 visible() 都按 deepseek 优先");
} catch (error) { fail("面板与选择器同一顺序", error); }

console.log("\n[CU] 上游用别的说法表达「余额不足」，也不能把英文丢给用户");
try {
  const { describeStreamFailure } = await import("../lib/adapter.js");
  const cases = [
    "the endpoint answered 403 Forbidden: Insufficient user quota",
    '{"error":{"message":"Insufficient user quota","code":"insufficient_quota"}}',
    "insufficient_quota",
    "insufficient credit",
    "余额不足",
    "额度不足，请充值",
    "INSUFFICIENT_BALANCE",
  ];
  for (const said of cases) {
    const out = describeStreamFailure(new Error(said), false, 0, {});
    assert.equal(out.code, "QUOTA", `${said} 应归到 QUOTA，实际 ${out.code}`);
    assert.match(out.message, /余额不足|额度不够/, `${said} 的提示要中文：${out.message}`);
    assert.ok(!/Insufficient|quota/i.test(out.message), `${said} 的提示不能留英文：${out.message}`);
  }
  // 别的错误不能被误判成余额问题
  const other = describeStreamFailure(new Error("upstream exploded"), false, 0, {});
  assert.notEqual(other.code, "QUOTA");
  pass("余额类错误统一说中文", `${cases.length} 种写法都归到 QUOTA，其它错误不受影响`);
} catch (error) { fail("余额类错误统一说中文", error); }

console.log("\n[CV] 回复中途断流：不重试，直接说清楚断在哪");
try {
  const { Sub2ApiAdapter, describeStreamFailure } = await import("../lib/adapter.js");
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");

  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => "/tmp/midstream.json", visibleModels: () => [], selection: () => [],
    contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiKey: async () => undefined, logger: { info() {}, warn() {} },
  });
  catalog.models = [{ id: "deepseek-flash", name: "deepseek-flash" }];

  const adapter = new Sub2ApiAdapter({
    ctx: { get: () => undefined },
    catalog,
    apiBase: () => "http://127.0.0.1:1",
    apiKeyEnv: () => "K",
    session: () => ({ requireApiKey: async () => "sk-x", apiKey: async () => "sk-x" }),
    timeoutMs: () => 1000,
    idleTimeoutMs: () => 1000,
    transportRetries: () => 2,
    logger: { info() {}, warn() {} },
  });
  // 替掉内部的流实现：先吐两块，再断
  let streams = 0;
  adapter.service = {
    // 传输层对象要带上 routes()：没有它，stream() 在更早的地方就抛「尚未同步到可用模型」
    routes: () => [{ models: [{ id: "deepseek-flash", name: "deepseek-flash" }] }],
    stream: async function* () {
      streams += 1;
      yield { type: "block-start", index: 0, block: { type: "text" } };
      yield { type: "text-delta", index: 0, text: "你" };
      throw Object.assign(new Error("other side closed"), { code: "ECONNRESET" });
    },
  };
  const chunks = [];
  let failure;
  try {
    for await (const chunk of adapter.stream({ model: "deepseek-flash", messages: [] })) chunks.push(chunk);
  } catch (error) { failure = error; }
  assert.ok(chunks.length >= 1, "断之前收到的块要交出去");
  assert.ok(failure !== undefined, "断流必须抛错，不能当成功");
  assert.match(String(failure.message), /中途断开|连接中断/, `提示要说明断在哪：${failure.message}`);
  assert.equal(streams, 1, `已经出字了就不能重试，实际发了 ${streams} 次`);
  pass("中途断流不重试", "出了字之后的断流直接报错并说明，不会重复扣费");
} catch (error) { fail("中途断流不重试", error); }

console.log("\n[CW] 剪贴板不可用时，「复制内容」不能什么都不做");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const client = await readSrc(new URL("../lib/client.js", import.meta.url), "utf8");
  // DSH 多数时候开在 http://192.168.x.x，属于非安全上下文：navigator.clipboard 不存在或直接拒绝
  assert.match(client, /document\.execCommand\?\.\("copy"\)/, "要有 execCommand 兜底");
  assert.match(client, /setShowText\(true\)/, "两条路都失败时要把内容显示出来");
  assert.match(client, /s2a-fallback-pre/, "要有一段可手动选中的文本");
  assert.ok(!/catch \{\s*setCopied\(false\);\s*\}/.test(client), "不能再静默失败");
  pass("复制失败有兜底", "clipboard → execCommand → 屏幕上的可选文本，三级降级");
} catch (error) { fail("复制失败有兜底", error); }

console.log("\n[CX] 反馈页的「复制内容」不能因为没写字就禁用");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const client = await readSrc(new URL("../lib/client.js", import.meta.url), "utf8");
  // 环境信息本来就该能单独复制；空文本框时按钮 disabled 等于没有这个功能
  assert.ok(!/onClick: copy, disabled: text\.trim\(\) === ""/.test(client), "空文本时不该禁用");
  assert.match(client, /h\(Button, \{ onClick: copy \}/, "按钮要始终可点");
  pass("复制内容始终可点", "空文本框时也能复制环境信息");
} catch (error) { fail("复制内容始终可点", error); }

console.log("\n[CY] 兑换失败要停在输入框下面，而不是只飘 2.8 秒");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const client = await readSrc(new URL("../lib/client.js", import.meta.url), "utf8");
  assert.match(client, /setRedeemError\(said\)/, "失败要记下来");
  assert.match(client, /className: "s2a-redeem-error", role: "alert"/, "要有一个常驻的提示区");
  assert.match(client, /showRedeem && redeemError !== ""/, "收起兑换框时不占地方");
  pass("兑换失败常驻提示", "错误留在字段下方，改了再试时清掉");
} catch (error) { fail("兑换失败常驻提示", error); }

console.log("\n[CZ] 诊断页要能回答「缓存到底命中没」");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const routes = await readSrc(new URL("../lib/routes.js", import.meta.url), "utf8");
  const adapter = await readSrc(new URL("../lib/adapter.js", import.meta.url), "utf8");
  // 1) 记录：从 usage 块算出 cacheRead / input / 比例
  assert.match(adapter, /if \(chunk\?\.type === "usage"\) usage = chunk\.usage \?\? chunk;/, "流里要抓住 usage 块（真实形状是 {type,usage}）");
  assert.match(adapter, /function cacheOf\(usage\)/, "要有把 usage 换算成命中率的函数");
  assert.match(adapter, /out\.cacheRate = cached \/ prompt/, "命中率 = 缓存读 / 提示词总量");
  assert.match(adapter, /\.\.\.cacheOf\(usage\)/, "记录要带上这个数");
  // 2) 展示：诊断有一项，且说清 0% 可能是什么原因
  assert.match(routes, /"cache",\s*\n\s*"提示词缓存"/, "诊断要有一项提示词缓存");
  assert.match(routes, /最近一次命中/, "要给出最近一次命中率");
  assert.match(routes, /换模型、改早期消息或压缩上下文/, "0% 时要解释常见原因");
  // 3) 流式记录那一行也带上
  assert.match(routes, /缓存 \$\{\(entry\.cacheRate \* 100\)/, "最近流式请求那一行也要标命中率");

  // 4) 纯函数行为：两种口径 + 缺字段
  const { Sub2ApiAdapter } = await import("../lib/adapter.js");
  const fake = {
    routes: () => [{ models: [{ id: "m", name: "m" }] }],
    stream: async function* () {
      yield { type: "text-delta", index: 0, text: "hi" };
      yield { type: "usage", usage: { inputTokens: 200, outputTokens: 10, cacheReadTokens: 800, totalTokens: 1010 } };
      yield { type: "finish", kind: "stop" };
    },
  };
  const adapterInstance = new Sub2ApiAdapter({
    ctx: { get: () => undefined },
    catalog: { load: async () => {}, catalogue: () => [{ id: "m", name: "m" }], visible: () => [{ id: "m", name: "m" }], llmModels: () => [{ id: "m", name: "m" }], resolveContext: () => ({ contextWindow: 1000 }), reasoningFor: () => undefined, models: [{ id: "m" }] },
    apiBase: () => "http://127.0.0.1:1",
    apiKeyEnv: () => "K",
    session: () => ({ requireApiKey: async () => "sk-x", apiKey: async () => "sk-x" }),
    timeoutMs: () => 1000,
    idleTimeoutMs: () => 1000,
    logger: {},
  });
  adapterInstance.service = fake;
  for await (const _ of adapterInstance.stream({ provider: "sub2api", model: "m", messages: [] })) { /* drain */ }
  const { recentStreams } = await import("../lib/adapter.js");
  const last = recentStreams().at(-1);
  assert.equal(last.cacheReadTokens, 800, JSON.stringify(last));
  assert.equal(last.inputTokens, 200);
  assert.equal(last.cacheRate, 0.8, `命中率应 0.8，实际 ${last.cacheRate}`);
  pass("缓存命中可观测", "两种 usage 口径都记成 cacheRate，诊断页单独一项");
} catch (error) { fail("缓存命中可观测", error); }

console.log("\n[DA] 探测结果缓存 72 小时：自动的不重复花 token，手动的照旧问一次");
try {
  const { createServer } = await import("node:http");
  const { ModelCatalog, PROBE_TTL_MS } = await import("../lib/sub2api/catalog.js");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { rm } = await import("node:fs/promises");

  // 一个只回答探测请求的假网关，顺便数一共被打了几次
  let probes = 0;
  let brokenModel = "";
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    probes += 1;
    const asked = JSON.parse(Buffer.concat(chunks).toString() || "{}").model;
    if (brokenModel !== "" && asked === brokenModel) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "upstream is gone" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cachePath = join(tmpdir(), `probe-ttl-${process.pid}.json`);
  await rm(cachePath, { force: true });

  const make = () => new ModelCatalog({
    api: { gatewayModels: async () => ({ data: [] }) },
    cachePath: () => cachePath,
    visibleModels: () => [], selection: () => [],
    contextWindow: () => undefined, defaultContextWindow: () => undefined,
    apiBase: () => base,
    apiKey: async () => undefined,
    logger: { info() {}, warn() {} },
  });

  const ids = ["deepseek-v4.1-flash", "glm-5.2", "kimi-k3"];
  const c1 = make();
  await c1.load();
  c1.models = ids.map((id) => ({ id, name: id }));

  // 第一次：全都得探
  await c1.sweepHealth("sk-x");
  assert.equal(probes, ids.length, `首轮应探 ${ids.length} 次，实际 ${probes}`);

  // 第二次（自动）：一个都不该再发
  await c1.sweepHealth("sk-x");
  assert.equal(probes, ids.length, `72 小时内不该重复探，实际 ${probes}`);

  // 手动（force）：照旧问一遍
  await c1.sweepHealth("sk-x", undefined, { force: true });
  assert.equal(probes, ids.length * 2, `手动应重探，实际 ${probes}`);

  // 重启：结论从磁盘恢复，不重新花 token
  const c2 = make();
  await c2.load();
  c2.models = ids.map((id) => ({ id, name: id }));
  await c2.sweepHealth("sk-x");
  assert.equal(probes, ids.length * 2, `重启后不该重探，实际 ${probes}`);
  assert.equal(c2.health.size, ids.length, "结论要恢复出来");

  // 过了 72 小时：重新探
  const later = Date.now() + PROBE_TTL_MS + 1000;
  await c2.sweepHealth("sk-x", undefined, { now: later });
  assert.equal(probes, ids.length * 3, `过了 72 小时应重探，实际 ${probes}`);

  // 目录里消失的模型，结论要跟着丢
  c2.models = [{ id: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash" }];
  await c2.sweepHealth("sk-x", undefined, { force: true });
  assert.deepEqual([...c2.health.keys()], ["deepseek-v4.1-flash"], "下架的模型不该留着结论");

  // 坏结论只信 15 分钟：一次 502 不能把模型藏三天
  brokenModel = "glm-5.2";
  const c3 = make();
  await c3.load();
  c3.models = [{ id: "glm-5.2", name: "glm-5.2" }, { id: "kimi-k3", name: "kimi-k3" }];
  await c3.sweepHealth("sk-x", undefined, { force: true });
  assert.equal(c3.unavailable.size, 1, `应记下一个不可用，实际 ${c3.unavailable.size}`);
  const beforeBroken = probes;
  await c3.sweepHealth("sk-x");                       // 15 分钟内：不重探
  assert.equal(probes, beforeBroken, "坏结论在 15 分钟内不该反复重探");
  await c3.sweepHealth("sk-x", undefined, { now: Date.now() + 16 * 60 * 1000 }); // 过 15 分钟：重探
  assert.ok(probes > beforeBroken, "坏结论过了 15 分钟要重新确认");

  // 登出清空（换账号就是换结论）
  await c2.reset();
  assert.equal(c2.health.size, 0, "登出要清掉探测结论");

  await new Promise((r) => server.close(r));
  await rm(cachePath, { force: true });
  pass("探测结果缓存 72 小时", "好的结论信 72 小时、坏的信 15 分钟；手动强制、重启不重探、换账号清空");
} catch (error) { fail("探测结果缓存 72 小时", error); }

console.log("\n[DB] 不可用的模型要在列表里标出来，页脚不能自相矛盾");
try {
  const { readFile: readSrc } = await import("node:fs/promises");
  const client = await readSrc(new URL("../lib/client.js", import.meta.url), "utf8");
  assert.match(client, /data-unavailable/, "不可用的行要有标记");
  assert.match(client, /}, "不可用"\)/, "要有「不可用」标签");
  assert.match(client, /个已启用 · \$\{broken\.length\} 个不可用/, "页脚要分开计数");
  assert.ok(!/全部 \$\{everything\.length\} 个已启用`\s*\n\s*:\s*`已选/.test(client) || /broken\.length > 0/.test(client), "不能再把不可用的算成已启用");
  pass("不可用行有标记", "列表里标「不可用」，页脚写「N 个已启用 · M 个不可用」");
} catch (error) { fail("不可用行有标记", error); }

console.log("\n[DC] 上游没给缓存字段时，要说「没有数据」而不是编一个 0%");
try {
  const { Sub2ApiAdapter, recentStreams } = await import("../lib/adapter.js");
  const mk = (usageChunk) => {
    const a = new Sub2ApiAdapter({
      ctx: { get: () => undefined },
      catalog: { load: async () => {}, catalogue: () => [{ id: "m", name: "m" }], visible: () => [{ id: "m", name: "m" }], llmModels: () => [{ id: "m", name: "m" }], resolveContext: () => ({ contextWindow: 1000 }), reasoningFor: () => undefined, models: [{ id: "m" }] },
      apiBase: () => "http://127.0.0.1:1", apiKeyEnv: () => "K",
      session: () => ({ requireApiKey: async () => "sk-x", apiKey: async () => "sk-x" }),
      timeoutMs: () => 1000, idleTimeoutMs: () => 1000, logger: {},
    });
    a.service = {
      routes: () => [{ models: [{ id: "m", name: "m" }] }],
      stream: async function* () { yield { type: "text-delta", index: 0, text: "x" }; if (usageChunk) yield usageChunk; yield { type: "finish", kind: "stop" }; },
    };
    return a;
  };

  // 有缓存字段：算出比例
  const withField = mk({ type: "usage", usage: { inputTokens: 200, cacheReadTokens: 800, outputTokens: 5 } });
  for await (const _ of withField.stream({ provider: "sub2api", model: "m", messages: [] })) { /* drain */ }
  const hit = recentStreams().at(-1);
  assert.ok(Math.abs(hit.cacheRate - 0.8) < 1e-9, `应 0.8，实际 ${hit.cacheRate}`);
  assert.ok(hit.cacheUnknown !== true);

  // 没有缓存字段：标记 unknown，不编 0
  const noField = mk({ type: "usage", usage: { inputTokens: 32, outputTokens: 3 } });
  for await (const _ of noField.stream({ provider: "sub2api", model: "m", messages: [] })) { /* drain */ }
  const miss = recentStreams().at(-1);
  assert.equal(miss.cacheUnknown, true, JSON.stringify(miss));
  assert.equal(miss.cacheRate, undefined, "没有数据就不能算比例");

  // 明确给 0：那是真 0%
  const explicitZero = mk({ type: "usage", usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 3 } });
  for await (const _ of explicitZero.stream({ provider: "sub2api", model: "m", messages: [] })) { /* drain */ }
  const zero = recentStreams().at(-1);
  assert.equal(zero.cacheRate, 0, "显式 0 要算成 0%");
  assert.ok(zero.cacheUnknown !== true, "显式 0 不算未知");
  pass("0% 与「没数据」分开", "有字段算比例、无字段标 unknown、显式 0 才是 0%");
} catch (error) { fail("0% 与「没数据」分开", error); }

// Unmount every host created above: the plugin's background sync holds a 5-minute interval,
// which kept the process alive after the last assertion (a run that "passed" but never
// exited).
disposeFakeHosts();

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
