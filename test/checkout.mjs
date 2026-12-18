import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../lib/index.js";
import {
  createFakeCredentials, createFakeHost, disposeFakeHosts, startFakePayCenter, startFakeSub2Api, startRouteHarness,
} from "./fake-world.mjs";
import { creditFor } from "../lib/constants.js";
import { accountRechargePage, readPayPricing, createRechargeOrder, describeOrderStatus, fetchOrderStatus, parsePayPricing } from "../lib/pay.js";

const rates = [{ min: 0, multiplier: 2 }, { min: 50, multiplier: 2.5 }, { min: 100, multiplier: 1 / 0.35 }];
const form = (rows = rates) => `
  <input name="amount_yuan" id="amount_yuan" value="20"
         min="1" max="5000" step="0.01" required>
  <button data-amount="10"></button><button data-amount="50"></button>
  <script>const tiers = ${JSON.stringify(rows)}, presets = document.querySelectorAll('#chips .chip');</script>`;
const deps = { payBase: "https://pay.example.org", userId: 22, token: "test-access", amountYuan: 50 };
const expires = Math.floor(Date.now() / 1000) + 900;
const checkout = `/checkout/PC123?token=signature&expires=${expires}`;
function cashier(location = checkout, html = form()) {
  const posts = [];
  const fetchImpl = async (url, init) => {
    if (init.method === "GET") {
      return new Response(html, { headers: { "Set-Cookie": "XSRF-TOKEN=csrf; Path=/" } });
    }
    posts.push(new URLSearchParams(init.body));
    return new Response(null, { status: 302, headers: { Location: location } });
  };
  return { posts, fetchImpl };
}

test("read limits and the current pay-centre tier table, including the boundaries", () => {
  const price = parsePayPricing(form());
  assert.equal(price?.minYuan, 1);
  assert.equal(price.maxYuan, 5000);
  assert.deepEqual(price.presets, [10, 50]);
  for (const [amount, expected] of [[1, 2], [49.99, 99.98], [50, 125], [100, 285.71]]) {
    assert.equal(creditFor(amount, price.tiers, price.multiplier), expected);
  }
  assert.deepEqual(parsePayPricing(form([rates[0]])).tiers, []);
  assert.equal(parsePayPricing(form([rates[1]])), undefined);
  assert.equal(parsePayPricing(form([rates[0], { min: 30, multiplier: 0 }])), undefined);
});

test("round positive half cents like the cashier before matching a quote", async () => {
  // A binary division such as 50.05 / 0.4 is just below the mathematical half.
  // The active PHP number_format rule credits 125.13 rather than 125.12.
  const price = parsePayPricing(form());
  for (const [amount, expected] of [[50.04, 125.10], [50.05, 125.13], [50.06, 125.15], [50.15, 125.38]]) {
    assert.equal(creditFor(amount, price.tiers, price.multiplier), expected);
  }
  assert.equal(creditFor(100.10, [{ minYuan: 100, rate: 0.8 }]), 125.13);
  assert.equal(creditFor(1, [], 1.005), 1.01);
  assert.equal(creditFor(1, [], 1.004999), 1);
  assert.equal(creditFor(100.10, [{ minYuan: 100, rate: 0.80000001 }]), 125.12);
  const { fetchImpl, posts } = cashier();
  const quote = { ...deps, fetchImpl, amountYuan: 50.05 };
  await assert.rejects(createRechargeOrder({ ...quote, expectedCredit: 125.12 }), { code: "pay_quote_changed" });
  assert.equal(posts.length, 0);
  await createRechargeOrder({ ...quote, expectedCredit: 125.13 });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].get("amount_yuan"), "50.05");
});

test("never submit an out-of-range amount, including when the template changes", async () => {
  for (const html of [form(), form().replace("const tiers", "const unknown")]) {
    const { fetchImpl, posts } = cashier(checkout, html);
    for (const amountYuan of [0.02, 5000.01]) {
      await assert.rejects(createRechargeOrder({ ...deps, amountYuan, fetchImpl }), { code: "invalid_amount" });
    }
    assert.equal(posts.length, 0);
  }
});

test("a redirect to the form, an unrelated host or an unsigned order is never a valid checkout", async () => {
  for (const path of ["/embedded/sub-recharge?token=test-access", "https://foreign.example" + checkout,
    "/login", "/checkout/PC123", "/checkout/PC123?token=x&expires=0", "/checkout/PC123?token=x&expires=1"]) {
    const { fetchImpl } = cashier(path);
    await assert.rejects(createRechargeOrder({ ...deps, fetchImpl }), { code: "pay_bad_order" });
  }
});

test("submit only the chosen principal and a static source marker, keep the signed checkout", async () => {
  const { fetchImpl, posts } = cashier();
  const result = await createRechargeOrder({ ...deps, fetchImpl });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].get("src_host"), "dsh");
  assert.equal(posts[0].get("amount_yuan"), "50.00");
  assert.equal(posts[0].has("src_url"), false);
  assert.equal(result.orderNo, "PC123");
  assert.equal(result.expires, expires);
  assert.equal(result.checkoutToken, "signature");
});

