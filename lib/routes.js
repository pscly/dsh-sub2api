/**
 * The browser-facing API.
 *
 * The panel cannot call sub2api directly: the control plane lives on another
 * origin (CORS), the session token must never reach page scripts, and the pay
 * centre needs a CSRF handshake. Everything therefore goes through these
 * routes on the host.
 *
 * Host authentication runs in lib/host-access.js before the per-route
 * origin, method and content-type checks in this module.
 * @module dsh-sub2api/routes
 */

import { randomUUID } from "node:crypto";
import { creditFor, multiplierFor, PROVIDER, ROUTE_PREFIX } from "./constants.js";
import { accountRechargePage, createRechargeOrder, describeOrderStatus, fetchOrderStatus, readPayPricing } from "./pay.js";
import { accountView, formatCredit, redemptionView, usageHistory, usageSummary } from "./billing.js";
import { loginOrRegister } from "./sub2api/auth.js";
import {
  confirmPasswordReset,
  readPublicPolicy,
  requestPasswordReset,
  translateResetFailure,
} from "./sub2api/password.js";
import { blockedTarget, boundKeyGroup, chooseGroup, matchesNewGroup, matchesPreference, pickKey, provisionAccount, usableSecret } from "./sub2api/provision.js";
import { sessionFromAuth } from "./sub2api/session.js";
import {
  Sub2ApiError,
  isCrossSiteRequest,
  isManagedKeyId,
  isLoopbackRequest,
  isOwnHostRequest,
  isSameOriginRequest,
  maskSecret,
  redactSecrets,
  readJsonBody,
  writeJson,
} from "./util.js";

/**
 * Whether a catalogue failure is "the account has no credit".
 *
 * The gateway's own 403 carries `code: INSUFFICIENT_BALANCE`, but an error proxied through
 * another envelope often only keeps the English sentence ("Insufficient account balance").
 * Matching both is what lets a top-up lift the backoff immediately instead of waiting the
 * generic 2-minute window.
 * @param {{code?: string, message?: string} | undefined} error
 * @returns {boolean}
 */
export function looksBalanceBlocked(error) {
  if (error === undefined || error === null) return false;
  if (String(error.code ?? "") === "INSUFFICIENT_BALANCE") return true;
  return /insufficient[\s._-]*(?:account[\s._-]*)?balance|余额不足/i.test(String(error.message ?? ""));
}

/** Minimum retry delay for panel refreshes, without blocking user action. */
export function catalogRetryDelay(status) {
  if (Number(status) === 429) return 300_000;
  return Number(status) >= 500 ? 20_000 : 120_000;
}

/**
 * The 提示词缓存 row: judge the newest request, not the newest *number*.
 *
 * A stream whose upstream omitted the cache fields used to be skipped here, so an older
 * model's 92% was reported as "最近一次命中" while the last three requests were a model that
 * reports nothing at all. The user just ran that last request; the row has to speak about it.
 * @param {Array<Record<string, any>>} streams oldest first, the adapter's ring
 * @returns {{ok: boolean, detail: string, tone?: "warn"} | undefined}
 */
export function describeCache(streams) {
  const tracked = streams.filter((entry) => Number.isFinite(entry.cacheRate) || entry.cacheUnknown === true);
  if (tracked.length === 0) return undefined;
  const known = tracked.filter((entry) => Number.isFinite(entry.cacheRate));
  const latest = tracked[tracked.length - 1];
  const pct = (value) => `${(value * 100).toFixed(0)}%`;
  const avg = known.length > 0 ? known.reduce((sum, entry) => sum + entry.cacheRate, 0) / known.length : undefined;

  if (latest.cacheUnknown === true) {
    return known.length === 0
      ? { ok: true, detail: `最近 ${tracked.length} 次请求上游都没返回缓存信息（新会话第一轮、或这个上游不统计）。对话变长后仍不出现，说明是上游不报` }
      : { ok: true, detail: `最近一次请求（${latest.model}）上游没返回缓存信息；有缓存数据的 ${known.length} 次平均 ${pct(avg)}` };
  }
  const extra = tracked.length > known.length ? `；另有 ${tracked.length - known.length} 次上游没返回缓存信息` : "";
  return latest.cacheRate > 0
    ? { ok: true, detail: `最近一次（${latest.model}）命中 ${pct(latest.cacheRate)}，有缓存数据的 ${known.length} 次平均 ${pct(avg)}${extra}` }
    : { ok: false, tone: "warn", detail: `最近一次（${latest.model}）没命中（${pct(latest.cacheRate)}）。同一段对话里换模型、改早期消息或压缩上下文都会让前缀失效；一直为 0 也可能这个上游没有开缓存${extra}` };
}

// Local attempts are not charges. Do not join them to account-wide rows by
// time/model, or expose session identifiers, raw errors or request content.
function recentRequests(attempts) {
  return attempts.map(({ startedAt, model, purpose, outcome, retries }) => ({
    startedAt, model, purpose, outcome, retries,
  }));
}

/**
 * @param {object} deps
 * @param {() => any} [deps.defaultModel] optional host service
 * @param {import("./sub2api/api.js").Sub2ApiApi} deps.api
 * @param {import("./sub2api/session.js").SessionStore} deps.session
 * @param {import("./sub2api/catalog.js").ModelCatalog} deps.catalog
 * @param {() => any} deps.cfg resolved configuration, re-read per request
 * @param {(apiKey: string) => Promise<number>} deps.refreshCatalog
 * @param {() => (string | undefined)} [deps.bindHost] the listener's bind address
 * @param {{info: Function, warn: Function}} deps.logger
 * @returns {Array<{kind: "exact", path: string, handler: Function}>}
 */
