import assert from "node:assert/strict";
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { resolveConfig } from "../lib/config.js";
import { Sub2ApiAdapter as Adapter } from "../lib/adapter.js";

test("no hidden paid request on a pre-token disconnect, including retries:0", async () => {
  for (const opts of [{}, { retries: 0 }, { retries: "0" }, { retries: -1 }]) {
    const cfg = resolveConfig(opts, "web");
    assert.equal(cfg.retries, 0);
    let calls = 0;
    const adapter = new Adapter({
      session: () => ({ requireApiKey: async () => "test-only" }),
      transportRetries: () => cfg.retries,
    });
    adapter.service = {
      routes: () => [{ models: [{ id: "abc" }] }],
      async *stream() { calls++; throw new Error("fetch failed"); },
    };
    await assert.rejects(adapter.stream({ model: "abc", messages: [] }).next(), /连接|fetch/i);
    assert.equal(calls, 1);
  }
  assert.equal(resolveConfig({ retries: 3 }).retries, 3);
});

test("even an opt-in retry stops if the caller cancels during backoff", async () => {
  let calls = 0;
  const controller = new AbortController();
  const adapter = new Adapter({
    session: () => ({ requireApiKey: async () => "test-only" }),
    transportRetries: () => 1,
    logger: { warn: () => controller.abort() },
  });
  adapter.service = {
    routes: () => [{ models: [{ id: "abc" }] }],
    async *stream() { calls++; throw new Error("fetch failed"); },
  };
  await assert.rejects(adapter.stream({ model: "abc", messages: [], signal: controller.signal }).next());
  assert.equal(calls, 1);
});

test("even opt-in retries stop on cancellation, ambiguous timeouts and explicit rejection", async () => {
  const specimens = [
    ["abort", Object.assign(new Error("This operation was aborted"), { name: "AbortError" })],
    ["timeout", Object.assign(new Error("Request timed out"), { name: "TimeoutError" })],
    ["transport deadline", { failure: "TIMEOUT" }],
    ["socket deadline", { code: "ETIMEDOUT" }],
    ["wrapped deadline", { failure: "TRANSPORT", message: "fetch failed", cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }],
    ["wrapped abort", { failure: "TRANSPORT", cause: { name: "AbortError" } }],
    ["cancelled", { failure: "TRANSPORT", code: "ABORT_ERR" }],
    ["idle timer", new Error("aborted")],
    ["unauthorized", { status: 401, message: "fetch failed" }],
    ["request timeout", { status: 408, message: "aborted" }],
    ["gateway deadline", { facts: { status: 504 }, message: "Gateway Timeout" }],
    ["edge deadline", { status: 524 }],
  ];
  const counts = await Promise.all(specimens.map(async ([label, failure]) => {
    let calls = 0;
    const adapter = new Adapter({
      session: () => ({ requireApiKey: async () => "fixture" }),
      transportRetries: () => 1,
    });
    adapter.service = {
      routes: () => [{ models: [{ id: "m" }] }],
      async *stream() { calls++; throw failure; },
    };
    await assert.rejects(adapter.stream({ model: "m", messages: [] }).next());
    return [label, calls, adapter.recentStreams().length];
  }));
  assert.deepEqual(counts, specimens.map(([label]) => [label, 1, 1]));
});

test("operator retries still handle a pre-output 502 without logging upstream content", async () => {
  let calls = 0;
  const events = [];
  const adapter = new Adapter({
    session: () => ({ requireApiKey: async () => "fixture" }),
    transportRetries: () => 1,
    logger: { warn: message => events.push(message) },
  });
  adapter.service = {
    routes: () => [{ models: [{ id: "m" }] }],
    async *stream() {
      calls++;
      if (calls === 1) throw { status: 502, code: "private-id", message: "private-upstream-echo" };
      yield { type: "finish" };
    },
  };
  for await (const _ of adapter.stream({ model: "m", messages: [] })) { /* drain */ }
  assert.equal(calls, 2);
  assert.equal(events.length, 1);
  assert.match(events[0], /502/);
  assert.deepEqual(adapter.recentStreams().map(e => [e.outcome, e.retries]), [["retried", 0], ["ok", 1]]);
  assert.doesNotMatch(JSON.stringify([events, adapter.recentStreams()]), /private/);
});

test("diagnostics never retain an error body or arbitrary upstream classification", async () => {
  const events = [];
  const adapter = new Adapter({
    session: () => ({ requireApiKey: async () => "fixture" }),
    logger: { warn: message => events.push(message) },
  });
  adapter.service = {
    routes: () => [{ models: [{ id: "m" }] }],
    async *stream() {
      throw { status: 400, failure: "private-class", code: "private-account", message: "private-prompt" };
    },
  };
  await assert.rejects(adapter.stream({ model: "m", messages: [] }).next());
  const [failure] = adapter.recentStreams();
  assert.equal(failure.status, 400);
  assert.equal(failure.outcome, "failed");
  assert.doesNotMatch(JSON.stringify([events, failure]), /private/);
});

test("a fresh install has no default model override or cross-profile cache", async () => {
  assert.doesNotMatch(await readFile(new URL("../cordis.patch.yml", import.meta.url), "utf8"), /id:\s*agent-default-model/);
  assert.notEqual(resolveConfig({}, "web").modelsCachePath, resolveConfig({}, "cli").modelsCachePath);
  assert.notEqual(resolveConfig({}, "开发").panelPath, resolveConfig({}, "运营").panelPath);
  assert.equal(resolveConfig({ panelPath: "/tmp/test-panel" }, "web").sharedPanelPath, undefined);
});

test("self-hosted accounts never hand their sign-in tokens to the public checkout", () => {
  assert.equal(resolveConfig({}).payBase, "https://pay.svpai.net");
  const apiBase = "https://elsewhere.example.net";
  for (const payBase of [undefined, "", "https://pay.svpai.net", "https://pay.pscly.cc", "http://public.example.com", "https://a@b.net", "https://host.example.com/?q=secret"]) {
    assert.equal(resolveConfig({ apiBase, payBase }).payBase, "", String(payBase));
  }
  assert.equal(resolveConfig({ apiBase, payBase: "https://checkout.example.org" }).payBase, "https://checkout.example.org");
  assert.equal(resolveConfig({ apiBase, payBase: "http://127.0.0.1:3200" }).payBase, "http://127.0.0.1:3200");
  assert.notEqual(resolveConfig({}, "开发").apiKeyEnv, resolveConfig({}, "运营").apiKeyEnv);
});

import { createFakeCredentials as credentials } from "./fake-world.mjs";
import { SessionStore } from "../lib/sub2api/session.js";

function fixture(shared, profile = "web", base = () => "https://one.example.org") {
  const account = { accessToken: "t", expiresAt: Date.now() + 3_600_000, accessExpiresAt: Date.now() + 3_600_000, user: { id: 10 }, userId: 10, email: "a@example.com" };
  let keys = [{ id: 71, name: "dsh", group_id: 2, status: "active", key: "sk-first" }];
  const store = new SessionStore({
    scope: "plugin", id: "session", credentials: () => shared,
    profile: () => profile || undefined, keyName: () => "dsh",
    apiKeyEnv: () => "KEY_" + profile, apiBase: base,
    api: {
      listKeys: async () => keys, revealKey: async () => "sk-first",
      refresh: async () => ({ access_token: "renewed", accessToken: "renewed" }),
    },
    listKeys: async () => keys,
  });
  return { store, account, setKeys: (value) => { keys = value; } };
}

test("adopted key cannot be used again after logout", async () => {
  const { store, account } = fixture(credentials());
  await store.write(account);
  assert.equal(await store.apiKey(), "sk-first");
  await store.clear();
  assert.equal(await store.apiKey(), undefined);
  assert.equal(await store.read(), undefined);
});

test("a late key listing cannot undo logout", async () => {
  const { store, account, setKeys } = fixture(credentials());
  await store.write(account);
  let finish;
  setKeys(new Promise((r) => { finish = r; }));
  const pending = store.apiKey();
  await new Promise((resolve) => setImmediate(resolve));
  await store.clear();
  finish([{ id: 71, name: "dsh", group_id: 2, key: "sk-first" }]);
  assert.equal(await pending, undefined);
  assert.equal(await store.apiKey(), undefined);
});

test("no fallback to another application's personal token", async () => {
  const { store, account, setKeys } = fixture(credentials());
  await store.write(account);
  setKeys([{ id: 72, name: "ci-private", group_id: 1, key: "sk-other" }]);
  assert.equal(await store.apiKey(), undefined);
});

test("site changes isolate both session and inference credential, including after restart", async () => {
  const shared = credentials();
  let url = "https://one.example.org";
  const { store, account } = fixture(shared, "web", () => url);
  await store.write(account);
  await store.setApiKey("sk-first");
  url = "https://two.example.org";
  for (const candidate of [store, fixture(shared, "web", () => url).store]) {
    assert.equal(await candidate.read(), undefined);
    assert.equal(await candidate.apiKey(), undefined);
  }
  url = "https://one.example.org";
  assert.equal(await store.apiKey(), "sk-first");
});

test("legacy login is claimed once, never inherited by a second profile or revived after sign-out", async () => {
  const shared = credentials();
  const legacy = fixture(shared, "");
  await legacy.store.write(legacy.account);
  const first = fixture(shared, "web").store;
  assert.equal((await first.read())?.accessToken, "t");
  assert.equal(await fixture(shared, "cli").store.read(), undefined);
  await first.clear();
  assert.equal(await fixture(shared, "web").store.read(), undefined);
});

