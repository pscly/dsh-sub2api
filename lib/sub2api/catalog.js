/**
 * Upstream model catalog.
 *
 * The site is the source of truth: `/v1/models` returns whatever the operator
 * has routed, and the panel must follow it without the user editing a list.
 * The catalog is cached on disk so a restart shows models before the first
 * network call, and refreshed on a TTL and on demand.
 * @module dsh-sub2api/sub2api/catalog
 */

import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BUILTIN_MODEL,
  CATALOG_TTL_MS,
  DEFAULT_CONTEXT_WINDOW,
  KNOWN_CONTEXT,
  REASONING_HINTS,
  VISION_HINTS,
  effortsFor,
} from "../constants.js";
import { Sub2ApiError, writeFileAtomic } from "../util.js";
import {
  MEASURED_BASE,
  registryFacts,
} from "../model-registry.js";
import { checkAvailability } from "./health.js";

/**
 * @typedef {object} ModelRecord
 * @property {string} id upstream model id, the value a request names
 * @property {string} name display name
 * @property {string} [ownedBy]
 * @property {number} [contextWindow]
 * @property {number} [maxTokens]
 * @property {boolean} [vision]
 * @property {string} [description]
 */

/**
 * A reason carried inside a 200 response whose body has no model list.
 * @param {any} payload
 * @returns {string | undefined}
 */
function envelopeReason(payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const inner = payload.error;
  const message =
    (typeof inner === "string" ? inner : inner?.message) ??
    (typeof payload.message === "string" ? payload.message : undefined);
  if (typeof message !== "string" || message.trim() === "") return undefined;
  const said = message.trim().toLowerCase();
  if (/invalid api key|invalid_api_key|unauthorized|api key is required/.test(said)) {
    return "这个密钥在站点上已失效，或没有权限读取模型列表。打开 设置 → dsh-sub2api 点「重建密钥」换一个新的。";
  }
  if (/insufficient|balance|余额/.test(said)) {
    return "账户余额不足，站点不给调用模型。打开 设置 → dsh-sub2api 点「去充值」，到账后会自动恢复。";
  }
  return `站点没有返回模型列表，原因：${message.trim().slice(0, 80)}`;
}

/**
 * How long a probe verdict is trusted.
 *
 * A probe is a real request: it costs a token per model and, on a catalogue of 58, that is 58
 * requests every time it runs. The answer ("can this model be routed right now") does not change
 * minute to minute, so an automatic sweep reuses what it learned for three days. A manual
 * "重新检查" always asks again — see `sweepHealth(..., { force: true })`.
 */
export const PROBE_TTL_MS = 72 * 60 * 60 * 1000;

/**
 * How long a *negative* verdict is trusted.
 *
 * Deliberately short and asymmetric: "ok" costs a token to re-learn and almost never changes,
 * while "broken" is the claim that hides a model from the picker — and a 502 from one bad
 * upstream pick looks exactly like a model that is genuinely down. Fifteen minutes is the
 * cadence the sweep used before this cache existed, so a transient stays as cheap to clear as
 * it was, and a model cannot stay hidden for three days over one bad minute.
 */
export const PROBE_FAILURE_TTL_MS = 15 * 60 * 1000;

export class ModelCatalog {
  /**
   * @param {object} deps
   * @param {import("./api.js").Sub2ApiApi} deps.api
   * @param {() => string} deps.cachePath
   * @param {() => (string | undefined)} deps.visibleModels allowlist, empty means all
   * @param {() => (number | undefined)} deps.contextWindow forced context window
   * @param {(apiKey: string) => Promise<string | undefined>} deps.apiKey resolves the stored key
   * @param {{info: Function, warn: Function}} [deps.logger]
   */
  constructor(deps) {
    this.deps = deps;
    this.logger = deps.logger ?? { info() {}, warn() {} };
    /** @type {ModelRecord[]} */
    this.models = [];
    this.fetchedAt = 0;
    this.loaded = false;
    this.inflight = undefined;
    /**
     * Why the last refresh failed, kept for the panel. An empty picker with no
     * explanation is the worst outcome: sub2api refuses `/v1/models` with
     * `INSUFFICIENT_BALANCE` on a zero-balance account, and the user can only
     * act on that if the reason is visible.
     * @type {{code?: string, message: string, status?: number, at: number} | undefined}
     */
    this.lastError = undefined;
    /**
     * Models the last availability sweep could not route, with the reason.
     * They stay in `all` so the panel can name them, but leave the picker —
     * offering a model that answers 502 when you press send helps nobody.
     * @type {Map<string, {reason: string, status?: number}>}
     */
    this.unavailable = new Map();
    /** Every verdict with its timestamp: id → {ok, reason?, status?, at}. Survives restarts. */
    this.health = new Map();
    /**
     * Whether this profile is signed in, as far as the built-in model is concerned.
     *
     * Tri-state on purpose: `undefined` means "not asked yet" (a fresh boot before the
     * first status call), `false` means "signed out", `true` means "signed in".
     * `undefined` keeps the old behaviour — the picker is not empty while the first
     * status call is still in flight — but `false` must remove the built-in: offering
     * `deepseek-flash` to somebody who is not signed in produces a model that looks
     * selectable and answers every request with "还没有登录".
     * @type {boolean | undefined}
     */
    this.authenticated = undefined;
  }