test("never replace a pending order on the payment site without the user's decision", async () => {
  const { fetchImpl, posts } = cashier(checkout, '<section class="sheet pending-order"><a href="' +
    checkout.replace("&", "&amp;") + '">继续支付</a></section>' + form());
  await assert.rejects(createRechargeOrder({ ...deps, fetchImpl }), { code: "pay_pending_order" });
  assert.equal(posts.length, 0);
});

test("a paid or cancelled order cannot be misread as an unpaid one", () => {
  assert.equal(describeOrderStatus({ status: "cancelled" }).tone, "error");
  assert.equal(describeOrderStatus({ status: "approved", delivery_status: "failed" }).tone, "error");
  assert.equal(describeOrderStatus({ status: "approved", is_expired: true, delivery_status: "succeeded" }).tone, "done");
  assert.equal(describeOrderStatus({ status: "approved", is_expired: true, delivery_status: "pending" }).tone, "progress");
  assert.equal(describeOrderStatus({ status: "pending", payment_notified_at: 3 }).tone, "progress");
});

test("status errors and invalid payloads are not a new pending payment", async () => {
  for (const data of ["<html>bad gateway</html>", '{"ok":false}', '{"data":{}}']) {
    await assert.rejects(fetchOrderStatus({ ...deps, orderNo: "PC123", checkoutToken: "signature", expires,
      fetchImpl: async () => new Response(data) }), { code: "pay_status_failed" });
  }
});

test("account link uses only a matching public menu ID and never the credential URL", () => {
  const site = { apiBase: "https://gateway.example.org", payBase: deps.payBase };
  const entry = { id: "balance-recharge", visibility: "user", url: deps.payBase + "/embedded/sub-recharge?token=test-access" };
  const link = accountRechargePage({ ...site, menus: [entry] });
  assert.deepEqual(link, { url: site.apiBase + "/custom/balance-recharge", destination: "recharge" });
  for (const invalid of [{ id: "../login" }, { visibility: "admin" }, { url: "https://foreign.example/embedded/sub-recharge" }]) {
    assert.deepEqual(accountRechargePage({ ...site, menus: [{ ...entry, ...invalid }] }), {
      url: site.apiBase + "/", destination: "account",
    });
  }
});

test("stale or unverifiable quotes stop before the order POST", async () => {
  for (const html of [form(), form().replace("const tiers", "const other")]) {
    const { fetchImpl, posts } = cashier(checkout, html);
    await assert.rejects(createRechargeOrder({ ...deps, expectedCredit: 100, fetchImpl }), { code: "pay_quote_changed" });
    assert.equal(posts.length, 0);
  }
  const { fetchImpl, posts } = cashier();
  await createRechargeOrder({ ...deps, expectedCredit: 125, fetchImpl });
  assert.equal(posts.length, 1);
});

test("an estimate keeps live input limits and must agree if the price returns", async () => {
  const legacy = form().replace("const tiers", "const legacyTiers");
  const before = cashier(checkout, legacy);
  const limits = await readPayPricing({ ...deps, fetchImpl: before.fetchImpl });
  assert.equal(limits.minYuan, 1);
  assert.equal(limits.maxYuan, 5000);
  assert.equal(limits.multiplier, undefined);

  // Genuine estimate-only checkout remains available on a legacy template.
  await createRechargeOrder({ ...deps, fetchImpl: before.fetchImpl, estimatedCredit: 100 });
  assert.equal(before.posts.length, 1);
  await assert.rejects(createRechargeOrder({
    ...deps, fetchImpl: before.fetchImpl, expectedCredit: 100, estimatedCredit: 100,
  }), { code: "pay_quote_changed" });
  assert.equal(before.posts.length, 1);

  const { fetchImpl, posts } = cashier();
  for (const shown of [100, 200, null, "125", true]) {
    await assert.rejects(createRechargeOrder({ ...deps, fetchImpl, estimatedCredit: shown }), { code: "pay_quote_changed" });
  }
  assert.equal(posts.length, 0);
  await createRechargeOrder({ ...deps, fetchImpl, estimatedCredit: 125 });
  assert.equal(posts.length, 1);
});

test("pending orders survive a missing rate table and retain the original payable amount", async () => {
  const markup = `<section class="sheet pending-order"><h2>有一笔待支付订单<span class="num">¥1,000.03</span></h2>
    <a class="primary" href="${checkout.replace("&", "&amp;")}&amp;user_id=12">查看原订单</a></section>`;
  const fetchImpl = async () => new Response(markup);
  const { pendingOrder } = await readPayPricing({ ...deps, fetchImpl });
  assert.equal(pendingOrder.payableYuan, 1000.03);
  assert.equal(pendingOrder.orderNo, "PC123");
  assert.equal(new URL(pendingOrder.checkoutUrl).searchParams.has("user_id"), false);
  const unknown = await readPayPricing({ ...deps, fetchImpl: async () => new Response(markup.replace("checkout", "not-checkout")) });
  assert.equal(unknown.pendingUnavailable, true);
  assert.equal(unknown.pendingOrder, undefined);
});

