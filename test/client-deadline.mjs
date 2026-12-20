// Exercise the actual panel transport under a simulated clock. No network or real timers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function transportFixture() {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "async function call(path, options) {";
  assert.equal(source.split(entry).length, 2);
  const timers = new Map();
  const calls = [];
  let seq = 0;
  let hook;
  const window = { __ModuleLoader__: { load(value) { hook = value; } } };
  const load = new Function("window", "setTimeout", "clearTimeout", "fetch",
    source.replace(entry, "return call;\n    " + entry));
  let respond;
  load(window, (f, ms) => {
    timers.set(++seq, { f, ms });
    return seq;
  }, n => timers.delete(n), async (url, init) => {
    calls.push({ url, init });
    return respond(init.signal);
  });
  const call = hook.factory(() => ({}));
  return {
    call,
    configure(fn) { respond = fn; },
    timers,
    calls,
    get timerCount() { return seq; },
  };
}

test("forms carry the exact displayed login, including the signed-out screen", async () => {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "async function call(path, options) {";
  let hook;
  const window = { __ModuleLoader__: { load(value) { hook = value; } } };
  new Function("window", source.replace(entry, "return { expectedFence, checkoutFence, modelFence };\n    " + entry))(window);
  const forms = hook.factory(() => ({}));
  const state = { loggedIn: true, user: { id: 17 }, userId: 17, viewId: "current", groupRevision: 8,
    apiBase: "https://a.example", payBase: "https://pay.example" };
  for (const guard of Object.values(forms)) {
    const result = guard(state);
    assert.equal(result.expectedViewId, "current");
    assert.equal(result.expectedUserId, 17);
    assert.equal(result.expectedBase, state.apiBase);
    assert.equal(guard({ loggedIn: false, viewId: "guest" }).expectedViewId, "guest");
    assert.equal(guard({}).expectedViewId, undefined);
  }
  assert.equal(forms.checkoutFence(state).expectedPayBase, state.payBase);
  assert.equal(forms.modelFence(state).expectedGroupRevision, 8);
});

for (const blocked of ["headers", "body"]) {
  test("panel deadline while waiting for " + blocked + " releases the waiter exactly once", async () => {
    const t = await transportFixture();
    let ready;
    const entered = new Promise(resolve => { ready = resolve; });
    t.configure(signal => {
      const wait = () => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        ready();
      });
      return blocked === "headers" ? wait() : { status: 200, json: wait };
    });
    const result = t.call("/status", { timeoutMs: 321 });
    await entered;
    assert.equal(t.timers.size, 1, "deadline must be live until JSON is read");
    const [{ f, ms }] = t.timers.values();
    assert.equal(ms, 321);
    f();
    await assert.rejects(result, { code: "client_timeout" });
    assert.equal(t.calls[0].init.signal.aborted, true);
    assert.equal(t.calls.length, 1);
    assert.equal(t.timerCount, 1);
    assert.equal(t.timers.size, 0);
  });
}

test("panel releases its timer on success, malformed bodies, transport errors and stale views", async () => {
  const t = await transportFixture();
  for (const [status, body, code] of [
    [200, { ok: true, data: { viewId: "same", items: [] } }, "ok"],
    [200, { ok: true, data: { viewId: "another" } }, "account_changed"],
    [200, { ok: true, data: {} }, "account_changed"],
    [404, null, "host_missing"],
    [502, null, "not_json"],
    [403, { ok: false, code: "login_required" }, "login_required"],
    [0, null, "network"],
  ]) {
    const before = t.calls.length;
    t.configure(() => {
      if (!status) throw new TypeError("connection lost");
      return { status, json: async () => {
        if (body === null) throw new SyntaxError("unexpected end of JSON");
        return body;
      } };
    });
    const response = t.call("/models", { viewId: "same" });
    if (code === "ok") assert.deepEqual(await response, body.data);
    else if (code === "network") await assert.rejects(response, /网络/);
    else await assert.rejects(response, { code });
    assert.equal(t.timers.size, 0);
    assert.equal(t.timerCount, before + 1);
    assert.equal(t.calls.length, before + 1);
    assert.equal(t.calls.at(-1).init.signal.aborted, false);
  }
});