  /** @param {boolean} value */
  setAuthenticated(value) {
    this.authenticated = value === true;
  }

  /** Read the disk cache once, so a cold start is not an empty picker. */
  /**
   * Forget everything read from the current gateway.
   *
   * Logging out — or pointing `apiBase` somewhere else — does not make the old
   * catalogue wrong in a way the user can see: the picker simply keeps offering
   * the previous account's models, and a fresh zero-balance login inherits them
   * because `/v1/models` fails and nothing overwrites the list. Clearing here
   * makes the next read authoritative again.
   * @returns {Promise<void>}
   */
  async reset() {
    this.models = [];
    // Logging out is the one caller with a definite answer: no key, no built-in model.
    this.authenticated = false;
    this.fetchedAt = 0;
    this.lastError = undefined;
    this.unavailable = new Map();
    // Verdicts belong to the account that produced them: another login is another key, and a
    // stale "this model is broken" would hide a working model from the picker for three days.
    this.health = new Map();
    // Keep `loaded` true: the disk cache was aimed at the old gateway and
    // re-reading it after a reset would restore exactly what was just cleared.
    try {
      await rm(this.deps.cachePath(), { force: true });
    } catch {
      // A cache that cannot be removed is not worth failing the logout over.
    }
  }

  async load() {
    if (this.loaded) return;

    // Callers share one read. Setting `loaded` before the await let a second
    // caller return while the first was still reading, so it saw an empty
    // catalogue and concluded the gateway serves nothing — which is how the
    // default-model step came to adopt the built-in on a gateway that does not
    // have it. Two effects start at once on every boot, so this is the normal
    // path, not a corner.
    if (this.loading !== undefined) return this.loading;

    this.loading = (async () => {
      try {
        const text = await readFile(this.deps.cachePath(), "utf8");
        const parsed = JSON.parse(text);
        const current = this.deps.apiBase?.() ?? "";
        const cachedFor = typeof parsed?.base === "string" ? parsed.base : "";
        if (cachedFor !== "" && current !== "" && cachedFor !== current) {
          this.logger.info?.(`[sub2api] 缓存来自 ${cachedFor}，与当前 ${current} 不符，忽略`);
          return;
        }
        if (Array.isArray(parsed?.models)) {
          this.models = parsed.models.filter(isModelRecord);
          this.fetchedAt = Number(parsed.fetchedAt) || 0;
        }
        if (Array.isArray(parsed?.health)) {
          for (const entry of parsed.health) {
            if (!Array.isArray(entry) || entry.length !== 2) continue;
            const [id, verdict] = entry;
            if (typeof id !== "string" || verdict === null || typeof verdict !== "object") continue;
            if (!Number.isFinite(verdict.at)) continue;
            this.health.set(id, {
              ok: verdict.ok === true,
              ...(typeof verdict.reason === "string" ? { reason: verdict.reason } : {}),
              ...(Number.isFinite(verdict.status) ? { status: verdict.status } : {}),
              at: verdict.at,
            });
          }
          this.#rebuildUnavailable();
        }
      } catch {
        // No cache yet is the normal first run.
      } finally {
        this.loaded = true;
        this.loading = undefined;
      }
    })();

    return this.loading;
  }

  /** Whether the cached snapshot is older than the TTL. */
  get stale() {
    return Date.now() - this.fetchedAt > CATALOG_TTL_MS;
  }

