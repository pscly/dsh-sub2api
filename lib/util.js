/**
 * Small shared helpers: an HTTP JSON client with timeout/cancellation, error types,
 * secret masking and loopback detection. No DSH imports here, so the module is testable
 * on its own.
 * @module dsh-sub2api/util
 */
import { rename, rm, writeFile } from "node:fs/promises";

export const KEY_ACCESS_GUIDANCE = "密钥校验未通过。请在「密钥与账户」核对分组和权限。确认密钥失效后再重建，其他设备可能受影响。";
export const UNBOUND_KEY_GUIDANCE = "密钥尚未分配分组。请在站点核对可用分组，再同步模型。充值不会自动分组。";
export const GROUP_DELETED_GUIDANCE = "密钥所属分组已被站点删除。请先核对可用分组、型号和价格，确认后再重建密钥。";

export function unassignedKey(message) {
  return typeof message === "string"
    && /api key is not assigned to (?:a|any) group|API_KEY_(?:NO_GROUP|GROUP_NOT_ASSIGNED)/i.test(message);
}

/**
 * Recognise the few upstream sentences that mean something specific to this plugin.
 *
 * A zero-balance account makes `/v1/models` answer `403 Insufficient account balance`,
 * which is different wording from the `INSUFFICIENT_BALANCE` code handled elsewhere — so
 * the raw English reached the panel's 模型目录 card. Measured on a freshly registered
 * account before this ran.
 * @param {string} text
 * @returns {string}
 */
function explainRaw(text) {
  const said = text.trim();
  if (/insufficient balance|insufficient account balance|insufficient_balance|余额不足/i.test(said)) {
    return "站点提示余额不足。请先核对可用额度，如需补充，打开「充值」标签去充值，到账后再试。";
  }
  if (unassignedKey(said)) return UNBOUND_KEY_GUIDANCE;
  if (/GROUP_DELETED/i.test(said)) return GROUP_DELETED_GUIDANCE;
  if (/invalid api key|invalid_api_key|api_key_required|api key is required|unauthorized/i.test(said)) {
    return KEY_ACCESS_GUIDANCE;
  }
  return said.slice(0, 500);
}

/**
 * Explain a business error that arrived with HTTP 200.
 *
 * Plenty of gateways wrap failures in a 200 envelope, and passing `body.message` through
 * showed `Insufficient balance` in English inside a Chinese panel — measured against a
 * stand-in gateway that answers 200 with `{"code":"INSUFFICIENT_BALANCE"}`.
 * @param {any} body
 * @returns {string}
 */
function envelopeMessage(body) {
  const code = String(body?.code ?? "");
  if (/INSUFFICIENT_BALANCE/i.test(code)) {
    return "站点提示余额不足。请先核对可用额度，如需补充，打开「充值」标签去充值，到账后再试。";
  }
  if (/INVALID_API_KEY|API_KEY_REQUIRED/i.test(code)) {
    return KEY_ACCESS_GUIDANCE;
  }
  if (unassignedKey(code) || unassignedKey(body?.message)) return UNBOUND_KEY_GUIDANCE;
  if (/GROUP_DELETED/i.test(code)) {
    return GROUP_DELETED_GUIDANCE;
  }
  return String(body?.message || `站点拒绝了这次请求（${code || "无错误码"}）`);
}

// Gateways sometimes wrap their request headers or a second JSON string inside
// a failure. An escaped field or a structured value cannot be safely clipped at
// the next quote. Keep the error status and suppress that diagnostic instead.
const SECRET_NAME = /password|new_?password|passwd|pwd|token|(?:access|refresh)_?token|new_api_refresh|api[-_]?key|key|redeem_?code|authorization|(?:expected)?view_?id|cookie|set-cookie|x-api-key|x-dsh-account-view|sig(?:n(?:ature)?)?/.source;
const COMPLEX_SECRET = new RegExp(
  String.raw`(?:\\"(?:${SECRET_NAME})\\+"|'(?:${SECRET_NAME})')\s*:|"(?:${SECRET_NAME})"\s*:\s*[^"\s]`, "i",
);
const JSON_SECRET = new RegExp(
  String.raw`("(?:${SECRET_NAME})"\s*:\s*)"(?:\\.|[^"\\])*(?:"|$)`, "gi",
);