test("independent profiles retain separate grant records for non-Latin names", async () => {
  const shared = credentials();
  const original = fixture(shared, "开发");
  await original.store.write(original.account);
  assert.equal(await fixture(shared, "运营").store.read(), undefined);
});

import { ModelCatalog } from "../lib/sub2api/catalog.js";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("logout invalidates an in-flight catalog load and late writes to disk", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "dsh-catalog-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "models.json");
  const answer = Promise.withResolvers();
  const catalog = new ModelCatalog({
    api: { gatewayModels: async () => answer.promise },
    apiBase: () => "https://one.example.org",
    apiKey: async () => "example",
    visibleModels: () => [],
    cachePath: () => path,
  });
  const pending = catalog.refresh("example");
  await new Promise((resolve) => setImmediate(resolve));
  await catalog.reset();
  answer.resolve({ data: [{ id: "account-a" }] });
  await pending.catch(() => undefined);
  assert.deepEqual(catalog.models, []);
  await assert.rejects(stat(path), { code: "ENOENT" });
});

test("logout during token rotation cannot restore the session", async () => {
  const shared = credentials();
  const { store, account } = fixture(shared);
  const fresh = Promise.withResolvers();
  const started = Promise.withResolvers();
  store.deps.api.refresh = async () => { started.resolve(); return fresh.promise; };
  await store.write({ ...account, refreshCookie: "c", refreshToken: "r", expiresAt: 1, accessExpiresAt: 1 });
  const pending = store.accessToken();
  await started.promise;
  await store.clear();
  fresh.resolve({ accessToken: "new", access_token: "new" });
  await assert.rejects(pending);
  assert.equal(await fixture(shared).store.read(), undefined);
});

test("DSH session titles are local by default, without checking credentials or contacting a model", async () => {
  const calls = [];
  const adapter = new Adapter({
    session: () => ({ requireApiKey: async () => { calls.push("key"); return "test-only"; } }),
    billableSessionTitles: () => resolveConfig({}).billableSessionTitles,
  });
  adapter.service = {
    routes: () => [{ models: [{ id: "example" }] }],
    async *stream() { calls.push("network"); yield { type: "text-delta", text: "upstream" }; },
  };
  const frame = (text) => ({
    model: "example",
    purpose: "session-title",
    messages: [{ role: "user", source: { kind: "dsh-session-title-llm" },
      content: [{ type: "text", text: "Generate the session title from this JSON array of human messages:\n" + JSON.stringify([{ seq: 8, text }]) }] }],
  });
  const chunks = await Array.fromAsync(adapter.stream(frame("整理项目资料\n核对进度")));
  assert.deepEqual(calls, []);
  assert.deepEqual(chunks.map((c) => c.type), ["block-start", "text-delta", "block-end", "finish"]);
  assert.match(chunks[1].text, /^整理项目资料/);
  assert.equal(chunks[2].block.text, chunks[1].text);
  assert.deepEqual(chunks[3].reason, { kind: "stop" });
  for (const request of [frame("password: private-pass"), frame("sk-123456789abcdefghijklmn"), frame("a@example.com"), { messages: [], purpose: "session-title" }]) {
    const local = await Array.fromAsync(adapter.stream(request));
    assert.ok(local[1].text.length > 0);
    assert.doesNotMatch(local[1].text, /private-pass|sk-|example\.com/);
  }
  assert.deepEqual(calls, []);
  // A chat message mentioning a title, compaction and other calls stay real.
  for (const purpose of [undefined, "compaction", "auto-review"]) {
    const answer = await Array.fromAsync(adapter.stream({ ...frame("title"), purpose }));
    assert.equal(answer[0].text, "upstream");
  }
  adapter.deps.billableSessionTitles = () => resolveConfig({ billableSessionTitles: true }).billableSessionTitles;
  const paid = await Array.fromAsync(adapter.stream(frame("explicit")));
  assert.equal(paid[0].text, "upstream");
  assert.equal(calls.filter(c => c === "network").length, 4);
});

import { requireHostAccess } from "../lib/host-access.js";

test("all registered routes require DSH admission even on a loopback listener", async () => {
  const replies = [];
  const raw = { path: "/status", kind: "exact", handler: () => { replies.push("authenticated"); } };
  for (const [connection, expected] of [
    [undefined, 503], [{}, 503], [{ admit: () => { throw new Error("offline"); } }, 503],
    [{ admit: () => ({ rejection: 401 }) }, 401], [{ admit: () => ({ rejection: 403 }) }, 403],
    [{ requestRejection: () => 401 }, 401],
  ]) {
    const guarded = requireHostAccess(raw, () => connection);
    assert.equal(guarded.auth, "required");
    const res = { setHeader() {}, end() {} };
    await guarded.handler({ socket: { remoteAddress: "127.0.0.1" } }, res);
    assert.equal(res.statusCode, expected);
  }
  assert.deepEqual(replies, []);
  await requireHostAccess(raw, () => ({ admit: () => ({ peer: {} }) })).handler({}, {});
  assert.deepEqual(replies, ["authenticated"]);
  await requireHostAccess(raw, () => undefined).handler({}, {}, { signal: new AbortController().signal });
  assert.deepEqual(replies, ["authenticated", "authenticated"]);
});

test("reads during a slow sign-out cannot recover the outgoing session or key", async () => {
  const saved = credentials();
  const { store, account } = fixture(saved);
  await store.write(account);
  await store.setApiKey("sk-private");
  let release;
  const blocked = new Promise((r) => { release = r; });
  const remove = saved.deleteRecord.bind(saved);
  saved.deleteRecord = async (ref) => { await blocked; return remove(ref); };
  const closing = store.clear();
  try {
    assert.equal(await store.read(), undefined);
    assert.equal(await store.apiKey(), undefined);
  } finally {
    release();
    await closing;
  }
  assert.equal(await store.read(), undefined);
  assert.equal(await store.apiKey(), undefined);
});

import { blockedTarget, provisionAccount, pickKey } from "../lib/sub2api/provision.js";
import { Sub2ApiApi } from "../lib/sub2api/api.js";

test("do not mint duplicate keys after a failed, malformed or incomplete key list", async () => {
  for (const response of [new Error("offline"), {}, { items: [], total: 10 }]) {
    let creates = 0;
    const result = await provisionAccount({
      accessToken: "test", keyName: "dsh",
      api: {
        profile: async () => ({}), groups: async () => [{ id: 2 }],
        listKeys: async () => { if (response instanceof Error) throw response; return response; },
        createKey: async () => { creates++; return { id: 2, key: "sk-created" }; },
      },
      saveApiKey: async () => {}, refreshCatalog: async () => 0,
    });
    assert.equal(creates, 0);
    assert.equal(result.ready, false);
    assert.ok(result.steps.some((step) => step.id === "key" && !step.ok));
  }
});

test("pick a usable key in the selected group before a previously managed key", () => {
  const item = { key: "sk-test", id: 1, group_id: 7, name: "dsh", status: "active" };
  const target = { ...item, id: 2, group_id: 9 };
  assert.equal(pickKey([item, target], "dsh", { wantGroup: 9, managedId: 1 }).id, 2);
  for (const patch of [{ status: "disabled" }, { status: "expired" }, { key: "" }, { key: "sk-abc*****" }]) {
    assert.equal(pickKey([{ ...item, ...patch }], "dsh"), undefined);
  }
});

test("a failed replacement never deletes the previous key or saves the unusable value", async () => {
  let deletes = 0;
  let writes = 0;
  const result = await provisionAccount({
    api: {
      profile: async () => ({}), groups: async () => [{ id: 7 }],
      listKeys: async () => ({ items: [{ id: 1, name: "dsh", key: "sk-old", group_id: null }] }),
      createKey: async () => { throw new Error("offline"); },
      deleteKey: async () => { deletes++; },
    },
    saveApiKey: async () => { writes++; }, managedKeyId: () => 1, refreshCatalog: async () => 0,
    accessToken: "test", keyName: "dsh",
  });
  assert.equal(result.ready, false);
  assert.equal(deletes, 0);
  assert.equal(writes, 0);
});

test("key list reads every declared page and rejects a broken page", async () => {
  let calls = 0;
  let stuck = false;
  const gateway = new Sub2ApiApi({
    apiBase: () => "https://example.org", timeoutMs: () => 500,
    fetchImpl: async (url) => {
      calls++;
      const page = stuck ? 1 : Number(new URL(url).searchParams.get("page"));
      return Response.json({ code: 0, data: { total: 2, page, items: [{ id: page, name: page === 2 ? "dsh" : "custom" }] } });
    },
  });
  const keys = await gateway.listKeys("test");
  assert.equal(calls, 2);
  assert.deepEqual(keys.items.map((x) => x.name), ["custom", "dsh"]);
  stuck = true;
  await assert.rejects(gateway.listKeys("test"), { code: "keys_unreadable" });
});

import { accountView, redemptionView, usageHistory, usageSummary, formatCredit } from "../lib/billing.js";