  /**
   * Refresh from the gateway and persist.
   * @param {string} [apiKey] overrides the stored key (used right after provisioning)
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>} how many models are now known
   */
  async refresh(apiKey, signal) {
    const explicit = typeof apiKey === "string" && apiKey !== "";

    // Dedupe only among callers asking for the same thing. The warm-up runs
    // with no key at all; letting it share this slot would poison a later
    // explicit refresh with its "no key" failure.
    if (this.inflight !== undefined && (!explicit || this.inflightKey === apiKey)) {
      return this.inflight;
    }

    const key = explicit ? apiKey : await this.deps.apiKey();

    // No key is not a shared failure: it is "there is nothing to ask yet", and the caller
    // who can fix it is the one who just logged in. Recording it in the dedupe slot was a
    // one-way trap — the throw below runs before the first `await`, so the promise had
    // already rejected while the `finally` cleared a slot the assignment then filled again,
    // leaving a rejected promise in `inflight` forever. Every later refresh reused it, so
    // after a single no-key attempt at boot the catalogue never synced again, and
    // `routes.js`' "refresh once the balance arrives" path short-circuited on `inflight`
    // being set. Measured: first refresh answered `no_api_key`, a second one with a key
    // present still answered `no_api_key` and the model count stayed 0.
    if (!key) {
      const error = new Sub2ApiError("还没有可用的 API Key，无法同步模型", { code: "no_api_key" });
      this.lastError = { code: error.code, message: error.message, at: Date.now() };
      throw error;
    }

    this.inflightKey = key;

    /** @type {Promise<number>} */
    const run = (async () => {
      try {
        const payload = await this.deps.api.gatewayModels(key, signal);
        const records = normalizeModels(payload);
        if (records.length === 0) {
          // Before saying the catalogue is empty, use the envelope's own words: a gateway
          // that answers 200 with `{"error":{"message":"invalid api key"}}` is telling us
          // why, and "没有返回任何模型" would send the user looking in the wrong place.
          const explained = envelopeReason(payload);
          throw new Sub2ApiError(
            explained ?? "上游没有返回任何模型。如果刚登录，点「刷新」重试；一直为空就看站点是否正常",
            { code: "empty_catalog" },
          );
        }
        this.models = records;
        this.fetchedAt = Date.now();
        this.lastError = undefined;
        // Reaching the catalogue with a key is proof enough that this profile is signed in.
        this.authenticated = true;

        // Keep the verdicts for models that still exist, drop the rest. A blind
        // reset here made every hidden model reappear for the five minutes
        // between this refresh and the next availability sweep.
        const present = new Set(records.map((record) => record.id));
        for (const id of [...this.unavailable.keys()]) {
          if (!present.has(id)) this.unavailable.delete(id);
        }

        await this.#persist();
        this.logger.info?.(`[sub2api] 模型目录已同步：${records.length} 个`);
        return records.length;
      } catch (error) {
        this.lastError = {
          code: error instanceof Sub2ApiError ? error.code : undefined,
          message: error instanceof Error ? error.message : String(error),
          status: error instanceof Sub2ApiError ? error.status : undefined,
          at: Date.now(),
        };
        throw error;
      } finally {
        // Only release the slot this call owns: a second refresh with a different explicit
        // key may have replaced it, and clearing unconditionally let a third caller start
        // yet another request while that one was still running.
        if (this.inflight === run) {
          this.inflight = undefined;
          this.inflightKey = undefined;
        }
      }
    })();

    this.inflight = run;
    return run;
  }

  /** Refresh only when the snapshot is stale; failures keep the old snapshot. */
  async ensureFresh(signal) {
    await this.load();
    if (!this.stale && this.models.length > 0) return this.models.length;
    // Without a key there is nothing to ask the gateway; stay on the cache
    // instead of recording a failure the user never triggered.
    if ((await this.deps.apiKey()) === undefined) return this.models.length;
    try {
      return await this.refresh(undefined, signal);
    } catch (error) {
      this.logger.warn?.(`[sub2api] 模型同步失败，沿用缓存：${describe(error)}`);
      return this.models.length;
    }
  }

  /**
   * The allowlist in force: the configuration wins when it names anything,
   * otherwise the panel's stored selection applies. Empty means "show all".
   * @returns {string[]}
   */
  allowed() {
    const configured = this.deps.visibleModels() ?? [];
    if (configured.length > 0) return configured;
    return this.deps.selection?.() ?? [];
  }

