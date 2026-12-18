/**
 * Recharge hand-off to the pay centre.
 *
 * The pay centre is a separate Laravel service. It only renders the embedded
 * recharge form when the caller proves who the user is: a `user_id` plus a
 * sub2api access token, which it validates by calling
 * `GET {sub2api}/api/v1/user/profile`. A bare link shows a sign-in guide.
 * The public service can opt into Bearer authorization without a client update.
 *
 * The embedded URL stays on the server. A browser can receive an ordinary
 * first-party account link or the cashier's order-specific signature, never
 * the gateway's access token.
 * @module dsh-sub2api/pay
 */

import { Sub2ApiError } from "./util.js";
import { creditFor } from "./constants.js";

const EMBEDDED_PATH = "/embedded/sub-recharge";

/** The first-party website handles its own login. Never follow a menu URL directly. */
export function accountRechargePage({ apiBase, payBase, menus }) {
  const site = new URL(apiBase);
  site.username = site.password = site.hash = site.search = "";
  site.pathname = site.pathname.replace(/\/+$/, "") + "/";
  const target = new URL(`${payBase}${EMBEDDED_PATH}`);
  const item = (Array.isArray(menus) ? menus : []).find((entry) => {
    if (!entry || entry.visibility === "admin" || !/^[a-z0-9_-]{1,100}$/i.test(entry.id ?? "")) return false;
    try {
      const dest = new URL(entry.url);
      return !dest.username && !dest.password && dest.origin === target.origin && dest.pathname === target.pathname;
    } catch { return false; }
  });
  if (item) return { url: new URL(`custom/${item.id}`, site).href, destination: "recharge" };
  return { url: site.href, destination: "account" };
}

/**
 * The URL that makes the embedded recharge page work.
 * @param {object} deps
 * @param {string} deps.payBase
 * @param {number|string} deps.userId
 * @param {string} [deps.token] sub2api access token (legacy payment sites only)
 * @param {"light"|"dark"} [deps.theme]
 * @param {string} [deps.lang]
 * @param {string} [deps.srcHost]
 * @param {string} [deps.srcUrl]
 * @returns {string}
 */
function buildRechargeLink(deps) {
  const url = new URL(`${deps.payBase}${EMBEDDED_PATH}`);
  url.searchParams.set("user_id", String(deps.userId));
  if (deps.token) url.searchParams.set("token", deps.token);
  url.searchParams.set("ui_mode", "embedded");
  url.searchParams.set("lang", deps.lang ?? "zh");
  url.searchParams.set("theme", deps.theme ?? "light");
  if (deps.srcHost) url.searchParams.set("src_host", deps.srcHost);
  if (deps.srcUrl) url.searchParams.set("src_url", deps.srcUrl);
  return url.toString();
}

// Only the bundled payment service implements this capability negotiation.
// The anonymous HEAD carries no account identifier, token, or cookie. Cache
// only the protocol (not the form), and never downgrade a Bearer session
// after an authorization failure, redirect or timeout.
const payCapabilities = new WeakMap();
async function useBearer(payBase, fetchImpl, timeoutMs) {
  if (payBase !== "https://pay.svpai.net") return false;
  const previous = payCapabilities.get(fetchImpl);
  if (previous?.enabled || previous?.until > Date.now()) return previous.enabled;
  if (previous?.pending) return previous.pending;
  const pending = (async () => {
    const response = await call(fetchImpl, `${payBase}${EMBEDDED_PATH}`, {
      method: "HEAD", timeoutMs: Math.min(timeoutMs, 5000), cache: "no-store",
    });
    const scheme = response.headers.get("x-sub-recharge-auth");
    if (!response.ok || (scheme !== null && scheme !== "bearer-v1")) {
      throw new Sub2ApiError("无法确认支付站登录方式，请稍后重试或从站点核对充值。", {
        code: "pay_auth_unavailable", status: response.status,
      });
    }
    return scheme === "bearer-v1";
  })();
  payCapabilities.set(fetchImpl, { pending });
  try {
    const enabled = await pending;
    payCapabilities.set(fetchImpl, { enabled, until: Date.now() + 5 * 60_000 });
    return enabled;
  } catch (error) {
    payCapabilities.delete(fetchImpl);
    throw error;
  }
}

