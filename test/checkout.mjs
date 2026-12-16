import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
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
    status: () => state,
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
  const call = async (path, body) => {
    const response = await fetch(harness.base + "/api/sub2api" + path, body === undefined ? {} : {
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
  const expectedUserId = (await call("/status")).data.user.id;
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
  const resumed = await call("/recharge/pricing", { expectedUserId, expectedBase: apiBase });
  assert.equal(resumed.data.pendingOrder.orderNo, orderNo);
  assert.equal(resumed.data.pendingOrder.payableYuan, 50.03);
  assert.equal((await call("/recharge", quote)).code, "pay_pending_order");
  assert.equal(orders, 1);
  const poll = async () => call("/recharge/status", { orderNo });
  assert.equal((await poll()).data.tone, "pending");
  state = { status: "pending", message: "已提交确认" };
  assert.equal((await poll()).data.tone, "progress");
  state = { status: "approved", delivery_status: "failed" };
  assert.equal((await poll()).data.paid, true);
  state = { status: "approved", delivery_status: "succeeded" };
  assert.equal((await poll()).data.tone, "done");
  assert.equal((await poll()).code, "order_gone");
  assert.equal((await call("/recharge/pricing", {})).data.pendingOrder.orderNo, orderNo);
  assert.equal((await call("/auth", { ...login, email: "second@example.org" })).ok, true);
  assert.equal((await poll()).code, "order_gone");
  assert.equal((await call("/recharge/pricing", { expectedUserId })).code, "account_changed");
  assert.equal((await call("/redeem", { code: "GIFT", expectedUserId })).code, "account_changed");
  assert.equal((await call("/status")).data.profile.balance, 0);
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