test("the cashier reports a notification through its message, without a timestamp", () => {
  const submitted = { status: "pending", message: "已提交确认", notice: "已经收到支付通知，正在确认到账。" };
  assert.equal(describeOrderStatus(submitted).tone, "progress");
  assert.equal(describeOrderStatus({ status: "future_status" }).tone, "progress");
});

test("two tabs cannot replay orders, switch payer mid-checkout or read a previous account's payment", { timeout: 15000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sub-checkout-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let registrationPolicy = { registration_enabled: false };
  const sub = startFakeSub2Api({ publicSettings: () => registrationPolicy });
  const apiBase = await sub.listen();
  t.after(() => sub.close());
  let start;
  let finish;
  let orders = 0;
  let pending = "";
  let state = { status: "pending" };
  let statusReads = 0;
  const started = new Promise((resolve) => { start = resolve; });
  const gate = new Promise((resolve) => { finish = resolve; });
  const pay = startFakePayCenter({
    sub2apiBase: apiBase,
    renderForm: () => pending + form(),
    onOrder: async (body, id, url) => {
      if (orders++ !== 0) return;
      start(body.amount_yuan);
      await gate;
      pending = `<section class="pending-order"><span>¥50.03</span><a href="${url}">查看原订单</a></section>`;
    },
    status: async () => {
      statusReads++;
      if (state.delivery_status === "succeeded") await new Promise((resolve) => setTimeout(resolve, 100));
      return state;
    },
  });
  const payBase = await pay.listen();
  t.after(() => pay.close());
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  t.after(() => disposeFakeHosts());
  apply(host.ctx, {
    apiBase, payBase, modelsCachePath: join(dir, "models.json"),
    panelPath: join(dir, "panel.json"), selectionPath: join(dir, "selection.json"),
  });
  const harness = await startRouteHarness(host.registered.routes);
  t.after(() => harness.close());
  const call = async (path, body, viewId) => {
    const response = await fetch(harness.base + "/api/sub2api" + path, body === undefined ? {
      headers: viewId === undefined ? {} : { "X-DSH-Account-View": viewId },
    } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, ...(await response.json()) };
  };
  const login = { email: "first@example.org", password: "mock-secret", allowRegister: true, expectedBase: apiBase };
  assert.equal((await call("/auth", { ...login, expectedBase: "https://other.invalid" })).code, "site_changed");
  assert.equal(sub.users.size, 0);
  assert.equal((await call("/auth", login)).code, "registration_disabled");
  registrationPolicy = { email_verify_enabled: true };
  assert.equal((await call("/auth", login)).code, "web_registration_required");
  registrationPolicy = { model_plaza_enabled: true, promo_code_enabled: false };
  assert.equal((await call("/auth", { ...login, promoCode: "DEMO" })).code, "promo_disabled");
  assert.equal((await call("/auth", { ...login, email: "not-an-email" })).code, "invalid_email");
  assert.equal(sub.users.size, 0);
  assert.equal((await call("/password/policy")).data.modelPlazaEnabled, true);
  assert.equal((await call("/auth", login)).ok, true);
  assert.equal((await call("/auth", login)).code, "email_taken");
  assert.equal(sub.users.size, 1);
  const firstView = (await call("/status")).data;
  const expectedUserId = firstView.user.id;
  assert.match(firstView.viewId, /^[0-9a-f-]{36}$/);
  assert.equal((await call("/models", undefined, firstView.viewId)).data.viewId, firstView.viewId);
  const [bound] = sub.keys;
  const keyCount = sub.keys.length;
  let groupReads = 0;
  const isList = (req) => req.method === "GET" && req.url.startsWith("/api/v1/keys?");
  sub.server.prependListener("request", (req) => { if (isList(req)) groupReads++; });
  for (const route of ["/status", "/profile", "/models", "/status"]) {
    assert.equal((await call(route, undefined, firstView.viewId)).status, 200);
  }
  assert.equal(groupReads, 0, "polling does not enumerate the account's keys");
  const group = await call("/key/group", undefined, firstView.viewId);
  assert.equal(group.status, 200);
  assert.deepEqual(group.data.group, { id: bound.group_id, mismatch: false });
  assert.equal(group.data.viewId, firstView.viewId);
  assert(!JSON.stringify(group).includes(bound.key));
  const binding = (await call("/diagnose", undefined, firstView.viewId)).data.checks.find(c => c.id === "group");
  assert(binding.ok && binding.detail.includes(String(bound.group_id)));
  assert.equal(groupReads, 2, "one explicit group read and one diagnosis");
  // A masked result is not evidence that the key was deleted or is unassigned.
  const maskedList = (req, res) => {
    if (!isList(req)) return;
    const send = res.end.bind(res);
    res.end = (chunk) => send(String(chunk).replace(bound.key, "sk-********" + bound.key.slice(-4)));
  };
  sub.server.prependListener("request", maskedList);
  try {
    assert.equal((await call("/key/group", undefined, firstView.viewId)).data.group, null);
    const report = await call("/diagnose", undefined, firstView.viewId);
    const unresolved = report.data.checks.find(c => c.id === "group");
    assert.match(unresolved.detail, /分组未核实/);
    assert.equal(unresolved.ok, false);
    assert.equal(unresolved.tone, "warn");
  } finally { sub.server.off("request", maskedList); }
  assert.equal(sub.keys.length, keyCount);
  assert.equal(orders, 0);
  assert.equal((await call("/status")).data.viewId, firstView.viewId);
  for (const missing of [null, false, " ", "0xFF", []]) {
    sub.users.get(login.email).balance = missing;
    assert.equal((await call("/status")).data.profile.balance, null);
    const { checks } = (await call("/diagnose")).data;
    const info = checks.find(x => x.id === "balance");
    assert.doesNotMatch(checks.find(x => x.id === "catalog").detail, /余额为 ?0|充值后自动/);
    assert.equal(info.detail, "未知");
    assert.equal(info.known, false);
  }
  sub.users.get(login.email).balance = "-0.000001";
  const negativeChecks = (await call("/diagnose")).data.checks;
  assert.doesNotMatch(negativeChecks.find(x => x.id === "catalog").detail, /余额为 ?0/);
  const negative = negativeChecks.find(x => x.id === "balance");
  assert.match(negative.detail, /-0\.000001/);
  assert.equal(negative.known, true);
  sub.users.get(login.email).balance = 0;
  const zero = (await call("/diagnose")).data.checks.find(x => x.id === "balance");
  assert.equal(zero.known, true);
  assert.equal(zero.detail, "0.00 额度");
  const discover = host.registered.discoveries[0].discover;
  await assert.rejects(discover({ baseURL: apiBase + "/different-tenant/v1" }), { code: "draft_key_required" });
  await assert.rejects(discover({ baseURL: "https://user@example.org", apiKey: "dummy" }), { code: "invalid_base" });
  await assert.rejects(discover({ baseURL: apiBase + "/v1/" }), { code: "INSUFFICIENT_BALANCE" });
  // A balance credited on the website must recover on the next poll, even
  // within both the background timer and transient error cooldowns.
  sub.users.get(login.email).balance = 1;
  assert.equal((await call("/status")).data.models.models.some(m => !m.builtin), true);
  assert.ok((await discover({ baseURL: apiBase + "/v1/" })).length > 0);
  const quote = { amountYuan: 50, expectedCredit: 125, expectedUserId };
  assert.equal((await call("/recharge", { ...quote, expectedUserId: -1 })).code, "account_changed");
  assert.equal((await call("/recharge", { ...quote, expectedCredit: 95 })).code, "pay_quote_changed");
  assert.equal(orders, 0);
  assert.equal((await call("/recharge", {
    amountYuan: 50, expectedUserId, estimatedCredit: 100,
  })).code, "pay_quote_changed");
  const creating = call("/recharge", quote);
  const first = await Promise.race([started, creating]);
  const duplicate = await call("/recharge", quote);
  const logout = await call("/logout", {});
  finish();
  const result = await creating;
  assert.equal(first, "50.00");
  assert.equal(duplicate.code, "pay_in_progress");
  assert.equal(logout.code, "account_busy");
  assert.equal(result.ok, true);
  const { orderNo } = result.data;
  assert.equal(orders, 1);
  assert.equal((await call("/recharge/pricing", { expectedBase: "https://other.invalid" })).code, "site_changed");
  assert.equal((await call("/recharge/status", { orderNo, expectedUserId: -1 })).code, "account_changed");
  for (const path of ["/recharge", "/recharge/pricing", "/recharge/status", "/recharge/link"]) {
    const wrong = await call(path, { ...quote, orderNo, expectedPayBase: "https://other.invalid" });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.code, "site_changed");
  }
  assert.equal(statusReads, 0);
  const resumed = await call("/recharge/pricing", { expectedUserId, expectedBase: apiBase, expectedPayBase: payBase });
  assert.equal(resumed.data.pendingOrder.orderNo, orderNo);
  assert.equal(resumed.data.pendingOrder.payableYuan, 50.03);
  assert.equal((await call("/recharge", quote)).code, "pay_pending_order");
  assert.equal(orders, 1);
  const poll = async () => call("/recharge/status", { orderNo });
  const context = {
    expectedUserId, expectedBase: apiBase, expectedPayBase: payBase,
    expectedViewId: (await call("/status")).data.viewId, orderNo,
  };
  const checkLink = async (fields = {}) => call("/recharge/check-link", { ...context, ...fields });
  assert.deepEqual((await checkLink()).data, { current: false });
  assert.equal((await poll()).data.tone, "pending");
  assert.deepEqual((await checkLink()).data, { current: true });
  assert.deepEqual((await checkLink({ expectedViewId: undefined })).data, { current: false });
  assert.equal((await checkLink({ expectedUserId: -1 })).code, "account_changed");
  assert.equal((await checkLink({ expectedViewId: "different" })).code, "account_changed");
  assert.equal((await checkLink({ expectedPayBase: "https://other.invalid" })).code, "site_changed");
  assert.deepEqual((await checkLink({ orderNo: "OTHER" })).data, { current: false });
  const now = Date.now();
  const later = t.mock.method(Date, "now", () => now + 16_000);
  assert.deepEqual((await checkLink()).data, { current: false });
  later.mock.restore();
  assert.equal(statusReads, 1, "local final check never contacts the cashier");
  state = { status: "pending", message: "已提交确认" };
  assert.equal((await poll()).data.tone, "progress");
  assert.deepEqual((await checkLink()).data, { current: false });
  state = { status: "pending" };
  assert.equal((await poll()).data.tone, "progress", "an old pending response cannot reopen a notified order");
  assert.deepEqual((await checkLink()).data, { current: false });
  state = { status: "approved", delivery_status: "failed" };
  assert.equal((await poll()).data.paid, true);
  state = { status: "approved", delivery_status: "succeeded", notice: "private payment notice" };
  const readsBefore = statusReads;
  const settled = await Promise.all([poll(), poll(), poll()]);
  assert.ok(settled.every((r) => r.data?.tone === "done"));
  assert.equal(statusReads - readsBefore, 1, "only one simultaneous cashier GET");
  // A tab that missed delivery must not see a missing order. The delayed reply
  // carries no balance snapshot, payment notice, signed URL or token.
  const delayed = await poll();
  assert.equal(delayed.data?.tone, "done");
  assert.deepEqual((await checkLink()).data, { current: false });
  assert.deepEqual(delayed.data.raw, { status: "approved", delivery_status: "succeeded" });
  assert.doesNotMatch(JSON.stringify(delayed.data), /private|checkout|profile|token|models|email/i);
  assert.equal(statusReads - readsBefore, 1);
  assert.equal((await call("/recharge/status", { orderNo, expectedUserId: -1 })).code, "account_changed");
  assert.equal((await call("/recharge/pricing", {})).data.pendingOrder, null,
    "a stale pricing response cannot revive a delivered checkout");
  const time = Date.now();
  const clock = t.mock.method(Date, "now", () => time + 121_000);
  try { assert.equal((await poll()).code, "order_gone"); }
  finally { clock.mock.restore(); }
  // A new login discards both the signed lookup and its settlement marker.
  assert.equal((await call("/recharge/pricing", {})).data.pendingOrder.orderNo, orderNo);
  assert.equal((await poll()).data.tone, "done");
  // Hold the first account's key list response while the other tab logs in.
  let pause;
  const pendingGroup = new Promise((resolve) => {
    pause = (req, res) => {
      if (!isList(req)) return;
      sub.server.off("request", pause);
      const send = res.end.bind(res);
      res.end = (...args) => { resolve(() => send(...args)); return res; };
    };
    sub.server.prependListener("request", pause);
  });
  const priorGroup = call("/key/group", undefined, firstView.viewId);
  const release = await pendingGroup;
  try {
    assert.equal((await call("/auth", { ...login, email: "second@example.org" })).ok, true);
  } finally { release(); }
  const stale = await priorGroup;
  assert.equal(stale.status, 409);
  assert.equal(stale.code, "account_changed");
  assert.equal(stale.data, undefined);
  assert.equal((await poll()).code, "order_gone");
  assert.equal((await call("/recharge/pricing", { expectedUserId })).code, "account_changed");
  assert.equal((await call("/redeem", { code: "GIFT", expectedUserId })).code, "account_changed");
  assert.equal((await call("/status")).data.profile.balance, 0);
  const second = (await call("/status")).data;
  assert.notEqual(second.viewId, firstView.viewId);
  for (const path of ["/usage", "/profile", "/models", "/diagnose", "/key/group"]) {
    const result = await call(path, undefined, firstView.viewId);
    assert.equal(result.status, 409);
    assert.equal(result.code, "account_changed");
    assert.equal(result.data, undefined);
  }
  assert.equal((await call("/models", undefined, second.viewId)).data.viewId, second.viewId);
  assert.equal((await call("/models")).status, 200);
});