async function openForm(deps, fetchImpl, timeoutMs) {
  const bearer = await useBearer(deps.payBase, fetchImpl, timeoutMs);
  const url = buildRechargeLink({
    payBase: deps.payBase,
    userId: deps.userId,
    token: bearer ? undefined : deps.token,
    srcHost: "dsh",
    theme: deps.theme,
    srcUrl: deps.srcUrl,
  });
  const headers = bearer ? { Authorization: `Bearer ${deps.token}` } : {};
  const form = await call(fetchImpl, url, { method: "GET", headers, timeoutMs, cache: "no-store" });
  return { form, bearer };
}

/**
 * Create an order for a chosen amount and return the checkout URL.
 *
 * The pay centre is a server-rendered form guarded by Laravel's CSRF check, so
 * the handshake is: `GET` the form (which also validates the token and returns
 * 403 when it is stale), keep the cookies, then `POST` the amount back with
 * `X-XSRF-TOKEN`. `redirect: "manual"` exposes the `Location` header instead of
 * silently following it.
 *
 * @param {object} deps
 * @param {string} deps.payBase
 * @param {number|string} deps.userId
 * @param {string} deps.token
 * @param {number} [deps.expectedCredit] confirmed quote, when live pricing was available
 * @param {number} [deps.estimatedCredit] estimate displayed before a live rate was available
 * @param {number} deps.amountYuan positive, two decimals at most
 * @param {string} [deps.srcUrl] where the pay page sends the user back
 * @param {"light"|"dark"} [deps.theme]
 * @param {number} [deps.timeoutMs]
 * @param {typeof fetch} [deps.fetchImpl]
 * @returns {Promise<{checkoutUrl: string, orderNo: string, expires: number, checkoutToken: string, pricing: ReturnType<typeof parsePayPricing>}>}
 */
export async function createRechargeOrder(deps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 20000;
  const amountYuan = Number(deps.amountYuan);

  if (!Number.isFinite(amountYuan) || amountYuan <= 0) {
    throw new Sub2ApiError("请输入大于 0 的充值金额", { code: "invalid_amount" });
  }
  if (amountYuan !== Number(amountYuan.toFixed(2))) {
    throw new Sub2ApiError("充值金额最多保留两位小数", { code: "invalid_amount" });
  }
  if (amountYuan > 100000) {
    throw new Sub2ApiError("单笔充值金额过大", { code: "invalid_amount" });
  }

  const { form, bearer } = await openForm(deps, fetchImpl, timeoutMs);
  if (!form.ok) {
    throw new Sub2ApiError(await payFailureMessage(form, "打开充值页失败"), {
      status: form.status,
      code: "pay_rejected",
    });
  }

  const cookies = form.headers.getSetCookie?.() ?? [];
  const cookieHeader = cookies.map((entry) => entry.split(";")[0]).join("; ");
  const xsrfRaw = cookies.find((entry) => entry.startsWith("XSRF-TOKEN="));
  if (!xsrfRaw) {
    throw new Sub2ApiError("充值页没有下发 CSRF 凭证", { code: "pay_no_csrf" });
  }
  const xsrf = decodeURIComponent(xsrfRaw.split(";")[0].slice("XSRF-TOKEN=".length));

  // The returned multiplier is informational; send only the principal to checkout.
  const html = await form.text();
  const pricing = parsePayPricing(html);
  const { minYuan, maxYuan } = amountLimits(html);
  if (minYuan !== undefined && amountYuan < minYuan) {
    throw new Sub2ApiError(`单笔充值至少 ¥${minYuan}`, { code: "invalid_amount" });
  }
  if (maxYuan !== undefined && amountYuan > maxYuan) {
    throw new Sub2ApiError(`单笔充值最多 ¥${maxYuan}`, { code: "invalid_amount" });
  }
  // Submitting a different amount would cancel an existing order on the pay
  // centre. The plugin cannot tell whether the user has already paid it.
  if (pendingSection(html)) {
    throw new Sub2ApiError("已有待支付订单，请刷新充值页查看原订单。已付款请勿重复支付。", {
      code: "pay_pending_order", status: 409,
    });
  }

  // The signed-in form is the last authoritative quote before creating the
  // order. Do not submit if it no longer matches the user's confirmation.
  // A temporarily unavailable price can return between display and submission.
  // Reconcile that estimate too. A live quote must never degrade to an estimate.
  const liveQuote = deps.expectedCredit !== undefined;
  const displayed = liveQuote ? deps.expectedCredit : deps.estimatedCredit;
  if (displayed !== undefined && (!Number.isFinite(displayed) ||
      (pricing ? creditFor(amountYuan, pricing.tiers, pricing.multiplier) !== displayed : liveQuote))) {
    throw new Sub2ApiError("到账额度已变化或暂时无法核实。请刷新充值页并重新确认，本次没有创建订单。", {
      code: "pay_quote_changed", status: 409,
    });
  }
  // 2) The order: same endpoint, form-encoded, manual redirect.
  const body = new URLSearchParams({
    user_id: String(deps.userId),
    ...(bearer ? {} : { token: deps.token }),
    amount_yuan: amountYuan.toFixed(2),
    ui_mode: "embedded",
    src_host: "dsh",
    lang: "zh",
    theme: deps.theme ?? "light",
  });
  if (deps.srcUrl) body.set("src_url", deps.srcUrl);

  const created = await call(fetchImpl, `${deps.payBase}${EMBEDDED_PATH}`, {
    method: "POST",
    timeoutMs,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-XSRF-TOKEN": xsrf,
      ...(bearer ? { Authorization: `Bearer ${deps.token}` } : {}),
      ...(cookieHeader === "" ? {} : { Cookie: cookieHeader }),
    },
    body: body.toString(),
    redirect: "manual",
  });

  if (created.status === 409 && created.headers.get("x-sub-recharge-conflict") === "pending") {
    throw new Sub2ApiError("已有订单，请刷新并核对原单，勿重复付款。", { code: "pay_pending_order", status: 409 });
  }
  const location = created.headers.get("location");
  if (!location) {
    throw new Sub2ApiError(await payFailureMessage(created, "生成充值订单失败"), {
      status: created.status,
      // A checkout with no usable redirect may already exist. Preserve explicit
      // validation/auth/throttle refusals, but leave timeouts and unclassified
      // conflicts on the read-only reconciliation path. Never replay this POST.
      code: [400, 401, 403, 419, 422, 429].includes(created.status) ? "pay_rejected" : "pay_no_order",
    });
  }

  const order = [302, 303].includes(created.status) ? signedCheckout(location, deps.payBase) : undefined;
  if (!order) {
    throw new Sub2ApiError("支付站未返回有效的收银台链接。请先核对订单和金额，勿重复支付。", {
      code: "pay_bad_order",
    });
  }
  return { pricing, ...order };
}