// Interleave the same status and order stores used in the browser. A slow
// response belonging to a previous login cannot clear the checkout barrier.
async function checkoutFixture() {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "function getOrderExpiresAtMs(order) {";
  assert.equal(source.split(entry).length, 2);
  const replies = [];
  let hook;
  const window = { __ModuleLoader__: { load(definition) { hook = definition; } } };
  const load = new Function("window", "fetch",
    source.replace(entry, "return { statusStore, rechargeOrderStore, readOrderNumber, memoryViewKey };\n    " + entry));
  load(window, (url, { method }) => new Promise((resolve, reject) => {
    assert.equal(url, "/api/sub2api/status");
    assert.equal(method, "GET");
    replies.push({ fail: reject, reply: data => resolve(Response.json({ ok: true, data })) });
  }));
  const { statusStore: status, rechargeOrderStore: orders, readOrderNumber, memoryViewKey: key } =
    hook.factory(() => ({ Component: class {} }));
  const first = { loggedIn: true, user: { id: 17 }, apiBase: "https://one.example.com", viewId: "a" };
  const second = { ...first, user: { id: 23 }, viewId: "b" };
  status.accept(first);
  status.checkoutView = key(first);
  orders.setScope("account-a");
  orders.setOrder({ amountYuan: 10.25, orderNo: "sample" });
  return { status, orders, key, first, second, replies, readOrderNumber };
}

test("a timed refresh and a failed explicit refresh cannot restore a stale checkout", async () => {
  const { status, orders, key, first, second, replies } = await checkoutFixture();
  const generation = orders.generation;
  const older = status.refresh();
  status.blockCheckout(key(first), false);
  assert.equal(orders.order, null);
  assert.equal(orders.setOrder({ orderNo: "late" }, "account-a", generation), false);
  status.accept(first);
  await status.refresh();
  assert.equal(replies.length, 1);
  assert.equal(status.state, null);
  const refreshes = [status.refresh(true), status.refresh(true)];
  assert.equal(replies.length, 2);
  replies[0].reply(first);
  await older;
  assert.equal(status.state, null);
  assert.ok(status.inflight);
  replies[1].fail(new TypeError("offline"));
  await Promise.all(refreshes);
  assert.equal(status.state, null);
  assert.equal(status.changeNotice, "账号已切换或登录状态已变化");
  assert.ok(status.error);
  await status.refresh();
  assert.equal(replies.length, 2);
  const fresh = status.refresh(true);
  replies[2].reply(second);
  await fresh;
  assert.equal(status.changeNotice, "");
  assert.equal(status.error, "");
  assert.deepEqual(status.state, second);
  status.blockCheckout(key(first), false);
  assert.deepEqual(status.state, second);
});

test("site or user changes during an open checkout require a fresh identity", async () => {
  const { status, first, second, replies } = await checkoutFixture();
  const poll = status.refresh();
  replies[0].reply({ ...second, apiBase: "https://two.example.com" });
  await poll;
  assert.equal(status.changeNotice, "站点已切换");
  assert.equal(status.state, null);
  for (const data of [null, {}, { loggedIn: true }, { ...first, user: {} }, { ...first, user: { id: " " } }, { ...first, apiBase: " " }]) {
    const retry = status.refresh(true);
    replies.at(-1).reply(data);
    await retry;
    assert.equal(status.state, null);
    assert.equal(status.changeNotice, "站点已切换");
  }
  const signedOut = status.refresh(true);
  replies.at(-1).reply({ loggedIn: false });
  await signedOut;
  assert.equal(status.changeNotice, "");
  assert.equal(status.state.loggedIn, false);
});

test("a slow status cannot overwrite a newer login or revive an old order", async () => {
  const { status, first, second, replies } = await checkoutFixture();
  const slow = status.refresh();
  status.accept(second);
  replies[0].reply(first);
  await slow;
  assert.deepEqual(status.state, second);
  assert.equal(status.changeNotice, "");
});