test("the public cashier can switch to Bearer without leaking a token into a URL or the form", async () => {
  const payBase = "https://pay.svpai.net";
  const methods = [];
  let rejected = false;
  const fetchImpl = async (url, init) => {
    assert.equal(init.redirect, "manual");
    assert.equal(new URL(url).origin, payBase);
    assert.doesNotMatch(String(url), /token[=]|test-access/);
    assert.doesNotMatch(String(init.body), /token[=]|test-access/);
    methods.push(init.method);
    if (init.method === "HEAD") {
      assert.equal(url, payBase + "/embedded/sub-recharge");
      assert.ok(!init.headers);
      return new Response(null, { headers: { "X-Sub-Recharge-Auth": "bearer-v1" } });
    }
    assert.equal(init.headers.Authorization, "Bearer test-access");
    if (rejected) return new Response("not authorized", { status: 403 });
    return cashier().fetchImpl(url, init);
  };
  const opts = { ...deps, payBase, fetchImpl };
  await Promise.all([readPayPricing(opts), readPayPricing(opts)]);
  await createRechargeOrder(opts);
  rejected = true;
  await assert.rejects(createRechargeOrder(opts), { code: "pay_rejected" });
  assert.deepEqual(methods, ["HEAD", "GET", "GET", "GET", "POST", "GET"]);
});