test("actual debits win over list prices, including a fully discounted call", () => {
  const u = usageSummary({
    today_cost: "0.00002", today_actual_cost: "0.00013", total_cost: 123, total_actual_cost: 0,
    total_requests: 12, unused: "hidden",
  });
  assert.equal(u.today_cost, 0.00013);
  assert.equal(u.total_cost, 0);
  assert.equal(u.today_base_cost, 0.00002);
  assert.equal(u.unused, undefined);
  assert.equal(usageSummary({ today_cost: 7 }).today_actual_cost, null);
  assert.equal(usageSummary({ today_cost: 7 }).today_base_cost, 7);
  assert.equal(usageSummary({}).today_cost, null);
  assert.equal(formatCredit(u.today_cost), "0.00013 额度");
  assert.equal(formatCredit(0), "0.00 额度");
  assert.equal(formatCredit(null), "—");
});

test("usage history omits private fields and never guesses a missing charge from today's rate", () => {
  const row = { model: "example", input_tokens: 42, output_tokens: 17, total_cost: 2, rate_multiplier: 3, ip_address: "private", api_key: "private", request_content: "private" };
  const data = usageHistory({ items: [{ ...row, actual_cost: 6 }, row] });
  assert.equal(data.items[0].actualCost, 6);
  assert.equal(data.items[1].actualCost, null);
  assert.equal(data.items[0].baseCost, 2);
  assert.equal(data.items[0].multiplier, 3);
  assert.equal(data.items[1].inputTokens, 42);
  assert.equal(usageHistory({}), null);
  assert.equal(usageHistory({ items: [null] }), null);
  assert.equal(usageHistory({ items: [[], row] }), null);
  assert.equal(usageHistory({ items: [], total: 3 }), null);
  assert.equal(usageHistory({ items: [{ actual_cost: [], total_cost: false }] }).items[0].actualCost, null);
  assert.deepEqual(usageHistory({ items: [], total: 0 }), { items: [], total: 0 });
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.doesNotMatch(JSON.stringify(accountView({ id: 1, identities: "private", access_token: "private" })), /private/);
});

test("redemption includes only explicit public numbers and a type", () => {
  for (const value of [null, false, [], [10], {}, " ", "", "0x20", "1e9999"]) {
    assert.equal(redemptionView({ value }).value, undefined);
    assert.equal(redemptionView({ balance: value }).balance, undefined);
    assert.equal(redemptionView({ new_balance: value }).new_balance, undefined);
    assert.equal(redemptionView({ amount: value }).amount, undefined);
  }
  assert.deepEqual(redemptionView({ type: "balance", amount: "5", value: 0,
    new_balance: "3.25", balance: 0, code: "private", secret: "private" }),
    { type: "balance", amount: 5, value: 0, new_balance: 3.25, balance: 0 });
  assert.deepEqual(redemptionView({ type: { payload: "private" } }), {});
});

test("one explicit usage page covers up to 100 records, without forwarding raw details", async () => {
  const calls = [];
  const gateway = new Sub2ApiApi({
    apiBase: () => "https://example.org", timeoutMs: () => 500,
    fetchImpl: async (url) => {
      calls.push(String(url));
      const rows = Array.from({ length: 105 }, (_, i) => ({ model: `m${i}`, hidden: "omit" }));
      return Response.json({ code: 0, data: { items: rows, total: 321 } });
    },
  });
  const data = usageHistory(await gateway.usageHistory("test"));
  assert.deepEqual(calls, ["https://example.org/api/v1/usage?page=1&page_size=100"]);
  assert.equal(data.total, 321);
  assert.equal(data.items.length, 100);
  assert.equal(data.items.at(-1).model, "m99");
  assert.doesNotMatch(JSON.stringify(data), /omit/);
});

test("only clusters visible in the returned non-stream records can flag a minute", () => {
  const minute = Date.parse("2026-12-17T13:04:00+08:00") / 1000;
  const make = (n, start = minute) => Array.from({ length: n }, (_, i) => ({
    model: `m${i}`, created_at: start + i, stream: false,
  }));
  const seven = make(7);
  const marker = { model: "m7", stream: false, created_at: "2026-12-17T13:04:59.999999+08:00" };
  const find = (items) => usageHistory({ items }).recentBurst;
  assert.equal(find([]), undefined);
  for (const patch of [
    { stream: true }, { stream: null }, { stream: "false" }, { stream: 0 }, { model: "  " },
    { model: " m1 " }, { created_at: minute + 60 }, { created_at: minute - 1 },
    { created_at: "2026-12-17T05:04:10" }, { created_at: Infinity },
    { created_at: null }, { created_at: "" }, { created_at: "today" },
  ]) assert.equal(find([...seven, { ...marker, ...patch }]), undefined);
  for (const created_at of [marker.created_at, (minute + 8) * 1000, String(minute + 15), "2026-12-17T05:04:56Z"]) {
    assert.deepEqual(find([...seven, seven[0], { ...marker, created_at }]),
      { minuteStart: minute, modelCount: 8, recordCount: 9 });
  }
  assert.deepEqual(find([...make(10, minute - 60), ...make(8)].reverse()),
    { minuteStart: minute, modelCount: 8, recordCount: 8 });
  const newer = Array(92).fill({ ...marker, stream: true });
  assert.deepEqual(find([...newer, ...seven, marker]), { minuteStart: minute, modelCount: 8, recordCount: 8 });
  assert.equal(find([newer[0], ...newer, ...seven, marker]), undefined);
  assert.equal(find(make(8, 0)), undefined);
});

test("diagnostics stay in one profile and drop in-flight completions on sign-out", async () => {
  const account = { epoch: 0, requireApiKey: async () => "fixture" };
  const adapter = new Adapter({ session: () => account });
  const other = new Adapter({ session: () => account });
  adapter.service = {
    routes: () => [{ models: [{ id: "abc" }] }],
    async *stream() { yield { type: "text-delta", text: "private" }; },
  };
  const send = () => adapter.stream({ model: "abc", messages: [] });
  for (let i = 0; i < 10; i++) for await (const _ of send()) { /* drain */ }
  assert.equal(adapter.recentStreams().length, 8);
  assert.equal(adapter.recentStreams().some((entry) => JSON.stringify(entry).includes("private")), false);
  assert.deepEqual(other.recentStreams(), []);
  const pending = send();
  await pending.next();
  account.epoch++;
  await pending.next();
  assert.deepEqual(adapter.recentStreams(), []);
  for await (const _ of send()) { /* drain */ }
  assert.equal(adapter.recentStreams().length, 1);
});

test("stopping a partial response records just one local attempt without retrying", async () => {
  const account = { epoch: 0, requireApiKey: async () => "fixture" };
  const adapter = new Adapter({ session: () => account, transportRetries: () => 3 });
  let calls = 0;
  let closed = 0;
  adapter.service = {
    routes: () => [{ models: [{ id: "abc" }] }],
    async *stream({ options }) {
      calls++;
      try {
        yield { type: "text-delta", text: "private response" };
        if (options.signal.aborted) return;
        yield { type: "finish", reason: { kind: "stop" } };
      } finally { closed++; }
    },
  };
  const start = (ctrl) => adapter.stream({ model: "abc", messages: [{ role: "user" }], signal: ctrl.signal });
  const outcomes = () => adapter.recentStreams().map((x) => x.outcome);
  const ctrl = new AbortController();
  const partial = start(ctrl);
  await partial.next();
  assert.deepEqual(outcomes(), []);
  ctrl.abort();
  await partial.return();
  await partial.return();
  assert.deepEqual(outcomes(), ["aborted"]);
  const noSignal = start(new AbortController());
  await noSignal.next();
  await noSignal.return();
  assert.deepEqual(outcomes(), ["aborted", "interrupted"]);
  const finish = start(new AbortController());
  await finish.next();
  assert.equal((await finish.next()).value.type, "finish");
  await finish.return();
  const soft = new AbortController();
  const cancelled = start(soft);
  await cancelled.next();
  soft.abort();
  assert.equal((await cancelled.next()).done, true);
  assert.deepEqual(outcomes(), ["aborted", "interrupted", "ok", "aborted"]);
  for (const entry of adapter.recentStreams()) {
    assert.equal(entry.retries, 0);
    assert.equal(entry.purpose, "chat");
    assert.ok(!JSON.stringify(entry).includes("private"));
  }
  const otherAccount = start(new AbortController());
  await otherAccount.next();
  account.epoch++;
  await otherAccount.return();
  assert.deepEqual(outcomes(), []);
  assert.equal(calls, 5);
  assert.equal(closed, 5);
});

test("usage hints only retain the declared request type and last role, never copy content", async () => {
  const account = { epoch: 1, requireApiKey: async () => "fixture" };
  let base = "https://before.invalid";
  let paidTitles = false;
  const adapter = new Adapter({
    session: () => account,
    apiBase: () => base,
    billableSessionTitles: () => paidTitles,
  });
  let calls = 0;
  adapter.service = {
    routes: () => [{ models: [{ id: "abc" }] }],
    async *stream() { calls++; yield { type: "text-delta", text: "private reply" }; },
  };
  const send = async (purpose, role = "user") => {
    const messages = [{ role, content: [{ type: "text", text: "private question" }] }];
    for await (const _ of adapter.stream({ model: "abc", messages, purpose, sessionId: "private-id" })) { /* drain */ }
  };
  await send("session-title");
  assert.equal(calls, 0);
  assert.deepEqual(adapter.recentStreams(), []);
  paidTitles = true;
  const begin = Date.now();
  for (const [purpose, role] of [
    [undefined, "user"], [undefined, "tool"], ["compaction", "tool"], ["session-title", "user"],
    ["auto-review", "user"], ["timeline-report", "user"], ["private-unrecognized", "user"],
    [undefined, "assistant"],
  ]) await send(purpose, role);
  const entries = adapter.recentStreams();
  assert.equal(calls, 8);
  assert.deepEqual(entries.map(x => x.purpose), [
    "chat", "tool-followup", "compaction", "session-title", "auto-review", "timeline-report", "other", "other",
  ]);
  assert.ok(entries.every(x => Number.isSafeInteger(x.startedAt) && x.startedAt >= begin && x.startedAt <= x.at));
  assert.ok(!JSON.stringify(entries).includes("private"));
  base = "https://after.invalid";
  assert.deepEqual(adapter.recentStreams(), []);
  await send(undefined);
  assert.equal(adapter.recentStreams().length, 1);
  account.epoch++;
  assert.deepEqual(adapter.recentStreams(), []);
});

