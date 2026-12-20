/**
 * Upstream model catalog.
 *
 * The site is the source of truth: `/v1/models` returns whatever the operator
 * has routed, and the panel must follow it without the user editing a list.
 * Only the list is read: nothing in this module ever sends a chat request, because probing
 * which models work (or measuring their context) costs the account's balance.
 *
 * The catalog is cached on disk so a restart shows models before the first
 * network call, and refreshed on a TTL and on demand.
 * @module dsh-sub2api/sub2api/catalog
 */

import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BUILTIN_MODEL,
  CATALOG_TTL_MS,
  publicGroupLabel,
  DEFAULT_CONTEXT_WINDOW,
  KNOWN_CONTEXT,
  REASONING_HINTS,
  VISION_HINTS,
  effortsFor,
} from "../constants.js";
import { Sub2ApiError, writeFileAtomic, KEY_ACCESS_GUIDANCE, UNBOUND_KEY_GUIDANCE, unassignedKey } from "../util.js";
import {
  MEASURED_BASE,
  registryFacts,
} from "../model-registry.js";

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
  if (unassignedKey(said)) return UNBOUND_KEY_GUIDANCE;
  if (/invalid api key|invalid_api_key|api_key_required|unauthorized|api key is required/.test(said)) {
    return KEY_ACCESS_GUIDANCE;
  }
  if (/insufficient|balance|余额/.test(said)) {
    return "账户余额不足，站点拒绝了本次请求。打开 设置 → dsh-sub2api 的「充值」标签去充值，到账后再重试。";
  }
  return `站点没有返回模型列表，原因：${message.trim().slice(0, 80)}`;
}