test("payment discovery does not submit credentials on redirects, downtime or unknown protocols", async () => {
  for (const [status, scheme] of [[302, ""], [503, ""], [200, "future"]]) {
    let calls = 0;
    const fetchImpl = async (url, init) => {
      calls++;
      assert.equal(init.method, "HEAD");
      return new Response(null, { status, headers: { "X-Sub-Recharge-Auth": scheme } });
    };
    await assert.rejects(readPayPricing({ ...deps, payBase: "https://pay.svpai.net", fetchImpl }), { code: "pay_auth_unavailable" });
    assert.equal(calls, 1);
  }
});

test("a legacy public cashier is still usable before its server upgrade", async () => {
  const mock = cashier();
  let heads = 0;
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") { heads++; return new Response(null); }
    if (init.method === "GET") assert.equal(new URL(url).searchParams.get("token"), deps.token);
    return mock.fetchImpl(url, init);
  };
  const opts = { ...deps, payBase: "https://pay.svpai.net", fetchImpl };
  await readPayPricing(opts);
  await createRechargeOrder(opts);
  assert.equal(heads, 1);
  assert.equal(mock.posts.length, 1);
  assert.equal(mock.posts[0].get("token"), deps.token);
});

test("a contradictory pending receipt never invites another payment", () => {
  assert.equal(describeOrderStatus({
    status: "pending", delivery_status: "pending", is_expired: false, notice: "请勿重复支付",
  }).tone, "pending");
  assert.equal(describeOrderStatus({ status: "pending", message: "已提交确认" }).notified, true);
  for (const signals of [
    { delivery_status: "succeeded" }, { delivery_status: "failed" },
    { paid: true }, { approved_at: 3 }, { delivered_at: 4 },
    { notice: "已收款，正在处理" }, { message: "正在确认到账" },
  ]) {
    const state = describeOrderStatus({ status: "pending", ...signals });
    assert.equal(state.tone, "progress");
    assert.notEqual(state.paid, true, "an inconsistent response cannot confirm payment either");
  }
});

