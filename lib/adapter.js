/**
 * The provider adapter.
 *
 * Protocol work is delegated: `@dsh-ai-providers/openai-compatible` already
 * speaks `chat/completions`, including streaming, tool calls, reasoning
 * deltas, image parts and retries. What is left here is the seam between the
 * host's request shape and that service's `LlmCall`: build the route from the
 * live catalog, merge the sampling controls, and dispatch.
 *
 * The transport is imported lazily so a missing or broken dependency leaves the
 * settings panel fully usable and only disables chat, with an error that says
 * exactly that.
 * @module dsh-sub2api/adapter
 */

import { formatCredit } from "./billing.js";
import { HarnessError, LlmAdapter, attributionHeaders } from "@deepseek-ai/dsh-llm";
import { PROVIDER } from "./constants.js";
import { Sub2ApiError, redactSecrets, KEY_ACCESS_GUIDANCE, GROUP_DELETED_GUIDANCE, UNBOUND_KEY_GUIDANCE, unassignedKey } from "./util.js";
import { knownMaxTokens } from "./sub2api/catalog.js";

/** @type {Promise<any> | undefined} */
let transportModule;

/**
 * Load the reused transport once. A rejection is remembered: retrying a broken
 * dependency on every request would turn one clear error into a stream of them.
 * @returns {Promise<any>}
 */
export function loadTransport() {
  if (transportModule === undefined) {
    transportModule = import("./openai-transport.js").catch((error) => {
      throw new Sub2ApiError(
        "对话组件加载失败，请检查插件文件是否完整以及 DSH 版本是否兼容。",
        { code: "transport_missing", cause: error },
      );
    });
  }
  return transportModule;
}

/**
 * A `Volatile<T>` backed by a getter.
 *
 * The transport reads its configuration through `Volatile.get()` on every call,
 * which is what lets a refreshed catalog apply without rebuilding the service.
 * A snapshot from `createVolatile` would freeze the first catalog forever.
 * @template T
 * @param {() => T} get
 * @returns {{get: () => T}}
 */
export function liveRef(get) {
  return { get };
}

/**
 * The last few stream outcomes, for the one question logs cannot answer.
 *
 * "The reply just stops" has several possible shapes — the model finished on its own, the
 * upstream returned a 5xx mid-stream, the idle timer fired, the client went away — and they
 * are indistinguishable from the outside. Recording the shape of each stream turns the next
 * report into a lookup instead of a guess. In memory only: nothing is written to disk and no
 * prompt or completion text is kept.
 */
const RECENT_STREAMS_LIMIT = 8;

// Keep only fixed labels. A host extension can supply arbitrary purpose
// strings, and neither these nor message/tool contents belong in diagnostics.
function requestPurpose({ purpose, messages }) {
  switch (purpose) {
    case "session-title":
    case "compaction":
    case "auto-review":
    case "timeline-report":
      return purpose;
    case undefined: {
      const role = Array.isArray(messages) ? messages.at(-1)?.role : undefined;
      if (role === "tool") return "tool-followup";
      if (role === "user") return "chat";
      return "other";
    }
    default:
      return "other";
  }
}

/**
 * Cache-read share of one request, from the provider's usage chunk.
 *
 * This is the number the user actually pays by: a prompt re-sent every turn is billed in full
 * unless the upstream recognises the prefix, and only the upstream knows whether it did. The
 * panel cannot ask "am I caching?" any other way, so the figure rides along with the stream
 * record and the diagnose page shows it.
 *
 * `cacheReadTokens` is what the provider computed from either shape —
 * `prompt_tokens_details.cached_tokens` (OpenAI) or `prompt_cache_hit_tokens` (DeepSeek).
 * `inputTokens` there is already net of the cached part, so the prompt total is their sum.
 * @param {{inputTokens?: number, cacheReadTokens?: number, outputTokens?: number, totalTokens?: number}} [usage]
 */
function cacheOf(usage) {
  if (usage === undefined || usage === null) return {};
  const cached = Number(usage.cacheReadTokens);
  const fresh = Number(usage.inputTokens);
  const out = {};
  if (Number.isFinite(fresh)) out.inputTokens = fresh;
  if (Number.isFinite(cached)) {
    out.cacheReadTokens = cached;
    if (Number.isFinite(fresh)) {
      const prompt = cached + fresh;
      if (prompt > 0) out.cacheRate = cached / prompt;
    }
  } else if (Number.isFinite(fresh)) {
    // The field is absent, not zero: most gateways emit `cached_tokens` with `omitempty`, so a
    // cold cache and an upstream that never reports look identical here. Recording "no data"
    // separately is what keeps the panel from claiming 0% when it simply was not told.
    out.cacheUnknown = true;
  }
  return out;
}

