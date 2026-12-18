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
  assert.equal(status.changeNotice, "账号已切换");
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