  /**
   * Reasoning levels this model accepts, when the upstream is known to
   * understand `reasoning_effort`. Declaring none is what makes the selector
   * offer no thinking control at all.
   * @param {string} id
   * @returns {{efforts: Array<{id: string, name: string, body: Record<string, unknown>}>, defaultEffort?: string} | undefined}
   */
  reasoningFor(id) {
    const lower = String(id).toLowerCase();
    const forced = (this.deps.reasoningModels?.() ?? []).some(
      (entry) => entry === id || lower.includes(String(entry).toLowerCase()),
    );
    const known = REASONING_HINTS.some((hint) => lower.includes(hint));
    if (!forced && !known) return undefined;

    // Per family, because they do not agree: gpt-6.2 and gpt-6.1 reject
    // `minimal` outright and answer nothing at all when it is sent.
    const efforts = effortsFor(id).map((effort) => ({
      id: effort.id,
      name: effort.name,
      body: { ...effort.body },
    }));
    const preferred = this.deps.defaultReasoningEffort?.();
    // The configured default has to be one of *this* model's levels. The host refuses a
    // `defaultEffort` it did not see declared (`INVALID_MODEL_REASONING`) and the whole
    // model then fails before a request is even built — and the settings schema advertises
    // `minimal`, which gpt-6.2/6.1 do not accept. Dropping it per model keeps a global
    // default usable across families: those models simply start at the upstream's own
    // default instead of becoming unusable.
    const usable = preferred !== undefined && efforts.some((effort) => effort.id === preferred);
    return usable ? { efforts, defaultEffort: preferred } : { efforts };
  }

  /**
   * Where a model's capacity came from, in precedence order.
   * @param {ModelRecord} model
   * @returns {{contextWindow: number, contextSource: "config"|"panel"|"measured"|"upstream"|"known"|"registry"|"default"}}
   */
  resolveContext(model) {
    const forced = this.deps.contextWindow();
    if (forced !== undefined) return { contextWindow: forced, contextSource: "config" };

    const override = this.deps.contextOverride?.(model.id);
    if (override !== undefined) {
      // A probed value and a typed one both live in the override slot, but they are not the
      // same kind of claim: the panel says 实测 for the first and 手填 for the second, so the
      // number never reads as more than it is.
      const probed = this.deps.measuredContext?.(model.id) === true;
      return { contextWindow: override, contextSource: probed ? "measured" : "panel" };
    }

    if (model.contextWindow !== undefined) {
      return { contextWindow: model.contextWindow, contextSource: "upstream" };
    }
    const known = knownContext(model.id);
    if (known !== undefined) {
      // `measured` and `open` are different confidence levels and the panel says
      // so; both beat the default.
      const origin = knownContextSource(model.id);
      // A measurement belongs to the gateway it was taken on. Serving the same model id
      // from a different deployment can mean a different upstream with a smaller window,
      // and presenting our number as measured there over-claims — the direction that ends
      // in a 400 mid-conversation. Elsewhere it is a hint, labelled 参考 like the rest.
      const measuredHere = sameGateway(this.deps.apiBase?.(), MEASURED_BASE);
      const trust = origin === "open" || (origin === "measured" && !measuredHere);
      return { contextWindow: known, contextSource: trust ? "registry" : "known" };
    }

    return {
      contextWindow: this.deps.defaultContextWindow?.() ?? DEFAULT_CONTEXT_WINDOW,
      contextSource: "default",
    };
  }

  /**
   * Models as the picker should see them: allowlist applied and a context
   * window always resolved.
   *
   * A model with no capacity figure is unusable here: the host's compaction
   * refuses to switch to it ("no context capacity for <route>"), so the fall
   * back chain is config → upstream → measured table → conservative default,
   * and `contextSource` records which one answered.
   */
  /**
   * Whether the upstream has told us nothing yet.
   *
   * Distinct from `visible().length === 0`, which can no longer happen: the
   * built-in model is always offered. Callers that key off "the catalogue is
   * empty" mean this one — otherwise the built-in silently disables the
   * auto-sync that runs after a top-up.
   * @returns {boolean}
   */
  isEmpty() {
    return this.models.length === 0;
  }