test("an interrupted checkout stays in this account only and late replies cannot reopen it", async () => {
  const { orders, status, first, key } = await checkoutFixture();
  const scope = orders.scope;
  const gen = orders.generation;
  const attempt = { scope, gen, amountYuan: 10.25, checking: true };
  assert.equal(orders.setReview(attempt), true);
  orders.setScope(scope);
  assert.equal(orders.review, attempt);
  const current = { ...attempt, checking: false };
  assert.equal(orders.setReview(current, attempt), true);
  assert.equal(orders.setReview(null, attempt), false);
  assert.equal(orders.review, current);
  status.blockCheckout(key(first), false);
  assert.equal(orders.review, null);
  assert.equal(orders.setReview(attempt), false);
  orders.setScope("account-b");
  assert.equal(orders.setReview(attempt), false);
  assert.equal(orders.review, null);
  orders.setReview({ ...attempt, scope: orders.scope, gen: orders.generation });
  assert.ok(orders.review);
  orders.setScope(scope);
  assert.equal(orders.review, null);
});

test("an inconsistent checkout path or malformed number is not a confirmed order", async () => {
  const { readOrderNumber } = await checkoutFixture();
  const link = "https://pay.example.com/checkout/OR-102_3?expires=9999999999";
  assert.equal(readOrderNumber({ orderNo: "OR-102_3", checkoutUrl: link }), "OR-102_3");
  assert.equal(readOrderNumber({ orderNo: 123, url: "/checkout/123/" }), "123");
  assert.equal(readOrderNumber({ orderNo: "KNOWN" }), "KNOWN");
  assert.equal(readOrderNumber({ orderNo: "OTHER", checkoutUrl: link }), "");
  for (const orderNo of [null, "OR 102", " ", "x".repeat(129), -1, {}, false]) {
    assert.equal(readOrderNumber({ orderNo }), "");
  }
});

