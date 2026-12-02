/**
 * Stable identifiers shared by the host plugin, its HTTP routes and the browser panel.
 * @module dsh-sub2api/constants
 */

/** Cordis plugin name (the `name` export hosts log and address). */
export const PLUGIN_NAME = "llm-sub2api";

/** The single provider route this plugin owns. */
export const PROVIDER = "sub2api";

/** Settings namespace the Models page associates with this provider. */
export const SETTINGS_NS = "llm-sub2api";

/** Credential reference that holds the sub2api API key. */
export const API_KEY_REF = "SUB2API_API_KEY";

/** Credential reference that holds an optional saved account password. */
export const PASSWORD_REF = "SUB2API_PASSWORD";

/** Credential record scope/id holding the login session (tokens + user snapshot). */
export const SESSION_SCOPE = "llm-sub2api";
export const SESSION_ID = "session";

/** Name of the API key this plugin creates on the user's behalf. */
export const KEY_NAME = "dsh";

/** Prefix every browser-facing route lives under. */
export const ROUTE_PREFIX = "/api/sub2api";

/** Default model catalog cache file name under $DSH_HOME. */
export const MODELS_CACHE_FILE = "sub2api-models.json";

/** Where the panel keeps the model allowlist (an empty list means "show all"). */
export const SELECTION_FILE = "sub2api-selection.json";

/** Where the panel keeps its allowlist and per-model capacity corrections. */
export const PANEL_FILE = "sub2api-panel.json";

/** How long a discovered catalog stays fresh before a background refresh. */
export const CATALOG_TTL_MS = 10 * 60 * 1000;

/** Refresh the access token this long before it expires. */
export const TOKEN_REFRESH_LEAD_MS = 60 * 1000;

/** Default page size when listing API keys. */
export const KEY_PAGE_SIZE = 100;

/**
 * Currency of every amount this plugin shows. dsh-sub2api quotes quota in yuan and
 * treats one quota unit as one yuan ("1 额度 = 1 元"), so the panel never uses a
 * foreign-currency figure.
 */
export const CURRENCY_SYMBOL = "¥";

/**
 * Quota units granted per yuan recharged. The pay centre applies this itself;
 * the panel only mirrors it for the estimate, and the configuration can follow
 * a different deployment.
 */
export const DEFAULT_RECHARGE_MULTIPLIER = 2;

/**
 * Volume discount tiers the pay centre applies, mirroring what it publishes.
 *
 * Read from the recharge page itself: `tiers = [{min_yuan: 50, rate: 0.4},
 * {min_yuan: 200, rate: 0.35}]`, where `rate` is the cost coefficient — the
 * quota granted per yuan is `1 / rate`. A single flat rate cannot express
 * "单笔越高单价越低", and the panel was quoting the base rate for every amount,
 * so a ¥200 top-up under-promised by 43%.
 */
export const DEFAULT_RECHARGE_TIERS = [
  { minYuan: 200, rate: 0.35 },
  { minYuan: 50, rate: 0.4 },
];

/**
 * The quota an amount credits, computed the way the pay centre computes it.
 *
 * `rate` is kept rather than a rounded multiplier because the backend divides:
 * `number_format(amount / rate, 2)` in `PayCenterService::calculateSubCreditedAmount`.
 * Storing 2.86 for a rate of 0.35 credits ¥572 at ¥200 where the backend credits
 * ¥571.43 — an estimate that is off by half a yuan is the kind that gets
 * reported as a bug.
 * @param {number} amount yuan
 * @param {Array<{minYuan: number, rate: number}>} [tiers] highest first
 * @param {number} [fallback] multiplier used below the lowest tier
 * @returns {number}
 */
export function creditFor(amount, tiers = DEFAULT_RECHARGE_TIERS, fallback = DEFAULT_RECHARGE_MULTIPLIER) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return 0;
  for (const tier of tiers) {
    if (!Number.isFinite(tier?.minYuan) || value < tier.minYuan) continue;
    const rate = Number(tier.rate);
    if (Number.isFinite(rate) && rate > 0) return Math.round((value / rate) * 100) / 100;
  }
  return Math.round(value * fallback * 100) / 100;
}

/**
 * The effective multiplier at `amount`, for display only.
 * @param {number} amount yuan
 * @param {Array<{minYuan: number, rate: number}>} [tiers]
 * @param {number} [fallback]
 * @returns {number}
 */
export function multiplierFor(amount, tiers = DEFAULT_RECHARGE_TIERS, fallback = DEFAULT_RECHARGE_MULTIPLIER) {
  const credit = creditFor(amount, tiers, fallback);
  const value = Number(amount);
  return Number.isFinite(value) && value > 0 ? credit / value : fallback;
}

/**
 * Context window used when neither the endpoint nor the configuration says
 * anything. DSH cannot compact a conversation without a capacity figure and
 * refuses to switch to such a model, so "unknown" is not an option the adapter
 * can afford to return.
 */
export const DEFAULT_CONTEXT_WINDOW = 128000;

/**
 * Context windows measured against this gateway, keyed by model id fragment.
 * Only families with direct evidence belong here: a figure larger than the real
 * limit turns every long request into a 400, and a smaller one compacts early.
 */
/**
 * The model a fresh install always offers, upstream or not.
 *
 * Installing the plugin on a zero-balance account returns `403
 * INSUFFICIENT_BALANCE` from `/v1/models`, which used to leave the picker
 * completely empty — an install that looks broken. One entry is declared
 * locally so the plugin is usable the moment it lands, and the real catalogue
 * replaces it as soon as it arrives.
 */
export const BUILTIN_MODEL = {
  id: "deepseek-flash",
  name: "deepseek-flash",
  builtin: true,
};

export const KNOWN_CONTEXT = [
  // Measured on sub.svpai.net: 897,791 tokens accepted, 1,050,041 rejected with
  // "maximum context length is 1048576 tokens".
  { match: "deepseek-v4.1-flash", contextWindow: 1048576 },
  { match: "deepseek-flash", contextWindow: 1048576 },
];

/**
 * The four selectable reasoning efforts of an OpenAI-compatible endpoint, from
 * least to greatest. `body` is merged into the request when one is selected.
 */
export const STANDARD_EFFORTS = [
  { id: "minimal", name: "极低", body: { reasoning_effort: "minimal" } },
  { id: "low", name: "低", body: { reasoning_effort: "low" } },
  { id: "medium", name: "中", body: { reasoning_effort: "medium" } },
  { id: "high", name: "高", body: { reasoning_effort: "high" } },
];

/**
 * Model id fragments whose upstream accepts `reasoning_effort`.
 *
 * Only families with a documented or observed mapping belong here: an endpoint
 * that does not know the field either ignores it (the selector then lies) or
 * rejects the request. Anything else can be opted in through `reasoningModels`.
 */
export const REASONING_HINTS = [
  "deepseek-v4",
  "deepseek-flash",
  "deepseek-reasoner",
  "deepseek-r1",
  "gpt-5",
  "o3",
  "o4",
];

/** Model id fragments that mark an image-capable model when the endpoint says nothing. */
export const VISION_HINTS = [
  "gpt-4o",
  "gpt-4.1",
  "gpt-5",
  "o3",
  "o4",
  "claude-3",
  "claude-4",
  "claude-sonnet",
  "claude-opus",
  "gemini",
  "vision",
  "vl",
  "-v-",
  "qwen-vl",
  "glm-4v",
  "pixtral",
  "llava",
  "internvl",
  "step-1v",
];