  /**
   * Fold a second name for the same model into `aliases`.
   *
   * The gateway lists `deepseek-v4.1-flash` **and** `deepseek/deepseek-v4.1-flash` (two of the
   * 54 ids it advertises are namespaced twins of a bare id). Both are the same model, so the
   * picker showed it twice — which reads as a bug to anyone scrolling the list. The bare id is
   * canonical: it is what the defaults, the docs and every earlier selection use.
   *
   * The folded name is not thrown away: it stays on `aliases` so `resolveModel` can still answer
   * a conversation that already selected it, and the panel can mention it.
   * @returns {Array<ModelRecord & {builtin?: boolean, aliases?: string[]}>}
   */
  #withAliases() {
    /** @type {Map<string, Array<ModelRecord>>} */
    const groups = new Map();
    for (const model of this.models) {
      const key = modelKey(model.id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(model);
    }

    const kept = [];
    for (const group of groups.values()) {
      if (group.length === 1) { kept.push(group[0]); continue; }
      // Canonical name: the plainest spelling — no namespace, then shortest, then alphabetical.
      // It is what the defaults, the docs and earlier selections use.
      const sorted = [...group].sort((a, b) =>
        Number(a.id.includes("/")) - Number(b.id.includes("/"))
        || a.id.length - b.id.length
        || a.id.localeCompare(b.id));
      const [canonical, ...rest] = sorted;
      kept.push({ ...canonical, aliases: rest.map((model) => model.id) });
    }

    // Display order lives here, not only in `visible()`: the panel lists `catalogue()` (that is
    // what it draws checkboxes from), and sorting only the picker left the two disagreeing —
    // the chat picker had DeepSeek first while the panel listed them alphabetically.
    return kept
      .map((model) => ({ model, rank: isDeepSeekModel(model.id) ? 0 : 1 }))
      .sort((a, b) => a.rank - b.rank || a.model.id.localeCompare(b.model.id))
      .map((entry) => entry.model);
  }

  /**
   * Upstream models in display order, with the built-in always present.
   *
   * The built-in sits last so a real catalogue reads first; when upstream also
   * lists the same id, upstream wins — its metadata is fresher than ours.
   * @returns {Array<ModelRecord & {builtin?: boolean}>}
   */
  catalogue() {
    // The built-in only exists to stop the picker being empty before anything is
    // known — a zero-balance account, or a fresh install. Once the upstream has
    // answered with a real catalogue, that answer is the truth: a self-hosted
    // gateway may not serve `deepseek-flash` at all, and a user who unchecked it
    // should not keep seeing it. Keeping it here would offer a model that
    // answers 404 the moment it is chosen.
    if (this.deps.builtinModel?.() === false) return [...this.models];
    // A real catalogue is the answer, in full: no padding, no substitution. This
    // is the difference between a fallback and an override — and the earlier
    // version padded, which meant a gateway that does not serve
    // `deepseek-flash` still advertised it.
    if (this.models.length > 0) return this.#withAliases();
    // Signed out: no built-in. It exists for a zero-balance *account*, and an account
    // is exactly what a signed-out profile does not have.
    if (this.authenticated === false) return [];
    return [{ ...BUILTIN_MODEL }];
  }

  /**
   * Probe every listed model and remember which ones cannot be routed.
   *
   * Best-effort: a failure here must never break a catalogue refresh, because
   * the catalogue is still useful without it.
   * @param {string} apiKey
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>} how many models were found unavailable
   */
  /**
   * Probe models the gateway lists, respecting what a recent probe already learned.
   *
   * `force` is what a user-initiated "重新检查" uses: it ignores the cache and asks the gateway
   * again. Everything automatic leaves it off, which is the whole point — a background sweep
   * every five minutes would otherwise spend one token per model, forever.
   * @param {string} apiKey
   * @param {AbortSignal} [signal]
   * @param {{force?: boolean, now?: number}} [options]
   * @returns {Promise<number>} how many models are currently unroutable
   */
  async sweepHealth(apiKey, signal, options = {}) {
    if (typeof apiKey !== "string" || apiKey === "") return this.unavailable.size;
    const force = options.force === true;
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const all = this.catalogue().map((model) => model.id);

    // Whatever is still listed keeps its verdict; a model that left the catalogue takes its
    // verdict with it, so the file does not accumulate ids the gateway no longer serves.
    const listed = new Set(all);
    for (const id of [...this.health.keys()]) {
      if (!listed.has(id)) this.health.delete(id);
    }

    const due = all.filter((id) => {
      if (force) return true;
      const known = this.health.get(id);
      if (known === undefined || !Number.isFinite(known.at)) return true;
      const ttl = known.ok === true ? PROBE_TTL_MS : PROBE_FAILURE_TTL_MS;
      return now - known.at >= ttl;
    });

    if (due.length === 0) {
      this.#rebuildUnavailable();
      return this.unavailable.size;
    }

    try {
      const results = await checkAvailability({
        apiBase: this.deps.apiBase?.() ?? "",
        apiKey,
        models: due,
        signal,
      });
      for (const [id, result] of results) {
        this.health.set(id, result.ok
          ? { ok: true, at: now }
          : { ok: false, reason: result.reason ?? "不可用", status: result.status, at: now });
      }
      this.#rebuildUnavailable();
      await this.#persist();
      return this.unavailable.size;
    } catch (error) {
      this.logger.warn?.(`[sub2api] 可用性检查失败：${String(error?.message ?? error)}`);
      return this.unavailable.size;
    }
  }