function validGroup(id) {
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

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
    this.generation = 0;
    this.latestRequest = 0;
    this.disk = Promise.resolve();
    this.logger = deps.logger ?? { info() {}, warn() {} };
    /** @type {ModelRecord[]} */
    this.models = [];
    this.fetchedAt = 0;
    this.loaded = false;
    this.groupId = undefined;
    this.groupLabel = undefined;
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

  /**
   * The same credential can be reassigned by a site operator. A real group id
   * comes from the exact key; a public billing label is only a change signal.
   * Neither is used to select a key or decide what a request costs.
   *
   * Call after load(). Discard an unscoped legacy snapshot once, too. A
   * rejected refresh must never expose the previous group's catalogue.
   */
  bindGroup(id, label) {
    const group = validGroup(id);
    const hint = publicGroupLabel(this.deps.apiBase?.(), label);
    if (!group && !hint) return false;
    const unscoped = !this.groupId && !this.groupLabel;
    const changed = Boolean(
      (group && this.groupId && group !== this.groupId)
      || (hint && this.groupLabel && hint !== this.groupLabel)
      || (unscoped && (this.models.length || this.inflight)),
    );
    if (changed) {
      // reset invalidates in-flight reads synchronously. The unlink and
      // subsequent writes are ordered on the same disk queue.
      void this.reset();
      this.authenticated = true;
    }
    const learned = (group && !this.groupId) || (hint && !this.groupLabel);
    if (group) this.groupId = group;
    if (hint) this.groupLabel = hint;
    if (learned && this.models.length) {
      const generation = this.generation;
      void this.#onDisk(() => generation === this.generation && this.#persist());
    }
    return changed;
  }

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
    this.generation++;
    this.groupId = undefined;
    this.groupLabel = undefined;
    this.inflight = undefined;
    this.inflightKey = undefined;
    this.loading = undefined;
    this.loaded = true;
    this.models = [];
    // Logging out is the one caller with a definite answer: no key, no built-in model.
    this.authenticated = false;
    this.fetchedAt = 0;
    this.lastError = undefined;
    // Keep `loaded` true: the disk cache was aimed at the old gateway and
    // re-reading it after a reset would restore exactly what was just cleared.
    try {
      const path = this.deps.cachePath();
      await this.#onDisk(() => rm(path, { force: true }));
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

    const generation = this.generation;
    this.loading = (async () => {
      try {
        const text = await readFile(this.deps.cachePath(), "utf8");
        if (generation !== this.generation || this.loaded) return;
        const parsed = JSON.parse(text);
        const current = this.deps.apiBase?.() ?? "";
        const cachedFor = typeof parsed?.base === "string" ? parsed.base : "";
        if (cachedFor !== "" && current !== "" && cachedFor !== current) {
          this.logger.info?.("[sub2api] 已忽略其他站点的模型缓存");
          return;
        }
        if (Array.isArray(parsed?.models)) {
          this.models = parsed.models.filter(isModelRecord);
          this.fetchedAt = Number(parsed.fetchedAt) || 0;
          this.groupId = validGroup(parsed.groupId);
          this.groupLabel = publicGroupLabel(current, parsed.groupLabel);
        }
      } catch {
        // No cache yet is the normal first run.
      } finally {
        if (generation === this.generation) {
          this.loaded = true;
          this.loading = undefined;
        }
      }
    })();

    return this.loading;
  }

  /** Whether the cached snapshot is older than the TTL. */
  get stale() {
    return Date.now() - this.fetchedAt > CATALOG_TTL_MS;
  }

  // This only gates the unattended loop. A manual sync, new key, redemption
  // or account balance becoming positive can request the directory immediately.
  get backgroundDue() {
    if (!this.stale || this.inflight) return false;
    const error = this.lastError;
    if (!error?.at) return true;
    const denied = error.status === 401 || error.status === 403 || error.code === "INSUFFICIENT_BALANCE";
    const delay = denied ? 60 * 60_000 : error.status === 429 ? 5 * 60_000 : 30_000;
    return Date.now() - error.at >= delay;
  }

  /**
   * Refresh from the gateway and persist.
   * @param {string} [apiKey] overrides the stored key (used right after provisioning)
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>} how many models are now known
   */
  async refresh(apiKey, signal) {
    const generation = this.generation;
    const base = this.deps.apiBase?.();
    const explicit = typeof apiKey === "string" && apiKey !== "";
    if (this.inflight && (!explicit || apiKey === this.inflightKey)) return this.inflight;
    const key = explicit ? apiKey : await this.deps.apiKey();
    if (generation !== this.generation || base !== this.deps.apiBase?.()) return 0;
    if (this.inflight && (!explicit || key === this.inflightKey)) return this.inflight;
    if (!key) {
      const error = new Sub2ApiError("还没有可用的 API Key，无法同步模型", { code: "no_api_key" });
      this.lastError = { code: error.code, message: error.message, at: Date.now() };
      throw error;
    }
    const request = ++this.latestRequest;
    const currentRequest = () => this.generation === generation && request === this.latestRequest && base === this.deps.apiBase?.();
    this.inflightKey = key;
    this.inflight = Promise.resolve().then(async () => {
      try {
        if (!currentRequest()) return 0;
        const payload = await this.deps.api.gatewayModels(key, signal);
        if (!currentRequest()) return 0;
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
        this.loaded = true;
        this.models = records;
        this.fetchedAt = Date.now();
        this.lastError = undefined;
        // Reaching the catalogue with a key is proof enough that this profile is signed in.
        this.authenticated = true;

        await this.#onDisk(() => this.#persist());
        if (!currentRequest()) return 0;
        // Count what the panel shows: an alias twin (`deepseek/deepseek-v4.1-flash` beside
        // `deepseek-v4.1-flash`) is folded into one row, so returning the raw record count
        // made the sync toast and diagnostics say one more model than the list had.
        const total = this.catalogue().length;
        this.logger.info?.(`[sub2api] 模型目录已同步：${total} 个`);
        return total;
      } catch (error) {
        if (!currentRequest()) return 0;
        this.lastError = {
          code: error instanceof Sub2ApiError ? error.code : undefined,
          message: error instanceof Error ? error.message : String(error),
          status: error instanceof Sub2ApiError ? error.status : undefined,
          at: Date.now(),
        };
        throw error;
      } finally {
        if (this.latestRequest === request && this.generation === generation) {
          this.inflight = undefined;
          this.inflightKey = undefined;
        }
      }
    });
    return this.inflight;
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
    const saved = this.deps.selection?.() ?? [];
    if (saved.length === 0) return saved;

    // A saved selection outlives the catalogue it was made for: another account, another group,
    // or a model the operator removed. Returning it verbatim left `visible()` matching nothing,
    // so the conversation picker showed 「请选择模型」 on a perfectly healthy account until the
    // user reopened the panel and pressed 全选/保存. Keep only ids the catalogue still has; when
    // nothing survives, an empty list means "show all" — the same rule 全不选→show-all uses.
    const present = new Set();
    for (const model of this.catalogue()) {
      present.add(model.id);
      for (const alias of model.aliases ?? []) present.add(alias);
    }
    return saved.filter((id) => present.has(id));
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
      // same kind of claim: the panel says 历史 for the first and 手填 for the second, so the
      // number never reads as more than it is.
      const probed = this.deps.measuredContext?.(model.id) === true;
      if (!probed) return { contextWindow: override, contextSource: "panel" };
      // A past probe may be stale after an upstream capacity change.
      if (model.contextWindow === undefined) return { contextWindow: override, contextSource: "measured" };
    }

    if (model.contextWindow !== undefined) {
      return { contextWindow: model.contextWindow, contextSource: "upstream" };
    }
    const hint = contextHint(model.id);
    if (hint !== undefined) {
      // Only the exact record on the original gateway is a historical measurement.
      const historical = hint.source === "measured" && sameGateway(this.deps.apiBase?.(), MEASURED_BASE);
      return { contextWindow: hint.contextWindow, contextSource: historical ? "known" : "registry" };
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
   * Group related spellings in the picker only. They can have different prices.
   *
   * The gateway lists `deepseek-v4.1-flash` **and** `deepseek/deepseek-v4.1-flash` (two of the
   * 54 ids in the original sample were namespaced twins of a bare id). The bare id is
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

  #onDisk(fn) {
    const task = this.disk.then(fn);
    this.disk = task.catch(() => {});
    return task;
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
            groupId: this.groupId,
            groupLabel: this.groupLabel,
            // A cache filled from a different gateway describes a different
            // catalogue; using it would offer models the current one may not
            // serve.
            base: this.deps.apiBase?.() ?? "",
            models: this.models,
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

/** Resolve the number and its origin together so the panel cannot mislabel a fallback. */
function contextHint(id) {
  const key = String(id ?? "").trim().toLowerCase();
  const facts = registryFacts(key);
  if (facts) return facts;
  // The compact legacy table also covers namespaced spellings. Looking for a
  // substring would assign a million tokens to e.g. "not-deepseek-flash".
  const leaf = key.slice(key.lastIndexOf("/") + 1);
  const hit = KNOWN_CONTEXT.find(({ match }) => leaf === match || leaf.startsWith(match + "-"));
  if (!hit) return undefined;
  return { contextWindow: hit.contextWindow, source: key === hit.match ? "measured" : "family" };
}

/** @returns {number|undefined} Historical window or family estimate, if available. */
export function knownContext(id) {
  return contextHint(id)?.contextWindow;
}

/** @returns {"measured"|"open"|"family"|undefined} Origin before applying the site check. */
export function knownContextSource(id) {
  return contextHint(id)?.source;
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
  const status = error?.status;
  if (Number.isInteger(status) && status >= 400 && status < 600) return "HTTP " + status;
  if (["EACCES", "ENOSPC", "EROFS", "ETIMEDOUT"].includes(error?.code)) return error.code;
  return "请在面板核对状态";
}