export class Sub2ApiAdapter extends LlmAdapter {
  /**
   * @param {object} deps
   * @param {() => any} deps.ctx host context, for the credential and attachment services
   * @param {import("./sub2api/catalog.js").ModelCatalog} deps.catalog
   * @param {() => string} deps.apiBase
   * @param {() => string} deps.apiKeyEnv credential reference holding the key
   * @param {() => {apiKey: () => Promise<string | undefined>}} [deps.session] fallback key source
   * @param {() => number} deps.timeoutMs
   * @param {() => number} deps.idleTimeoutMs
   * @param {() => boolean} [deps.billableSessionTitles]
   * @param {{warn: Function}} [deps.logger]
   */
  constructor(deps) {
    super();
    this.deps = deps;
    /** @type {any} */
    this.service = undefined;
    this.history = [];
    this.historyEpoch = undefined;
    this.historyBase = undefined;
    // DSH shares an AbortSignal across the steps of one turn, including tool results.
    // Let the host release the signal. Never retain messages, credentials or session IDs.
    this.turnScopes = new WeakMap();
  }

  /** Diagnostics belong to this profile and only to its current account. */
  recentStreams() {
    if (this.historyEpoch !== this.deps.session?.()?.epoch || this.historyBase !== this.deps.apiBase?.()) {
      this.history = [];
      return [];
    }
    return this.history.map((entry) => ({ ...entry }));
  }

  // Bind one immutable endpoint and credential to this stream. Resolving
  // the host reference again during an account change can mix two sites.
  async #service(base, key, isCurrent) {
    if (this.service !== undefined) return this.service;

    const module = await loadTransport();
    const { OpenAiLlmService } = module;
    if (typeof OpenAiLlmService !== "function") {
      throw new Sub2ApiError("@dsh-ai-providers/openai-compatible 未导出 OpenAiLlmService", {
        code: "transport_broken",
      });
    }

    const deps = this.deps;
    const config = {
      connections: liveRef(() => [
        {
          id: PROVIDER,
          name: "dsh-sub2api",
          baseUrl: `${base}/v1`,
          apiKeyRef: deps.apiKeyEnv(),
        },
      ]),
      llmRoutes: liveRef(() => [
        {
          id: PROVIDER,
          name: "dsh-sub2api",
          connection: PROVIDER,
          models: deps.catalog.llmModels(),
          maxCompletionTokens: false,
        },
      ]),
      llmIdleTimeoutMs: liveRef(() => deps.idleTimeoutMs()),
      timeoutMs: liveRef(() => deps.timeoutMs()),
      batchSize: liveRef(() => 16),
    };