test("when another client created an order after quoting, a checkout conflict never retries", async () => {
  let count = 0;
  const fetchImpl = async (url, init) => {
    if (init.method === "GET") return cashier().fetchImpl(url, init);
    count++;
    return new Response("", { status: 409, headers: { "X-Sub-Recharge-Conflict": "pending" } });
  };
  await assert.rejects(createRechargeOrder({ ...deps, fetchImpl }), { code: "pay_pending_order" });
  assert.equal(count, 1);
});

test("only explicit cashier refusals skip the lost-response reconciliation path", async () => {
  for (const [status, expected] of [
    [400, "pay_rejected"], [401, "pay_rejected"], [403, "pay_rejected"], [419, "pay_rejected"],
    [422, "pay_rejected"], [429, "pay_rejected"], [200, "pay_no_order"], [302, "pay_no_order"],
    [408, "pay_no_order"], [409, "pay_no_order"], [500, "pay_no_order"], [504, "pay_no_order"],
  ]) {
    const requests = [];
    const fetchImpl = async (url, init) => {
      requests.push(init.method);
      if (init.method === "GET") return cashier().fetchImpl(url, init);
      return new Response("private-error-page", { status });
    };
    await assert.rejects(createRechargeOrder({ ...deps, fetchImpl }), error => {
      assert.equal(error.code, expected, String(status));
      assert.equal(error.status, status);
      assert.ok(error.message.includes(String(status)));
      assert.doesNotMatch(error.message, /private-error-page|test-access/);
      return true;
    });
    assert.deepEqual(requests, ["GET", "POST"]);
  }
});

