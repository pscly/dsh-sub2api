/**
 * The sub2api control-plane client.
 *
 * Covers exactly what the panel needs: authentication, the account snapshot,
 * key management, groups, subscriptions, usage and redeem codes. The model
 * gateway (an OpenAI-compatible `/v1`) is a separate concern and lives in
 * `catalog.js` / the transport adapter.
 *
 * Every call resolves the same `{code, message, data}` envelope through
 * `requestJson`, so a caller only ever sees the payload or a `Sub2ApiError`.
 * @module dsh-sub2api/sub2api/api
 */

import { KEY_PAGE_SIZE, USAGE_PAGE_SIZE, publicGroupLabel } from "../constants.js";
import { Sub2ApiError, requestJson } from "../util.js";
import { MOVED_HOSTS } from "../config.js";

// Only decimal JSON numbers and their digit-string equivalents denote IDs or
// pagination fields. Boolean, null and blank values must not become 1 or 0.
function keyListNumber(value) {
  if (typeof value === "string" && /^[0-9]+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : NaN;
}

/**
 * Whether a failure means "never reached the server", as opposed to a considered
 * answer from it.
 *
 * Retrying a 401 or a 404 against another host would mask real problems; a
 * connection that never opened is the only case where a different host can help.
 * @param {unknown} error
 * @returns {boolean}
 */
function isTransportFailureLike(error) {
  // Normalised, because `requestJson` throws lowercase `timeout` / `network`
  // while other layers use uppercase transport classes. Comparing raw strings
  // meant a retired host that blackholes packets — the exact case the fallback
  // exists for — fell through as "not a transport failure", and only the
  // `fetch failed` regex below kept the test green.
  const code = String(error?.code ?? "").toLowerCase();
  if (code === "transport" || code === "timeout" || code === "network") return true;
  const status = Number(error?.status);
  if (Number.isFinite(status) && status > 0) return false;
  const message = String(error?.message ?? "");
  return /fetch failed|could not be reached|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(
    message,
  );
}

export class Sub2ApiApi {
  /**
   * @param {object} deps
   * @param {() => string} deps.apiBase current site origin, read per call so a settings change applies
   * @param {() => number} deps.timeoutMs request deadline
   * @param {typeof fetch} [deps.fetchImpl] replacement transport for tests
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** @param {string} path */
  #url(path) {
    return `${this.deps.apiBase()}${path}`;
  }

  /**
   * @param {string} path
   * @param {object} [options]
   * @param {string} [options.method]
   * @param {unknown} [options.body]
   * @param {string} [options.token] bearer access token
   * @param {AbortSignal} [options.signal]
   */
  async #call(path, options = {}) {
    // Any control-plane call may carry a bearer token; say once if the wire is plain.
    if (options.token !== undefined) this.#warnInsecureToken();
    const headers = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const attempt = (base) =>
      requestJson(`${base}${path}`, {
        method: options.method ?? "GET",
        headers,
        body: options.body,
        timeoutMs: this.deps.timeoutMs(),
        signal: options.signal,
        fetchImpl: this.deps.fetchImpl,
      });

    try {
      const { payload } = await attempt(this.#base());
      return payload;
    } catch (error) {
      // A moved host is not something the plugin can fix after the fact, but a
      // stale profile pointing at a retired one is common enough to be worth one
      // retry against the current default. Only a transport failure qualifies:
      // a 4xx is a real answer and retrying it elsewhere would be wrong.
      // Delivery of a failed POST is ambiguous. Never repeat writes, even
      // when the old bundled hostname is mapped to its successor.
      const fallback = (options.method ?? "GET") === "GET" ? this.#relocatedBase() : undefined;
      if (fallback !== undefined && isTransportFailureLike(error)) {
        const { payload } = await attempt(fallback).catch((retryError) => {
          throw annotate(retryError, path);
        });
        return payload;
      }
      throw annotate(error, path);
    }
  }

  /** The configured base, normalised. */
  #base() {
    return String(this.deps.apiBase()).replace(/\/+$/, "");
  }

  /**
   * Where to try when the configured base cannot be reached at all.
   *
   * Only offered when the configured host is one this plugin used to ship: a
   * self-hosted gateway keeps its own answer, failure included.
   * @returns {string | undefined}
   */
  #relocatedBase() {
    const current = this.#base();
    let host;
    try {
      host = new URL(current).hostname.toLowerCase();
    } catch {
      return undefined;
    }
    const moved = MOVED_HOSTS[host];
    return moved === undefined ? undefined : `https://${moved}`;
  }

  // ---------------------------------------------------------------- auth

  /**
   * Exchange a password for tokens.
   * @returns {Promise<AuthResponse>}
   */
  async login(email, password) {
    // `async` so a refused transport rejects instead of throwing synchronously: callers
    // chain `.catch()` on the returned promise, and a sync throw escapes it.
    this.#assertSecurePassword();
    return this.#call("/api/v1/auth/login", { method: "POST", body: { email, password } });
  }

  /**
   * Ask the site to mail a reset link.
   *
   * Same transport rule as `login`: the address is mailed a link, not a secret, but the request
   * still names an account, so a plain `http://` base is refused for the same reason.
   * @param {string} email
   * @param {AbortSignal} [signal]
   */
  async forgotPassword(email, signal) {
    this.#assertSecurePassword();
    return this.#call("/api/v1/auth/forgot-password", { method: "POST", body: { email }, signal });
  }

  /**
   * Consume the token from that mail.
   * @param {{email: string, token: string, newPassword: string}} input
   * @param {AbortSignal} [signal]
   */
  async resetPassword(input, signal) {
    this.#assertSecurePassword();
    return this.#call("/api/v1/auth/reset-password", {
      method: "POST",
      body: { email: input.email, token: input.token, new_password: input.newPassword },
      signal,
    });
  }

  /**
   * Refuse to put a password on the wire in the clear.
   *
   * The account password is the one secret the user cannot rotate cheaply, and a plain
   * `http://` base would send it readable to anything on the path. Loopback is exempt
   * because there is no path. Tokens are handled differently — see `#warnInsecureToken`.
   * @throws {Sub2ApiError} `insecure_transport`
   */
  #assertSecurePassword() {
    const base = this.#base();
    let parsed;
    try {
      parsed = new URL(base);
    } catch {
      return;
    }
    if (parsed.protocol === "https:") return;
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") return;
    throw new Sub2ApiError(
      "这个地址不是 HTTPS，密码不会以明文发送。请把「中转站地址」改成 https:// 开头的地址（本机地址除外）。",
      { code: "insecure_transport" },
    );
  }

  /**
   * A token over plain http is still a secret in the clear, but refusing would strand a
   * self-hosted gateway on a LAN that the operator chose deliberately. Say it once instead.
   */
  #warnInsecureToken() {
    if (this.warnedInsecure === true) return;
    let parsed;
    try {
      parsed = new URL(this.#base());
    } catch {
      return;
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (parsed.protocol === "https:" || loopback) return;
    this.warnedInsecure = true;
    this.deps.logger?.warn?.(
      "[sub2api] 当前中转站地址不是 HTTPS：API 密钥与访问令牌会以明文经过网络。自建在内网可接受，公网请改用 https://",
    );
  }

  /**
   * Create an account. The site returns the same payload as `login`, because
   * email verification is disabled on this deployment — that is what makes
   * "register and start chatting" a single step.
   * @returns {Promise<AuthResponse>}
   */
  async register({ email, password, username, promoCode }) {
    this.#assertSecurePassword();
    const body = { email, password };
    if (username) body.username = username;
    if (promoCode) body.promo_code = promoCode;
    return this.#call("/api/v1/auth/register", { method: "POST", body });
  }

  /** @returns {Promise<AuthResponse>} a fresh token pair */
  refresh(refreshToken) {
    return this.#call("/api/v1/auth/refresh", {
      method: "POST",
      body: { refresh_token: refreshToken },
    });
  }

  me(token, signal) {
    return this.#call("/api/v1/auth/me", { token, signal });
  }

  /** Revoke only the grant belonging to this profile. Never use the all-devices endpoint. */
  async logout(token, refreshToken, expectedBase, signal) {
    if (expectedBase !== undefined && this.#base() !== String(expectedBase).replace(/\/+$/, "")) {
      throw new Sub2ApiError("退出期间站点已切换", { code: "site_changed" });
    }
    if (refreshToken) this.#assertSecurePassword();
    return this.#call("/api/v1/auth/logout", {
      method: "POST", token, signal,
      body: refreshToken ? { refresh_token: refreshToken } : {},
    });
  }

  validatePromoCode(code) {
    return this.#call("/api/v1/auth/validate-promo-code", { method: "POST", body: { code } });
  }

  // -------------------------------------------------------------- account

  profile(token, signal) {
    return this.#call("/api/v1/user/profile", { token, signal });
  }

  platformQuotas(token, signal) {
    return this.#call("/api/v1/user/platform-quotas", { token, signal });
  }

  /** Groups this user may bind a key to. */
  groups(token, signal) {
    return this.#call("/api/v1/groups/available", { token, signal });
  }

  // ------------------------------------------------------------------ keys

  /**
   * @param {string} token
   * @param {{page?: number, pageSize?: number, signal?: AbortSignal}} [options]
   * @returns {Promise<{items?: KeyRecord[], total?: number, page?: number, page_size?: number}>}
   */
  async listKeys(token, options = {}) {
    const pageSize = options.pageSize ?? KEY_PAGE_SIZE;
    const read = (page) => this.#call(`/api/v1/keys?page=${page}&page_size=${pageSize}`, {
      token, signal: options.signal,
    });
    if (options.page != null) return read(options.page);
    // An empty/malformed page must not look like permission to create another key.
    const first = await read(1);
    const items = [];
    const seen = new Set();
    let total;
    const incomplete = () => new Sub2ApiError("无法确认完整的密钥列表，请到站点核对后再试。", { code: "keys_unreadable" });
    for (let page = 1; ; page++) {
      const data = page === 1 ? first : await read(page);
      const reported = data?.total === undefined ? undefined : keyListNumber(data.total);
      if (page === 1) total = reported;
      const rows = data?.items ?? (reported === 0 ? [] : undefined);
      if (!Array.isArray(rows) ||
          (data?.page !== undefined && keyListNumber(data.page) !== page) ||
          (reported !== undefined && (!Number.isFinite(reported) || reported !== total)) ||
          (total !== undefined && (items.length + rows.length > total || (rows.length === 0 && items.length < total)))) {
        throw incomplete();
      }
      // Record each ID immediately so repeats within a page also fail closed.
      for (const row of rows) {
        const id = keyListNumber(row?.id);
        if (!(id > 0) || seen.has(id)) throw incomplete();
        seen.add(id);
        items.push(row);
      }
      if (total === undefined || items.length === total) return { ...first, items };
      if (page >= 25) throw incomplete();
    }
  }

  /**
   * Create a key. The response carries the plaintext value in `key`, which is
   * the only moment it can be captured without the user copying it by hand.
   * @param {string} token
   * @param {{name: string, groupId?: number|null, quota?: number, expiresInDays?: number}} input
   */
  createKey(token, input) {
    const body = { name: input.name };
    if (input.groupId !== undefined && input.groupId !== null) body.group_id = input.groupId;
    if (typeof input.quota === "number" && input.quota > 0) body.quota = input.quota;
    if (typeof input.expiresInDays === "number" && input.expiresInDays > 0) {
      body.expires_in_days = input.expiresInDays;
    }
    return this.#call("/api/v1/keys", { method: "POST", token, body });
  }

  updateKey(token, id, patch) {
    return this.#call(`/api/v1/keys/${id}`, { method: "PUT", token, body: patch });
  }

  deleteKey(token, id) {
    return this.#call(`/api/v1/keys/${id}`, { method: "DELETE", token });
  }

  // --------------------------------------------------------- subscriptions

  activeSubscriptions(token, signal) {
    return this.#call("/api/v1/subscriptions/active", { token, signal });
  }

  subscriptionProgress(token, signal) {
    return this.#call("/api/v1/subscriptions/progress", { token, signal });
  }

  subscriptionSummary(token, signal) {
    return this.#call("/api/v1/subscriptions/summary", { token, signal });
  }

  // ----------------------------------------------------------------- usage

  usageHistory(token, signal) {
    return this.#call(`/api/v1/usage?page=1&page_size=${USAGE_PAGE_SIZE}`, { token, signal });
  }

  usageStats(token, signal) {
    return this.#call("/api/v1/usage/stats", { token, signal });
  }

  usageDashboardStats(token, signal) {
    return this.#call("/api/v1/usage/dashboard/stats", { token, signal });
  }

  // ---------------------------------------------------------------- redeem

  redeem(token, code) {
    return this.#call("/api/v1/redeem", { method: "POST", token, body: { code } });
  }

  // ----------------------------------------------------------- public site

  publicSettings(signal) {
    return this.#call("/api/v1/settings/public", { signal });
  }

  /** Site announcements; the list is empty when the operator published none. */
  announcements(token, signal) {
    return this.#call("/api/v1/announcements", { token, signal });
  }

  // -------------------------------------------------------- model gateway

  /**
   * The model catalog, authenticated with the user's API key rather than a session.
   * @param {string} apiKey
   * @param {AbortSignal} [signal]
   */
  gatewayModels(apiKey, signal, baseUrl) {
    return this.#gateway("/v1/models", apiKey, signal, baseUrl);
  }

  /**
   * Per-key billing facts. Unlike the profile endpoint this needs no login, so
   * the sidebar can show a balance before the panel is opened.
   */
  gatewayBilling(apiKey, signal) {
    return this.#gateway("/v1/sub2api/billing", apiKey, signal);
  }

  /**
   * The rate this key's group is billed at, when the gateway reports one.
   *
   * `effective_rate_multiplier` is what one unit of usage costs; the panel shows it so a
   * buyer can see that 6.67× is not the same value as the 2.4× top-up figure.
   * @param {string} apiKey
   * @param {AbortSignal} [signal]
   * @returns {Promise<{rateMultiplier?: number, groupLabel?: string}>}
   */
  async billingRate(apiKey, signal) {
    // Reuse the existing rate read. The public deployment can include
    // display text, not an id. Do not enumerate keys from a sidebar poll
    // or change the URL expected by a self-hosted gateway.
    const base = this.deps.apiBase();
    const payload = base === "https://sub.svpai.net"
      ? await this.#gateway("/v1/sub2api/billing?include=group", apiKey, signal)
      : await this.gatewayBilling(apiKey, signal);
    const raw = payload?.effective_rate_multiplier ?? payload?.resolved_rate_multiplier
      ?? payload?.group_rate_multiplier;
    const value = Number(raw);
    const rate = Number.isFinite(value) && value > 0 ? { rateMultiplier: value } : {};
    const groupLabel = publicGroupLabel(base, payload?.group_name);
    return groupLabel ? { ...rate, groupLabel } : rate;
  }

  async #gateway(path, apiKey, signal, baseUrl) {
    const explicit =
      baseUrl === undefined || baseUrl === "" ? undefined : String(baseUrl).replace(/\/+$/, "");
    const attempt = (root) =>
      requestJson(`${root}${path}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeoutMs: this.deps.timeoutMs(),
        signal,
        fetchImpl: this.deps.fetchImpl,
      });

    try {
      const { payload } = await attempt(explicit ?? this.#base());
      return payload;
    } catch (error) {
      // Same rule as #call: only an unreachable host earns one retry, and only
      // when the route came from configuration rather than a caller's explicit
      // base (an explicit base is the caller's own choice to keep).
      const fallback = explicit === undefined ? this.#relocatedBase() : undefined;
      if (fallback !== undefined && isTransportFailureLike(error)) {
        const { payload } = await attempt(fallback).catch((retryError) => {
          throw annotate(retryError, path);
        });
        return payload;
      }
      throw annotate(error, path);
    }
  }
}

/**
 * Attach the endpoint (never the query string) to an error so a UI message can
 * say which call failed without leaking tokens.
 */
function annotate(error, path) {
  if (error instanceof Sub2ApiError && error.status !== undefined) {
    error.endpoint = path;
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new Sub2ApiError(`${path} 请求失败：${message}`, { code: "transport", cause: error });
}

/** @typedef {{access_token: string, refresh_token?: string, expires_in?: number, user?: any}} AuthResponse */
/** @typedef {{id: number, key: string, name: string, group_id?: number|null, status: string, quota?: number, quota_used?: number}} KeyRecord */