  /** Derive the picker's block list from the verdict table. */
  #rebuildUnavailable() {
    const next = new Map();
    for (const [id, verdict] of this.health) {
      if (verdict.ok !== true) next.set(id, { reason: verdict.reason ?? "不可用", status: verdict.status });
    }
    this.unavailable = next;
  }

  /** @returns {{id: string, reason: string, status?: number}[]} */
  unavailableList() {
    return [...this.unavailable].map(([id, info]) => ({ id, ...info }));
  }

  visible() {
    const allow = this.allowed();
    const keep = (model) =>
      model.builtin === true || allow.length === 0 || allow.includes(model.id);

    // DeepSeek first, then everything else, each alphabetically. A gateway advertising 50
    // models buried the ones this plugin exists for in the middle of the list, and the order
    // also feeds `listModels()`, which is exactly what the chat picker renders — so sorting
    // here is what the author asked for ("deepseek 系列始终置顶"), not a panel-only detail.
    // Stable on purpose: a poll that returns the same set must not reshuffle the picker.
    const rank = (model) => (isDeepSeekModel(model.id) ? 0 : 1);

    return this.catalogue()
      .filter(keep)
      .filter((model) => model.builtin === true || !this.unavailable.has(model.id))
      .map((model) => ({ ...model, ...this.resolveContext(model) }))
      .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  }

  /**
   * The shape the reused transport wants (`OpenAiLlmModelConfig`).
   * @returns {Array<Record<string, unknown>>}
   */
  llmModels() {
    return this.visible().map((model) => {
      /** @type {Record<string, unknown>} */
      const entry = { id: model.id, name: model.name };
      if (model.contextWindow !== undefined) entry.contextWindow = model.contextWindow;
      if (model.maxTokens !== undefined) entry.maxTokens = model.maxTokens;
      if (model.vision === true) entry.vision = true;
      const reasoning = this.reasoningFor(model.id);
      if (reasoning !== undefined) {
        entry.reasoningLevels = reasoning.efforts;
        if (reasoning.defaultEffort !== undefined) entry.defaultReasoning = reasoning.defaultEffort;
      }
      return entry;
    });
  }

  /** The shape the host's model picker wants (`LlmModelInfo`). */
  listModels(provider) {
    return this.visible().map((model) => {
      /** @type {Record<string, unknown>} */
      const entry = {
        provider,
        id: model.id,
        name: model.name,
        inputModalities: model.vision === true ? ["text", "image"] : ["text"],
      };
      if (model.description) entry.description = model.description;
      return entry;
    });
  }

  /** Snapshot for the panel: everything the user may need to judge a model. */
  snapshot() {
    return {
      fetchedAt: this.fetchedAt,
      stale: this.stale,
      error: this.lastError ?? null,
      needsRecharge: this.lastError?.code === "INSUFFICIENT_BALANCE",
      unavailable: this.unavailableList(),
      allowed: this.allowed(),
      all: this.catalogue().map((model) => ({
        id: model.id,
        name: model.name,
        builtin: model.builtin === true,
        // Another name for the same model (the gateway lists some DeepSeek ids twice). Kept so
        // the panel can say so instead of silently dropping a name a conversation may use.
        ...(Array.isArray(model.aliases) ? { aliases: model.aliases } : {}),
      })),
      models: this.visible().map((model) => ({
        id: model.id,
        name: model.name,
        contextWindow: model.contextWindow ?? null,
        contextSource: model.contextSource ?? null,
        maxTokens: model.maxTokens ?? null,
        reasoningEfforts: this.reasoningFor(model.id)?.efforts.map((e) => e.name) ?? null,
        vision: model.vision === true,
        ownedBy: model.ownedBy ?? null,
        builtin: model.builtin === true,
        ...(Array.isArray(model.aliases) ? { aliases: model.aliases } : {}),
      })),
    };
  }

  async #persist() {
    const path = this.deps.cachePath();
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(
        path,
        JSON.stringify(
          {
            fetchedAt: this.fetchedAt,
            // A cache filled from a different gateway describes a different
            // catalogue; using it would offer models the current one may not
            // serve.
            base: this.deps.apiBase?.() ?? "",
            models: this.models,
            // Probe verdicts travel with the catalogue so a restart does not re-probe 58 models.
            // Same file, same 0600, same "different gateway → ignore" rule.
            health: [...this.health].map(([id, verdict]) => [id, verdict]),
          },
          null,
          0,
        ),
        { mode: 0o600 },
      );
    } catch (error) {
      this.logger.warn?.(`[sub2api] 模型缓存写入失败：${describe(error)}`);
    }
  }
}