// A profile can move to a different group without changing users. The old
// credential may still be in use on a second device.
async function pairedKeys(t, hooks = {}) {
  const dir = await mkdtemp(join(tmpdir(), "sub-key-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sub = startFakeSub2Api(hooks);
  const apiBase = await sub.listen();
  t.after(() => sub.close());
  const host = createFakeHost();
  host.services.set("credentials", createFakeCredentials());
  t.after(() => disposeFakeHosts());
  const cache = join(dir, "models.json");
  apply(host.ctx, { apiBase, modelsCachePath: cache,
    panelPath: join(dir, "panel.json"), selectionPath: join(dir, "selection.json") });
  const harness = await startRouteHarness(host.registered.routes);
  t.after(() => harness.close());
  const call = async (path, body, view) => {
    const headers = { "Content-Type": "application/json" };
    if (view) headers["X-DSH-Account-View"] = view;
    const response = await fetch(harness.base + "/api/sub2api" + path, body == null ? { headers }
      : { method: "POST", headers, body: JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  };
  const login = { email: "group@example.org", password: "mock-only", allowRegister: true };
  assert.equal((await call("/auth", login)).ok, true);
  const user = sub.users.get(login.email);
  user.balance = 1;
  const before = (await call("/status")).data;
  assert(before.models.models.some(m => !m.builtin));
  const first = sub.keys[0];
  const target = first.group_id === 1 ? 2 : 1;
  return { sub, call, cache, before, user, first, target };
}

test("forced rotation across groups must leave the previous key intact", async (t) => {
  const { sub, call, first, target, before } = await pairedKeys(t);
  const moved = await call("/key", { groupId: target, force: true, expectedViewId: before.viewId });
  assert.equal(moved.data.groupId, target);
  assert.equal(moved.data.reused, false);
  assert(sub.keys.includes(first));
  assert.equal(sub.keys.length, 2);
  assert.equal((await call("/key/group")).data.group.id, target);
  const again = await call("/key", { groupId: target });
  assert(again.data.reused);
  assert.equal(sub.keys.length, 2);
});

test("a group switch with a rejected catalog cannot retain the old list on disk or in the picker", async (t) => {
  const { sub, call, cache, first, target, user } = await pairedKeys(t);
  user.balance = 0;
  const moved = await call("/key", { groupId: target });
  assert.equal(moved.data.groupId, target);
  assert.equal(moved.data.models, 0);
  assert(sub.keys.includes(first));
  assert.equal(moved.data.state.models.models.filter(m => !m.builtin).length, 0);
  await assert.rejects(readFile(cache), { code: "ENOENT" });
  user.balance = 1;
  assert((await call("/status")).data.models.models.some(m => !m.builtin));
  user.balance = 0;
  const restored = await call("/key", { groupId: first.group_id });
  assert.equal(restored.data.reused, true);
  assert.equal(restored.data.state.models.models.filter(m => !m.builtin).length, 0);
  assert.equal(sub.keys.length, 2);
});

test("a stale group view cannot reveal, change or rebuild the current key", async (t) => {
  const { sub, call, target, before } = await pairedKeys(t);
  const moved = await call("/key", { groupId: target, expectedViewId: before.viewId });
  const current = moved.data.state.viewId;
  assert.notEqual(current, before.viewId);
  assert.equal((await call("/key/group", null, before.viewId)).status, 409);
  for (const path of ["/key/reveal", "/key", "/models/default", "/models/visible", "/models/context", "/models/refresh"]) {
    for (const [body, header] of [[{ expectedViewId: before.viewId }], [{}, before.viewId]]) {
      const result = await call(path, { ...body, force: true }, header);
      assert.equal(result.status, 409);
      assert.equal(result.code, "account_changed");
      assert(!JSON.stringify(result).includes("sk-fake-"));
    }
  }
  assert.equal(sub.keys.length, 2);
  assert.equal((await call("/key/group", null, current)).data.group.id, target);
});

test("bad group requests cannot provision a key or change the active group", async (t) => {
  const { call, sub, first } = await pairedKeys(t);
  for (const groupId of [0, -1, 0.5, "2", null, true, {}, 3_000_000_000_000_000_000]) {
    const result = await call("/key", { groupId, force: true });
    assert.equal(result.code, "group_unavailable");
    assert.equal(sub.keys.length, 1);
    assert(sub.keys.includes(first));
  }
});

// Administrative reassignment preserves both the user's login and the
// credential. Never infer a group change just because the price fluctuates.
for (const route of ["/key/group", "/diagnose"]) {
  test(`same secret after a group move drops the old catalogue and rate on ${route}`, async (t) => {
    let rate = 6.67;
    const { call, sub, before, first, target, cache, user } =
      await pairedKeys(t, { get billingRate() { return rate; } });
    assert.equal(before.rateMultiplier, rate);
    const original = first.group_id;
    const seen = [];
    sub.server.prependListener("request", (req) => seen.push(req.method + " " + req.url.split("?")[0]));
    first.group_id = target;
    rate = 2.5;
    user.balance = 0;
    const observed = await call(route, null, before.viewId);
    assert.equal(observed.status, 200);
    const moved = (await call("/status")).data;
    assert.equal(moved.viewId, before.viewId, "pending orders still belong to the same user");
    assert.equal(moved.models.models.filter(m => !m.builtin).length, 0);
    assert.equal(moved.rateMultiplier, rate);
    assert.equal(observed.data.catalogChanged, true);
    await assert.rejects(readFile(cache), { code: "ENOENT" });
    user.balance = 1;
    const recovered = (await call("/status")).data;
    assert(recovered.models.models.some(m => !m.builtin));
    assert.equal(JSON.parse(await readFile(cache, "utf8")).groupId, target);
    const count = () => seen.filter(req => req === "GET /v1/models").length;
    const requests = count();
    assert.equal((await call("/key/group")).data.catalogChanged, undefined);
    await call("/status");
    assert.equal(count(), requests, "the same group never causes another refresh");
    first.group_id = original;
    user.balance = 0;
    assert.equal((await call("/key/group")).data.catalogChanged, true);
    assert.equal((await call("/status")).data.models.models.filter(m => !m.builtin).length, 0);
    assert.equal(sub.keys.length, 1);
    assert(seen.every(req => req.startsWith("GET ")), "no writes or inference");
  });
}

test("same secret with a funded group reloads only once, even at an identical multiplier", async (t) => {
  const { call, sub, before, first, target, cache } = await pairedKeys(t, { billingRate: 6.67 });
  first.group_id = target;
  const initialKey = first.key;
  let gets = 0;
  sub.server.prependListener("request", (req, res) => {
    if (req.url !== "/v1/models") return;
    gets++;
    const finish = res.end.bind(res);
    res.end = () => finish(JSON.stringify({ data: [{ id: "deepseek-flash-poxian" }] }));
  });
  const read = await call("/key/group", null, before.viewId);
  assert.equal(read.data.group.id, target);
  const states = await Promise.all([call("/status"), call("/status")]);
  for (const state of states) {
    assert.deepEqual(state.data.models.models.map(row => row.id), ["deepseek-flash-poxian"]);
    assert.equal(state.data.rateMultiplier, 6.67);
    assert.equal(state.data.viewId, before.viewId);
  }
  assert.equal(gets, 1);
  const { groupRevision } = (await call("/models", null, before.viewId)).data;
  assert.notEqual(groupRevision, before.groupRevision);
  for (const route of ["/models/context", "/models/visible"]) {
    const stale = await call(route, {
      expectedViewId: before.viewId, expectedGroupRevision: before.groupRevision,
      id: "deepseek-flash-poxian", contextWindow: 12345, ids: [],
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.code, "group_changed");
  }
  const disk = await readFile(cache, "utf8");
  assert.equal(JSON.parse(disk).groupId, target);
  assert(!disk.includes(initialKey));
  assert.equal(sub.keys[0].key, initialKey);
});

test("a late diagnosis cannot repopulate a newer key's directory", { timeout: 8000 }, async (t) => {
  const { call, sub, before, first, target, cache } = await pairedKeys(t);
  let start, release;
  const started = new Promise(resolve => { start = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let staleCatalogRequests = 0;
  sub.server.prependListener("request", (req, res) => {
    if (req.headers.authorization !== "Bearer " + first.key) return;
    if (req.url === "/v1/models") staleCatalogRequests++;
    if (!req.url.startsWith("/v1/sub2api/billing")) return;
    const finish = res.end.bind(res);
    res.end = (...args) => { start(); void gate.then(() => finish(...args)); };
  });
  const late = call("/diagnose", null, before.viewId);
  await started;
  try {
    const changed = await call("/key", { groupId: target, expectedViewId: before.viewId });
    assert.equal(changed.data.groupId, target);
  } finally { release(); }
  assert.equal((await late).status, 409);
  assert.equal(staleCatalogRequests, 0);
  assert.equal(JSON.parse(await readFile(cache, "utf8")).groupId, target);
});

test("manual model reload requests a fresh rate without listing keys", async (t) => {
  let rate = 6.67;
  const { call, sub, before } = await pairedKeys(t, { get billingRate() { return rate; } });
  const requests = [];
  sub.server.prependListener("request", req => requests.push(req.url.split("?")[0]));
  rate = 1;
  assert.equal((await call("/status")).data.rateMultiplier, 6.67);
  await call("/models/refresh", { expectedViewId: before.viewId });
  assert.equal((await call("/status")).data.rateMultiplier, rate);
  assert.equal(requests.filter(x => x === "/api/v1/keys").length, 0);
  assert.equal(requests.filter(x => x === "/v1/models").length, 1);
  assert.equal(requests.filter(x => x === "/v1/sub2api/billing").length, 1);
});

test("a rate read begun before the same secret moved cannot reprice its new group", { timeout: 8000 }, async (t) => {
  let rate = 6.67;
  const { call, sub, before, first, target } = await pairedKeys(t, { get billingRate() { return rate; } });
  await call("/models/refresh", { expectedViewId: before.viewId });
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  let delay = true;
  sub.server.prependListener("request", (req, res) => {
    if (!delay || !req.url.startsWith("/v1/sub2api/billing")) return;
    delay = false;
    const finish = res.end.bind(res);
    res.end = (...args) => { started.resolve(); void gate.promise.then(() => finish(...args)); };
  });
  const late = call("/status");
  await started.promise;
  try {
    rate = 2;
    first.group_id = target;
    assert.equal((await call("/key/group", null, before.viewId)).data.group.id, target);
    assert.equal((await call("/status")).data.rateMultiplier, rate);
  } finally { gate.resolve(); }
  assert.notEqual((await late).data?.rateMultiplier, 6.67);
  assert.equal((await call("/status")).data.rateMultiplier, rate);
});
