/**
 * Durable login session, stored as a credential record.
 *
 * Why a record rather than a private JSON file: it rides the host's own
 * credential store (`~/.dsh/.credentials.yaml`, mode 0600), disappears with the
 * plugin, and is never enumerated into anything the browser can read. The
 * record's payload is a `grant` blob — the seam treats it as opaque and only
 * this plugin interprets it.
 * @module dsh-sub2api/sub2api/session
 */

import { createHash } from "node:crypto";
import { SESSION_ID, SESSION_SCOPE, TOKEN_REFRESH_LEAD_MS } from "../constants.js";
import { Sub2ApiError } from "../util.js";
import { matchesPreference, usableSecret } from "./provision.js";

/**
 * Build the record key. The host brand is a TypeScript-only marker, so a plain
 * `<scope>/<id>` string is accepted at runtime and keeps this module importable
 * outside a running host (tests, tooling).
 *
 * Scoped by profile when the host says which one is running. The credential store
 * lives at `~/.dsh/.credentials.yaml` and is shared by every profile on the machine,
 * so one fixed key meant a second profile silently wore the first one's account —
 * measured: a profile that had never been signed into answered `loggedIn: true` with
 * the other profile's email, and signing out in one killed the other.
 * @param {string} [profile]
 */
function sessionKey(profile) {
  // The host parses a credential key as exactly `<scope>/<id>` and refuses the whole
  // document — taking the app down with it — when a key has a second slash. Measured:
  // writing `llm-sub2api/pf1/session` made the next boot fail with
  // `credential key "llm-sub2api/pf1/session" must be "<scope>/<id>"`, so the profile
  // belongs in the scope half, not as another path segment.
  const raw = String(profile ?? "");
  const safe = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw) || !raw
    ? raw
    : `p--${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
  const scope = safe === "" ? SESSION_SCOPE : `${SESSION_SCOPE}-${safe}`;
  return `${scope}/${SESSION_ID}`;
}

/** @typedef {{accessToken: string, refreshToken?: string, expiresAt: number, user?: any, email?: string}} Session */

export class SessionStore {
  // Preserve an in-flight server rotation for the sign-out path only. The
  // normal refresh promise deliberately discards results after clear().
  #rotation;
  #expired;

  get expired() {
    return this.#expired !== undefined && this.#expired.site === this.deps.apiBase?.();
  }

  /**
   * @param {object} deps
   * @param {() => any} deps.credentials resolves the host credential provider, may return undefined
   * @param {import("./api.js").Sub2ApiApi} deps.api
   * @param {() => string} deps.apiKeyEnv credential reference holding the API key
   */
  constructor(deps) {
    this.deps = deps;
    this.blocked = false;
    this.signingOut = false;
    this.writes = Promise.resolve();
    this.epoch = 0;
    // Key changes need their own revision: the login, wallet and open
    // orders still belong to the same account.
    this.keyRevision = 0;
    /** In-flight refresh, so concurrent callers share one rotation. */
    this.refreshing = undefined;
    /** Last read, so a settings page render does not hit the store repeatedly. */
    this.cached = undefined;
    /** In-flight adoption, so one read path does not list keys repeatedly. */
    this.adopting = undefined;
  }

  /** @returns {Promise<Session | undefined>} */
  async read() {
    await this.deps.ready?.();
    if (this.signingOut) return undefined;
    const base = this.deps.apiBase?.();
    if (this.cached !== undefined) {
      this.blocked = !!base && this.cached.siteBase !== base;
      return this.blocked ? undefined : this.cached;
    }
    const credentials = this.deps.credentials();
    if (!credentials) return undefined;
    const epoch = this.epoch;
    const profile = this.deps.profile?.();
    const key = sessionKey(profile);
    const record = await credentials.readRecord(key);
    let payload = record?.kind === "grant" ? record.payload : undefined;
    // A pre-profile grant may be migrated by exactly one profile. Modification is
    // atomic in the host. Never borrow a grant if the claim cannot be persisted.
    if (!payload && profile && this.deps.allowLegacy?.() !== false) {
      try {
        const legacy = sessionKey();
        const candidate = await credentials.readRecord(legacy);
        if (candidate?.kind === "grant" && candidate.payload && !candidate.payload.owner &&
            (!candidate.payload.siteBase || candidate.payload.siteBase === base)) {
          // Do not consume a one-time legacy claim for an unrelated site.
          if (base && !candidate.payload.siteBase && this.deps.acceptLegacySite &&
              !(await this.deps.acceptLegacySite(base))) {
            if (epoch === this.epoch) this.blocked = true;
            return undefined;
          }
          if (epoch !== this.epoch || base !== this.deps.apiBase?.()) return undefined;
          const claimed = await credentials.modifyRecord(legacy, async (current) => {
            if (current?.kind !== "grant" || current.payload?.owner ||
                (current.payload?.siteBase && current.payload.siteBase !== base)) return current;
            return { kind: "grant", payload: { ...current.payload, owner: profile } };
          });
          if (claimed?.payload?.owner === profile && epoch === this.epoch) {
            const saved = await credentials.modifyRecord(key, async (current) => current ?? claimed);
            payload = saved?.payload;
          }
        }
      } catch {
        if (epoch === this.epoch) this.blocked = true;
        return undefined;
      }
    }
    if (epoch !== this.epoch || base !== this.deps.apiBase?.()) return undefined;
    if (!payload || typeof payload !== "object") return undefined;
    if (base && !payload.siteBase) {
      // A legacy custom relay must match its on-disk catalogue before its
      // credentials can be reused. No network requests are used for this check.
      if (this.deps.acceptLegacySite && !(await this.deps.acceptLegacySite(base))) {
        if (epoch === this.epoch) this.blocked = true;
        return undefined;
      }
      if (epoch !== this.epoch || base !== this.deps.apiBase?.()) return undefined;
      payload = { ...payload, siteBase: base };
      await this.#queue(async () => {
        if (epoch === this.epoch) await credentials.modifyRecord(key, async (current) =>
          current?.payload?.accessToken === payload.accessToken ? { kind: "grant", payload } : current);
      });
    }
    if (epoch !== this.epoch) return undefined;
    this.cached = payload;
    this.blocked = Boolean(base && base !== payload.siteBase);
    return this.blocked ? undefined : this.cached;
  }

  // Keep delayed credential writes ordered with logout even when the host's
  // secret store is asynchronous. Never queue a network operation here.
  #queue(operation) {
    const pending = this.writes.then(operation);
    this.writes = pending.catch(() => {});
    return pending;
  }

  async write(session, { login = false } = {}) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) {
      throw new Sub2ApiError("当前运行环境没有凭据服务，无法保存登录状态", {
        code: "no_credentials_service",
      });
    }
    // A fresh sign-in supersedes even a rotation for this same account.
    // Block reads of the old grant until the replacement has been committed.
    if (login) {
      this.epoch++;
      this.signingOut = true;
      this.cached = undefined;
      this.adopting = undefined;
      this.refreshing = undefined;
      this.#rotation = undefined;
    }
    const epoch = this.epoch;
    const next = JSON.parse(JSON.stringify({ ...normalize(session), siteBase: this.deps.apiBase?.() }));
    await this.#queue(async () => {
      if (epoch !== this.epoch) return;
      await credentials.modifyRecord(sessionKey(this.deps.profile?.()), async () => ({ kind: "grant", payload: next }));
      if (epoch === this.epoch) {
        this.cached = next;
        this.#expired = undefined;
        this.blocked = false;
        this.signingOut = false;
      }
    });
  }

  /** Delete local credentials first, even if the site is offline. Never refresh just to sign out. */
  async signOut() {
    const base = this.deps.apiBase?.();
    const epoch = this.epoch;
    let unavailable = false;
    const stored = await this.read().catch(() => { unavailable = true; return undefined; });
    const grant = stored && (this.cached ?? stored);
    const blocked = this.blocked || unavailable;
    const rotation = this.#rotation;
    if (epoch !== this.epoch || base !== this.deps.apiBase?.()) {
      throw new Sub2ApiError("账号或站点已切换，请重新打开面板", { code: "account_changed", status: 409 });
    }
    await this.clear();
    if (!grant) return blocked ? "unconfirmed" : "none";
    if (!base || grant.siteBase !== base) return "unconfirmed";

    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve("unconfirmed"); }, 4500);
    });
    const revoke = async () => {
      let { accessToken, refreshToken } = grant;
      if (rotation && rotation.previous === refreshToken) {
        const next = await rotation.result.catch(() => undefined);
        accessToken = next?.access_token ?? accessToken;
        refreshToken = next?.refresh_token ?? refreshToken;
      }
      if (controller.signal.aborted || base !== this.deps.apiBase?.()) return "unconfirmed";
      const reply = await this.deps.api.logout(accessToken, refreshToken, base, controller.signal);
      return reply && typeof reply === "object" ? "acknowledged" : "unconfirmed";
    };
    try {
      return await Promise.race([revoke(), timeout]);
    } catch {
      return "unconfirmed";
    } finally {
      clearTimeout(timer);
    }
  }

  async clear({ expired = false } = {}) {
    this.#expired = expired ? { site: this.deps.apiBase?.() } : undefined;
    // Make a slow or failed credential deletion fail closed immediately.
    // Another panel request must not read the old grant while it is on disk.
    const epoch = ++this.epoch;
    this.signingOut = true;
    this.cached = undefined;
    this.adopting = undefined;
    this.refreshing = undefined;
    this.#rotation = undefined;
    this.blocked = false;
    if (expired) this.deps.onExpired?.();
    const credentials = this.deps.credentials();
    if (!credentials) return;
    await this.#queue(async () => {
      const profile = this.deps.profile?.();
      await credentials.deleteRecord(sessionKey(profile));
      if (profile) {
        const legacy = await credentials.readRecord(sessionKey());
        if (legacy?.payload?.owner === profile) await credentials.deleteRecord(sessionKey());
      }
      await credentials.unset(this.deps.apiKeyEnv());
      if (epoch === this.epoch) {
        this.cached = undefined;
        this.signingOut = false;
      }
    });
  }

  /**
   * A usable access token, refreshing shortly before expiry.
   * @param {AbortSignal} [signal]
   * @returns {Promise<string>}
   * @throws {Sub2ApiError} `not_logged_in` when there is no session at all
   */
  async accessToken(signal) {
    const epoch = this.epoch;
    const session = await this.read();
    if (session === undefined || epoch !== this.epoch || session.siteBase !== this.deps.apiBase?.()) {
      throw new Sub2ApiError("尚未登录 dsh-sub2api", { code: "not_logged_in" });
    }
    if (session.expiresAt > Date.now() + TOKEN_REFRESH_LEAD_MS || !session.refreshToken) {
      return session.accessToken;
    }
    return this.refresh(session, signal);
  }

  /**
   * Run `fn` with the access token, refreshing once if the server rejects it.
   *
   * `accessToken` only consults the local `expiresAt`, so a token the gateway
   * revoked early — a restart, a rotation elsewhere, a clock that drifted —
   * looks valid forever: every read fails with 401 and the panel shows "—"
   * until the local deadline passes. Refreshing on the server's own answer is
   * the only signal that cannot be stale.
   * @template T
   * @param {(token: string) => Promise<T>} fn
   * @param {AbortSignal} [signal]
   * @returns {Promise<T>}
   */
  async withToken(fn, signal) {
    const epoch = this.epoch;
    const base = this.deps.apiBase?.();
    const changed = () => epoch !== this.epoch || base !== this.deps.apiBase?.();
    const token = await this.accessToken(signal);
    if (changed()) throw new Sub2ApiError("账号或站点已切换", { code: "not_logged_in" });
    try {
      return await fn(token);
    } catch (error) {
      const unauthorised = error instanceof Sub2ApiError && error.status === 401;
      if (!unauthorised || changed()) throw error;
      const session = await this.read();
      if (session === undefined || !session.refreshToken) throw error;
      if (changed()) throw error;
      if (session.accessToken !== token) return fn(session.accessToken);
      const fresh = await this.refresh(session, signal);
      if (changed()) throw error;
      return fn(fresh);
    }
  }

  /**
   * Rotate the access token. Concurrent callers share one request: two
   * rotations of the same refresh token would invalidate each other upstream.
   * @param {Session} [session]
   * @param {AbortSignal} [signal]
   * @returns {Promise<string>}
   */
  async refresh(session, signal) {
    const epoch = this.epoch;
    const current = session ?? (await this.read());
    const base = this.deps.apiBase?.();
    if (epoch !== this.epoch || !current?.refreshToken || current.siteBase !== base || this.signingOut) {
      throw new Sub2ApiError("登录状态已失效，请重新登录", { code: "not_logged_in" });
    }

    // Only join after the optional credential read. Two callers can both
    // arrive before that read resolves, but they may rotate the grant once.
    if (this.refreshing !== undefined) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const result = Promise.resolve(this.deps.api.refresh(current.refreshToken));
        this.#rotation = { previous: current.refreshToken, result };
        const fresh = await result;
        if (epoch !== this.epoch || base !== this.deps.apiBase?.()) {
          throw new Sub2ApiError("账号或站点已切换，请重新登录", { code: "not_logged_in" });
        }
        const next = normalize({
          accessToken: fresh.access_token,
          refreshToken: fresh.refresh_token ?? current.refreshToken,
          expiresAt: expiresAtOf(fresh),
          user: fresh.user ?? current.user,
          email: current.email,
        });
        await this.write(next);
        if (epoch !== this.epoch || base !== this.deps.apiBase?.()) {
          throw new Sub2ApiError("账号或站点已切换", { code: "not_logged_in" });
        }
        return next.accessToken;
      } catch (error) {
        // A rejected refresh token means the session is unrecoverable; drop it
        // rather than leaving the panel looping on a dead token.
        if (epoch === this.epoch && base === this.deps.apiBase?.() && error instanceof Sub2ApiError && error.status === 401) {
          await this.clear({ expired: true });
        }
        throw error;
      } finally {
        if (epoch === this.epoch) {
          this.refreshing = undefined;
          this.#rotation = undefined;
        }
      }
    })();

    return this.refreshing;
  }

  /**
   * The API key for this profile, adopting one when the profile has none.
   *
   * Costs a credential read when a key exists. Only when it does not does this look any
   * further, and only then does it talk to the gateway:
   *
   * 1. the reference as scoped to this profile;
   * 2. the unscoped reference a pre-0.16.22 install wrote — **but only if the gateway
   *    confirms the key belongs to this session's account**, so a key left behind by a
   *    different account on the same machine is never adopted;
   * 3. otherwise the account's own keys, fetched with this session, preferring the
   *    configured name and requiring a group, then written into the profile's reference.
   *
   * An existing profile key is never overwritten, and the old reference is never deleted:
   * another profile may still be reading it.
   * @returns {Promise<string | undefined>}
   */
  async apiKey() {
    const epoch = this.epoch;
    if (this.deps.apiBase) await this.read();
    const base = this.deps.apiBase?.();
    if (this.signingOut || this.blocked || epoch !== this.epoch || this.deps.unconfigured?.()) return undefined;
    const current = await this.#readRef(this.deps.apiKeyEnv());
    if (epoch !== this.epoch || base !== this.deps.apiBase?.()) return undefined;
    if (current !== undefined) return current;
    if (this.deps.adopt?.() === false) return undefined;
    if (this.adopting === undefined) {
      const pending = this.#adopt().catch(() => undefined).finally(() => {
        if (this.adopting === pending) this.adopting = undefined;
      });
      this.adopting = pending;
    }
    const adopted = await this.adopting;
    return epoch === this.epoch && base === this.deps.apiBase?.() ? adopted : undefined;
  }

  /**
   * The usable API key, or an error that says which of the two situations this is.
   *
   * Missing key and missing login used to produce the same sentence, which sends a signed-in
   * user to look for a broken login. They are different problems with different fixes.
   * @returns {Promise<string>}
   */
  async requireApiKey() {
    const key = await this.apiKey();
    if (key !== undefined) return key;
    const session = await this.read();
    if (session === undefined) {
      throw new Sub2ApiError(
        "还没有登录 dsh-sub2api。打开 设置 → dsh-sub2api，使用邮箱和密码登录或注册。",
        { code: "not_logged_in" },
      );
    }
    throw new Sub2ApiError(
      "已登录，当前配置缺少 API 密钥。打开 设置 → dsh-sub2api，点「创建密钥」生成。",
      { code: "no_api_key" },
    );
  }

  /** @param {string} ref @returns {Promise<string | undefined>} */
  async #readRef(ref) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) return undefined;
    const resolved = await credentials.resolve(ref);
    const value = typeof resolved?.value === "string" ? resolved.value : undefined;
    return value === undefined || value === "" ? undefined : value;
  }

  /**
   * Find a key this session may use, and store it for this profile.
   * @returns {Promise<string | undefined>}
   */
  async #adopt() {
    const epoch = this.epoch;
    const base = this.deps.apiBase?.();
    const session = await this.read();
    // No session means the user is not signed in; there is nothing to adopt against and
    // guessing would risk taking another account's key.
    if (session === undefined) return undefined;

    const token = await this.accessToken().catch(() => undefined);
    if (token === undefined) return undefined;

    const items = await this.deps.listKeys?.(token).catch(() => undefined);
    const usable = (Array.isArray(items) ? items : [])
      .filter((entry) => entry && (entry.status === undefined || entry.status === "active" || entry.status === 1))
      .filter((entry) => usableSecret(entry.key))
      // An ungrouped key answers every request with "not assigned to any group", so it is
      // not a candidate — the same rule provisioning follows.
      .filter((entry) => entry.group_id !== null && entry.group_id !== undefined);

    if (usable.length === 0) return undefined;

    const profile = this.deps.profile?.();
    const legacyRef = this.deps.legacyKeyEnv?.();
    const carried = legacyRef === undefined ? undefined : await this.#readRef(legacyRef);

    // The key a pre-0.16.22 install stored is only reused when the gateway says it is one of
    // this account's keys; matching by existence alone would inherit a stranger's key.
    let group = this.deps.groupId?.();
    const name = this.deps.groupName?.();
    if (group == null && name) {
      const groups = await this.deps.api.groups(token);
      group = groups?.find?.(entry => entry?.name === name && entry.status !== "disabled")?.id;
      if (!matchesPreference(groups, name, group)) return undefined;
    }
    const candidates = usable.filter((entry) => (group == null || entry.group_id === group)
      && (entry.group?.id == null || entry.group.id === entry.group_id));
    const preferred = candidates.find((entry) => entry.key === carried)
      ?? candidates.find((entry) => entry.name === this.deps.keyName?.());
    if (!preferred || epoch !== this.epoch || base !== this.deps.apiBase?.()) return undefined;

    const selected = await this.setApiKey(preferred.key, { ifMissing: true });
    if (selected !== preferred.key) return selected;
    this.deps.logger?.info?.(
      `[sub2api] 为 profile ${profile ?? "(未命名)"} 采用已有密钥 ${preferred.name ?? ""}`.trim(),
    );
    return preferred.key;
  }

  /** @param {string} value
   * @param {{ifMissing?: boolean}} [options] */
  async setApiKey(value, { ifMissing = false } = {}) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) {
      throw new Sub2ApiError("当前运行环境没有凭据服务，无法保存 API Key", {
        code: "no_credentials_service",
      });
    }
    const epoch = this.epoch;
    const base = this.deps.apiBase?.();
    const ref = this.deps.apiKeyEnv();
    const current = () => epoch === this.epoch && base === this.deps.apiBase?.() && ref === this.deps.apiKeyEnv();
    const interrupted = () => {
      if (ifMissing) return undefined;
      throw new Sub2ApiError("账号或站点已切换，请重新核对密钥", { code: "account_changed", status: 409 });
    };
    return this.#queue(async () => {
      if (!current()) return interrupted();
      // Check inside the write queue. An earlier recovery may still be
      // listing keys when a different tab chooses one explicitly.
      const previous = await this.#readRef(ref);
      if (!current()) return interrupted();
      if (previous === value || (ifMissing && previous !== undefined)) return previous;
      await credentials.set(ref, value);
      if (!current()) return interrupted();
      if (!ifMissing) this.keyRevision++;
      await this.deps.onKeyChanged?.();
      return value;
    });
  }
}

/** Normalize whatever the site returned into the stored shape. */
export function normalize(input) {
  const expiresIn = typeof input.expiresIn === "number" ? input.expiresIn : undefined;
  return {
    accessToken: String(input.accessToken ?? ""),
    refreshToken: input.refreshToken ? String(input.refreshToken) : undefined,
    expiresAt: Number.isFinite(input.expiresAt) ? Number(input.expiresAt) : Date.now() + 3600_000,
    user: input.user,
    email: input.email ?? input.user?.email,
  };
}

/**
 * Convert an auth response's relative `expires_in` into an absolute deadline.
 * @param {{expires_in?: number}} response
 * @returns {number}
 */
function expiresAtOf(response) {
  const seconds =
    typeof response.expires_in === "number" && response.expires_in > 0 ? response.expires_in : 3600;
  return Date.now() + seconds * 1000;
}

/** Build a session from a login/register payload. */
export function sessionFromAuth(auth, email) {
  return normalize({
    accessToken: auth.access_token,
    refreshToken: auth.refresh_token,
    expiresAt: expiresAtOf(auth),
    user: auth.user,
    email,
  });
}