test("a site change during credential resolution prevents transport", async () => {
  let base = "https://before.invalid";
  const adapter = new Adapter({
    apiBase: () => base,
    session: () => ({ requireApiKey: async () => { base = "https://after.invalid"; return "old"; } }),
  });
  adapter.service = { routes: () => assert.fail("no transport after a site change") };
  await assert.rejects(adapter.stream({ model: "abc", messages: [] }).next(), { code: "account_changed" });
});

test("registration requires affirmative consent even when called outside the panel", async () => {
  const { loginOrRegister } = await import("../lib/sub2api/auth.js");
  const { Sub2ApiError } = await import("../lib/util.js");
  let attempts = 0;
  const api = {
    login: async () => { throw new Sub2ApiError("Invalid credentials", { status: 401 }); },
    register: async () => { attempts++; return { access_token: "fixture" }; },
  };
  await assert.rejects(loginOrRegister({ api, email: "sample@example.org", password: "wrong" }), { code: "wrong_password" });
  assert.equal(attempts, 0);
  assert.equal((await loginOrRegister({ api, allowRegister: true })).mode, "register");
  assert.equal(attempts, 1);
});

test("diagnostic errors do not reflect signed URLs, cookies, passwords or keys", async () => {
  const { redactSecrets } = await import("../lib/util.js");
  const { plainText } = await import("../lib/adapter.js");
  const samples = [
    'https://example.org/checkout/PC1?expires=2&token=private-value',
    'new_api_refresh=private-value; HttpOnly', 'Bearer private-value',
    'sk-private-value', 'password=private-value', 'https://id:private-value@site.test',
    JSON.stringify({ access_token: "private-value", password: 'quote" private-value' }),
    JSON.stringify({ accessToken: "private-value", refreshToken: "private-value", newPassword: "private-value",
      apiKey: "private-value", redeemCode: "private-value", expectedViewId: "private-value" }),
    'X-API-Key: private-value', 'X-DSH-Account-View: private-value', 'Cookie: session=private-value; other=private-value',
    'https://example.org/checkout/PC1?sign=private-value&sig=private-value&apiKey=private-value',
    'refreshToken=private-value&newPassword=private-value&redeemCode=private-value',
    'Authorization: Basic private-value', 'Set-Cookie: session=private-value; Path=/; HttpOnly',
    'accessToken: private-value', '{"refreshToken":"private-value',
    'password="several words private-value"', 'api_key=private-value',

  ];
  for (const sample of samples) {
    assert.doesNotMatch(redactSecrets(sample), /private-value/);
    assert.doesNotMatch(plainText(sample), /private-value/);
  }
});

test("background catalogue checks back off after denials, without blocking a manual refresh", async () => {
  let n = 0;
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const catalog = new ModelCatalog({
    apiKey: async () => "synthetic",
    api: { gatewayModels: async () => { n++; throw new Error("offline"); } },
  });
  assert.equal(catalog.backgroundDue, true);
  for (const [status, delay] of [[401, 3600], [403, 3600], [429, 300], [503, 30]]) {
    catalog.lastError = { status, at: Date.now() - (delay - 2) * 1000 };
    assert.equal(catalog.backgroundDue, false);
    catalog.lastError.at -= 3000;
    assert.equal(catalog.backgroundDue, true);
  }
  catalog.lastError = { code: "INSUFFICIENT_BALANCE", at: Date.now() };
  assert.equal(catalog.backgroundDue, false);
  await assert.rejects(catalog.refresh(), /offline/);
  assert.equal(n, 1);
});