export function makeRoutes(deps) {
  const { api, session, catalog, cfg, logger, panel, announceCatalog, version, bindHost } = deps;

  /**
   * Every route in this module goes through here, so the fence cannot be forgotten by a
   * handler added later: the outer client-side checks live in {@link makeRoute}, and the
   * policies this instance was built with are attached once.
   */
  const defineRoute = (method, path, handler) => makeRoute(method, path, (body, req) =>
    accountAction(path.slice(ROUTE_PREFIX.length), body, () => handler(body, req),
      req.headers?.["x-dsh-account-view"], req), {
    strict: () => cfg().strictHost === true,
    bindHost,
  });

  /** Orders created by this process, keyed by the pay centre's order number. */
  const orders = new Map();
  /**
   * Serialises sign-in and provisioning.
   *
   * Two concurrent `/auth` calls on an account with no key each listed keys, each saw
   * none, and each created one — measured against the live gateway: six concurrent
   * requests left four keys named `dsh` on the account, and the gateway does not refuse
   * duplicate names. One login at a time is enough to make the second request see what
   * the first created.
   * @type {Promise<unknown> | undefined}
   */
  let authInFlight;
  let busyAction;
  let statusPending;
  let revision = 0;
  let accountGeneration = 0;

  // An existing tab can open history AFTER another tab has already signed in.
  // A revision captured at request start cannot detect this. Pair each view
  // with an opaque, process-local marker. Never send a user ID or token in a
  // URL/header. This is a freshness check, in addition to host authentication.
  let view;
  function accountViewId() {
    const scope = JSON.stringify([cfg().apiBase, session.epoch, accountGeneration, session.keyRevision]);
    if (scope !== view?.scope) view = { scope, id: randomUUID() };
    return view.id;
  }

  // Only resolve a group for the account page or a requested diagnosis.
  // Sidebar polling and catalogue reads must never enumerate an account's keys.
  async function readBoundGroup(token, key) {
    if (!token || !usableSecret(key)) return null;
    const signal = AbortSignal.timeout(Math.min(3500, cfg().controlTimeoutMs ?? 12000));
    const [listed] = await Promise.all([safe(() => api.listKeys(token, { signal })), catalog.load()]);
    return boundKeyGroup(listed, key, cfg());
  }

  function checkView(id) {
    if (id != null && id !== accountViewId()) {
      throw new Sub2ApiError("账号、密钥或站点已切换，请刷新面板后重试", { code: "account_changed", status: 409 });
    }
  }

  function checkGroup(body) {
    if (body?.expectedGroupRevision != null && body.expectedGroupRevision !== catalog.generation) {
      throw new Sub2ApiError("密钥分组已变更，请刷新后重新核对模型和倍率", { code: "group_changed", status: 409 });
    }
  }

  // Different tabs, the sidebar badge and the panel can ask simultaneously.
  // An account change invalidates both the read and any response still in transit.
  function readStatus() {
    if (statusPending) return statusPending;
    const before = revision;
    const pending = status().then((result) => {
      if (revision !== before) throw new Sub2ApiError("账号状态已变化，请刷新", { code: "account_changed", status: 409 });
      return result;
    }).finally(() => {
      if (pending === statusPending) statusPending = undefined;
    });
    statusPending = pending;
    return pending;
  }

  const exclusiveActions = new Set([
    "/auth", "/logout", "/key", "/key/reveal", "/models/default", "/password/forgot", "/password/reset",
    "/models/visible", "/models/context",
    "/redeem", "/recharge", "/recharge/link",
  ]);

  async function checkUser(expected) {
    const current = await session.read();
    if (String(current?.user?.id ?? "") !== String(expected)) {
      throw new Sub2ApiError("账号已切换，请刷新面板后重试", { code: "account_changed", status: 409 });
    }
  }

  // A request from another tab must never replay a payment, key rotation,
  // redemption code or password against the account/site that replaces it.
  async function accountAction(action, body, run, viewId, req) {
    // Old browser bundles supplied only the site and numeric user ID. Both
    // can be unchanged after a new login. Reject those forms before any I/O.
    // Fetch metadata is a migration hint, never used for authentication.
    const browserForm = req.headers?.["sec-fetch-site"] != null
      || (req.headers?.origin && body?.expectedBase != null && body?.expectedUserId != null);
    if (req.method === "POST" && browserForm && !viewId && !body?.expectedViewId) {
      throw new Sub2ApiError("页面缺少本次登录标识，请刷新整个 DSH 页面后再操作", {
        code: "account_changed", status: 409,
      });
    }
    // The payment origin can change independently of the API origin. Check
    // it before requesting prices, opening an existing order or creating one.
    if (body?.expectedPayBase != null && body.expectedPayBase !== cfg().payBase) {
      throw new Sub2ApiError("支付站已切换，请刷新面板后重试", { code: "site_changed", status: 409 });
    }
    if (!exclusiveActions.has(action)) {
      const before = revision;
      checkView(viewId);
      checkView(body?.expectedViewId);
      // Resuming an order is read-only, but it can return a signed cashier link.
      // Reject stale views before requesting the current account's data.
      if (body?.expectedBase != null && body.expectedBase !== cfg().apiBase) {
        throw new Sub2ApiError("站点已切换，请刷新面板后重试", { code: "site_changed", status: 409 });
      }
      if (body?.expectedUserId != null) await checkUser(body.expectedUserId);
      if (before !== revision) {
        throw new Sub2ApiError("账号状态已变化，请刷新", { code: "account_changed", status: 409 });
      }
      const result = await run();
      if (before !== revision) {
        throw new Sub2ApiError("读取期间账号已切换，请重新打开面板", { code: "account_changed", status: 409 });
      }
      checkView(viewId);
      checkView(body?.expectedViewId);
      return viewId == null ? result : { ...result, viewId };
    }
    const base = cfg().apiBase;
    while (authInFlight !== undefined) {
      if (busyAction !== "/auth" || !["/auth", "/logout"].includes(action)) {
        throw new Sub2ApiError("上一项账号操作尚未完成，请稍后重试", {
          code: action === "/recharge" && busyAction === action ? "pay_in_progress" : "account_busy",
          status: 409,
        });
      }
      await authInFlight.catch(() => {});
    }
    if (base !== cfg().apiBase || (body?.expectedBase != null && body.expectedBase !== base)) {
      throw new Sub2ApiError("站点已切换，请刷新面板后重试", { code: "site_changed", status: 409 });
    }
    checkView(viewId);
    checkView(body?.expectedViewId);
    const changesAccount = ["/auth", "/logout", "/key", "/key/delete", "/site/base"].includes(action);
    if (changesAccount) { revision++; statusPending = undefined; }
    busyAction = action;
    const pending = Promise.resolve().then(async () => {
      if (body?.expectedUserId != null) await checkUser(body.expectedUserId);
      return run();
    });
    authInFlight = pending;
    try {
      return await pending;
    } finally {
      if (changesAccount) { revision++; statusPending = undefined; }
      if (authInFlight === pending) {
        authInFlight = undefined;
        busyAction = undefined;
      }
    }
  }

  // Do not retain a signed link after delivery. A second tab may still be
  // polling, so keep a short-lived confirmation scoped to this login only.
  function rememberDelivery(orderNo, userId, payBase) {
    const receipt = { userId, payBase, until: Date.now() + 120_000 };
    orders.set(orderNo, receipt);
    setTimeout(() => {
      if (orders.get(orderNo) === receipt) orders.delete(orderNo);
    }, 120_000).unref();
  }

  function readOrder(orderNo) {
    const entry = orders.get(orderNo);
    if (entry?.until !== undefined && entry.until <= Date.now()) {
      orders.delete(orderNo);
      return undefined;
    }
    return entry;
  }

  // The order status endpoint is signed by the cashier. Keep its token out of
  // status responses and never accept an arbitrary checkout URL from the client.
  function rememberOrder(order, userId, payBase) {
    for (const [key, value] of orders) {
      if (value.expires !== undefined && value.expires * 1000 < Date.now() - 5 * 60_000) orders.delete(key);
    }
    const { checkoutUrl, orderNo, expires, checkoutToken, payableYuan } = order;
    const current = readOrder(orderNo);
    if (current && current.userId === userId && current.payBase === payBase) {
      // An old pricing response must not resurrect a settled payment link.
      if (current.until !== undefined) return null;
      if (current.expires !== expires || current.checkoutToken !== checkoutToken) current.waitingAt = undefined;
      Object.assign(current, { expires, checkoutToken });
    } else {
      orders.set(orderNo, { userId, payBase, expires, checkoutToken });
    }
    return { checkoutUrl, orderNo, expires, ...(Number.isFinite(payableYuan) ? { payableYuan } : {}) };
  }

  async function pollOrder(orderNo, known, generation) {
    // A later failure or a different state must invalidate a previous "pending".
    known.waitingAt = undefined;
    const data = await fetchOrderStatus({
      payBase: known.payBase,
      orderNo,
      expires: known.expires,
      checkoutToken: known.checkoutToken,
      timeoutMs: Math.min(cfg().controlTimeoutMs ?? 12000, 15000),
    });
    checkAccount(generation, known.payBase);
    let status = describeOrderStatus(data);
    // Preserve a received notice during this order's lifetime. A stale
    // "pending" response is not enough to tell someone to pay again.
    if (status.paid || (status.tone === "progress" && String(data.status).toLowerCase() === "pending")) {
      known.awaitingConfirmation = true;
    }
    if (status.tone === "pending") {
      if (known.awaitingConfirmation) status = { tone: "progress", text: "支付状态待核实" };
      else known.waitingAt = Date.now();
    }
    const raw = { status: data?.status, delivery_status: data?.delivery_status, is_expired: data?.is_expired };
    if (status.tone === "done") {
      rememberDelivery(orderNo, known.userId, known.payBase);
      const token = await session.accessToken().catch(() => undefined);
      const profile = token ? await safe(() => api.profile(token)) : undefined;
      checkAccount(generation, known.payBase);
      // Money just landed, which is what unblocks `/v1/models` on a fresh
      // account, so try the catalog now instead of waiting for the TTL.
      let models;
      try {
        models = { count: await catalog.refresh() };
        // Announce it, like every other refresh path does. Without this the
        // catalogue is up to date but the open model picker keeps the empty
        // directory it built before the top-up, which is the whole point of
        // refreshing here.
        announceCatalog?.();
      } catch (failure) {
        models = {
          count: 0,
          error: failure instanceof Error ? failure.message : String(failure),
        };
      }
      checkAccount(generation, known.payBase);
      return { ...status, raw, profile: accountView(profile), models };
    }
    if (status.tone === "error" && !status.paid) orders.delete(orderNo);
    return { ...status, raw };
  }

  function checkAccount(generation, payBase) {
    if (generation !== accountGeneration || cfg().payBase !== payBase) {
      throw new Sub2ApiError("登录账号或支付站已变更，请重新打开充值页", { code: "account_changed", status: 409 });
    }
  }
  /**
   * The key's billing rate, cached for five minutes.
   *
   * The gateway reports `effective_rate_multiplier` — 6.67 on this one, against 1.00 for
   * the subscription groups — and the panel never showed it, so a user reading "到账 2.4 倍"
   * had no way to learn that usage drains 6.67× faster than the base rate. Money facts
   * belong on screen.
   */
  const billingCache = { at: 0, value: undefined, revision: 0 };

  /**
   * Drop the cached billing rate.
   *
   * `effective_rate_multiplier` belongs to one API key's group, not to the install. Signing
   * in as somebody else, rotating the key or logging out all leave the previous answer
   * standing for up to five minutes, and the panel then quotes another account's rate next
   * to this account's balance — a money figure that is simply wrong.
   */
  const forgetBilling = () => {
    billingCache.revision++;
    billingCache.at = 0;
    billingCache.value = undefined;
  };

  /** When the last automatic catalog sync ran, so a poll cannot storm the gateway. */
  let autoRefreshAt = 0;

  // A reassignment is not a new login. Retain the user's pending receipts
  // and credentials, while making stale directory and rate reads harmless.
  function observeGroup(id, label) {
    if (!catalog.bindGroup(id, label)) return false;
    forgetBilling();
    statusPending = undefined;
    autoRefreshAt = 0;
    announceCatalog?.();
    return true;
  }

  function groupCheck() {
    const current = accountViewId();
    const start = revision;
    const generation = catalog.generation;
    return (group) => {
      // Check again BEFORE starting a diagnostic catalogue read. The outer
      // route guard rejects an obsolete response, but cannot undo its writes.
      checkView(current);
      if (start !== revision || generation !== catalog.generation) {
        throw new Sub2ApiError("密钥或分组已更新，请重新核对", { code: "account_changed", status: 409 });
      }
      return observeGroup(group?.id, group?.name);
    };
  }

  async function refreshBoundCatalog(key, groupId) {
    await catalog.load();
    observeGroup(groupId);
    return deps.refreshCatalog(key);
  }

  /**
   * The site's public switches, cached for five minutes.
   *
   * `password_reset_enabled` changes when an operator flips it, so a long cache would keep the
   * panel offering a flow the site just turned off; five minutes is the same window the billing
   * rate uses, and a failure is never cached.
   * @type {{value?: any, at: number, base: string}}
   */
  const policyCache = { at: 0, base: "", value: undefined };

  /** Where the site's own reset form lives, for the "去站点重置" fallback. */
  const statusResetUrl = () => {
    const configured = String(cfg().resetPasswordUrl ?? "").trim();
    if (configured !== "") return configured;
    const base = String(cfg().apiBase).replace(/\/+$/, "");
    return base === "https://sub.svpai.net" ? `${base}/forgot-password` : `${base}/reset`;
  };

  /**
   * Re-sync the catalog when the panel has a reason to believe it changed.
   *
   * A top-up is the usual trigger and it usually happens on another site, so
   * nothing here can observe it directly: the balance is the only signal. Once
   * it is positive and the catalog is still empty, the gate `/v1/models`
   * enforces is open, and the picker should fill without the user pressing
   * anything. A stale snapshot is refreshed on the same path.
   * @param {number} balance reported account balance, NaN when unknown
   * @param {number | undefined} previous last known value on this account
   */
  async function refreshCatalogIfNeeded(balance, previous) {
    const now = Date.now();
    const funded = Number.isFinite(balance) && balance > 0;
    const newCredit = funded && (previous === undefined || balance > previous);
    if (!newCredit && now - autoRefreshAt < 15000) return;
    if (catalog.inflight !== undefined) return;

    // Back off after a failure: a group with no models would otherwise be
    // retried on every poll, and the answer will not change within seconds.
    // A balance rejection is excluded — funding the account changes the answer
    // immediately, and that is exactly the case this path exists for.
    const blockedByBalance = looksBalanceBlocked(catalog.lastError);
    const failedAt = catalog.lastError?.at;
    // Two kinds of failure, two waits. "This group has no models" will not change in a minute, so
    // the long backoff stands. A 5xx is a maintenance window that usually ends quickly, and holding
    // the panel at 「尚未同步模型目录」 for two minutes after the site comes back is the part the
    // user sees as broken.
    const backoffMs = catalogRetryDelay(catalog.lastError?.status);
    if (blockedByBalance && !funded) return;
    if (!(blockedByBalance && newCredit) && typeof failedAt === "number" && now - failedAt < backoffMs) return;

    // Two different questions, deliberately answered differently:
    //   - Nothing upstream yet (the common zero-balance install): only worth
    //     trying once the account has credit, which is what `funded` tests.
    //   - A catalogue we already have: refresh on its normal TTL, because a
    //     top-up does not change a list we can already read. Waiting for the TTL
    //     costs nothing — the picker is not empty in the meantime.
    const empty = catalog.isEmpty();
    if (!(blockedByBalance && newCredit) && (empty ? !funded : !catalog.stale)) return;

    autoRefreshAt = now;
    try {
      await catalog.refresh();
      announceCatalog?.();
    } catch {
      // The failure is recorded on the catalog and shown by the panel.
    }
  }

  /** Assemble the panel's view of the world. */
  function modelChoice() {
    const service = deps.defaultModel?.();
    try {
      const selection = service?.currentSelection?.();
      const current = selection?.provider === PROVIDER ? selection.model ?? null : null;
      return {
        supported: typeof service?.saveSelection === "function" && typeof service.currentSelection === "function",
        current,
        missing: Boolean(current && !catalog.snapshot().models.some((m) => m.id === current && m.builtin !== true)),
      };
    } catch {
      return { supported: false, current: null, missing: false };
    }
  }

  async function status() {
    const generation = accountGeneration;
    let stored = await session.read();
    // `apiKey` adopts one when this profile has none (see SessionStore): after an upgrade
    // from a pre-0.16.22 install the session carried over but the reference did not, and the
    // panel would open looking signed in with no key. Reading through it means the first
    // status call heals that instead of leaving the user to notice.
    let apiKey = await session.apiKey();
    const keyRevision = session.keyRevision;
    await catalog.load();
    // The picker must not offer the built-in model to a signed-out profile: it looks
    // selectable and fails on send. This is the one place that knows the answer, so it
    // tells the catalog before the snapshot is built.
    catalog.setAuthenticated(typeof apiKey === "string" && apiKey !== "");
    // The allowlist and the per-model corrections are read from disk once. Awaiting it here
    // means the first status call shows the user's own selection rather than the defaults —
    // on a host that never ran the default-model step, nothing else loads it.
    await panel.load().catch(() => {});

    // Everything the panel needs from the gateway, in one round trip.
    //
    // These four reads are independent — the account snapshot needs the session token,
    // the billing rate needs the API key, subscriptions and usage need the token again —
    // and they used to run one after another, so a cold panel open paid three RTTs before
    // it could render. The token is resolved first because a refresh must happen once, not
    // four times; after that they share one `Promise.all`.
    //
    // `withToken` is kept for the profile read specifically: a 401 after the refresh
    // attempt means the login is gone, and saying "已登录" with an empty balance leaves the
    // user with no way to know why. Anything else falls back to the cached view silently.
    const token = stored === undefined ? undefined : await session.accessToken().catch(() => undefined);
    const rateRevision = billingCache.revision;
    const needRate = typeof apiKey === "string" && apiKey !== ""
      && Date.now() - billingCache.at > 5 * 60_000;

    const signal = AbortSignal.timeout(Math.min(8000, cfg().controlTimeoutMs ?? 12000));
    const [profileResult, rate, subscriptions, usage] = await Promise.all([
      token === undefined
        ? Promise.resolve(undefined)
        : session.withToken((value) => api.profile(value, signal), signal).then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
      needRate ? safe(() => api.billingRate(apiKey, signal)) : Promise.resolve(billingCache.value),
      // `withToken` rather than the bare token: if the access token was rotated by the
      // profile read, these retry once on 401 instead of quietly returning null for a poll.
      token === undefined
        ? Promise.resolve(undefined)
        : safe(() => session.withToken((value) => api.subscriptionSummary(value, signal), signal)),
      token === undefined
        ? Promise.resolve(undefined)
        : safe(() => session.withToken((value) => api.usageDashboardStats(value, signal), signal)),
    ]);

    if (accountGeneration !== generation || session.keyRevision !== keyRevision) {
      throw new Sub2ApiError("账号或密钥已切换，请刷新面板", { code: "account_changed", status: 409 });
    }
    let profile;
    let sessionExpired = false;
    if (profileResult?.error !== undefined) {
      const status = Number(profileResult.error?.status ?? 0);
      sessionExpired = status === 401 || status === 403;
    } else {
      profile = profileResult?.value;
    }
    if (needRate && rate !== undefined && rateRevision === billingCache.revision) {
      observeGroup(undefined, rate.groupLabel);
      billingCache.value = rate;
      billingCache.at = Date.now();
    }

    const previous = deps.lastBalance.value;
    const account = accountView(profile);
    const balance = account?.balance ?? NaN;
    if (Number.isFinite(balance)) deps.lastBalance.value = balance;
    if (!session.expired) await refreshCatalogIfNeeded(balance, previous);
    if (session.expired) {
      // A failed rotation can clear the session while the parallel reads
      // above are running. Never attach old account details to a new view.
      stored = undefined;
      apiKey = undefined;
      sessionExpired = true;
      forgetBilling();
      orders.clear();
      deps.lastBalance.value = undefined;
      catalog.setAuthenticated(false);
    }

    /** @type {Record<string, unknown>} */
    const view = {
      apiBase: cfg().apiBase,
      viewId: accountViewId(),
      billableSessionTitles: cfg().billableSessionTitles === true,
      modelChoice: modelChoice(),
      payBase: cfg().payBase,
      canRecharge: typeof cfg().payBase === "string" && cfg().payBase !== "",
      // The panel's 反馈 tab needs somewhere to send; keeping it in state means the client
      // never hardcodes an address of its own.
      feedbackEmail: cfg().feedbackEmail,
      // Where "忘记密码" goes. The plugin never resets a password itself — that needs the mailbox —
      // so the useful thing it can do is hand over the right page. Configurable because every
      // deployment puts its reset form somewhere else.
      resetPasswordUrl: statusResetUrl(),
      keyName: cfg().keyName,
      loggedIn: stored !== undefined,
      // Drives the panel's "log in again" prompt instead of an unexplained empty balance.
      sessionExpired,
      email: stored?.email ?? stored?.user?.email ?? null,
      user: stored?.user?.id == null ? null : { id: stored.user.id },
      hasKey: typeof apiKey === "string" && apiKey !== "",
      keyMasked: maskSecret(apiKey),
      models: catalog.snapshot(),
      groupRevision: catalog.generation,
      // What one unit of usage actually costs on this key's group.
      rateMultiplier: billingCache.value?.rateMultiplier,
      panel: panel.snapshot(),
      rechargeMultiplier: cfg().rechargeMultiplier,
      // Before live pricing loads, the panel estimates from the configured tiers.
      rechargeTiers: cfg().rechargeTiers,
      currency: "CNY",
      version: version ?? "unknown",
      showSidebarQuota: cfg().showSidebarQuota,
      // The panel names the default window when a model has no measured one.
      defaultContextWindow: cfg().defaultContextWindow,
    };

    if (stored !== undefined) {
      view.subscriptions = subscriptions ?? null;
      view.usage = usageSummary(usage);
      view.profile = account;
    }
    return view;
  }

  /**
   * A gateway without a pay centre cannot recharge. Saying so is the honest
   * answer; building a URL from an empty base produces a broken link to whatever
   * host happens to parse it.
   * @returns {string} the pay centre base
   */
  function requirePayBase() {
    const base = cfg().payBase;
    if (typeof base !== "string" || base === "") {
      throw new Sub2ApiError("这个网关没有配置充值站点，无法在线充值；请联系站点管理员", {
        code: "no_pay_center",
      });
    }
    return base;
  }

  return [
    defineRoute("GET", `${ROUTE_PREFIX}/status`, async () => readStatus()),

    // A freshness hint for an already admitted panel. No credential lookup,
    // profile refresh, catalogue synchronisation or model request belongs here.
    defineRoute("GET", `${ROUTE_PREFIX}/view`, async (_body, req) => {
      const id = req.headers?.["x-dsh-account-view"];
      if (!id || id !== accountViewId()) {
        throw new Sub2ApiError("登录状态已变化，请刷新面板后重试", { code: "account_changed", status: 409 });
      }
      return { modelChoice: modelChoice() };
    }),

    /**
     * One form, two outcomes: log in, or register when the address is new.
     * Provisioning runs before the response so the panel can render the final
     * state in a single round trip.
     */
    defineRoute("POST", `${ROUTE_PREFIX}/auth`, async (body) => {
      // Queue behind any sign-in already running, then do the work again: the earlier
      // caller may have created the key this one would otherwise duplicate.
      const rawAccount = String(body?.email ?? "").trim();
      // Accounts on this family of sites are usually email, but a self-hosted deployment may hand
      // out plain usernames (and the site itself accepts them). Refusing anything without an `@`
      // locked existing users out of the panel entirely.
      const identifier = rawAccount.toLowerCase();
      const looksLikeEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(identifier);
      const looksLikeUsername = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(rawAccount);
      if (!looksLikeEmail && !looksLikeUsername) {
        throw new Sub2ApiError("请输入账号：注册邮箱，或站点上的用户名", { code: "invalid_email" });
      }
      const email = identifier;
      const password = String(body?.password ?? "");
      const promoCode = String(body?.promoCode ?? "").trim();
      // Registering is opt-in. The panel used to pass `allowRegister: true` on every sign-in, so a
      // typo in the address silently created an account on the site and pointed the plugin at it.
      const allowRegister = body?.allowRegister === true;
      if (password.length < 6) {
        throw new Sub2ApiError("密码至少 6 位", { code: "invalid_password" });
      }

      const authBase = cfg().apiBase;
      const checkSite = () => {
        if (authBase !== cfg().apiBase) {
          throw new Sub2ApiError("站点已切换，请刷新面板后重试", { code: "site_changed", status: 409 });
        }
      };
      if (allowRegister) {
        if (!looksLikeEmail) throw new Sub2ApiError("注册需使用有效邮箱，请检查邮箱格式后重试。", { code: "invalid_email" });
        // Recheck the live registration policy before any write. A disabled
        // form or a new web-only verification step supersedes a stale panel.
        const policy = await readPublicPolicy(api, AbortSignal.timeout(8000));
        checkSite();
        if (policy.registration === false) {
          throw new Sub2ApiError("当前站点未开放自助注册，请联系站点管理员处理。", { code: "registration_disabled", status: 403 });
        }
        if (policy.requiresWebRegistration) {
          throw new Sub2ApiError("当前站点存在验证等限制，请前往站点网页完成注册验证后再返回登录。", { code: "web_registration_required", status: 403 });
        }
        if (promoCode && policy.promoEnabled === false) {
          throw new Sub2ApiError("当前站点已关闭优惠码，请删除优惠码后重新确认。", { code: "promo_disabled", status: 400 });
        }
      }
      const { mode, auth } = await loginOrRegister({ api, email, password, promoCode, allowRegister, checkSite });
      checkSite();
      const record = sessionFromAuth(auth, email);
      const previous = await session.read();
      const changed = session.blocked || (!previous && cfg().autoProvision !== false) || (previous && (previous.user?.id !== record.user?.id ||
        (record.user?.id == null && previous.email !== record.email)));
      accountGeneration += 1;
      orders.clear();
      deps.lastBalance.value = undefined;
      autoRefreshAt = 0;
      if (changed) {
        // A failed/disabled provisioning step must never leave account A's
        // inference credential available while the panel is showing account B.
        await session.clear();
        await catalog.reset();
        await panel.clearManagedKeyId?.();
        announceCatalog?.();
      }
      await session.write(record, { login: true });
      // A different account (or a re-login onto another key) means the cached rate is
      // about somebody else's group.
      forgetBilling();

      // `autoProvision: false` means the operator wants sign-in only — the key
      // is created by hand. Honouring it matters most on a gateway where keys
      // are issued out of band; silently provisioning anyway creates keys nobody
      // asked for.
      const provisioned =
        cfg().autoProvision === false
          ? { steps: [], ready: true }
          : await provisionAccount({
              api,
              accessToken: auth.access_token,
              keyName: cfg().keyName,
              groupId: cfg().groupId,
              keyGroup: cfg().keyGroup,
              saveApiKey: (key) => session.setApiKey(key),
              refreshCatalog: refreshBoundCatalog,
              managedKeyId: () => readManagedKeyId(panel),
              recordManagedKey: (id) => panel.setManagedKeyId(id),
              clearManagedKeyId: () => panel.clearManagedKeyId?.(),
              logger,
            });

      logger.info?.(`[sub2api] ${mode === "register" ? "注册" : "登录"}成功`);
      return { mode, steps: provisioned.steps, ready: provisioned.ready, state: await status() };
    }),

    defineRoute("POST", `${ROUTE_PREFIX}/logout`, async () => {
      accountGeneration += 1;
      const remoteLogout = await session.signOut();
      orders.clear();
      autoRefreshAt = 0;
      await panel.clearManagedKeyId?.();
      // The rate and the balance belong to the account that just left.
      forgetBilling();
      // Without this the model picker keeps offering the previous account's
      // catalogue, and the next login — often a zero-balance one, where
      // `/v1/models` fails — never overwrites it.
      await catalog.reset();
      deps.lastBalance.value = undefined;
      announceCatalog?.();
      return { ok: true, remoteLogout, state: await status() };
    }),

    /**
     * Create the key this plugin owns, or hand back the one that already
     * carries its name. `force` skips the reuse and rotates the secret, which
     * is what the panel's 「重建密钥」 button asks for.
     */
    defineRoute("POST", `${ROUTE_PREFIX}/key`, async (body) => {
      if (body && Object.hasOwn(body, "groupId") && (!Number.isSafeInteger(body.groupId) || body.groupId <= 0)) {
        throw new Sub2ApiError("分组编号无效，未更改密钥", { code: "group_unavailable", status: 400 });
      }
      const token = await session.accessToken();

      // The group is not optional: the gateway rejects an ungrouped key with
      // "API Key is not assigned to any group", so every call fails afterwards.
      // `chooseGroup` is the same rule provisioning uses, and it is the reason a
      // fresh install works at all — the rebuild button must not take a cheaper
      // path and hand back a key that cannot be used.
      const [groups, profile] = await Promise.all([
        safe(() => api.groups(token)),
        safe(() => api.profile(token)),
      ]);
      const forced = typeof body?.groupId === "number" ? body.groupId : cfg().groupId;
      const chosenGroup = chooseGroup({
        forced,
        groups: Array.isArray(groups) ? groups : [],
        allowed: profile?.allowed_groups,
        preferred: cfg().keyGroup,
      });
      const groupId = chosenGroup;

      const listed = await api.listKeys(token);
      if (!Array.isArray(listed?.items) || Number(listed.total) > listed.items.length) {
        throw new Sub2ApiError("密钥列表不完整，未重复创建，请稍后重试", { code: "keys_unreadable" });
      }
      const requested = forced != null || (cfg().keyGroup != null && cfg().keyGroup !== "");
      if (forced == null && requested && !matchesPreference(groups, cfg().keyGroup, groupId)) {
        throw new Sub2ApiError("无法确认指定分组，请核对站点设置", { code: "group_unavailable" });
      }
      const existing = pickKey(listed.items, cfg().keyName, {
        wantGroup: requested ? groupId : undefined,
        managedId: readManagedKeyId(panel),
      });
      const usable = existing?.group_id != null && (!requested || existing.group_id === groupId);
      if (body?.force !== true && blockedTarget(listed.items, cfg().keyName, requested ? groupId : undefined, existing)) {
        throw new Sub2ApiError("同名密钥不可用、已隐藏或分组信息不一致，未重复创建。请到站点核对密钥和分组。", { code: "key_unreadable" });
      }
      if (usable && body?.force !== true) {
        await session.setApiKey(existing.key);
        if (existing.id !== readManagedKeyId(panel)) await panel.clearManagedKeyId?.();
        // Reusing a key may still mean a different group than the cached rate described.
        forgetBilling();
        const models = await refreshBoundCatalog(existing.key, existing.group_id).catch(() => 0);
        return {
          ok: true,
          reused: true,
          keyMasked: maskSecret(existing.key),
          groupId: existing.group_id ?? null,
          groups: Array.isArray(groups) ? groups : [],
          models,
          state: await status(),
        };
      }

      // Read the recorded id *before* creating the replacement: `setManagedKeyId` below
      // overwrites it with the new key, and reading afterwards compared the old key with
      // the new one's id — always false, so the rotation this route exists for never ran
      // and every rebuild left another `dsh` key behind.
      const recorded = readManagedKeyId(panel);

      if (groupId == null && !Array.isArray(groups)) {
        throw new Sub2ApiError("读取分组失败，请稍后重试", { code: "group_unavailable" });
      }
      const created = await api.createKey(token, { name: cfg().keyName, groupId });
      if (!usableSecret(created?.key)) {
        throw new Sub2ApiError("服务器没有返回密钥值", { code: "key_missing" });
      }
      if (!matchesNewGroup(created, groupId)) {
        throw new Sub2ApiError("无法确认新密钥的分组，未替换原凭据。请到站点核对，避免重复创建", { code: "group_unavailable" });
      }
      await session.setApiKey(created.key);
      forgetBilling();
      if (isManagedKeyId(created.id) && typeof panel.setManagedKeyId === "function") {
        await panel.setManagedKeyId(created.id);
      } else {
        await panel.clearManagedKeyId?.();
      }

      // Rotate rather than accumulate — but only remove what this plugin created.
      // A key with the same name may be the user's own, and a deleted secret cannot be
      // recovered; without a recorded id it stays.
      const ours = recorded !== undefined && existing?.id === recorded;
      const distinct = isManagedKeyId(created.id) && created.id !== recorded && existing?.key !== created.key;
      // A move is not a rotation. Another profile or client may still need
      // the previous group's models, even when the user requested a new key.
      const rotateInPlace = body?.force === true && existing?.group_id === created.group_id;
      if (ours && distinct && (rotateInPlace || existing.group_id == null)) {
        await safe(() => api.deleteKey(token, existing.id));
      }

      const models = await refreshBoundCatalog(created.key, created.group_id ?? groupId).catch(() => 0);

      return {
        ok: true,
        reused: false,
        keyMasked: maskSecret(created.key),
        groupId: created.group_id ?? groupId ?? null,
        groups: Array.isArray(groups) ? groups : [],
        models,
        state: await status(),
      };
    }),

    defineRoute("GET", `${ROUTE_PREFIX}/key/group`, async () => {
      const accept = groupCheck();
      const token = await session.accessToken().catch(() => undefined);
      const key = await session.apiKey();
      const group = await readBoundGroup(token, key);
      return accept(group) ? { group, catalogChanged: true } : { group };
    }),

    /** One-shot plaintext reveal for the copy button; loopback only, never cached. */
    defineRoute("POST", `${ROUTE_PREFIX}/key/reveal`, async () => {
      // Same split as chat: a signed-in profile without a key is a different problem from
      // not being signed in, and the fix is the 创建 button rather than a login form.
      const apiKey = await session.requireApiKey();
      return { key: apiKey };
    }),

    /** Re-read the account snapshot without a full login. */
    defineRoute("GET", `${ROUTE_PREFIX}/profile`, async () => {
      const token = await session.accessToken();
      // The profile call is the one that has to speak up. Swallowing a 401 here produced
      // `{profile: null, groups: []}` with ok:true — measured by breaking both tokens — so
      // the panel showed an empty balance with no hint that the login had expired. A
      // network failure keeps the cached view; an auth failure does not.
      let profile;
      try {
        profile = await api.profile(token);
      } catch (error) {
        const status = Number(error?.status ?? 0);
        if (status === 401 || status === 403) {
          throw new Sub2ApiError(
            "登录状态已过期，请打开 设置 → dsh-sub2api 使用原邮箱和密码重新登录，已有密钥会保留。",
            { code: "session_expired", status, cause: error },
          );
        }
        profile = undefined;
      }
      const [groups, subscriptions, usage] = await Promise.all([
        safe(() => api.groups(token)),
        safe(() => api.subscriptionSummary(token)),
        safe(() => api.usageDashboardStats(token)),
      ]);
      return { profile: accountView(profile), groups: groups ?? [], subscriptions: subscriptions ?? null, usage: usageSummary(usage) };
    }),

    // Loaded only when the user opens their account-wide usage history.
    defineRoute("GET", `${ROUTE_PREFIX}/usage`, async () => {
      const generation = accountGeneration;
      const raw = await session.withToken((token) => api.usageHistory(token));
      if (generation !== accountGeneration) {
        throw new Sub2ApiError("账号已切换，请刷新面板", { code: "account_changed", status: 409 });
      }
      const history = usageHistory(raw);
      if (!history) throw new Sub2ApiError("站点没有返回可读取的用量明细", { code: "usage_unavailable" });
      const attempts = deps.adapter?.recentStreams?.() ?? [];
      return { ...history, localRequests: recentRequests(attempts) };
    }),

    defineRoute("GET", `${ROUTE_PREFIX}/models`, async () => {
      await catalog.load();
      return { ...catalog.snapshot(), groupRevision: catalog.generation };
    }),

    defineRoute("POST", `${ROUTE_PREFIX}/models/refresh`, async () => {
      // A manual sync is also the user's way to check an out-of-band
      // change. Let the next status use a fresh quote, even after a denial.
      forgetBilling();
      statusPending = undefined;
      let count = 0;
      let error;
      try {
        count = await catalog.refresh();
      } catch (failure) {
        // A refresh failure is data the panel shows, not an HTTP error: the
        // usual case is a zero-balance account, which is expected, not a fault.
        error = {
          code: failure instanceof Sub2ApiError ? failure.code : undefined,
          message: failure instanceof Error ? failure.message : String(failure),
          status: failure instanceof Sub2ApiError ? failure.status : undefined,
        };
      }
      if (error === undefined) announceCatalog?.();
      return {
        ok: error === undefined,
        count,
        error: error ?? null,
        models: catalog.snapshot(),
      };
    }),

    // Deliberately separate from sync, login and payment. There is no inference call here.
    defineRoute("POST", `${ROUTE_PREFIX}/models/default`, async (body) => {
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      if (!id || body?.confirm !== true) {
        throw new Sub2ApiError("请确认要设置的新会话默认模型", { code: "confirmation_required" });
      }
      if (!modelChoice().supported) {
        throw new Sub2ApiError("请在 DSH 对话框中选择模型", { code: "selection_unavailable" });
      }
      await catalog.load();
      if (!await session.apiKey()) throw new Sub2ApiError("请先绑定可用密钥", { code: "missing_key" });
      checkGroup(body);
      const listed = catalog.snapshot().models.find((m) => m.id === id && m.builtin !== true);
      if (!listed) throw new Sub2ApiError("请从当前可见的站点模型中选择", { code: "unknown_model" });
      await deps.defaultModel().saveSelection({ provider: PROVIDER, model: id });
      const choice = modelChoice();
      if (choice.current !== id) {
        throw new Sub2ApiError("DSH 未确认保存，请在新对话中手动选择并核对", { code: "selection_unconfirmed" });
      }
      return { ok: true, modelChoice: choice };
    }),

    /** Save which models the picker offers. An empty list restores "show all". */
    defineRoute("POST", `${ROUTE_PREFIX}/models/visible`, async (body) => {
      checkGroup(body);
      const ids = Array.isArray(body?.ids) ? body.ids.map((id) => String(id)) : [];
      const known = new Set(catalog.snapshot().all.map((model) => model.id));
      const unknown = ids.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        throw new Sub2ApiError(`这些模型不在当前目录里：${unknown.slice(0, 3).join("、")}`, {
          code: "unknown_model",
        });
      }
      await panel.setVisible(ids);
      announceCatalog?.();
      return { ok: true, ids, models: catalog.snapshot() };
    }),

    /** Correct one model's capacity, or clear the correction with null. */
    defineRoute("POST", `${ROUTE_PREFIX}/models/context`, async (body) => {
      checkGroup(body);
      const id = String(body?.id ?? "").trim();
      if (id === "") throw new Sub2ApiError("缺少模型 id", { code: "invalid_model" });

      const known = catalog.snapshot().all.some((model) => model.id === id);
      if (!known) throw new Sub2ApiError(`未知模型：${id}`, { code: "unknown_model" });

      let value = body?.contextWindow;
      if (value === null || value === undefined || value === "") {
        value = null;
      } else {
        value = Number(value);
        if (!Number.isFinite(value) || value < 1000) {
          throw new Sub2ApiError("上下文窗口至少 1000 tokens", { code: "invalid_context" });
        }
      }

      await panel.setContextOverride(id, value);
      announceCatalog?.();
      return { ok: true, overrides: panel.contextOverrides(), models: catalog.snapshot() };
    }),

    /**
     * One checklist that names what is actually wrong, instead of leaving the
     * user to guess from three separate cards.
     */
    defineRoute("GET", `${ROUTE_PREFIX}/diagnose`, async () => {
      const accept = groupCheck();
      let catalogChanged = false;
      const checks = [];
      const add = (id, label, ok, detail, tone) => {
        const entry = { id, label, ok };
        if (detail !== undefined) entry.detail = detail;
        if (tone !== undefined) entry.tone = tone;
        checks.push(entry);
        return entry;
      };

      const stored = await session.read();
      add("login", "登录状态", stored !== undefined, stored?.email ?? "未登录");

      const token = stored === undefined ? undefined : await session.accessToken().catch(() => undefined);
      add("token", "访问令牌", typeof token === "string", token ? "有效" : "无法获取");

      const apiKey = await session.apiKey();
      add("key", "API 密钥", typeof apiKey === "string" && apiKey !== "", apiKey ? maskSecret(apiKey) : "未创建");

      if (token) {
        const triedProfile = await attempt(() => api.profile(token));
        const profile = triedProfile.value;
        const balance = accountView(profile)?.balance;
        const profileStatus = Number(triedProfile.error?.status ?? 0);
        add(
          "profile",
          "账号资料",
          profile !== undefined,
          profile !== undefined
            ? `余额 ${formatCredit(balance)}`
            : profileStatus >= 500
              ? `站点自己出错了（HTTP ${profileStatus}），不是账号的问题`
              : profileStatus === 401 || profileStatus === 403
                ? "登录失效了，点「重新登录」"
                : "读取失败，稍后再试",
        );
        const funded = Number.isFinite(balance) && balance > 0;
        const balanceCheck = add(
          "balance",
          "余额",
          funded,
          Number.isFinite(balance) ? formatCredit(balance) : "未知",
          funded ? undefined : "warn",
        );
        balanceCheck.known = Number.isFinite(balance);
      }

      if (typeof apiKey === "string" && apiKey !== "") {
        const [tried, group] = await Promise.all([
          attempt(() => api.gatewayBilling(apiKey)),
          readBoundGroup(token, apiKey),
        ]);
        catalogChanged = accept(group);
        const billing = tried.value;
        const ungrouped = billing === undefined;
        // A 5xx is the site being broken, not the key being refused. Reporting "key rejected"
        // for a maintenance window sends the user to rebuild a key that is perfectly fine.
        const status = Number(tried.error?.status ?? 0);
        const siteDown = status >= 500;
        add(
          "group",
          "密钥分组",
          !ungrouped && group !== null && !group.mismatch,
          ungrouped
            ? siteDown
              ? `站点自己出错了（HTTP ${status}），不是密钥的问题，稍后再看`
              : status === 401 || status === 403
                ? "网关拒绝访问计费信息。请先核对密钥权限、分组与余额。"
                : "暂时无法核对计费信息，请稍后重试。无需重建密钥。"
            : group === null
              ? "计费信息可读，分组未核实。请在站点核对该密钥。"
              : `${group.id} 组${group.name ? `（${group.name}）` : ""}`
                + (group.mismatch
                  ? "与登录配置不同。重新登录可能换组，请先核对模型和费率。充值不会换组。"
                  : "。可用模型以这把密钥的目录为准。"),
          ungrouped || group === null || group.mismatch ? "warn" : undefined,
        );

        const models = await safe(() => catalog.refresh(apiKey));
        if (models === undefined) {
          const error = catalog.lastError;
          const siteStatus = Number(error?.status ?? 0);
          if (siteStatus >= 500) {
            add("catalog", "模型目录", false, `站点自己出错了（HTTP ${siteStatus}），稍后再同步`, "warn");
          } else {
            // Insufficient funds is a reason for a refused request. It is
            // not an observation of the account balance or subscription.
            const balanceBlocked = looksBalanceBlocked(error);
            add(
              "catalog",
              "模型目录",
              false,
              balanceBlocked ? "余额不足" : error?.message ?? "同步失败",
              "warn",
            );
          }
        } else {
          if (catalogChanged) announceCatalog?.();
          const rows = catalog.snapshot().all;
          const aliases = rows.reduce((n, row) => n + (row.aliases?.length ?? 0), 0);
          const count = rows.filter((row) => !row.builtin).length;
          add("catalog", "模型目录", models > 0, aliases > 0
            ? `${count} 个模型，已合并 ${aliases} 个别名。不同名称的价格可能不同`
            : `${count} 个模型`);
        }
      }

      // The question "the reply just stops" cannot be answered from the gateway side alone:
      // a clean finish, a mid-stream 5xx and a client abort look identical from outside. These
      // rows come from the adapter's in-memory ring and say which shape actually happened.
      const streams = deps.adapter?.recentStreams?.() ?? [];
      if (streams.length > 0) {
        const label = { ok: "正常结束", interrupted: "中途中断", failed: "未出字即失败", aborted: "被取消", retried: "已重试" };
        const detail = streams
          .slice(-3)
          .map((entry) => {
            const clock = new Date(entry.at).toLocaleTimeString("zh-CN", { hour12: false });
            const bits = [`${clock} ${entry.model}`, `${(entry.ms / 1000).toFixed(1)}s`, `${entry.chunks ?? 0} 片`];
            bits.push(label[entry.outcome] ?? String(entry.outcome));
            if (entry.status) bits.push(`HTTP ${entry.status}`);
            if (entry.code) bits.push(String(entry.code));
            if (Number.isFinite(entry.cacheRate)) bits.push(`缓存 ${(entry.cacheRate * 100).toFixed(0)}%`);
            else if (entry.cacheUnknown === true) bits.push("上游未报缓存");
            return bits.join(" · ");
          })
          .join("；");
        const anyBroken = streams.some((entry) => entry.outcome === "interrupted" || entry.outcome === "failed");
        add("streams", "最近流式请求", !anyBroken, detail, anyBroken ? "warn" : undefined);
      }

      // Whether the upstream is actually reusing the prompt prefix is a cost question the
      // panel could not answer before: a full re-send every turn looks identical to a cached
      // one from the outside. Only the upstream's usage says which happened, so report it.
      const cacheRow = describeCache(streams);
      if (cacheRow !== undefined) {
        add("cache", "提示词缓存", cacheRow.ok, cacheRow.detail, cacheRow.tone);
      }

      const failing = checks.filter((check) => !check.ok);
      return {
        checks,
        ...(catalogChanged ? { catalogChanged: true } : {}),
        ok: failing.length === 0,
        summary: failing.length === 0 ? "一切正常" : `${failing.length} 项需要处理`,
      };
    }),

    /** A normal website login, with no reusable token in the browser URL. */
    defineRoute("POST", `${ROUTE_PREFIX}/recharge/link`, async () => {
      const payBase = requirePayBase();
      const apiBase = cfg().apiBase;
      const stored = await session.read();
      if (stored?.user?.id == null) throw new Sub2ApiError("请先登录账号", { code: "no_user_id" });
      const settings = await safe(() => api.publicSettings(AbortSignal.timeout(5000)));
      return accountRechargePage({ apiBase, payBase, menus: settings?.custom_menu_items });
    }),

    // The signed-in form also contains a pending order, which can change in
    // another tab. Never reuse it for another account or cache it for an hour.
    defineRoute("POST", `${ROUTE_PREFIX}/recharge/pricing`, async (body) => {
      const fallback = {
        multiplier: cfg().rechargeMultiplier,
        tiers: cfg().rechargeTiers,
        presets: [],
        source: "config",
      };
      const payBase = cfg().payBase;
      if (!payBase) return { ...fallback, source: "none" };
      const generation = accountGeneration;
      const stored = await session.read();
      const userId = stored?.user?.id;
      if (userId == null) return fallback;

      try {
        const live = await session.withToken((token) => readPayPricing({
          payBase, userId, token,
          theme: body?.theme === "dark" ? "dark" : "light",
          timeoutMs: Math.min(cfg().requestTimeoutMs ?? 15000, 15000),
        }));
        checkAccount(generation, payBase);
        const { pendingOrder, ...prices } = live;
        return {
          ...(Number.isFinite(prices.multiplier) ? { ...prices, source: "live" } : { ...fallback, ...prices }),
          ...(pendingOrder ? { pendingOrder: rememberOrder(pendingOrder, userId, payBase) } : {}),
        };
      } catch (error) {
        checkAccount(generation, payBase);
        logger.warn?.(`[sub2api] 读取支付站价格表失败，使用预估值（${error?.code ?? "unknown"}）`);
        return fallback;
      }
    }),

    defineRoute("POST", `${ROUTE_PREFIX}/recharge`, async (body) => {
      const payBase = requirePayBase();
      const generation = accountGeneration;
      const userId = (await session.read())?.user?.id;
      if (userId == null) throw new Sub2ApiError("请重新登录后再充值", { code: "no_user_id" });
      const token = await session.accessToken();
      checkAccount(generation, payBase);
      const raw = body?.amountYuan;
      if (typeof raw !== "number" && !(typeof raw === "string" && /^\d+(?:\.\d{1,2})?$/.test(raw.trim()))) {
        throw new Sub2ApiError("请填写正确的充值金额，最多两位小数", { code: "invalid_amount" });
      }
      const amountYuan = Number(raw);
      // Never retry a POST whose response could have been lost after creation.
      const order = await createRechargeOrder({
        payBase, userId, token, amountYuan,
        expectedCredit: body?.expectedCredit,
        estimatedCredit: body?.estimatedCredit,
        theme: body?.theme === "dark" ? "dark" : "light",
        timeoutMs: Math.min(cfg().requestTimeoutMs ?? 20000, 20000),
      });
      checkAccount(generation, payBase);
      const tiers = order.pricing?.tiers ?? cfg().rechargeTiers;
      const multiplier = order.pricing?.multiplier ?? cfg().rechargeMultiplier;
      const tracked = rememberOrder(order, userId, payBase);
      if (!tracked) {
        throw new Sub2ApiError("支付站返回已到账的订单号，请先核对余额和原订单，勿重复支付。", {
          code: "pay_order_conflict", status: 409,
        });
      }
      return {
        ...tracked,
        amountYuan, pricingLive: Boolean(order.pricing),
        estimatedCredit: creditFor(amountYuan, tiers, multiplier),
        multiplier: multiplierFor(amountYuan, tiers, multiplier),
      };
    }),

    // The response to a status request can be delayed in the browser while
    // another window logs out or receives a payment. Recheck only DSH's local
    // record. This does not call the cashier or return a signed URL.
    defineRoute("POST", `${ROUTE_PREFIX}/recharge/check-link`, async (body) => {
      checkView(body?.expectedViewId);
      const known = readOrder(String(body?.orderNo ?? ""));
      const now = Date.now();
      return {
        current: Boolean(known && body?.expectedViewId && body.expectedUserId != null && body.expectedBase === cfg().apiBase
          && body?.expectedPayBase === cfg().payBase && known.payBase === body.expectedPayBase
          && String(known.userId) === String(body.expectedUserId) && !known.checking
          && known.waitingAt <= now && now - known.waitingAt <= 15_000
          && (known.expires === undefined || known.expires * 1000 > now)),
      };
    }),

    defineRoute("POST", `${ROUTE_PREFIX}/recharge/status`, async (body) => {
      const orderNo = String(body?.orderNo ?? "");
      const generation = accountGeneration;
      const userId = (await session.read())?.user?.id;
      const known = readOrder(orderNo);
      if (!known || known.payBase !== cfg().payBase || userId !== known.userId) {
        throw new Sub2ApiError("订单不存在或已过期", { code: "order_gone" });
      }
      checkAccount(generation, known.payBase);
      if (known.until !== undefined) {
        const raw = { status: "approved", delivery_status: "succeeded" };
        return { ...describeOrderStatus(raw), raw };
      }
      // Deduplicate *reads* for the same order. Creation is never replayed.
      if (!known.checking) {
        known.checking = pollOrder(orderNo, known, generation).finally(() => {
          delete known.checking;
        });
      }
      return known.checking;
    }),

    defineRoute("POST", `${ROUTE_PREFIX}/redeem`, async (body) => {
      const code = String(body?.code ?? "").trim();
      if (code === "") throw new Sub2ApiError("请输入兑换码", { code: "invalid_code" });
      const token = await session.accessToken();
      // A wrong code is the most common thing this route sees, and the gateway answers
      // "redeem code not found" in English inside a Chinese panel. Say what it means and
      // what to check, and keep the site's wording only as the cause.
      let result;
      try {
        result = await api.redeem(token, code);
      } catch (error) {
        const said = String(error?.message ?? error);
        if (/not found|不存在|invalid|无效|expired|过期|used|已使用/i.test(said)) {
          throw new Sub2ApiError(
            /过期|expired/i.test(said)
              ? "这个兑换码已经过期了"
              : /已使用|used/i.test(said)
                ? "这个兑换码已经被用过了"
                : "兑换码不正确，或者在这个站点上不存在；请核对后重试",
            { code: "invalid_code", status: error?.status, cause: error },
          );
        }
        throw error;
      }
      const profile = await safe(() => api.profile(token));
      return { ok: true, result: redemptionView(result), profile: accountView(profile) };
    }),

    /**
     * Whether this deployment offers password recovery, and where its own form lives.
     *
     * Asked from the panel before the "忘记密码" link is drawn: offering a flow the site has
     * switched off produces a mailed link that never arrives, which reads as "the plugin is
     * broken" rather than "the operator turned this off".
     */
    defineRoute("GET", `${ROUTE_PREFIX}/password/policy`, async () => {
      const base = cfg().apiBase;
      if (policyCache.base === base && policyCache.value !== undefined && Date.now() - policyCache.at < 5 * 60_000) {
        return { ...policyCache.value, resetPasswordUrl: statusResetUrl() };
      }
      const policy = await readPublicPolicy(api).catch(() => undefined);
      const value = {
        known: policy?.known === true,
        passwordReset: policy === undefined ? true : policy.passwordReset,
        registration: policy === undefined ? true : policy.registration,
        emailVerify: policy?.emailVerify === true,
        requiresWebRegistration: policy?.requiresWebRegistration === true,
        promoEnabled: policy?.promoEnabled !== false,
        affiliateEnabled: policy?.affiliateEnabled === true,
        modelPlazaEnabled: policy?.modelPlazaEnabled === true,
        // A gateway we could not ask is not a gateway we can promise for; say so instead of
        // claiming the switch is on.
        probed: policy !== undefined,
      };
      if (base !== cfg().apiBase) throw new Sub2ApiError("站点已切换，请刷新面板后重试", { code: "site_changed", status: 409 });
      if (policy !== undefined) {
        policyCache.base = base;
        policyCache.value = value;
        policyCache.at = Date.now();
      }
      return { ...value, resetPasswordUrl: statusResetUrl() };
    }),

    /** Mail a reset link. One address in, one sentence out — no account enumeration. */
    defineRoute("POST", `${ROUTE_PREFIX}/password/forgot`, async (body) => {
      const outcome = await requestPasswordReset({ api, email: body?.email }).catch((error) => {
        throw translateResetFailure(error);
      });
      return { ok: true, message: outcome.message };
    }),

    /** Take the token from that mail and set a new password. */
    defineRoute("POST", `${ROUTE_PREFIX}/password/reset`, async (body) => {
      const outcome = await confirmPasswordReset({
        api,
        email: body?.email,
        token: body?.token,
        newPassword: body?.newPassword,
      }).catch((error) => {
        throw translateResetFailure(error);
      });
      return { ok: true, message: outcome.message };
    }),

    defineRoute("GET", `${ROUTE_PREFIX}/announcements`, async () => {
      const token = await session.accessToken().catch(() => undefined);
      if (token === undefined) return { items: [] };
      const items = await safe(() => api.announcements(token));
      return { items: Array.isArray(items) ? items : [] };
    }),
  ];
}