/** A Laravel validation redirect points back to the form, not to an order. */
function signedCheckout(location, base) {
  if (!location) return undefined;
  let url;
  try {
    url = new URL(location, base);
  } catch {
    return undefined;
  }
  if (url.origin !== new URL(base).origin || url.username || url.password || url.hash) return undefined;
  const orderNo = url.pathname.match(/^\/checkout\/([A-Za-z0-9_-]{1,128})\/?$/)?.[1];
  const expires = Number(url.searchParams.get("expires"));
  const checkoutToken = url.searchParams.get("token");
  if (!orderNo || !checkoutToken?.trim() || !Number.isSafeInteger(expires) || expires * 1000 <= Date.now()
      || url.searchParams.getAll("token").length !== 1 || url.searchParams.getAll("expires").length !== 1) {
    return undefined;
  }
  // Only these two parameters belong to the signed checkout contract.
  // Strip unrelated reflected form fields and tracking parameters.
  url.search = new URLSearchParams({ expires: String(expires), token: checkoutToken }).toString();
  return { checkoutUrl: url.toString(), orderNo, expires, checkoutToken };
}

function pendingSection(html) {
  return html.match(/<section\b[^>]*\bclass=["'][^"']*\bpending-order\b[^"']*["'][^>]*>[\s\S]*?<\/section>/i)?.[0];
}

function amountLimits(html) {
  const input = html.match(/<input\b[^>]*\bname\s*=\s*["']amount_yuan["'][^>]*>/i)?.[0] ?? "";
  const low = Number(input.match(/\smin\s*=\s*["'](\d+(?:\.\d+)?)["']/i)?.[1]);
  const high = Number(input.match(/\smax\s*=\s*["'](\d+(?:\.\d+)?)["']/i)?.[1]);
  return {
    ...(Number.isFinite(low) && low > 0 ? { minYuan: low } : {}),
    ...(Number.isFinite(high) && high > 0 ? { maxYuan: high } : {}),
  };
}

/**
 * Read one order's progress. The pay centre signs this URL too, so the caller
 * must pass back the `expires`/`token` pair it received at creation.
 * @param {object} deps
 * @param {string} deps.payBase
 * @param {string} deps.orderNo
 * @param {number} deps.expires
 * @param {string} deps.checkoutToken
 * @param {number} [deps.timeoutMs]
 * @param {typeof fetch} [deps.fetchImpl]
 * @returns {Promise<{status?: string, delivery_status?: string, is_expired?: boolean, message?: string, notice?: string}>}
 */
export async function fetchOrderStatus(deps) {
  const url = new URL(`${deps.payBase}/checkout/${encodeURIComponent(deps.orderNo)}/status`);
  url.searchParams.set("expires", String(deps.expires));
  url.searchParams.set("token", deps.checkoutToken);

  const response = await call(deps.fetchImpl ?? fetch, url.toString(), {
    method: "GET",
    timeoutMs: deps.timeoutMs ?? 15000,
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Sub2ApiError(`查询订单状态失败（HTTP ${response.status}）`, {
      status: response.status,
      code: "pay_status_failed",
    });
  }

  const payload = await response.json().catch(() => undefined);
  const data = payload && typeof payload === "object" && "data" in payload ? payload.data : payload;
  if (!data || payload?.ok === false || typeof data.status !== "string" || !data.status.trim()) {
    throw new Sub2ApiError("暂时查不到支付结果，请稍后刷新余额，勿重复付款。", { code: "pay_status_failed" });
  }
  return data;
}

/**
 * Turn the pay centre's status payload into the one line a user should read.
 * @param {{status?: string, delivery_status?: string, is_expired?: boolean, message?: string, notice?: string, payment_notified_at?: number, paid?: boolean, approved_at?: number, delivered_at?: number}} data
 * @returns {{tone: "pending"|"progress"|"done"|"error", text: string, detail?: string, paid?: boolean, notified?: boolean}}
 */
export function describeOrderStatus(data) {
  const status = String(data?.status ?? "").toLowerCase();
  const delivery = String(data?.delivery_status ?? "").toLowerCase();

  // Payment and delivery outrank the link's expiry. A delayed delivery is
  // never a reason to ask for a second payment.
  if (status === "approved") {
    if (delivery === "succeeded") return { tone: "done", text: "已到账", detail: data?.notice ?? "余额已更新" };
    if (delivery === "failed") {
      return { tone: "error", paid: true, text: "已收款，入账失败", detail: "请保留订单号，联系客服核对，请勿再次付款。" };
    }
    return { tone: "progress", paid: true, text: "已确认收款，正在入账", detail: data?.notice ?? data?.message };
  }
  if (status === "cancelled" || status === "canceled") {
    return { tone: "error", text: "订单已取消", detail: data?.notice ?? "若已付款，请联系客服核对。" };
  }
  if (status === "rejected") {
    return { tone: "error", text: "订单未通过", detail: data?.notice ?? "请联系客服" };
  }
  if (data?.is_expired === true || status === "expired") {
    return { tone: "error", text: "订单已过期", detail: data?.notice ?? "若已付款，请先核对余额和订单。" };
  }
  if (status === "pending") {
    const message = String(data?.message ?? "") + " " + String(data?.notice ?? "");
    if (data?.payment_notified_at || /已提交确认|收到支付通知|正在确认到账/.test(message)) {
      return { tone: "progress", notified: true, text: "已提交支付通知，正在确认到账", detail: data?.message ?? undefined };
    }
    if ((delivery && delivery !== "pending") || data?.paid === true
      || data?.approved_at || data?.delivered_at || /已收款|已到账/.test(message)) {
      return { tone: "progress", text: "支付状态待核实", detail: "请先核对原单和余额，勿重复支付。" };
    }
  }
  if (status !== "pending") {
    return { tone: "progress", text: "等待确认订单状态", detail: "请核对收银台和余额，勿重复支付。" };
  }
  return { tone: "pending", text: "等待付款", detail: data?.message ?? undefined };
}

/** One fetch with a deadline, normalized into a Response. */
async function call(fetchImpl, url, init) {
  const { timeoutMs = 20000, ...rest } = init;
  try {
    return await fetchImpl(url, { redirect: "manual", ...rest, signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
  } catch (error) {
    throw new Sub2ApiError("支付服务暂时不可达，请先核对已有订单，再重试。", {
      code: "pay_unreachable",
      cause: error,
    });
  }
}

/**
 * Extract a human-readable reason from a pay-centre error page. The service
 * answers HTML (Laravel's error view), so the visible text is the only clue.
 */
async function payFailureMessage(response, fallback) {
  const text = await response.text().catch(() => "");
  const visible = text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // The pay centre spells the site name its own way; accept either, because the
  // two services are deployed separately and their wording can drift.
  const known = visible.match(
    /(缺少 (?:Psapi|Sub2API) 用户上下文|(?:Psapi|Sub2API) 用户校验失败[^ ]*|(?:Psapi|Sub2API) 用户身份不匹配)/,
  );
  if (known) return known[0];
  if (response.status === 403) return `${fallback}：登录状态已失效（403）`;
  if (response.status === 419) return `${fallback}：支付页会话过期（419）`;
  return `${fallback}（HTTP ${response.status}）`;
}

/**
 * Decode data literals only. The current cashier renders [{min,multiplier}],
 * older/self-hosted templates expose rate and [{min_yuan,rate}]. An explicitly
 * empty set of discounts is valid and must not inherit another site's tiers.
 */
export function parsePayPricing(html) {
  const text = String(html ?? "");
  const literal = text.match(/\b(?:const|let|var)\s+tiers\s*=\s*(\[[^\]]*\])(?=\s*[,;\n]|\s*$)/);
  let rows = [];
  if (literal) {
    try {
      rows = JSON.parse(literal[1]);
    } catch {
      return undefined;
    }
  }
  let multiplier;
  let tiers;
  if (rows.some((row) => row?.multiplier !== undefined)) {
    const thresholds = new Set();
    tiers = [];
    for (const row of rows) {
      const min = row?.min;
      const factor = row?.multiplier;
      if (!Number.isFinite(min) || min < 0 || thresholds.has(min) ||
          !Number.isFinite(factor) || factor <= 0 || factor > 100) return undefined;
      thresholds.add(min);
      if (min === 0) multiplier = factor;
      else tiers.push({ minYuan: min, rate: 1 / factor });
    }
  } else {
    multiplier = Number(text.match(/\bvar\s+rate\s*=\s*([\d.]+)/)?.[1]);
    tiers = rows.map((tier) => ({ minYuan: Number(tier?.min_yuan), rate: Number(tier?.rate) }))
      .filter((tier) => Number.isFinite(tier.minYuan) && tier.minYuan > 0
        && Number.isFinite(tier.rate) && tier.rate > 0 && tier.rate <= 1);
  }
  if (!Number.isFinite(multiplier) || multiplier <= 0) return undefined;
  tiers.sort((a, b) => b.minYuan - a.minYuan);
  const limits = amountLimits(text);
  const presets = [...text.matchAll(/\bdata-amount=["'](\d+(?:\.\d{1,2})?)["']/g)]
    .map((match) => Number(match[1]))
    .filter((v) => Number.isFinite(v) && v > 0 && v >= (limits.minYuan ?? 0) && v <= (limits.maxYuan ?? Infinity));
  return { multiplier, tiers, presets: [...new Set(presets)].sort((a, b) => a - b), ...limits };
}

/**
 * Fetch the recharge page and read its price table.
 * @param {{payBase: string, userId: number, token: string, theme?: string,
 *          timeoutMs?: number, fetchImpl?: typeof fetch}} deps
 * @returns {Promise<{multiplier?: number, tiers?: Array<{minYuan: number, rate: number}>, presets?: number[],
 *          minYuan?: number, maxYuan?: number, pendingOrder?: object, pendingUnavailable?: boolean}>}
 */
export async function readPayPricing(deps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const { form: response } = await openForm(deps, fetchImpl, deps.timeoutMs ?? 15000);
  if (!response.ok) {
    throw new Sub2ApiError("读取充值页价格失败", { status: response.status, code: "pay_pricing_failed" });
  }

  const html = await response.text();
  const parsed = parsePayPricing(html);
  const section = pendingSection(html);
  const href = section?.match(/<a\b[^>]*\bhref=["']([^"']+)["']/i)?.[1]?.replaceAll("&amp;", "&");
  const pendingOrder = signedCheckout(href, deps.payBase);
  if (pendingOrder) {
    const payable = section.match(/(?:¥|￥|&yen;)\s*([\d,]+(?:\.\d{1,2})?)/i)?.[1];
    const value = Number(payable?.replaceAll(",", ""));
    if (Number.isFinite(value) && value > 0) pendingOrder.payableYuan = value;
  }
  // Limits on the amount input can still be read on older templates whose
  // price table is unavailable. Preserve them independently of the estimate.
  const quote = parsed ?? amountLimits(html);
  if (!parsed && !section && quote.minYuan === undefined && quote.maxYuan === undefined) {
    throw new Sub2ApiError("充值页没有公布价格表", { code: "pay_pricing_unknown" });
  }
  return {
    ...quote,
    ...(pendingOrder ? { pendingOrder } : section ? { pendingUnavailable: true } : {}),
  };
}