test("a single profile can keep a legacy site session without borrowing another site's cache", async (t) => {
  const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { legacySiteMatches } = await import("../lib/config.js");
  const dir = await mkdtemp(join(tmpdir(), "s2a-site-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cfg = { modelsCachePath: join(dir, "models-web.json"), sharedModelsCachePath: join(dir, "models.json") };
  const own = "https://relay.example.org";
  await mkdir(join(dir, "profiles", "web"), { recursive: true });
  assert.equal(await legacySiteMatches(cfg, "web", own), false);
  await writeFile(cfg.sharedModelsCachePath, JSON.stringify({ base: own }));
  assert.equal(await legacySiteMatches(cfg, "web", own), true);
  assert.equal(await legacySiteMatches(cfg, "web", "https://sub.svpai.net"), false);
  assert.equal(await legacySiteMatches(cfg, "private", own), false);
  await mkdir(join(dir, "profiles", "other"));
  assert.equal(await legacySiteMatches(cfg, "web", own), false);
  await writeFile(cfg.modelsCachePath, JSON.stringify({ base: "https://sub.pscly.cc/v1" }));
  assert.equal(await legacySiteMatches(cfg, "web", "https://sub.svpai.net"), true);
  assert.equal(await legacySiteMatches(cfg, "web", own), false);
});

test("a mismatched gateway cannot consume a legacy session before its owner upgrades", async () => {
  const shared = credentials();
  const legacy = fixture(shared, "");
  await legacy.store.write(legacy.account);
  // Earlier releases persisted a grant without the new site marker.
  const record = [...shared._records.values()].find(row => row.kind === "grant");
  delete record.payload.siteBase;
  const wrong = fixture(shared, "foreign");
  wrong.store.deps.acceptLegacySite = async () => false;
  assert.equal(await wrong.store.read(), undefined);
  assert.equal(await wrong.store.apiKey(), undefined);
  const right = fixture(shared, "original");
  right.store.deps.acceptLegacySite = async () => true;
  assert.equal((await right.store.read()).email, legacy.account.email);
});

test("micro-debits remain visible on either side of a whole unit", () => {
  assert.equal(formatCredit(0.99987094), "0.99987094 额度");
  assert.equal(formatCredit(0.0001290645), "0.0001290645 额度");
  assert.equal(formatCredit(-0.0001290645), "-0.0001290645 额度");
  assert.equal(formatCredit(1000.001), "1000.001 额度");
  assert.equal(formatCredit(0.1 + 0.2), "0.30 额度");
  assert.equal(formatCredit(-0), "0.00 额度");
  assert.match(formatCredit(1e-14), /1(?:\.0+)?e-14 额度/);
});

test("an explicit registration neither consumes a login attempt nor silently switches accounts", async () => {
  const { loginOrRegister } = await import("../lib/sub2api/auth.js");
  const { Sub2ApiError } = await import("../lib/util.js");
  const calls = [];
  const input = {
    email: "sample@example.org", password: "fixture-password", allowRegister: true,
    api: {
      login: async () => { calls.push("login"); return { access_token: "existing" }; },
      register: async () => { calls.push("register"); return { access_token: "new" }; },
    },
  };
  assert.equal((await loginOrRegister(input)).mode, "register");
  assert.deepEqual(calls, ["register"]);
  for (const [status, message, code] of [
    [400, "email already exists", "email_taken"],
    [409, "该邮箱已注册", "email_taken"],
    [503, "backend error validating username", "server_error"],
    [400, "username already exists", "username_taken"],
  ]) {
    const attempts = [];
    const api = {
      ...input.api,
      register: async () => {
        attempts.push("register");
        throw new Sub2ApiError(message, { status, code: "server_error" });
      },
    };
    await assert.rejects(loginOrRegister({ ...input, api }), { code });
    assert.deepEqual(attempts, ["register"]);
  }
  const names = [];
  const api = { ...input.api, register: async ({ username }) => {
    names.push(username);
    if (!username) throw new Sub2ApiError("Username is required", { status: 422 });
    return { access_token: "new" };
  } };
  assert.equal((await loginOrRegister({ ...input, api })).mode, "register");
  assert.deepEqual(names, [undefined, "sample"]);
  const checkSite = () => { throw new Sub2ApiError("changed", { code: "site_changed", status: 409 }); };
  await assert.rejects(loginOrRegister({ ...input, api, checkSite }), { code: "site_changed" });
  assert.deepEqual(names, [undefined, "sample", undefined]);
  assert.deepEqual(calls, ["register"]);
});

test("only an explicitly enabled model plaza is advertised, site verification stays on the website", async () => {
  const { readPublicPolicy } = await import("../lib/sub2api/password.js");
  const settings = async data => readPublicPolicy({ publicSettings: async () => data });
  for (const model_plaza_enabled of [undefined, false, "false", 1, "true"]) {
    assert.equal((await settings({ model_plaza_enabled })).modelPlazaEnabled, false);
  }
  assert.equal((await settings({ model_plaza_enabled: true })).modelPlazaEnabled, true);
  for (const flag of ["turnstile_enabled","email_verify_enabled","invitation_code_enabled","login_agreement_enabled"]) {
    assert.equal((await settings({ [flag]: true })).requiresWebRegistration, true);
  }
});

test("a transport error never replays registration on the successor domain", async () => {
  const { Sub2ApiApi } = await import("../lib/sub2api/api.js");
  const calls = [];
  const api = new Sub2ApiApi({
    apiBase: () => "https://sub.pscly.cc",
    timeoutMs: () => 1000,
    fetchImpl: async url => { calls.push(new URL(url).hostname); throw new Error("fetch failed"); },
  });
  await assert.rejects(api.register({ email: "sample@example.org", password: "fixture" }));
  assert.deepEqual(calls, ["sub.pscly.cc"]);
});

import { PanelStore } from "../lib/panel-store.js";

test("only a positive safe integer can confer key ownership, even after restart", async (t) => {
  const { writeFile } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "dsh-key-ownership-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = () => join(home, "panel.json");
  const open = async () => {
    const store = new PanelStore({ path });
    await store.load();
    return store;
  };
  for (const invalid of [null, false, true, 0, -4, 1.5, "7", "", 2 ** 53, undefined]) {
    await writeFile(path(), JSON.stringify({ managedKeyId: invalid, visible: ["keep-me"] }));
    const store = await open();
    assert.equal(store.managedKeyId(), undefined);
    await store.setManagedKeyId(7);
    assert.equal((await open()).managedKeyId(), 7);
    // A new credential without a usable id cannot inherit the previous one's ownership.
    await store.setManagedKeyId(invalid);
    assert.equal(store.managedKeyId(), undefined);
    const fresh = await open();
    assert.equal(fresh.managedKeyId(), undefined);
    assert.deepEqual(fresh.visible(), ["keep-me"]);
  }
});

test("sub2api key retirement follows credential persistence and a distinct, valid id", async () => {
  for (const [previous, next, broken, expected] of [
    [7, 9, false, ["save", "record:9", "delete:7"]],
    [7, 9, true, ["save"]],
    [7, 7, false, ["save", "record:7"]],
    [7, null, false, ["save", "forget"]],
    [0, 9, false, ["save", "record:9"]],
    [7, -1, false, ["save", "forget"]],
  ]) {
    const events = [];
    const result = await provisionAccount({
      api: {
        profile: async () => ({}), groups: async () => [{ id: 7 }],
        listKeys: async () => ({ items: [{ id: previous, name: "dsh", key: "sk-old", group_id: null }] }),
        createKey: async () => ({ id: next, key: "sk-new", group_id: 7 }),
        deleteKey: async (_, id) => events.push("delete:" + id),
      },
      saveApiKey: async () => { events.push("save"); if (broken) throw new Error("write rejected"); },
      managedKeyId: () => previous,
      recordManagedKey: async (id) => events.push("record:" + id),
      clearManagedKeyId: async () => events.push("forget"),
      refreshCatalog: async () => 0, accessToken: "test", keyName: "dsh",
    });
    assert.equal(result.ready, !broken);
    assert.deepEqual(events, expected);
  }
});

test("copy never reveals the API credential, including a denied clipboard", async () => {
  const { runInNewContext } = await import("node:vm");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const example = "sk-synthetic-do-not-show";
  for (const denied of [false, true]) {
    let definition;
    let writes = 0;
    const controls = new Map();
    const effects = [];
    const timers = [];
    const updates = [];
    const react = {
      Component: class {},
      createElement(type, props, ...children) {
        if (props?.["aria-label"]) controls.set(props["aria-label"], props);
        return { type, props, children };
      },
      useState: (initial) => [typeof initial === "function" ? initial() : initial, (value) => updates.push(value)],
      useEffect: (fn) => effects.push(fn),
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useRef: (current) => ({ current }),
    };
    const window = { __ModuleLoader__: { load: (module) => { definition = module; } } };
    runInNewContext(client, {
      window, console, URL, AbortController,
      navigator: { clipboard: { writeText: async (value) => {
        assert.equal(value, example);
        writes++;
        if (denied) throw new Error("clipboard denied");
      } } },
      setTimeout: (fn, ms) => timers.push({ fn, ms }),
      clearTimeout() {},
    });
    const ui = definition.factory(() => react);
    const tree = ui.AccountKeyTab({
      state: { userId: 1, user: { id: 1 }, hasKey: true, keyMasked: "sk-sy…how", apiBase: "https://example.org" },
      pending: {}, steps: [], onReveal: async () => ({ key: example }),
    });
    for (const effect of effects) effect();
    assert(!JSON.stringify(tree).includes(example));
    const copy = controls.get("复制 API 密钥");
    assert(copy && !copy.disabled);
    await copy.onClick();
    assert.equal(writes, 1);
    assert(!JSON.stringify(updates).includes(example), "no state update contains the secret after copy");
    const eye = controls.get("显示 API 密钥");
    assert(eye && !eye.disabled);
    await eye.onClick();
    assert(JSON.stringify(updates).includes(example), "only explicit disclosure shows the key");
    const timer = timers.find((item) => item.ms === 8000);
    assert(timer, "explicit disclosure must expire after eight seconds");
    const mark = updates.length;
    timer.fn();
    assert(updates.length > mark && !JSON.stringify(updates.slice(mark)).includes(example));
  }
});

test("sign-out uses the current refresh grant in one JSON POST, never in the URL or response", async () => {
  const shared = credentials();
  const { store, account } = fixture(shared);
  let requests = 0;
  const calls = [];
  const gateway = new Sub2ApiApi({
    apiBase: store.deps.apiBase, timeoutMs: () => 1_000,
    fetchImpl: async (url, opts) => {
      requests++;
      calls.push([url, opts.method, opts.redirect, opts.headers.Authorization, JSON.parse(opts.body)]);
      return Response.json({ code: 0, data: { message: "ok" } });
    },
  });
  store.deps.api = gateway;
  await store.write({ ...account, expiresAt: 1, refreshToken: "synthetic-grant" });
  await store.setApiKey("sk-first");
  assert.equal(await store.signOut(), "acknowledged");
  assert.equal(requests, 1);
  assert.deepEqual(calls, [["https://one.example.org/api/v1/auth/logout", "POST", "error", "Bearer t", { refresh_token: "synthetic-grant" }]]);
  assert.equal(await store.read(), undefined);
  assert.equal(await store.apiKey(), undefined);
  assert.equal(await store.signOut(), "none");
  assert.equal(requests, 1);
});

test("a 502 on logout must not undo local sign-out or claim remote confirmation", async () => {
  const shared = credentials();
  const { store, account } = fixture(shared);
  await store.write({ ...account, refreshToken: "synthetic" });
  await store.setApiKey("sk-first");
  let attempts = 0;
  store.deps.api.logout = async () => {
    attempts++;
    assert.equal(await store.read(), undefined);
    throw new Error("upstream response unavailable");
  };
  assert.equal(await store.signOut(), "unconfirmed");
  assert.equal(attempts, 1);
  const reloaded = fixture(shared).store;
  assert.equal(await reloaded.read(), undefined);
  assert.equal(await reloaded.apiKey(), undefined);
});

test("rotating concurrently with sign-out revokes the replacement, never restores it", async () => {
  const { store, account } = fixture(credentials());
  const fresh = Promise.withResolvers();
  const revoked = [];
  store.deps.api.refresh = () => fresh.promise;
  store.deps.api.logout = async (access, grant) => { revoked.push([access, grant]);return { message: "ok" }; };
  await store.write({ ...account, refreshToken: "old-grant", expiresAt: 1 });
  const reading = assert.rejects(store.accessToken(), { code: "not_logged_in" });
  await new Promise((resolve) => setImmediate(resolve));
  const done = store.signOut();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await store.read(), undefined);
  fresh.resolve({ access_token: "next-access", refresh_token: "next-grant" });
  await reading;
  assert.equal(await done, "acknowledged");
  assert.deepEqual(revoked, [["next-access", "next-grant"]]);
  assert.equal(await store.read(), undefined);
});

test("a moved site does not receive the last site's logout credentials", async () => {
  let url = "https://one.example.org";
  const { store, account } = fixture(credentials(), "web", () => url);
  await store.write({ ...account, refreshToken: "synthetic" });
  const calls = [];
  store.deps.api.logout = async (...args) => { calls.push(args); };
  url = "https://other.example.org";
  assert.equal(await store.signOut(), "unconfirmed");
  assert.deepEqual(calls, []);
  const gateway = new Sub2ApiApi({ apiBase: () => url, timeoutMs: () => 500, fetchImpl: async (...args) => { calls.push(args); } });
  await assert.rejects(gateway.logout("access", "grant", "https://one.example.org"), { code: "site_changed" });
  assert.deepEqual(calls, []);
});

test("the site rejects renewal of a signed-out test profile while its account remains available", async (t) => {
  const { startFakeSub2Api } = await import("./fake-world.mjs");
  const server = startFakeSub2Api({});
  const base = await server.listen();
  t.after(() => server.close());
  const api = new Sub2ApiApi({ apiBase: () => base, timeoutMs: () => 2000 });
  const email = "logout@example.org";
  const password = "synthetic-only-123";
  const auth = await api.register({ email, password });
  const { store } = fixture(credentials(), "web", () => base);
  store.deps.api = api;
  await store.write({ accessToken: auth.access_token, refreshToken: auth.refresh_token, user: auth.user, email });
  assert.equal(await store.signOut(), "acknowledged");
  await assert.rejects(api.refresh(auth.refresh_token), { status: 401 });
  assert.equal((await api.login(email, password)).user.id, auth.user.id);
});

test("no renewal when the site changes while reading the account", async () => {
  let site = "https://one.example.org";
  const { store, account } = fixture(credentials(), "web", () => site);
  await store.write({ ...account, expiresAt: 1, refreshToken: "test-grant" });
  let rotations = 0;
  store.deps.api.refresh = async () => { rotations++; return { access_token: "old-rotation", refresh_token: "old-next" }; };
  const read = store.read.bind(store);
  store.read = async () => {
    const stored = await read();
    site = "https://other.example.org";
    return stored;
  };
  const result = await Promise.allSettled([store.accessToken()]);
  assert.equal(rotations, 0);
  assert.equal(result[0].status, "rejected");
  site = "https://one.example.org";
  assert.equal((await read()).accessToken, account.accessToken);
});

test("explicit login wins over an older rotation for the same account", async () => {
  const { Sub2ApiError } = await import("../lib/util.js");
  for (const denied of [false, true]) {
    const { store, account } = fixture(credentials());
    const reply = Promise.withResolvers();
    const started = Promise.withResolvers();
    store.deps.api.refresh = () => { started.resolve(); return reply.promise; };
    await store.write({ ...account, expiresAt: 1, refreshToken: "test-grant" });
    const pending = Promise.allSettled([store.accessToken()]);
    await started.promise;
    await store.write({ ...account, accessToken: "signed-in-again" }, { login: true });
    if (denied) reply.reject(new Sub2ApiError("expired", { status: 401 }));
    else reply.resolve({ access_token: "old-rotation", refresh_token: "old-next" });
    const [old] = await pending;
    assert.equal((await store.read())?.accessToken, "signed-in-again");
    assert.equal(old.status, "rejected");
  }
});

test("simultaneous reads without a cached argument share one renewal", async () => {
  const { store, account } = fixture(credentials());
  await store.write({ ...account, refreshToken: "synthetic", expiresAt: 1 });
  let count = 0;
  store.deps.api.refresh = async () => ({ access_token: "rotated-" + ++count });
  assert.deepEqual(await Promise.all([store.refresh(), store.refresh()]), ["rotated-1", "rotated-1"]);
  assert.equal(count, 1);
});

test("sidebar waits for initial DSH sessions even when the public snapshot has no state field", async () => {
  const { runInNewContext } = await import("node:vm");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  for (const [snapshot, disabled] of [
    [{ phase: "pending" }, true], // DSH 0.3 exposes phase but not the private manager's state.
    [{ phase: "pending", state: "loading" }, true],
    [{ phase: "ready" }, false],
    [{ phase: "pending", state: "error" }, false],
    [{}, false],
    [null, false],
  ]) {
    let definition;
    const react = {
      Component: class {},
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: init => [typeof init === "function" ? init() : init, () => {}],
      useEffect() {},
    };
    const window = { __ModuleLoader__: { load: module => { definition = module; } } };
    runInNewContext(client, { window, console, URL, AbortController });
    const ui = definition.factory(() => react);
    const list = { getSnapshot: () => snapshot, subscribe: () => () => {} };
    ui.apply({ get: name => name === "sessions" ? { list } : null, slots: { inject() {}, register() {} }, effect() {} });
    ui.statusStore.state = { loggedIn: false, showSidebarQuota: true };
    const button = ui.SidebarCard();
    assert.equal(button.type, "button");
    assert.equal(!!button.props.disabled, disabled, JSON.stringify(snapshot));
    if (disabled) assert.equal(button.props["aria-busy"], "true");
    else assert.equal(typeof button.props.onClick, "function");
  }
});

test("identify the active key's billing group by the secret, never by name or list order", async () => {
  const { boundKeyGroup } = await import("../lib/sub2api/provision.js");
  const old = { name: "dsh", group_id: 21, key: "fake-secret-A", group: { id: 21, name: "用户-旧" } };
  const current = { name: "dsh", group_id: 33, key: "fake-secret-B", group: { id: 33, name: "-用户-" } };
  const find = (key, config, items = [old, current]) => boundKeyGroup({ items, total: items.length }, key, config);
  const site = { apiBase: "https://sub.svpai.net", keyGroup: "-用户-" };
  assert.deepEqual(find(current.key, site), { id: 33, name: "-用户-", mismatch: false });
  assert.deepEqual(find(old.key, site, [current, old]), { id: 21, name: "用户-旧", mismatch: true });
  assert.equal(find(current.key, { ...site, groupId: 21 }).mismatch, true);
  assert.equal(find(old.key, { ...site, keyGroup: 21 }).mismatch, false);
  assert.equal(find(old.key, {}).mismatch, false);
  assert.equal(find("unknown", site), null);
  assert.equal(find("masked***", site, [{ ...old, key: "masked***" }]), null);
  assert.equal(find(old.key, site, [old, old]), null);
  assert.equal(find(old.key, site, [{ ...old, group_id: null }]), null);
  assert.equal(find(old.key, site, [{ ...old, group_id: 33 }]), null);
  assert.equal(boundKeyGroup({ total: 2, items: [old] }, old.key, site), null);
});

test("a group hint cannot disclose arbitrary tenant labels or infer a missing group name", async () => {
  const { boundKeyGroup } = await import("../lib/sub2api/provision.js");
  const entry = { id: 123, key: "fake-secret", group_id: 7, group: { id: 7, name: "sensitive@example.org" } };
  const site = { apiBase: "https://sub.svpai.net", keyGroup: "-用户-" };
  const find = (group, config = site) => boundKeyGroup({ items: [{ ...entry, group }] }, entry.key, config);
  assert.deepEqual(find(entry.group), { id: 7, mismatch: true });
  assert.deepEqual(find(undefined), { id: 7, mismatch: false });
  assert.deepEqual(find({ id: 7, name: "-用户-" }, { apiBase: "https://other.invalid" }), { id: 7, mismatch: false });
  for (const bad of [false, -1, 1.2, "0x10", 0, "", "33", 1e30]) {
    assert.equal(boundKeyGroup({ items: [{ ...entry, group_id: bad }] }, entry.key, site), null);
  }
});

test("the exact gateway record and a family estimate have different provenance", async () => {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const { knownContextSource } = await import("../lib/sub2api/catalog.js");
  assert.equal(knownContextSource("glm-5.3"), "measured");
  assert.equal(knownContextSource("glm-5.3-flash-poxian"), "family");
  assert.equal(knownContextSource("glm-5.30"), undefined);
  const catalog = new ModelCatalog({ apiBase: () => "https://sub.svpai.net/v1", contextWindow: () => undefined });
  for (const id of ["deepseek-flash", "DEEPSEEK-FLASH", "deepseek/deepseek-v4.1-flash", "glm-5.3"]) {
    assert.deepEqual(catalog.resolveContext({ id }), { contextWindow: 1048576, contextSource: "known" }, id);
  }
  for (const id of ["deepseek-flash-poxian", "deepseek-flash-poxian-thinking", "glm-5.3-flash-poxian",
    "deepseek/deepseek-flash-poxian", "deepseek-flash-202612", "other/deepseek-flash"]) {
    assert.deepEqual(catalog.resolveContext({ id }), { contextWindow: 1048576, contextSource: "registry" }, id);
  }
  for (const id of ["not-deepseek-v4.1-flash", "deepseek-flashback", "deepseek-flash2", "glm-5.30",
    "deepseek-v4.1-flashcard", "owner/our-deepseek-flash", "empty", "constructor", "__proto__"]) {
    assert.equal(catalog.resolveContext({ id }).contextSource, "default", id);
  }
});

test("upstream, configuration, manual and legacy context records precede family estimates without any model call", async () => {
  const { ModelCatalog } = await import("../lib/sub2api/catalog.js");
  const id = "deepseek-flash-poxian";
  let calls = 0;
  const api = new Proxy({}, { get() { calls++; throw new Error("capacity is a local lookup"); } });
  const resolve = (options, contextWindow) => new ModelCatalog({
    api, apiBase: () => "https://sub.svpai.net", contextWindow: () => undefined, ...options,
  }).resolveContext({ id, contextWindow });
  const historical = { contextOverride: () => 65536, measuredContext: () => true };
  assert.deepEqual(resolve(historical), { contextWindow: 65536, contextSource: "measured" });
  assert.deepEqual(resolve(historical, 32768), { contextWindow: 32768, contextSource: "upstream" });
  assert.deepEqual(resolve({ contextOverride: () => 8192 }, 32768), { contextWindow: 8192, contextSource: "panel" });
  assert.deepEqual(resolve({ contextWindow: () => 16384, ...historical }, 32768),
    { contextWindow: 16384, contextSource: "config" });
  assert.equal(calls, 0);
});

test("named group adoption recovers only the configured group, regardless of listing order", async () => {
  const old = { id: 1, key: "sk-previous", name: "dsh", group_id: 21 };
  const next = { id: 2, key: "sk-current", name: "dsh", group_id: 33 };
  const visible = [{ id: 21, name: "previous" }, { id: 33, name: "current" }];
  for (const [keys, groups, expected] of [
    [[old, next], visible, next.key],
    [[next, old], visible, next.key],
    [[old], visible, undefined],
    [[old, next], [], undefined],
    [[old, next], [...visible, { id: 35, name: "current" }], undefined],
    [[old, next], [{ id: 33, name: "current", status: "disabled" }], undefined],
    [[old, next], null, undefined],
  ]) {
    const { store, account, setKeys } = fixture(credentials());
    store.deps.groupName = () => "current";
    store.deps.api.groups = async () => { if (!groups) throw new Error("offline"); return groups; };
    setKeys(keys);
    await store.write(account);
    assert.equal(await store.apiKey(), expected);
  }
});

test("named credential recovery leaves a working user key in place", async () => {
  const { store, account } = fixture(credentials());
  store.deps.groupName = () => "new";
  let reads = 0;
  store.deps.api.groups = async () => { reads++; return [{ id: 33, name: "new" }]; };
  await store.write(account);
  await store.setApiKey("sk-previous");
  assert.equal(await store.apiKey(), "sk-previous");
  assert.equal(reads, 0);
});

test("a slow adoption cannot overwrite an explicit key replacement on the same account", async () => {
  const { store, account, setKeys } = fixture(credentials());
  await store.write(account);
  let finish;
  setKeys(new Promise(resolve => { finish = resolve; }));
  const pending = store.apiKey();
  await new Promise(resolve => setImmediate(resolve));
  await store.setApiKey("sk-selected");
  finish([{ name: "dsh", key: "sk-stale", group_id: 21 }]);
  assert.notEqual(await pending, "sk-stale");
  assert.equal(await store.apiKey(), "sk-selected");
});

test("wrong target returned during provisioning cannot replace or delete a prior credential", async () => {
  for (const previous of [null, 21, undefined]) {
    let mutations = 0;
    const forbidden = async () => { mutations++; };
    const result = await provisionAccount({
      api: {
        profile: async () => ({}), groups: async () => [{ id: 33, name: "new" }],
        listKeys: async () => ({ items: previous === undefined ? [] : [{ id: 1, name: "dsh", key: "sk-old", group_id: previous }] }),
        createKey: async () => ({ id: 2, key: "sk-not-requested", group_id: 12 }),
        deleteKey: forbidden,
      },
      saveApiKey: forbidden, managedKeyId: () => 1, recordManagedKey: forbidden, refreshCatalog: forbidden,
      accessToken: "test", keyName: "dsh", keyGroup: "new",
    });
    assert.equal(result.ready, false);
    assert.equal(mutations, 0);
  }
});

test("named group default for a direct public install matches the bundle without overriding opt-outs", () => {
  for (const apiBase of [undefined, "https://sub.svpai.net", "https://sub.svpai.net/"]) {
    assert.equal(resolveConfig({ apiBase }).keyGroup, "-用户-");
    assert.equal(resolveConfig({ apiBase, keyGroup: "other" }).keyGroup, "other");
    assert.equal(resolveConfig({ apiBase, keyGroup: 21 }).keyGroup, 21);
    assert.equal(resolveConfig({ apiBase, keyGroup: "" }).keyGroup, undefined);
    assert.equal(resolveConfig({ apiBase, keyGroup: { get: () => "" } }).keyGroup, undefined);
    assert.equal(resolveConfig({ apiBase, groupId: 21 }).groupId, 21);
  }
  for (const apiBase of ["https://sub.svpai.net/other", "https://other.example.org", "https://sub.svpai.net.example.org"]) {
    assert.equal(resolveConfig({ apiBase }).keyGroup, undefined);
  }
});

test("named group provisioning refuses to duplicate a masked target alongside a readable older key", async () => {
  for (const hidden of [
    { group_id: 33, key: "sk-****" }, { group_id: 33, key: "sk-old", status: "disabled" },
    { group_id: 33, key: "sk-contradiction", group: { id: 21 } },
  ]) {
    let mutations = 0;
    const forbidden = async () => { mutations++; };
    const result = await provisionAccount({
      api: {
        profile: async () => ({}), groups: async () => [{ id: 33, name: "target" }],
        listKeys: async () => ({ items: [
          { id: 1, name: "dsh", key: "sk-previous", group_id: 21 },
          { id: 2, name: "dsh", ...hidden },
        ] }),
        createKey: forbidden, deleteKey: forbidden,
      },
      saveApiKey: forbidden, recordManagedKey: forbidden, refreshCatalog: forbidden,
      accessToken: "test", keyName: "dsh", keyGroup: "target",
    });
    assert.equal(mutations, 0);
    assert.equal(result.ready, false);
  }
});

test("key replacement during preparation prevents starting a call with the superseded credential", async () => {
  const account = { epoch: 4, keyRevision: 0, requireApiKey: async () => { account.keyRevision++; return "fixture"; } };
  const adapter = new Adapter({ session: () => account });
  let sent = 0;
  adapter.service = {
    routes: () => [{ models: [{ id: "old" }] }],
    async *stream() { sent++; yield { type: "finish", reason: { kind: "stop" } }; },
  };
  await assert.rejects(adapter.stream({ model: "old", messages: [] }).next(), { code: "account_changed" });
  assert.equal(sent, 0);
});


test("billing checks use the public group hint without adding requests or exposing private labels", async () => {
  const calls = [];
  let base = "https://sub.svpai.net";
  let group = "用户-旧";
  const gateway = new Sub2ApiApi({
    apiBase: () => base, timeoutMs: () => 5000,
    fetchImpl: async (url, init) => {
      calls.push(String(url));
      assert.equal(init.method ?? "GET", "GET");
      return Response.json({ effective_rate_multiplier: 6.67, group_name: group, group_description: "private" });
    },
  });
  assert.deepEqual(await gateway.billingRate("fixture"), { rateMultiplier: 6.67, groupLabel: "用户-旧" });
  group = "private-note";
  assert.deepEqual(await gateway.billingRate("fixture"), { rateMultiplier: 6.67 });
  base = "https://elsewhere.example";
  group = "-用户-";
  assert.deepEqual(await gateway.billingRate("fixture"), { rateMultiplier: 6.67 });
  assert.deepEqual(calls, [
    "https://sub.svpai.net/v1/sub2api/billing?include=group",
    "https://sub.svpai.net/v1/sub2api/billing?include=group",
    "https://elsewhere.example/v1/sub2api/billing",
  ]);
});

test("a group-bound cache survives restart but cannot be restored by a late response after a move", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "catalog-move-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "directory.json");
  let answer = { data: [{ id: "old-only" }] };
  const config = {
    api: { gatewayModels: () => answer }, apiBase: () => "https://sub.svpai.net",
    apiKey: async () => "fixture", visibleModels: () => [], cachePath: () => file,
  };
  const first = new ModelCatalog(config);
  await first.load();
  first.bindGroup(21, "用户-旧");
  await first.refresh();
  const next = new ModelCatalog(config);
  await next.load();
  assert.equal(next.groupId, 21);
  assert.equal(next.groupLabel, "用户-旧");
  assert.equal(next.bindGroup(21), false);
  assert.equal(next.bindGroup(undefined, "private"), false);
  assert.equal(next.models[0].id, "old-only");
  const hold = Promise.withResolvers();
  answer = hold.promise;
  const prior = next.refresh("fixture");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(next.bindGroup(undefined, "-用户-"), true);
  assert.equal(next.groupId, undefined, "a display name does not establish an id");
  assert.equal(next.models.length, 0);
  assert.equal(next.bindGroup(33), false);
  answer = { data: [{ id: "new-only" }] };
  await next.refresh();
  hold.resolve({ data: [{ id: "late-old" }] });
  await prior;
  const saved = await readFile(file, "utf8");
  assert(!/private|fixture|old-only|late-old/.test(saved));
  assert.equal(JSON.parse(saved).groupId, 33);
  assert.deepEqual(next.models.map(m => m.id), ["new-only"]);
  await next.reset();
  assert.equal(next.groupId, undefined);
  assert.equal(next.groupLabel, undefined);
});