/**
 * Wrap one route with the method guard, the loopback guard and error
 * translation. Keeping this in one place is what stops a new route from
 * shipping without the check.
 */
/**
 * Read the recorded key id without assuming the store has the accessor.
 *
 * The panel store is ours, but a route should not turn a missing method into a failed
 * login — an unrecorded id only means "treat every key as not ours", which is the safe
 * direction anyway.
 * @param {any} panel
 * @returns {number | undefined}
 */
function readManagedKeyId(panel) {
  if (panel === undefined || typeof panel.managedKeyId !== "function") return undefined;
  try {
    const id = panel.managedKeyId();
    return isManagedKeyId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a write is allowed to be treated as ours.
 *
 * Two independent signals, because either alone is bypassable: a JSON content
 * type (a cross-origin page cannot send one without a preflight, and there are
 * no CORS headers to satisfy it) and, when the browser volunteers it, a
 * same-origin `Origin`.
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
function isJsonRequest(req) {
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (type.split(";", 1)[0].trim() !== "application/json") return false;

  const origin = req.headers.origin;
  if (origin === undefined) return true;

  // Compare against the host this request was addressed to, not a hardcoded
  // loopback list: the second works on a desktop and refuses every write from a
  // browser that reached DSH in Docker or on a server. A cross-site page cannot
  // make its Origin match, which is the property actually wanted here.
  return isSameOriginRequest(req);
}

/**
 * Build one route, with the caller-side fence attached.
 * @param {string} method
 * @param {string} path
 * @param {(body: any, req: any) => Promise<any>} handler
 * @param {{strict?: () => boolean, bindHost?: () => (string | undefined)}} [policy]
 */
function makeRoute(method, path, handler, policy = {}) {
  return {
    kind: "exact",
    path,
    handler: async (req, res) => {
      // A browser tells us when a request came from another site; nothing can script this
      // header, so it is a free denial. Only an explicit `cross-site` is treated as one —
      // a non-browser client sends no marker at all.
      if (isCrossSiteRequest(req)) {
        writeJson(res, 403, { ok: false, error: "forbidden: cross-site request" });
        return;
      }
      // Loopback is the desktop case; a same-origin request is the Docker, server
      // and reverse-proxy case. Refusing the second made the panel unusable
      // anywhere but the same machine.
      const claimsOrigin = req.headers?.origin !== undefined || req.headers?.referer !== undefined;
      if (claimsOrigin ? !isSameOriginRequest(req) : !isLoopbackRequest(req)) {
        writeJson(res, 403, { ok: false, error: "forbidden: cross-origin request" });
        return;
      }
      // Opt-in extra fence (`strictHost`): the Host header must name this machine or the
      // listener's own bind address. That is the header DNS rebinding cannot forge, so a
      // page served from a rebound name is refused even though the browser considers it
      // same-origin. Off by default because a deployment reached through a domain would be
      // refused: only the operator knows their own hostnames.
      if (policy.strict?.() === true && !isOwnHostRequest(req, policy.bindHost?.())) {
        writeJson(res, 403, {
          ok: false,
          error: "forbidden: Host 不是本机地址。strictHost 已开启，请用本机地址或配置里的绑定地址访问，或在插件配置里关闭它",
        });
        return;
      }
      if ((req.method ?? "GET").toUpperCase() !== method) {
        writeJson(res, 405, { ok: false, error: `method not allowed: ${req.method}` });
        return;
      }

      let body;
      if (method !== "GET") {
        // Loopback is not the same as same-origin. Any page the user has open
        // can POST to 127.0.0.1 with a simple request, and without this check a
        // `text/plain` body would be parsed as JSON and acted on — deleting the
        // key, logging out, rewriting the allowlist. Requiring a JSON content
        // type forces a preflight, which the browser then blocks for a
        // cross-origin caller because no CORS headers are sent.
        if (!isJsonRequest(req)) {
          writeJson(res, 415, { ok: false, error: "unsupported media type: expected application/json" });
          return;
        }
        // Inside a try: a client that disconnects mid-body makes the async iterator
        // reject with `aborted`, and that used to reject this handler before any response
        // was written — an unhandled rejection in the harness, a bare 400 with no body on
        // the host. A truncated request is a failed request, and it has to say so.
        try {
          body = await readJsonBody(req);
        } catch {
          writeJson(res, 400, { ok: false, error: "请求体没有读完（连接中断）" });
          return;
        }
        if (body === undefined) {
          writeJson(res, 400, { ok: false, error: "invalid JSON body" });
          return;
        }
      }

      try {
        writeJson(res, 200, { ok: true, data: await handler(body ?? {}, req) });
      } catch (error) {
        if (error instanceof Sub2ApiError) {
          writeJson(res, Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 400, {
            ok: false,
            error: error.message,
            code: error.code,
          });
          return;
        }
        const message = redactSecrets(error instanceof Error ? error.message : String(error));
        writeJson(res, 500, { ok: false, error: message });
      }
    },
  };
}

/** Run one optional read, mapping a failure to `undefined` instead of rejecting. */
async function safe(run) {
  try {
    return await run();
  } catch {
    return undefined;
  }
}

/**
 * Run one call and keep both outcomes.
 *
 * Diagnostics needs the reason, not just the absence of a value: "the key was refused" and "the
 * site returned 503" are the same `undefined` to `safe()`, and reporting the first when it is the
 * second sends the user to rebuild a key that is fine.
 * @param {() => Promise<any>} run
 * @returns {Promise<{value?: any, error?: any}>}
 */
async function attempt(run) {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
}