/** Redact credential-shaped data before it reaches a diagnostic or a log. */
export function redactSecrets(text) {
  const value = String(text ?? "");
  if (COMPLEX_SECRET.test(value)) return "站点返回的错误包含敏感字段，详情已隐藏。";
  return value
    .replace(JSON_SECRET, '$1"***"')
    .replace(/\b((?:set-)?cookie|authorization|x-api-key|x-dsh-account-view)\s*[:=][^\r\n]*/gi, "$1: ***")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gi, "sk-***")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***")
    .replace(/\bnew_api_refresh=[^;\s]+/gi, "new_api_refresh=***")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "jwt.***")
    .replace(/\b(password|new_?password|passwd|pwd|token|(?:access|refresh)_?token|api[-_]?key|key|redeem_?code|sig(?:n(?:ature)?)?|(?:expected)?view_?id)(\s*[:=]\s*)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^&\s]+)/gi, "$1$2***")
    .replace(/\/\/([^/@\s:]+):([^/@\s]+)@/g, "//***:***@");
}

/** Error codes are also returned to the panel. Do not let an echoed request
 * or a key-shaped string bypass message redaction through that second field. */
function errorCode(code) {
  if (code == null || Number.isSafeInteger(code)) return code;
  return typeof code === "string" && /^[A-Za-z0-9_][\w.-]{0,95}$/.test(code) && redactSecrets(code) === code
    ? code : "upstream";
}

/** One failed remote or local operation, carrying enough context for a UI message. */
export class Sub2ApiError extends Error {
  /**
   * @param {string} message human-readable, already redacted
   * @param {object} [options]
   * @param {number} [options.status] HTTP status when the failure came from a response
   * @param {string} [options.code] provider error code or a local discriminant
   * @param {unknown} [options.cause] original error
   */
  constructor(message, options = {}) {
    super(redactSecrets(message));
    this.name = "Sub2ApiError";
    this.status = options.status;
    this.code = errorCode(options.code);
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/**
 * Read a Response body as JSON, translating the two sub2api envelopes
 * (`{code, message, data}` for the control plane, plain objects for the gateway).
 * @param {Response} response
 * @returns {Promise<any>} the unwrapped payload
 * @throws {Sub2ApiError} for a non-2xx status or an unusable body
 */
export async function readEnvelope(response) {
  const text = await response.text().catch(() => "");
  let body;
  try {
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }

  if (!response.ok) {
    throw new Sub2ApiError(readableMessage(body, response.status), {
      status: response.status,
      code: typeof body?.code === "string" ? body.code : `http_${response.status}`,
    });
  }

  if (body !== undefined && typeof body === "object" && "code" in body) {
    if (body.code !== 0 && body.code !== "0") {
      throw new Sub2ApiError(envelopeMessage(body), {
        status: response.status,
        code: typeof body.code === "string" ? body.code : `code_${body.code}`,
      });
    }
    return body.data;
  }

  return body;
}

/**
 * Perform one JSON request with a timeout and an optional caller signal.
 * @param {string} url absolute URL
 * @param {object} [options]
 * @param {string} [options.method] HTTP method, GET when omitted
 * @param {Record<string,string>} [options.headers] extra headers
 * @param {unknown} [options.body] JSON-serializable request body
 * @param {number} [options.timeoutMs] overall deadline
 * @param {AbortSignal} [options.signal] caller cancellation
 * @param {typeof fetch} [options.fetchImpl] replacement transport for tests
 * @returns {Promise<{status:number, headers:Headers, payload:any}>}
 */
export async function requestJson(url, options = {}) {
  const {
    method = "GET",
    headers = {},
    body,
    timeoutMs = 30000,
    signal,
    fetchImpl = fetch,
  } = options;

  const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs));
  const merged = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);

  const init = {
    // Never replay a password or bearer-bearing request through a redirect.
    redirect: "error",
    method,
    headers: { Accept: "application/json", ...headers },
    signal: merged,
  };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json", ...init.headers };
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (cause) {
    const aborted = merged.aborted;
    // The undici error a dropped socket produces is `fetch failed`, in English, with no
    // hint about what happened; the timeout said only "超时或已取消", which does not say
    // what to do either. A user reaching either of these needs a next step.
    const raw = String(cause?.message ?? cause);
    const message = aborted
      ? "等这个站点响应超时了。如果是网络慢或网关繁忙，可以在插件配置里调大 controlTimeoutMs；如果一直超时，先确认站点地址能打开"
      : /fetch failed|socket|ECONNRESET|other side closed/i.test(raw)
        ? "和这个站点的连接中断了。可能是站点正在重启、网络不稳，或者中间的代理把这个请求切断了；稍后重试，持续失败就看站点是否在线"
        : `网络请求失败：${raw}`;
    throw new Sub2ApiError(
      message,
      { code: aborted ? "timeout" : "network", cause },
    );
  }

  const payload = await readEnvelope(response);
  return { status: response.status, headers: response.headers, payload };
}