test("a pre-binding disk cache is checked once before the first confirmed group is used", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "catalog-unscoped-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = {
    api: { gatewayModels: async () => ({ data: [{ id: "cached" }] }) },
    apiBase: () => "https://elsewhere.example", apiKey: async () => "fixture",
    visibleModels: () => [], cachePath: () => join(home, "models.json"),
  };
  await new ModelCatalog(config).refresh();
  const next = new ModelCatalog(config);
  await next.load();
  assert.equal(next.models.length, 1);
  assert.equal(next.bindGroup(NaN, "-用户-"), false, "no inference from names at a private gateway");
  assert.equal(next.bindGroup(21), true);
  assert.equal(next.models.length, 0);
  await next.refresh();
  assert.equal(next.bindGroup(21), false);
  assert.equal(next.models.length, 1);
});

test("catalogue refusals do not claim an inference occurred or steer the user straight to key rotation", async () => {
  const { readableMessage } = await import("../lib/util.js");
  const balance = readableMessage({ error: { message: "Insufficient account balance" } }, 403);
  assert.match(balance, /余额不足/);
  assert.doesNotMatch(balance, /本次模型调用|已经扣/);
  for (const err of ["API_KEY_REQUIRED", { error: { message: "API_KEY_REQUIRED" } }, { code: "INVALID_API_KEY" }]) {
    const msg = readableMessage(err, 401);
    assert.match(msg, /密钥与账户.*核对分组和权限.*确认密钥失效后再重建/);
    assert.doesNotMatch(msg, /API_KEY|充值/);
  }
});