/**
 * Accept every shape an OpenAI-compatible `/v1/models` may reasonably return,
 * including the sub2api envelope that is already unwrapped by `requestJson`.
 * @param {any} payload
 * @returns {ModelRecord[]}
 */
/**
 * The bare id a namespaced one points at, when it has the shape `vendor/model`.
 *
 * `deepseek/deepseek-v4.1-flash` → `deepseek-v4.1-flash`. Anything without a slash, or with more
 * than one, is left alone: a path is not a namespace and guessing would merge unrelated models.
 * @param {string} id
 * @returns {string | undefined}
 */
export function bareTwinOf(id) {
  const parts = String(id).split("/");
  if (parts.length !== 2) return undefined;
  const [namespace, name] = parts;
  if (namespace === "" || name === "" || name.includes("/")) return undefined;
  return name;
}

/**
 * A key that is equal for two spellings of the same model.
 *
 * The gateway writes one model several ways — `deepseek-v4.1-flash`, `deepseek/v4.1-flash`,
 * `deepseek/deepseek-v4.1-flash` all point at the same thing — and listing each of them is what
 * made the picker look like it had duplicates. Two ids share a key when they agree on both the
 * family (the vendor-ish leading word, or the namespace) and the model name with separators
 * removed.
 *
 * Deliberately conservative: `gpt-6-astra` and `gpt-6.1-astra` stay different (`6astra` vs
 * `61astra`), as do `glm-5` and `glm-5.3`. Only spelling differences collapse.
 * @param {string} id
 * @returns {string}
 */
export function modelKey(id) {
  const text = String(id).trim().toLowerCase();
  const slash = text.indexOf("/");
  const namespace = slash === -1 ? "" : text.slice(0, slash);
  let rest = slash === -1 ? text : text.slice(slash + 1);
  const family = namespace !== "" ? namespace : (rest.match(/^[a-z]+/) ?? [""])[0];
  if (namespace === "" && family !== "") rest = rest.slice(family.length);
  // `deepseek/deepseek-v4-pro` repeats the family inside the name; drop that repetition.
  if (family !== "" && rest.startsWith(family)) rest = rest.slice(family.length);
  const model = rest.replace(/[^a-z0-9]/g, "");
  return `${family}|${model}`;
}

/**
 * Whether an id belongs to the DeepSeek family, namespaced form included.
 *
 * Used only for ordering: these are the models this gateway is built around, and the author
 * asked for them to sit at the top of the picker instead of scattered through an alphabetical
 * list of 50.
 * @param {string} id
 * @returns {boolean}
 */
export function isDeepSeekModel(id) {
  const text = String(id);
  // `deepseek-flash`, `deepseek/v4` — the family name leads the id.
  if (/^deepseek([-.@/]|$)/i.test(text)) return true;
  // `vendor/deepseek-xxx` — the family name is the model part.
  const bare = bareTwinOf(text);
  return bare !== undefined && /^deepseek([-.@]|$)/i.test(bare);
}