/**
 * Pull a human-readable sentence out of whatever error body came back.
 *
 * Three shapes reach this: sub2api's `{code, message}`, OpenAI's
 * `{error:{message, type}}` (which the gateway uses for key and permission
 * faults), and a bare string. Taking `body.error` verbatim and casting it to a
 * string is how an error surfaces as "[object Object]" in the panel.
 * @param {any} body parsed response body
 * @param {number} status HTTP status, used as the last resort
 * @returns {string}
 */
export function readableMessage(body, status) {
  if (typeof body === "string" && body.trim() !== "") return explainRaw(body.trim().slice(0, 500));

  if (body !== null && typeof body === "object") {
    for (const candidate of [body.message, body.error, body.detail, body.code]) {
      if (typeof candidate === "string" && candidate.trim() !== "" && candidate !== "0") {
        return explainRaw(candidate);
      }
    }
    if (body.error !== null && typeof body.error === "object") {
      for (const inner of [body.error.message, body.error.type, body.error.code]) {
        if (typeof inner === "string" && inner.trim() !== "") return explainRaw(inner);
      }
    }
  }

  return `HTTP ${status}`;
}

/**
 * Mask a secret for display: keep a short head and tail so users can tell keys apart.
 * @param {string | undefined} value
 * @returns {string}
 */
export function maskSecret(value) {
  if (typeof value !== "string" || value === "") return "";
  if (value.length <= 12) return "…";
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/**
 * The `Host` authority of a request, or "" when there is none.
 * @param {import("node:http").IncomingMessage} req
 * @returns {string}
 */
export function hostHeader(req) {
  return String(req?.headers?.host ?? "").trim();
}

/** Hostnames that name this machine, for the optional strict fence. */
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost", "0.0.0.0"]);

/**
 * Whether `Host` names this machine or the listener's own bind address.
 *
 * This is the one header DNS rebinding cannot forge: a page served from `evil.test` that
 * resolves to 127.0.0.1 still sends `Host: evil.test`, so comparing the header against the
 * addresses the server knows it serves refuses it. Only used when the operator opts in
 * (`strictHost`) — a deployment behind a domain would otherwise be refused, and only the
 * operator knows their own hostnames.
 * @param {import("node:http").IncomingMessage} req
 * @param {string | undefined} bindHost the listener's bind address, when the host says
 * @returns {boolean}
 */
export function isOwnHostRequest(req, bindHost) {
  const host = hostHeader(req).toLowerCase();
  if (host === "") return false;
  // Strip the port; IPv6 literals keep their brackets.
  const hostname = host.startsWith("[")
    ? host.slice(0, host.indexOf("]") + 1)
    : host.replace(/:\d+$/, "");
  if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
  const bind = String(bindHost ?? "").toLowerCase();
  return bind !== "" && (hostname === bind || hostname === `[${bind}]`);
}

/**
 * Whether the browser says this request comes from another site.
 *
 * `Sec-Fetch-Site` is set by every current browser on every request and cannot be
 * scripted, so it is a free denial of the simplest cross-site attempt. Absent on
 * non-browser clients, which is why its absence is not treated as suspicion.
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
export function isCrossSiteRequest(req) {
  return String(req?.headers?.["sec-fetch-site"] ?? "").toLowerCase() === "cross-site";
}

/**
 * Whether a write may be served: loopback, or a page DSH itself served.
 *
 * The original gate was loopback-only, which is correct for a desktop install and
 * wrong for every other one: DSH in Docker, on a home server, or behind a tunnel
 * answers the browser from another machine, and the panel then reports
 * "forbidden: loopback-only" and nothing works. Measured on 0.2.3-alpha.3 through a
 * published container port — the panel rendered and every call was refused.
 *
 * DSH already gates the whole app behind its own token, so the question here is
 * narrower: is this request from a page we served, or from some other site? A
 * same-origin `Origin`/`Referer` answers that, and a cross-site page can neither
 * forge it nor send `application/json` without a preflight we never allow.
 *
 * Note what this cannot do: under DNS rebinding the browser considers the attacker's page
 * same-origin and sends a matching `Origin`/`Host` pair, so this gate alone does not stop
 * it. `strictHost` (see {@link isOwnHostRequest}) is the opt-in answer for deployments
 * that are exposed beyond the machine.
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
export function isSameOriginRequest(req) {
  const host = String(req?.headers?.host ?? "").toLowerCase();
  if (host === "") return false;
  const source = req?.headers?.origin ?? req?.headers?.referer;
  if (typeof source !== "string" || source === "" || source === "null") return false;
  try {
    return new URL(source).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

/** Whether a request originates from the loopback interface. */
export function isLoopbackRequest(req) {
  const address = req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? "";
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address.startsWith("127.")
  );
}