test("a login, key or site change stops late chunks without a second attempt", async () => {
  for (const changed of ["epoch", "keyRevision", "site"]) {
    const account = { epoch: 1, keyRevision: 1, requireApiKey: async () => "fixture" };
    let base = "https://one.example", sent = 0, closed = 0;
    const adapter = new Adapter({ session: () => account, apiBase: () => base, transportRetries: () => 1 });
    adapter.service = {
      routes: () => [{ models: [{ id: "old" }] }],
      async *stream() {
        sent++;
        try {
          yield { type: "text-delta", text: "first" };
          yield { type: "text-delta", text: "private-late" };
          yield { type: "finish", reason: { kind: "stop" } };
        } finally { closed++; }
      },
    };
    const stream = adapter.stream({ model: "old", messages: [] });
    assert.equal((await stream.next()).value.text, "first");
    if (changed === "site") base = "https://two.example";
    else account[changed]++;
    await assert.rejects(stream.next(), (error) => {
      assert.ok(error instanceof HarnessError, "DSH must retain the reason for stopping the old turn");
      assert.equal(error.code, "account_changed");
      assert.match(error.message, /核对用量/);
      return true;
    });
    assert.deepEqual([sent, closed], [1, 1]);
    assert.deepEqual(adapter.recentStreams(), []);
  }
});