export function normalizeModels(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : Array.isArray(payload?.data?.data)
          ? payload.data.data
          : [];

  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const id = typeof raw === "string" ? raw : raw?.id;
    if (typeof id !== "string" || id.trim() === "" || seen.has(id)) continue;
    seen.add(id);
    out.push(normalizeOne(raw, id.trim()));
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/** @returns {ModelRecord} */
function normalizeOne(raw, id) {
  /** @type {ModelRecord} */
  const record = { id, name: displayName(id) };
  if (typeof raw !== "object" || raw === null) return record;

  if (typeof raw.owned_by === "string") record.ownedBy = raw.owned_by;
  if (typeof raw.description === "string" && raw.description.trim() !== "") {
    record.description = raw.description;
  }

  const context =
    firstNumber(
      raw.context_length,
      raw.context_window,
      raw.max_context_length,
      raw.max_input_tokens,
      raw.limits?.context_window,
    ) ?? undefined;
  if (context !== undefined) record.contextWindow = context;

  const maxTokens =
    firstNumber(
      raw.max_output_tokens,
      raw.max_completion_tokens,
      raw.max_tokens,
      raw.limits?.max_output_tokens,
    ) ?? undefined;
  if (maxTokens !== undefined) record.maxTokens = maxTokens;

  const capabilities = raw.capabilities ?? raw.features ?? raw.modalities;
  if (declaresVision(capabilities)) record.vision = true;
  else if (declaresTextOnly(capabilities)) record.vision = false;
  else if (VISION_HINTS.some((hint) => id.toLowerCase().includes(hint))) record.vision = true;

  return record;
}

/**
 * Whether two base URLs name the same gateway, ignoring scheme, trailing slash and a /v1.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function sameGateway(a, b) {
  const norm = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/v1\/?$/, "")
      .replace(/\/+$/, "");
  const left = norm(a);
  return left !== "" && left === norm(b);
}

/**
 * A measured context window for a known family, when the endpoint omits one.
 * @param {string} id
 * @returns {number | undefined}
 */
export function knownContext(id) {
  // One table, two provenances: values measured against this gateway win over
  // the open registry, which for this gateway has been wrong in both directions
  // (it claimed 922,000 for a model that takes 524,288).
  const facts = registryFacts(id);
  if (facts !== undefined) return facts.contextWindow;

  const lower = String(id).toLowerCase();
  const hit = KNOWN_CONTEXT.find((entry) => lower.includes(entry.match));
  return hit?.contextWindow;
}

/**
 * Where a resolved window came from, for the panel's badge.
 * @param {string} id
 * @returns {"measured"|"open"|undefined}
 */
export function knownContextSource(id) {
  const facts = registryFacts(id);
  if (facts !== undefined) return facts.source;
  return KNOWN_CONTEXT.some((entry) => String(id).toLowerCase().includes(entry.match)) ? "measured" : undefined;
}

/**
 * Max output tokens for `id`, when either source reported one.
 * @param {string} id
 * @returns {number | undefined}
 */
export function knownMaxTokens(id) {
  return registryFacts(id)?.maxTokens;
}

/** A model id is the only reliable label; strip a provider prefix for display. */
function displayName(id) {
  const tail = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  return tail === "" ? id : tail;
}

/** First finite positive number among the candidates. */
function firstNumber(...values) {
  for (const value of values) {
    const n = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  }
  return undefined;
}

/** Whether a capability declaration says pictures are accepted. */
function declaresVision(capabilities) {
  if (capabilities === undefined || capabilities === null) return false;
  if (Array.isArray(capabilities)) {
    return capabilities.some((item) => String(item).toLowerCase() === "image");
  }
  if (typeof capabilities === "object") {
    if (capabilities.vision === true || capabilities.image === true) return true;
    const inputs = capabilities.input_modalities ?? capabilities.inputs;
    if (Array.isArray(inputs)) return inputs.some((item) => String(item).toLowerCase() === "image");
  }
  return false;
}

/** An explicit text-only declaration must beat the id heuristics. */
function declaresTextOnly(capabilities) {
  if (capabilities === undefined || capabilities === null || Array.isArray(capabilities)) {
    return false;
  }
  if (typeof capabilities !== "object") return false;
  if (capabilities.vision === false || capabilities.image === false) return true;
  const inputs = capabilities.input_modalities ?? capabilities.inputs;
  return Array.isArray(inputs) && !inputs.some((item) => String(item).toLowerCase() === "image");
}

/** Whether a cached entry still has the fields this module reads. */
function isModelRecord(value) {
  return Boolean(value) && typeof value === "object" && typeof value.id === "string";
}

/** @param {unknown} error */
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}