    return new OpenAiLlmService({
      config,
      provider: PROVIDER,
      credentials: () => resolveCredentials(deps, key, isCurrent),
      images: () => optionalService(deps.ctx, "attachments"),
    });
  }

  providerInfo(provider) {
    return { id: provider, name: "dsh-sub2api" };
  }

  async listModels(provider) {
    await this.deps.catalog.load();
    return this.deps.catalog.listModels(provider);
  }

  /**
   * Per-model facts the host uses for context metering and auto-compaction.
   * The base class would answer with the id as the name and no capacity at all.
   */
  async resolveModel(provider, model) {
    await this.deps.catalog.load();
    // Look in the full catalogue, not the visible slice: `visible()` also drops models the
    // allowlist hides, and the host keeps asking about a model a conversation already has
    // selected. Answering from the filtered list made its capacity and output cap vanish
    // mid-session — the host then reports "no context capacity" and compaction stops working
    // for a model that is still installed.
    const all = this.deps.catalog.catalogue();
    const record = all.find((entry) => entry.id === model)
      ?? this.deps.catalog.visible().find((entry) => entry.id === model)
      // A catalogue refresh folds a namespaced twin (`deepseek/deepseek-v4-pro`) into the bare
      // id, so a conversation that selected the folded name must still find its capacity —
      // otherwise the host answers "no context capacity" and compaction stops for a model that
      // is installed and working.
      ?? all.find((entry) => Array.isArray(entry.aliases) && entry.aliases.includes(model));
    // `catalogue()` carries the upstream record only; the capacity fallback chain
    // (config → panel → upstream → measured table → default) lives in `resolveContext`.
    const known = record === undefined
      ? undefined
      : { ...record, ...this.deps.catalog.resolveContext(record) };
    /** @type {Record<string, unknown>} */
    const resolved = { provider, id: model, name: known?.name ?? model };
    if (known?.contextWindow !== undefined) resolved.context = { contextWindow: known.contextWindow };
    // `/v1/models` never reports an output cap, so the measured table is the
    // only source for it; without one the host would send our own default and
    // the upstream would reject oversized `max_tokens` outright.
    const maxTokens = known?.maxTokens ?? knownMaxTokens?.(model);
    if (maxTokens !== undefined) resolved.defaultMaxTokens = maxTokens;
    if (known?.vision === true) resolved.inputModalities = ["text", "image"];

    // Declaring the levels is the only way the picker offers a thinking control:
    // the host rejects any effort a model has not declared.
    const reasoning = this.deps.catalog.reasoningFor(model);
    if (reasoning !== undefined) {
      resolved.reasoning = {
        efforts: reasoning.efforts.map((effort) => ({ id: effort.id, name: effort.name })),
        ...(reasoning.defaultEffort === undefined ? {} : { defaultEffort: reasoning.defaultEffort }),
      };
    }
    return resolved;
  }

  async *stream(options) {
    // DSH marks automatic titles separately from chat. Keep the normal
    // streaming contract without a second inference or a credential read.
    if (options.purpose === "session-title" && this.deps.billableSessionTitles?.() !== true) {
      options.signal?.throwIfAborted?.();
      const text = localTitle(options.messages);
      yield { type: "block-start", index: 0, blockType: "text" };
      yield { type: "text-delta", index: 0, text };
      yield { type: "block-end", index: 0, block: { type: "text", text } };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }

    // Refuse before touching the transport. A request with no key leaves here,
    // comes back as "401 API key is required in Authorization header", and sends
    // the user looking for a broken key when the real answer is "you are not
    // signed in". Checking here turns that into a sentence they can act on.
    // `requireApiKey` separates the two situations: no login at all, and a login that has no
    // key configured. Both used to answer "还没有登录", which sent a signed-in user looking
    // for a broken login instead of the missing key.
    const account = this.deps.session?.();
    const epoch = account?.epoch;
    const base = this.deps.apiBase?.();
    const keyRevision = account?.keyRevision;
    const isCurrent = () => account?.epoch === epoch && account?.keyRevision === keyRevision && this.deps.apiBase?.() === base;
    // Preserve the local account boundary in DSH diagnostics. A generic Error
    // loses its code at the host adapter boundary and is reported as UNKNOWN.
    const ensureCurrent = (started = false) => {
      if (!isCurrent()) throw new HarnessError(started
        ? "账号、密钥或站点已切换，已停止接收旧回复。请求可能已计费，请先核对用量。"
        : "账号、密钥或站点已切换，请确认当前账号后再发送", "account_changed");
    };
    const purpose = requestPurpose(options);
    const noteStream = (startedAt, entry) => {
      if (!isCurrent()) return;
      if (this.historyEpoch !== epoch || this.historyBase !== base) this.history = [];
      this.historyEpoch = epoch;
      this.historyBase = base;
      const at = Date.now();
      this.history.push({ at, startedAt, ms: at - startedAt, purpose, ...entry });
      if (this.history.length > RECENT_STREAMS_LIMIT) this.history.shift();
    };
    options.signal?.throwIfAborted?.();
    // A tool may finish after a different login, between two separate stream() calls.
    if (options.sessionId && options.signal && typeof options.signal === "object") {
      const previous = this.turnScopes.get(options.signal);
      if (!previous) {
        this.turnScopes.set(options.signal, { epoch, keyRevision, base });
      } else if (previous.epoch !== epoch || previous.keyRevision !== keyRevision || previous.base !== base) {
        throw new HarnessError(
          "账号、密钥或站点已切换，已停止自动续答。请核对原账号用量，并在确认当前账号后新建对话。",
          "account_changed",
        );
      }
    }
    const key = await account?.requireApiKey?.();
    ensureCurrent();
    if (typeof key !== "string" || key === "") {
      throw new Sub2ApiError(
        "还没有登录 dsh-sub2api。打开 设置 → dsh-sub2api，使用邮箱和密码登录或注册。",
        { code: "not_logged_in" },
      );
    }

    const service = await this.#service(base, key, isCurrent);
    ensureCurrent();
    const route = service.routes()[0];
    // An empty `models` array still yields a route object; without this check
    // the transport would build a request with no model and fail at the wire.
    if (route === undefined || route.models.length === 0) {
      throw new Sub2ApiError("尚未同步到可用模型，请先在 dsh-sub2api 面板登录或刷新模型", {
        code: "no_models",
      });
    }

    const model = route.models.find((entry) => entry.id === options.model);

    // The transport forwards `sampling.body` verbatim, so the chosen level's
    // fields have to land there; the host only validates the id.
    const sampling = mergeSampling(route.sampling, model?.sampling, options);
    const effort = selectedEffort(model, options.reasoningEffort);
    if (effort !== undefined) {
      sampling.body = { ...(sampling.body ?? {}), ...effort.body };
    }

    /** @type {any} */
    const call = {
      options,
      route,
      model,
      sampling,
      headers: safeAttributionHeaders(),
    };

    // The gateway may already be charging before the first response byte.
    // Only retry when the operator has explicitly opted in.
    const attempts = Math.max(0, Math.min(5, this.deps.transportRetries?.() ?? 0));
    let attempt = 0;

    for (;;) {
      ensureCurrent();
      options.signal?.throwIfAborted?.();
      let emitted = false;
      let chunks = 0;
      /** Latest usage seen on this attempt; the provider emits it in its own chunk. */
      let usage;
      // The host can close the iterator at a yield. That bypasses catch,
      // including when "stop" has already signalled an abort to the provider.
      let complete = false;
      let failed = false;
      const startedAt = Date.now();
      try {
        for await (const chunk of service.stream(call)) {
          // The account can change while waiting for the next chunk.
          ensureCurrent(true);
          emitted = true;
          chunks += 1;
          if (chunk?.type === "usage") usage = chunk.usage ?? chunk;
          if (chunk?.type === "finish") complete = true;
          yield chunk;
        }
        if (!options.signal?.aborted) complete = true;
        return;
      } catch (error) {
        failed = true;
        ensureCurrent(true);
        const aborted = options.signal?.aborted === true;
        const canRetry =
          !emitted &&
          attempt < attempts &&
          !aborted &&
          isRetryableFailure(error);
        if (!canRetry) {
          noteStream(startedAt, {
            model: options.model,
            chunks,
            outcome: aborted ? "aborted" : emitted ? "interrupted" : "failed",
            code: diagnosticCode(error),
            status: failureStatus(error),
            retries: attempt,
            ...cacheOf(usage),
          });
          throw describeStreamFailure(error, emitted, attempt, { balance: this.deps.balance?.() });
        }
        noteStream(startedAt, {
          model: options.model,
          chunks,
          outcome: "retried",
          code: diagnosticCode(error),
          status: failureStatus(error),
          retries: attempt,
          ...cacheOf(usage),
        });
        attempt += 1;
        this.deps.logger?.warn?.(
          `[sub2api] 第 ${attempt} 次重试（${diagnosticLabel(error)}）`,
        );
        await delay(500 * attempt * attempt);
      } finally {
        if (!failed) {
          const outcome = complete ? "ok" : options.signal?.aborted ? "aborted" : "interrupted";
          noteStream(startedAt, { model: options.model, chunks, outcome, retries: attempt, ...cacheOf(usage) });
        }
      }
    }
  }
}