/** Serialize a JSON response with no cache. */
export function writeJson(res, status, body) {
  const text = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(text);
}

/**
 * Read a bounded JSON request body.
 * @returns {Promise<any | undefined>} parsed body, or undefined for an unusable one
 */
export async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return undefined;
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Normalize a base URL: collapse repeated slashes, strip an accidental `/v1`, strip trailing slashes.
 *
 * The order matters. Stripping trailing slashes first turned `https://a.com//v1//` into
 * `https://a.com//v1`, which then failed the `/v1` test — so the caller kept a base ending in `/v1`
 * and every request went to `https://a.com//v1/v1/...`, a 404 on gateways that care.
 */
export function normalizeBaseUrl(value) {
  let text = String(value ?? "").trim();
  // `//` inside the path is noise, but the one after `scheme:` is not — put it back afterwards.
  text = text.replace(/\/{2,}/g, "/").replace(/^([a-z][a-z0-9+.-]*):\//i, "$1://");
  text = text.replace(/\/+$/, "").replace(/\/v1$/i, "");
  return text.replace(/\/+$/, "");
}

/** Distinguishes concurrent writes from the same process. */
let atomicSeq = 0;

/**
 * Write a file so a reader never sees half of it.
 *
 * Both state files used a plain `writeFile`, so a crash or a full disk mid-write left
 * truncated JSON behind. The read path copes by falling back to defaults, which is the
 * right recovery and the wrong outcome: the user's allowlist, their per-model overrides
 * and the id of the key this plugin created all silently disappear. Writing beside the
 * target and renaming is atomic on one filesystem, so the file is either the old one or
 * the new one.
 *
 * @param {string} path
 * @param {string} data
 * @param {{mode?: number}} [options]
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(path, data, options = {}) {
  // Unique per call, not per process: two panel actions can be in flight at once, and a
  // shared temporary name made the second rename fail with ENOENT after the first had
  // already consumed the file. Measured with two concurrent writes to one target.
  const temporary = `${path}.${process.pid}.${++atomicSeq}.tmp`;
  await writeFile(temporary, data, options);
  try {
    await rename(temporary, path);
  } catch (error) {
    // Leave nothing behind if the rename is refused (a different filesystem, a
    // permission problem); the caller sees the failure either way.
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/** A key id authorises an irreversible operation. Never coerce a setting or a gateway value. */
export function isManagedKeyId(value) {
  return Number.isSafeInteger(value) && value > 0;
}