test("keyboard clearing or resetting a search leaves the field ready for input", async () => {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "function ModelsTab({";
  assert.equal(source.split(entry).length, 2);
  let hook;
  const window = { __ModuleLoader__: { load(value) { hook = value; } } };
  new Function("window", source.replace(entry, "return ModelsTab;\n    " + entry))(window);
  const nodes = [], slots = [];
  let pos = 0;
  const react = {
    Component: class {},
    useEffect() {},
    useCallback: fn => fn,
    useMemo: fn => fn(),
    useRef(value) {
      const index = pos++;
      return slots[index] ??= { current: value };
    },
    useState(initial) {
      const index = pos++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    createElement(type, props, ...children) {
      const node = { type, props: props || {}, children };
      nodes.push(node);
      return node;
    },
  };
  const Models = hook.factory(() => react);
  const all = Array.from({ length: 5 }, (_, i) => ({ id: "fixture-" + i }));
  const state = { hasKey: true, loggedIn: true, models: { models: all, all } };
  const render = () => {
    nodes.length = 0;
    pos = 0;
    Models({ state, pending: {} });
    return nodes.find(n => n.props["aria-label"] === "搜索模型").props;
  };
  let focuses = 0;
  for (const [reset, detail] of [[false, 0], [true, 0], [false, 1], [true, 1]]) {
    const field = render();
    const ref = field.inputRef ?? field.ref;
    assert.ok(ref, "missing model search field ref");
    ref.current = { focus() { focuses++; } };
    field.onChange({ target: { value: "not-in-catalog" } });
    assert.equal(render().value, "not-in-catalog");
    const button = nodes.find(n => reset ? n.children.includes("重置筛选") : n.props["aria-label"] === "清空搜索");
    assert.ok(button);
    const before = focuses;
    button.props.onClick({ detail });
    assert.equal(render().value, "");
    assert.equal(focuses - before, detail === 0 ? 1 : 0);
  }
});

// Exercise the public request and status paths together. A backend can finish an action
// before a new login, even when the browser receives that response much later.
async function responseOrderFixture() {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "function useStatus(refreshOnOpen = false) {";
  assert.equal(source.split(entry).length, 2);
  let hook;
  const window = { __ModuleLoader__: { load(value) { hook = value; } } };
  const queue = [];
  const fetch = () => new Promise(resolve => {
    queue.push((data, ok = true) => resolve({
      status: ok ? 200 : 401,
      json: async () => ({ ok, data, error: ok ? undefined : "private marker" }),
    }));
  });
  const take = "return { call, statusStore };\n    ";
  new Function("window", "setTimeout", "clearTimeout", "fetch", source.replace(entry, take + entry))(
    window, () => 1, () => {}, fetch,
  );
  return { ...hook.factory(() => ({ Component: class {} })), queue };
}

test("a previous login cannot restore its state or return private data after a new login", async () => {
  const { call, statusStore, queue } = await responseOrderFixture();
  const prev = { viewId: "one", loggedIn: true };
  const current = { viewId: "two", loggedIn: true };
  for (const [path, data, ok] of [
    ["/logout", { state: { viewId: "guest", loggedIn: false } }, true],
    ["/key", { state: { viewId: "other", loggedIn: true } }, true],
    ["/key/reveal", { key: "private marker" }, true],
    ["/models/refresh", { state: prev }, true],
    ["/auth", { state: prev, steps: ["private marker"] }, false],
  ]) {
    statusStore.accept(prev);
    const response = call(path, { method: "POST", body: { expectedViewId: prev.viewId } });
    statusStore.accept(current);
    queue.shift()(data, ok);
    await assert.rejects(response, error => error.code === "response_superseded"
      && !error.message.includes("private marker") && !error.message.includes("未执行"));
    assert.equal(statusStore.state, current);
    assert.equal(queue.length, 0);
  }
});

test("writes allow the active view and a new login already observed by status polling", async () => {
  const { call, statusStore, queue } = await responseOrderFixture();
  const prev = { viewId: "one", loggedIn: false };
  const current = { viewId: "two", loggedIn: true };
  for (const poll of [true, false]) {
    statusStore.accept(prev);
    const response = call("/auth", { method: "POST", body: { expectedViewId: prev.viewId } });
    if (poll) statusStore.accept(current);
    queue.shift()({ state: current });
    assert.equal((await response).state, current);
    assert.equal(queue.length, 0);
  }
});

test("a status poll cannot overwrite an accepted login or clear a newer pending poll", async () => {
  const { statusStore, queue } = await responseOrderFixture();
  const prev = { viewId: "one", loggedIn: false };
  const current = { viewId: "two", loggedIn: true };
  statusStore.accept(prev);
  const stale = statusStore.refresh();
  statusStore.accept(current);
  const newer = statusStore.refresh();
  const pending = statusStore.inflight;
  queue.shift()(prev);
  await stale;
  assert.equal(statusStore.state, current);
  assert.equal(statusStore.inflight, pending);
  assert.equal(queue.length, 1);
  queue.shift()({ ...current, fresh: true });
  await newer;
  assert.equal(statusStore.state.fresh, true);
  assert.equal(statusStore.inflight, null);
});

// A genuine browser reconnect can advance one already scheduled, visible status read.
// No wall-clock timers, requests to a site, or React renderer are needed here.
async function statusFixture() {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "function useToasts() {";
  assert.equal(source.split(entry).length, 2);
  let hook;
  const window = new EventTarget();
  const document = new EventTarget();
  document.visibilityState = "visible";
  window.__ModuleLoader__ = { load(value) { hook = value; } };
  let tick, next;
  let now = 100;
  window.performance = { now: () => now };
  const advance = ms => {
    const end = now + ms;
    while (tick && next <= end) {
      now = next;
      next += 45000;
      tick();
    }
    now = end;
  };
  const queue = [];
  const fetch = (path, init) => new Promise(resolve => queue.push({
    path, method: init.method, reply(data, code, status = code ? 409 : 200) {
      resolve({ status, json: async () => ({ ok: !code, data, code, error: code ? "private marker" : undefined }) });
    },
  }));
  const take = "return { call, statusStore, toastStore };\n    ";
  new Function("window", "document", "fetch", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
    source.replace(entry, take + entry))(window, document, fetch,
    (cb, ms) => { assert.equal(ms, 45000); assert.equal(tick, undefined); tick = cb; next = now + ms; return 3; },
    id => { assert.equal(id, 3); tick = undefined; }, () => 1, () => {});
  const parts = hook.factory(() => ({ Component: class {} }));
  return {
    ...parts, queue,
    fire: type => window.dispatchEvent(new Event(type)),
    visible: yes => { document.visibilityState = yes ? "visible" : "hidden"; document.dispatchEvent(new Event("visibilitychange")); },
    tick: () => advance(next - now), advance,
  };
}

test("visible reconnect replaces the previous timer with one regular poll", async () => {
  const { statusStore: s, fire, tick, queue } = await statusFixture();
  const user = { viewId: "one", loggedIn: true };
  s.accept(user);
  s.startPolling();
  s.startPolling();
  fire("online");
  assert.equal(queue.length, 0);
  fire("offline");
  fire("online");
  fire("online");
  assert.equal(queue.length, 1);
  const next = queue.shift();
  assert.equal(next.method, "GET");
  assert.match(next.path, /\/status$/);
  next.reply(user);
  await s.inflight;
  assert.equal(s.state, user);
  tick();
  assert.equal(queue.length, 1);
  queue.shift().reply(user);
  await s.inflight;
  s.stopPolling();
  fire("offline");
  fire("online");
  assert.equal(queue.length, 0);
});

test("a hidden reconnect waits for visibility and collapses repeated transitions", async () => {
  const { statusStore: s, visible, fire, tick, queue } = await statusFixture();
  const user = { viewId: "one", loggedIn: true };
  s.accept(user);
  s.startPolling();
  visible(false);
  fire("offline");
  fire("online");
  tick();
  assert.equal(queue.length, 0);
  visible(true);
  assert.equal(queue.length, 1);
  queue.shift().reply(user);
  await s.inflight;
  for (let i = 0; i < 5; i++) {
    fire("offline");
    fire("online");
  }
  assert.equal(queue.length, 0);
  tick();
  assert.equal(queue.length, 1);
  queue.shift().reply(user);
  await s.inflight;
  s.stopPolling();
});

test("reconnect waits for an older status request and does not run after the view unmounts", async () => {
  for (const close of [false, true]) {
    const { statusStore: s, fire, queue } = await statusFixture();
    const user = { viewId: "one", loggedIn: true };
    s.accept(user);
    s.startPolling();
    const pending = s.refresh();
    fire("offline");
    fire("online");
    assert.equal(queue.length, 1);
    if (close) s.stopPolling();
    queue.shift().reply(user);
    await pending;
    assert.equal(queue.length, Number(!close));
    if (!close) {
      queue.shift().reply({ ...user, viewId: "two" });
      await s.inflight;
      assert.equal(s.state.viewId, "two");
      s.stopPolling();
    }
  }
});

test("reconnect does not initiate sign-in or a request on a signed-out screen", async () => {
  const { statusStore: s, fire, queue } = await statusFixture();
  s.accept({ loggedIn: false, viewId: "guest" });
  s.startPolling();
  fire("offline");
  fire("online");
  assert.equal(queue.length, 0);
  s.stopPolling();
});

test("a failed early read keeps the next scheduled read available without retrying a write", async () => {
  const { statusStore: s, queue, fire, tick } = await statusFixture();
  const initial = { loggedIn: true, viewId: "initial" };
  s.accept(initial);
  s.startPolling();
  fire("offline");
  fire("online");
  assert.equal(queue.length, 1);
  const failed = queue.shift();
  assert.equal(failed.method, "GET");
  failed.reply(null, "unavailable", 503);
  await s.inflight;
  assert.equal(s.state, initial);
  assert.ok(s.error);
  assert.equal(queue.length, 0);
  tick();
  assert.equal(queue.length, 1);
  const next = queue.shift();
  assert.equal(next.method, "GET");
  assert.match(next.path, /\/status$/);
  next.reply({ loggedIn: true, viewId: "latest" });
  await s.inflight;
  assert.equal(s.state.viewId, "latest");
  assert.equal(s.error, "");
  s.stopPolling();
});

test("do not pre-open a blank checkout window while the browser is offline", async () => {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  const entry = "function prepareExternalTab() {";
  assert.equal(source.split(entry).length, 2);
  let hook;
  let opened = 0;
  const window = {
    __ModuleLoader__: { load(value) { hook = value; } },
    navigator: { onLine: false },
    open(url) { assert.equal(url, "about:blank"); opened++; return null; },
  };
  new Function("window", source.replace(entry, "return prepareExternalTab;\n    " + entry))(window);
  const prepare = hook.factory(() => ({ Component: class {} }));
  assert.equal(prepare(), null);
  assert.equal(opened, 0);
  for (const signal of [true, undefined]) {
    window.navigator.onLine = signal;
    assert.equal(prepare(), null);
  }
  assert.equal(opened, 2);
});

test("a browser transport error cannot echo details into a panel, even while reading status", async () => {
  const t = await transportFixture();
  t.configure(() => { throw new TypeError("Failed to fetch private marker"); });
  await assert.rejects(t.call("/status"), err => /网络/.test(err.message) && !/Failed|private/.test(err.message));
  assert.equal(t.timers.size, 0);
});

test("a successful early read cannot leave the old account visible for two polling periods", async () => {
  for (const offset of [50, 5000, 22222, 44999, 45001, 89000]) {
    const { statusStore: s, queue, fire, advance } = await statusFixture();
    const initial = { loggedIn: true, viewId: "before" };
    s.accept(initial);
    s.startPolling();
    advance(offset);
    if (offset >= 45000) {
      assert.equal(queue.length, 1);
      queue.shift().reply(initial);
      await s.inflight;
    }
    fire("offline");
    fire("online");
    assert.equal(queue.length, 1);
    queue.shift().reply(initial);
    await s.inflight;
    advance(44999);
    assert.equal(queue.length, 0, "do not double up on the previous timer");
    advance(1);
    assert.equal(queue.length, 1, "the next visible read is due within 45 seconds");
    queue.shift().reply({ loggedIn: true, viewId: "after" });
    await s.inflight;
    assert.equal(s.state.viewId, "after");
    s.stopPolling();
  }
});

test("rapid disconnects do not create extra polling loops or accumulate read credits", async () => {
  const { statusStore: s, queue, fire, advance } = await statusFixture();
  const account = { viewId: "stable", loggedIn: true };
  s.accept(account);
  s.startPolling();
  let reads = 0;
  let previous = 0;
  for (let step = 1; step <= 360; step++) {
    advance(1000);
    if (step % 7 !== 0) {
      fire("offline");
      fire("online");
    }
    assert.ok(queue.length <= 1);
    if (queue.length) {
      const req = queue.shift();
      assert.equal(req.method, "GET");
      req.reply(account);
      await s.inflight;
      reads++;
      previous = step;
    }
    assert.ok(step - previous < 45, "never skip a visible polling period");
    assert.ok(reads <= Math.floor(step / 45) + 1, "at most one scheduled read brought forward");
  }
  assert.ok(reads >= 8);
  s.stopPolling();
  advance(180000);
  assert.equal(queue.length, 0);
});

test("a delayed event after a long hidden period cannot start a catch-up burst", async () => {
  const { statusStore: s, queue, fire, visible, advance } = await statusFixture();
  const account = { loggedIn: true, viewId: "stable" };
  s.accept(account);
  s.startPolling();
  visible(false);
  advance(600000);
  fire("offline");
  fire("online");
  assert.equal(queue.length, 0);
  visible(true);
  assert.equal(queue.length, 1);
  queue.shift().reply(account);
  await s.inflight;
  advance(44999);
  assert.equal(queue.length, 0);
  advance(1);
  assert.equal(queue.length, 1);
  queue.shift().reply(account);
  await s.inflight;
  s.stopPolling();
});