/**
 * Merge the sampling controls the request sets over the route's and the
 * model's defaults. Explicit `undefined` must not erase a configured default.
 * @param {any} routeSampling
 * @param {any} modelSampling
 * @param {any} options
 */
export function mergeSampling(routeSampling, modelSampling, options) {
  /** @type {Record<string, unknown>} */
  const merged = { ...(modelSampling ?? {}), ...(routeSampling ?? {}) };
  const overlay = {
    temperature: options?.temperature,
    topP: options?.topP,
    maxTokens: options?.maxTokens,
    stop: options?.stop,
  };
  for (const [key, value] of Object.entries(overlay)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/**
 * The provider-level failure class.
 *
 * The transport's error carries the real class in `failure`; its `code` is the
 * seam-level bucket (`unavailable`) and using that for routing silently treats
 * every provider fault as one kind.
 */
export function failureClass(error) {
  const failure = String(error?.failure ?? "");
  if (failure !== "") return failure;
  return String(error?.code ?? "");
}

/** HTTP status the transport recorded for this failure, when it has one. */
export function failureStatus(error) {
  const status = Number(error?.facts?.status ?? error?.status);
  return Number.isFinite(status) ? status : undefined;
}

/** Whether a failure came from the transport rather than the endpoint's answer. */
export function isTransportFailure(error) {
  if (failureClass(error) === "TRANSPORT" || failureClass(error) === "TIMEOUT") return true;
  // What the runtime actually throws when a stream dies: the idle timer aborts with a
  // DOMException whose message is "This operation was aborted", and a socket closed
  // under it surfaces as "terminated" or "other side closed". None of those matched, so
  // the user saw the raw English instead of the sentence that names the cause.
  if (error?.name === "AbortError" || error?.name === "TimeoutError") return true;
  const message = String(error?.message ?? "");
  const code = String(error?.code ?? error?.cause?.code ?? "");
  if (/UND_ERR|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EHOSTUNREACH/i.test(code)) return true;
  return /fetch failed|could not be reached|connection dropped|socket hang up|other side closed|terminated|aborted|ECONNRESET|ETIMEDOUT|EPIPE/i.test(
    message,
  );
}

const RETRYABLE_CODES = new Set(["TRANSPORT", "SERVER", "RATE_LIMIT", "THROTTLED", "EMPTY_RESPONSE"]);

// The provider may already have accepted a billable request when a timer
// expires. A wrapped transport error must not turn a stop into another POST.
function stopKind(error) {
  let current = error;
  for (let depth = 0; current != null && depth < 4; depth++, current = current.cause) {
    const markers = [current.name, current.failure, current.code];
    if (markers.some(tag => /^(?:AbortError|ABORT_ERR|ABORTED|ERR_CANCELED|CANCELLED|CANCELED|UND_ERR_ABORTED)$/i.test(tag))) return "ABORTED";
    if (markers.some(tag => /^(?:TimeoutError|TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_[A-Z_]+_TIMEOUT)$/i.test(tag))) return "TIMEOUT";
    const status = failureStatus(current);
    if (status === 408 || status === 504 || status === 524) return "TIMEOUT";
    const message = typeof current === "string" ? current : current.message;
    if (typeof message === "string") {
      if (/\b(?:aborted|cancelled|canceled)\b/i.test(message)) return "ABORTED";
      if (/\b(?:timed out|timeout|ETIMEDOUT|deadline exceeded)\b/i.test(message)) return "TIMEOUT";
    }
  }
  return undefined;
}

// Error codes and bodies can contain upstream echoes. Keep only known
// categories in both the host log and the in-memory diagnostic history.
const DIAGNOSTIC_CODES = new Set([
  "TRANSPORT", "TIMEOUT", "SERVER", "RATE_LIMIT", "THROTTLED", "EMPTY_RESPONSE",
  "REJECTED", "INVALID_REQUEST", "AUTH", "ABORTED", "INSUFFICIENT_BALANCE",
]);
function diagnosticCode(error) {
  const stopped = stopKind(error);
  if (stopped) return stopped;
  const code = failureClass(error);
  if (DIAGNOSTIC_CODES.has(code)) return code;
  const status = failureStatus(error);
  if (status === 429) return "RATE_LIMIT";
  if (status >= 500) return "SERVER";
  if (status >= 400) return "REJECTED";
  return isTransportFailure(error) ? "TRANSPORT" : "OTHER";
}

function diagnosticLabel(error) {
  const status = failureStatus(error);
  return diagnosticCode(error) + (Number.isInteger(status) && status >= 100 && status < 600 ? " " + status : "");
}

/** Retry only before the first chunk and only when the user opted in. */
export function isRetryableFailure(error) {
  if (error == null || stopKind(error)) return false;
  const status = failureStatus(error);
  if (status >= 400 && status < 500) return status === 429;
  if (status >= 500 && status < 600) return true;
  if (isTransportFailure(error) || RETRYABLE_CODES.has(failureClass(error))) return true;
  return /answered 5\d\d|Bad Gateway|Service Unavailable/i.test(String(error?.message ?? ""));
}

/**
 * Strip the tags a gateway puts around an HTML error page.
 *
 * Only real HTML element names are removed: a blanket `<[^>]+>` also eats
 * placeholders like `<private-host>`, which is exactly the part of an upstream
 * message that says where the failure happened.
 */
const HTML_TAGS =
  /<\/?(?:html|head|body|title|meta|link|script|style|div|span|p|br|hr|center|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|pre|code|strong|em|b|i|a|img|form|input|button)\b[^>]*>/gi;

export function plainText(value) {
  return redactSecrets(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(HTML_TAGS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Name the endpoint that actually failed.
 *
 * The transport reports the connection's base URL, so the thrown message reads
 * "https://host/v1 could not be reached" even though the request went to
 * /v1/chat/completions. That sends people looking at the wrong thing.
 */
/**
 * The `；原始信息：…` tail, or nothing when the detail would only repeat runtime noise.
 * @param {string} said
 * @returns {string}
 */
function detailTail(said) {
  const detail = detailOf(said);
  return detail === "" ? "" : `；原始信息：${detail}`;
}

/**
 * One line of the original error, safe to show a person.
 *
 * The body can be an HTML error page from whatever proxy sits in front of the gateway,
 * or a JSON envelope from an upstream nobody has seen — measured: a 502 surfaced
 * `原始信息：<!DOCTYPE html>…` and a 500 appended four thousand characters of filler.
 * Strip markup, collapse whitespace, and cap it; the full text is still on the cause.
 * @param {string} text
 * @returns {string}
 */
function detailOf(text) {
  const stripped = String(text ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped === "") return "";
  // Runtime noise carries no information for a person: "terminated", "This operation was
  // aborted", "fetch failed". The cause object still holds it for a bug report.
  if (/^(terminated|aborted|this operation was aborted|fetch failed|other side closed|socket hang up)$/i.test(stripped)) {
    return "";
  }
  return stripped.length > 160 ? `${stripped.slice(0, 160)}…` : stripped;
}

export function describeStreamFailure(error, emitted, attempts, context = {}) {
  const retryNote = attempts > 0 ? `，已重试 ${attempts} 次` : "";
  const midStream = emitted ? "，回复中途断开" : "";
  const status = failureStatus(error);
  const said = plainText(error?.message ?? error);

  // Out of balance is the most common reason a fresh install cannot talk, and
  // the raw error is `INSUFFICIENT_BALANCE` from a 403 — which reads like a
  // permissions or key problem. It is neither: the account simply has no
  // credit. Naming that, and where to fix it, is the difference between a user
  // topping up and a user uninstalling.
  // The gateway's own code is `INSUFFICIENT_BALANCE`, but it also forwards upstream wording:
  // New API answers "Insufficient user quota", OpenAI "insufficient_quota", and Chinese
  // deployments "额度不足". All three mean the same thing to the user, and none of them should
  // reach the chat as an English sentence — a real session showed exactly
  // 「the endpoint answered 403 Forbidden: Insufficient user quota」.
  if (/INSUFFICIENT_BALANCE|insufficient[._\s-]*(user[._\s-]*)?(balance|quota|credit|funds)|quota.*exceed|余额不足|额度不足|额度不够|余额不够/i.test(said)) {
    // The gateway reserves an estimate before it runs a request and rejects when
    // `balance - inflight < estimate`. That arrives as the same code a genuinely
    // empty account produces, and the two need opposite advice: topping up an
    // account that already holds money is wasted effort, while waiting is useless
    // when there really is nothing left.
    const balance = Number(context.balance);
    const funded = Number.isFinite(balance) && balance > 0;

    if (funded) {
      return new Sub2ApiError(
        `额度不够这次请求${retryNote}：账户还有 ${formatCredit(balance)}，但网关会为进行中的请求先预扣一笔，`
          + `同时开着几个会话时就会这样。等几十秒让上一个请求结算，或换一个单次消耗更低的模型；`
          + `请确认余额不足后再去充值，避免重复支付。`,
        { code: "QUOTA", status, cause: error },
      );
    }

    return new Sub2ApiError(
      `账户余额不足，无法调用模型${retryNote}。打开 设置 → dsh-sub2api 的「充值」标签去充值，到账后再重试。`,
      { code: "QUOTA", status, cause: error },
    );
  }

  // A key whose group was deleted still carries the group id, so every call is
  // rejected with GROUP_DELETED and the user has no way to act on it: nothing
  // in the panel shows a broken group. The fix is to re-provision, which the
  // plugin can do, but only if it says so plainly.
  // The key stopped working on the gateway side — deleted, rotated, or the group it
  // belonged to went away. Nothing the user can retry, and the raw body is an
  // English JSON blob in a Chinese panel.
  if (unassignedKey(said)) {
    return new Sub2ApiError(UNBOUND_KEY_GUIDANCE, { code: "group_unassigned", status, cause: error });
  }

  if (/INVALID_API_KEY|Invalid API key|API_KEY_REQUIRED|API key is required/i.test(said)) {
    return new Sub2ApiError(
      KEY_ACCESS_GUIDANCE,
      { code: "invalid_api_key", status, cause: error },
    );
  }

  if (/GROUP_DELETED|分组已删除|group.*deleted/i.test(said)) {
    return new Sub2ApiError(
      GROUP_DELETED_GUIDANCE,
      { code: "group_deleted", status, cause: error },
    );
  }

  // The gateway reports a context overflow as a nested JSON string inside the
  // message, so what reaches the user is an escaped blob ending in a trace id.
  // The host will have compacted already; when this still fires, the real
  // advice is "start a new conversation or pick a model with a bigger window".
  // Deliberately narrow. "context length" alone matches diagnostics like "model
  // has no context length metadata", which is a different failure and would get
  // advice that makes no sense. Every alternative here is a sentence the
  // upstream actually uses when the *input* is too long.
  if (
    /longer than the model.s context length|exceeds? the context window|context window.*exceed|prompt is too long|maximum context length is|input is longer than/i.test(
      said,
    )
  ) {
    return new Sub2ApiError(
      "这条会话已经超过模型能接受的上下文长度了。开一个新会话，或在模型选择器里换一个上下文更大的模型。",
      { code: "CONTEXT_WINDOW_EXCEEDED", status, cause: error },
    );
  }

  // The model is gone from the group: a catalogue refresh happened while a
  // conversation still had it selected, or an allowlist removed it. The host
  // keeps sending it until the user picks another, so the message has to point
  // at the picker rather than at the gateway.
  if (/model_not_found|is not available for this group|model.*not.*found/i.test(said)) {
    // The message may arrive plain or with the quotes still escaped, depending
    // on how many layers of JSON the gateway wrapped it in.
    const named = said.match(/Model\s*\\?["']([^"'\\]+)\\?["']/i)?.[1];
    return new Sub2ApiError(
      `${named === undefined ? "当前模型" : `模型 ${named}`}在当前分组中已不再提供。请在模型选择器中切换其他模型，或到 设置 → dsh-sub2api 点「重新同步」更新模型目录。`,
      { code: "model_not_found", status, cause: error },
    );
  }

  if (status !== undefined && status >= 500) {
    // sub2api answers this exact sentence for "my upstream failed", which in
    // practice means the account pool has nothing usable for this model — a
    // gateway-side condition the user can only act on by waiting or switching.
    // A 5xx whose body is a network failure from something upstream: a proxy
    // that could not reach an internal host, for instance. The host is usually
    // redacted by whoever produced the message, so only the class is usable.
    const upstreamNetwork = /connect-timeout|UND_ERR_CONNECT_TIMEOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|acp-proxy/i.test(
      said,
    );
    const upstreamDown = /Upstream service temporarily unavailable/i.test(said);
    // Only claim "internal network" when the text says so: the body is passed
    // through from whatever produced it, and guessing the cause from a timeout
    // alone sends people looking in the wrong place.
    const mentionsPrivate = /<private-host>|\b(?:10|127)\.\d+\.\d+\.\d+\b|\b192\.168\.\d+\.\d+\b|\b172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+\b/i.test(
      said,
    );
    const what = upstreamNetwork
      ? mentionsPrivate
        ? "中转站上游的某个代理连不上它的目标（连接超时），目标看起来是内网地址；这通常是 VPN / 内网链路或对端服务的问题，不是插件本身"
        : "中转站上游的某个代理连不上它的目标（连接超时）；这条错误是上游原文透传，具体是哪个组件要看网关日志里该请求的 account_id"
      : upstreamDown
      ? "中转站的上游暂时不可用（502）；这通常是该模型此刻没有可用账号，或上游账号返回了 5xx，不是插件本身的问题"
      : status === 502
        ? "中转站的网关返回 502，后端当时不可用（重启或上游账号异常）"
        : status === 504
          ? "中转站的网关返回 504，上游超时"
          : `中转站的网关返回 ${status}`;
    return new Sub2ApiError(
      `${what}${retryNote}${midStream}。可稍后重试或换一个模型${detailTail(said)}`,
      { code: failureClass(error) || "SERVER", status, cause: error },
    );
  }

  if (isTransportFailure(error)) {
    return new Sub2ApiError(
      `与中转站的连接中断（/chat/completions${retryNote}${midStream}）；如果这条会话很长，可能是等待首字超时，可在插件配置里调大 streamIdleTimeoutMs${detailTail(said)}`,
      { code: failureClass(error) || "TRANSPORT", cause: error },
    );
  }

  // A body we do not recognise is still the site's own explanation; lift it out of the
  // envelope instead of handing over the JSON.
  const explained = jsonMessageOf(said);
  if (explained !== undefined) {
    return new Sub2ApiError(
      `中转站拒绝了这个请求：${detailOf(explained)}`,
      { code: failureClass(error) || "REJECTED", status, cause: error },
    );
  }

  return error;
}

/**
 * The `message` inside a JSON error body, when there is one.
 *
 * A gateway we have never seen answers with its own envelope; passing the whole object
 * to the user shows `{"code":"SOMETHING_NEW","message":"该功能暂未开放"}` instead of the
 * sentence already sitting in it.
 * @param {string} text
 * @returns {string | undefined}
 */
function jsonMessageOf(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    const message = parsed?.message ?? parsed?.error?.message ?? parsed?.error;
    if (typeof message !== "string" || message.trim() === "") return undefined;
    return message.trim();
  } catch {
    return undefined;
  }
}

/** Sleep between retries. */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The level a request selected, matched by id against the model's declared
 * levels. An unknown id yields undefined rather than guessing.
 *
 * Two shapes reach this. `llmModels()` publishes `reasoningLevels` (what the transport
 * config wants), but `service.routes()` hands back the transport's own mapping, where the
 * same levels live under `reasoning.levels`. Reading only the first made this always
 * undefined — the effort still reached the wire because the transport applies the level
 * body itself, so the bug was invisible while this branch did nothing at all.
 * @param {any} model
 * @param {unknown} id
 */
export function selectedEffort(model, id) {
  if (id === undefined || id === null) return undefined;
  const levels = Array.isArray(model?.reasoning?.levels)
    ? model.reasoning.levels
    : model?.reasoningLevels;
  if (!Array.isArray(levels)) return undefined;
  return levels.find((level) => String(level.id) === String(id));
}

/** Read an optional host service without letting an absent one abort the call. */
/**
 * The credential resolver handed to the transport.
 *
 * The host's `credentials` service is the right source, but it is not a hard
 * requirement: the same key also lives in this plugin's own session record. The
 * transport treats a missing resolver as "no key" and sends the request without
 * an `Authorization` header, which the gateway answers with a 401 that reads
 * exactly like a bad key — so falling back to the stored record, and saying so
 * when neither source has anything, is what keeps that failure diagnosable.
 *
 * Exported because this path cannot be exercised from the outside: a request
 * with no key and a request with a wrong key look identical to a caller.
 * @param {object} deps adapter dependencies
 * @returns {any} a resolver, or undefined when no key source exists
 */
export function resolveCredentials(deps, checkedKey, isCurrent = () => true) {
  if (checkedKey !== undefined) {
    return { resolve: async () => {
      if (!isCurrent()) throw new Error("账号或站点已切换");
      return { value: checkedKey };
    } };
  }
  const service = optionalService(deps.ctx, "credentials");
  if (service !== undefined) return service;

  const stored = deps.session?.();
  if (stored !== undefined) {
    return {
      resolve: async () => {
        const value = await stored.apiKey().catch(() => undefined);
        return typeof value === "string" && value !== "" ? { value } : undefined;
      },
      set: async () => {},
    };
  }

  deps.logger?.warn?.(
    "[sub2api] 取不到凭据：ctx.get('credentials') 为空且会话里没有密钥，请求会不带密钥发出",
  );
  return undefined;
}

function optionalService(ctx, name) {
  try {
    return ctx?.get?.(name);
  } catch {
    return undefined;
  }
}

/** Harness attribution headers, when the host exports them. */
function safeAttributionHeaders() {
  try {
    return typeof attributionHeaders === "function" ? attributionHeaders() : {};
  } catch {
    return {};
  }
}


/**
 * DSH's first-prompt and all-prompts title providers wrap human messages
 * in a JSON array or {currentTitle, messages}. Ignore everything else.
 * In particular a malformed title request must never fall back to paid chat.
 */
function localTitle(messages) {
  const fallback = "新对话";
  const frame = messages?.[0]?.content?.[0]?.text;
  if (typeof frame !== "string" || frame.length > 262144) return fallback;
  try {
    const payload = JSON.parse(frame.slice(frame.indexOf("\n") + 1));
    const first = (Array.isArray(payload) ? payload : payload?.messages)?.[0]?.text;
    const value = payload?.currentTitle || first;
    if (typeof value !== "string") return fallback;
    const line = value.trim().split(/[\n\r]/, 1)[0].replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/\s+/gu, " ").trim();
    // A sidebar title is more exposed than the message it came from.
    if (/\b(?:sk-|bearer\s|token|password|private[ _-]?key|api[ _-]?key)|密码|令牌|密钥|验证码|@|https?:\/\/|[a-z0-9_-]{24}/i.test(line)) return fallback;
    return Array.from(line.split(" ").slice(0, 10).join(" ")).slice(0, 28).join("").trim() || fallback;
  } catch { return fallback; }
}