test("automatic credential recovery and catalogue fallback only log the event", async () => {
  const logs = [];
  const logger = { info: text => logs.push(text), warn: text => logs.push(text) };
  const { store, account } = fixture(credentials(), "private-profile");
  store.deps.logger = logger;
  await store.write(account);
  await store.apiKey();
  assert.equal(logs.length, 1);
  const fail = async () => { throw new Error("private-gateway-echo"); };
  const catalog = new ModelCatalog({
    apiKey: async () => "synthetic", api: { gatewayModels: fail }, logger, cachePath: () => "",
  });
  assert.equal(await catalog.ensureFresh(), 0);
  assert.equal(logs.length, 2);
  const result = await provisionAccount({
    logger, keyName: "dsh", accessToken: "test",
    api: { profile: async () => ({}), groups: async () => [{ id: 2 }],
      listKeys: async () => ({ items: [{ id: 1, name: "dsh", key: "sk-first", group_id: 2 }] }) },
    saveApiKey: fail, refreshCatalog: async () => 0,
  });
  assert.equal(result.ready, false);
  assert.equal(logs.length, 3);
  assert.doesNotMatch(logs.join("\n"), /private-|sk-first/);
});

test("a DSH turn cannot send its tool result through a later account, key or site", async () => {
  for (const changed of ["epoch", "keyRevision", "site"]) {
    let base = "https://one.example", sent = 0, reads = 0;
    const account = { epoch: 1, keyRevision: 1, requireApiKey: async () => { reads++; return "fixture"; } };
    const adapter = new Adapter({ session: () => account, apiBase: () => base, transportRetries: () => 1 });
    adapter.service = {
      routes: () => [{ models: [{ id: "sample" }] }],
      async *stream() { sent++; yield { type: "finish", reason: { kind: "stop" } }; },
    };
    const run = async (signal) => {
      const stream = adapter.stream({ sessionId: "synthetic", model: "sample", messages: [], signal });
      for await (const event of stream) assert.equal(event.type, "finish");
    };
    const first = new AbortController().signal;
    await run(first);
    await run(first);
    if (changed === "site") base = "https://two.example";
    else account[changed]++;
    await assert.rejects(run(first), (error) => {
      assert.ok(error instanceof HarnessError, "DSH must retain the reason for stopping the old turn");
      assert.equal(error.code, "account_changed");
      assert.match(error.message, /续答/);
      return true;
    });
    assert.deepEqual([reads, sent], [2, 2]);
    await run(new AbortController().signal);
    await assert.rejects(run(first), { code: "account_changed" });
    assert.deepEqual([reads, sent], [3, 3]);
  }
});

test("a conflicting newly created group is not requested again on the following sign-ins", async () => {
  for (const requested of [{ keyGroup: "target" }, { groupId: 33 }]) {
    const records = [{ id: 1, name: "dsh", key: "existing", group_id: 21, group: { id: 21 } }];
    let saved = 0, deleted = 0, reads = 0;
    const attempts = [];
    const api = {
      profile: async () => ({}), groups: async () => [{ id: 21, name: "previous" }, { id: 33, name: "target" }],
      listKeys: async () => ({ items: records.slice(), total: records.length }),
      async createKey(_, { name, groupId }) {
        attempts.push(groupId);
        const key = { name, id: records.length + 1, key: "conflicting", group_id: 21, group: { id: groupId } };
        records.push(key);
        return key;
      },
      deleteKey: async () => { deleted++; },
    };
    for (let i = 0; i < 3; i++) {
      const result = await provisionAccount({
        api, ...requested, keyName: "dsh", accessToken: "test",
        saveApiKey: async () => { saved++; }, recordManagedKey: async () => { saved++; },
        refreshCatalog: async () => { reads++; },
      });
      assert.equal(result.ready, false);
      if (i > 0) assert.match(result.steps.find(s => s.id === "key")?.error ?? "", /分组信息不一致.*未重复创建/);
    }
    assert.deepEqual(attempts, [33]);
    assert.equal(records.length, 2);
    assert.equal(saved + deleted + reads, 0);
  }
});

test("either group field can block duplicate creation without authorizing a mismatched key", () => {
  const old = { name: "dsh", id: 1, group_id: 21, key: "previous" };
  const target = { ...old, id: 3, key: "usable", group_id: 33, group: { id: 33 } };
  const prefer = { wantGroup: 33 };
  for (const bad of [
    { group_id: 21, group: { id: 33 } }, { group_id: 33, group: { id: 21 } },
    { group_id: null, group: { id: 33 } }, { group_id: "33" },
    { group_id: 21, group: { id: "0033" } }, { group_id: " 33 ", key: "****" },
  ]) {
    const ambiguous = { ...old, id: 2, ...bad };
    const items = [old, ambiguous];
    assert.equal(pickKey(items, "dsh", prefer), old);
    assert.equal(blockedTarget(items, "dsh", 33, old), true);
    assert.equal(blockedTarget([old, { ...ambiguous, name: "other" }], "dsh", 33, old), false);
    items.push(target);
    const valid = pickKey(items, "dsh", prefer);
    assert.equal(valid, target);
    assert.equal(blockedTarget(items, "dsh", 33, valid), false);
  }
  assert.equal(blockedTarget([old], "dsh", 33, old), false);
  assert.equal(blockedTarget([old], "dsh", undefined, old), false);
});

test("structured errors mask nested and JSON header values before reaching the panel", async () => {
  const { readEnvelope, redactSecrets } = await import("../lib/util.js");
  const marker = "OnlyForThisTest42";
  const headers = { "X-API-Key": marker, "X-DSH-Account-View": marker };
  for (const text of [
    JSON.stringify({ headers }),
    JSON.stringify({ headers: { "x-api-key": [marker], Cookie: ["sid=" + marker] } }),
    JSON.stringify({ cause: JSON.stringify({ access_token: marker }) }),
    JSON.stringify({ error: JSON.stringify({ reason: JSON.stringify({ password: marker }) }) }),
    "{'apiKey': '" + marker + "'}",
    "?api-key=" + marker + "&another=1",
  ]) {
    assert.ok(!redactSecrets(text).includes(marker));
    const reply = new Response(JSON.stringify({ code: "denied", message: text }), { status: 400 });
    await assert.rejects(readEnvelope(reply), (e) =>
      e.code === "denied" && e.status === 400 && !e.message.includes(marker));
  }
});

test("structured errors use machine codes and never copy a credential-bearing sentence as a code", async () => {
  const { readEnvelope } = await import("../lib/util.js");
  const marker = "OnlyForThisTest42";
  for (const status of [200, 401]) {
    const failure = (code) => readEnvelope(new Response(
      JSON.stringify({ success: false, code, message: "Request refused" }), { status }));
    for (const invalid of ["Bearer " + marker, "sk-" + marker, "/fake?sign=" + marker,
      JSON.stringify({ headers: { cookie: marker } }), "a".repeat(300)]) {
      await assert.rejects(failure(invalid), (e) =>
        e.code === "upstream" && !e.message.includes(marker) && e.status === status);
    }
    for (const expected of ["insufficient_quota", "AUTH.FAILED", "E-invalid-401", "code_007"]) {
      await assert.rejects(failure(expected), (e) => e.code === expected && e.status === status);
    }
  }
});

test("inconsistent key pages cannot authorize creating or choosing a key", async () => {
  let response;
  const gateway = new Sub2ApiApi({
    apiBase: () => "https://example.org", timeoutMs: () => 500,
    fetchImpl: async () => Response.json({ code: 0, data: response }),
  });
  const one = { id: 1, name: "custom" };
  for (const data of [
    { total: 2, items: [one, { id: "1", name: "dsh" }] },
    { total: 1, items: [one, { id: 2 }] },
    { total: 1, items: [{ id: true }] },
    { total: 1, items: [{ id: [2] }] },
    { total: "1", items: [{ id: "2e1" }] },
    { total: 1, page: 2, items: [one] },
    ...[-1, false, "", "  ", null, "1.4", [], 0.1].map((total) => ({ total, items: [] })),
  ]) {
    response = data;
    await assert.rejects(gateway.listKeys("test"), { code: "keys_unreadable" });
  }
  response = { page: "1", total: "1", items: [{ id: "12", name: "dsh" }] };
  assert.equal(Number((await gateway.listKeys("test")).items[0].id), 12);
  response = { items: [one] };
  assert.equal((await gateway.listKeys("test")).items.length, 1);
  response = { total: 0 };
  assert.equal((await gateway.listKeys("test")).items.length, 0);
});
