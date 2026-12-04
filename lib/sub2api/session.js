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

import { SESSION_ID, SESSION_SCOPE, TOKEN_REFRESH_LEAD_MS } from "../constants.js";
import { Sub2ApiError } from "../util.js";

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
  // A key segment must match /^[a-z][a-z0-9-]*$/, so a profile called `My_Work`
  // cannot be pasted in either: sanitize it, and fall back to the shared key when
  // nothing usable survives — a wrong-but-working shared record beats a boot failure.
  const safe = typeof profile === "string"
    ? profile.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "")
    : "";
  const scope = safe === "" ? SESSION_SCOPE : `${SESSION_SCOPE}-${safe}`;
  return `${scope}/${SESSION_ID}`;
}

/** @typedef {{accessToken: string, refreshToken?: string, expiresAt: number, user?: any, email?: string}} Session */

export class SessionStore {
  /**
   * @param {object} deps
   * @param {() => any} deps.credentials resolves the host credential provider, may return undefined
   * @param {import("./api.js").Sub2ApiApi} deps.api
   * @param {() => string} deps.apiKeyEnv credential reference holding the API key
   */
  constructor(deps) {
    this.deps = deps;
    /** In-flight refresh, so concurrent callers share one rotation. */
    this.refreshing = undefined;
    /** Last read, so a settings page render does not hit the store repeatedly. */
    this.cached = undefined;
  }

  /** @returns {Promise<Session | undefined>} */
  async read() {
    if (this.cached !== undefined) return this.cached;
    const credentials = this.deps.credentials();
    if (credentials === undefined) return undefined;

    const profile = this.deps.profile?.();
    const key = sessionKey(profile);
    let record = await credentials.readRecord(key);
    let payload = record?.kind === "grant" ? record.payload : undefined;

    // A session written before this was scoped lives under the shared key. Read it
    // once and copy it into the scoped key so the next read is unambiguous, but leave
    // the old record alone: another profile may still be migrating from it.
    if ((!payload || typeof payload !== "object") && profile !== undefined) {
      const legacy = await credentials.readRecord(sessionKey());
      const carried = legacy?.kind === "grant" ? legacy.payload : undefined;
      if (carried !== undefined && typeof carried === "object") {
        payload = carried;
        // The provider exposes readRecord/modifyRecord/deleteRecord — there is no
        // writeRecord, and calling the missing one threw straight out of read(), so
        // every panel request failed right after an upgrade. Wrapped whole: a failed
        // migration must leave the carried session usable, not break the page.
        try {
          await credentials.modifyRecord(key, async () => ({ kind: "grant", payload: carried }));
        } catch {
          // Keep going with what was read.
        }
      }
    }

    if (!payload || typeof payload !== "object") return undefined;
    this.cached = /** @type {Session} */ (payload);
    return this.cached;
  }

  /** @param {Session} session */
  async write(session) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) {
      throw new Sub2ApiError("当前运行环境没有凭据服务，无法保存登录状态", {
        code: "no_credentials_service",
      });
    }
    const next = normalize(session);
    await credentials.modifyRecord(sessionKey(this.deps.profile?.()), async () => ({
      kind: "grant",
      payload: next,
    }));
    this.cached = next;
  }

  async clear() {
    const credentials = this.deps.credentials();
    this.cached = undefined;
    if (credentials === undefined) return;
    // Only this profile's record: another profile may still be signed in, and the
    // store is shared between them.
    await credentials.deleteRecord(sessionKey(this.deps.profile?.()));
    try {
      await credentials.unset(this.deps.apiKeyEnv());
    } catch {
      // A missing reference is not a failure worth surfacing on logout.
    }
  }

  /**
   * A usable access token, refreshing shortly before expiry.
   * @param {AbortSignal} [signal]
   * @returns {Promise<string>}
   * @throws {Sub2ApiError} `not_logged_in` when there is no session at all
   */
  async accessToken(signal) {
    const session = await this.read();
    if (session === undefined) {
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
    const token = await this.accessToken(signal);
    try {
      return await fn(token);
    } catch (error) {
      const unauthorised = error instanceof Sub2ApiError && error.status === 401;
      if (!unauthorised) throw error;
      const session = await this.read();
      if (session === undefined || !session.refreshToken) throw error;
      const fresh = await this.refresh(session, signal);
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
    if (this.refreshing !== undefined) return this.refreshing;
    const current = session ?? (await this.read());
    if (current === undefined || !current.refreshToken) {
      throw new Sub2ApiError("登录状态已失效，请重新登录", { code: "not_logged_in" });
    }

    this.refreshing = (async () => {
      try {
        const fresh = await this.deps.api.refresh(current.refreshToken);
        const next = normalize({
          accessToken: fresh.access_token,
          refreshToken: fresh.refresh_token ?? current.refreshToken,
          expiresAt: expiresAtOf(fresh),
          user: fresh.user ?? current.user,
          email: current.email,
        });
        await this.write(next);
        return next.accessToken;
      } catch (error) {
        // A rejected refresh token means the session is unrecoverable; drop it
        // rather than leaving the panel looping on a dead token.
        if (error instanceof Sub2ApiError && error.status === 401) await this.clear();
        throw error;
      } finally {
        this.refreshing = undefined;
      }
    })();

    return this.refreshing;
  }

  /** @returns {Promise<string | undefined>} the stored API key, if any */
  async apiKey() {
    const credentials = this.deps.credentials();
    if (credentials === undefined) return undefined;
    const resolved = await credentials.resolve(this.deps.apiKeyEnv());
    const value = typeof resolved?.value === "string" ? resolved.value : undefined;
    return value === undefined || value === "" ? undefined : value;
  }

  /** @param {string} value */
  async setApiKey(value) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) {
      throw new Sub2ApiError("当前运行环境没有凭据服务，无法保存 API Key", {
        code: "no_credentials_service",
      });
    }
    await credentials.set(this.deps.apiKeyEnv(), value);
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
