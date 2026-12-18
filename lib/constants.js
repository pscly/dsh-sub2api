/**
 * Stable identifiers shared by the host plugin, its HTTP routes and the browser panel.
 * @module dsh-sub2api/constants
 */

/** Cordis plugin name (the `name` export hosts log and address). */
export const PLUGIN_NAME = "llm-sub2api";

/** The single provider route this plugin owns. */
export const PROVIDER = "sub2api";

/** Only these public labels may leave the gateway adapter. */
export function publicGroupLabel(base, value) {
  if (base !== "https://sub.svpai.net" || typeof value !== "string") return undefined;
  const label = value.trim();
  return label === "用户-旧" || label === "-用户-" ? label : undefined;
}

/** Settings namespace the Models page associates with this provider. */
export const SETTINGS_NS = "llm-sub2api";

/** Credential reference that holds the sub2api API key. */
export const API_KEY_REF = "SUB2API_API_KEY";

/** Credential record scope/id holding the login session (tokens + user snapshot). */
export const SESSION_SCOPE = "llm-sub2api";
export const SESSION_ID = "session";

/** Default recipient for the panel's 反馈 button. */
export const DEFAULT_FEEDBACK_EMAIL = "pscly@outlook.com";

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

/** One bounded page, fetched only when a user opens or refreshes recent usage. */
export const USAGE_PAGE_SIZE = 100;

/**
 * Quota units granted per yuan recharged. The pay centre applies this itself;
 * the panel only mirrors it for the estimate, and the configuration can follow
 * a different deployment.
 */
export const DEFAULT_RECHARGE_MULTIPLIER = 2;

/**
 * Hosted pay centre fallback if its live price table cannot be read. Thresholds
 * apply to the requested principal, excluding any payment reconciliation tail.
 */
export const DEFAULT_RECHARGE_TIERS = [
  // 100 yuan and above credits 2.4x (pay 100, receive 240). `rate` is the cost
  // coefficient the pay centre divides by: credited = amount / rate.
  { minYuan: 100, rate: 0.4166667 },
];

/**
 * The rate that applies to `value`: the tier with the highest threshold it reaches.
 *
 * Deliberately order-independent. The configured list is sorted before it gets here, but a
 * caller can pass a live table straight from the pay page, and "first one that matches"
 * then returned whatever happened to come first — a `minYuan: 10` entry ahead of a
 * `minYuan: 100` one made ¥200 credit at the wrong rate.
 * @param {number} value yuan
 * @param {Array<{minYuan: number, rate: number}>} tiers
 * @returns {number | undefined}
 */
function tierRateFor(value, tiers) {
  let best;
  let bestMin = -Infinity;
  for (const tier of tiers) {
    const min = Number(tier?.minYuan);
    if (!Number.isFinite(min) || value < min) continue;
    const rate = Number(tier.rate);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    if (min > bestMin) {
      bestMin = min;
      best = rate;
    }
  }
  return best;
}

/**
 * The quota an amount credits, computed the way the pay centre computes it.
 *
 * `rate` is kept rather than a rounded multiplier because the backend divides:
 * `number_format(amount / rate, 2)` in `PayCenterService::calculateSubCreditedAmount`.
 * For example, ¥100 / 0.4166667 credits 240.00 units. Round only the final quota.
 * @param {number} amount yuan
 * @param {Array<{minYuan: number, rate: number}>} [tiers] highest first
 * @param {number} [fallback] multiplier used below the lowest tier
 * @returns {number}
 */
export function creditFor(amount, tiers = DEFAULT_RECHARGE_TIERS, fallback = DEFAULT_RECHARGE_MULTIPLIER) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const rate = tierRateFor(value, tiers);
  const credit = rate === undefined ? value * fallback : value / rate;
  // Match positive half-up rounding in PHP number_format after dividing.
  // Drop floating point noise in the scaled value (50.05 / .4 is a half).
  return Math.round(Number((credit * 100).toPrecision(15))) / 100;
}

/**
 * The effective multiplier at `amount`, for display only.
 * @param {number} amount yuan
 * @param {Array<{minYuan: number, rate: number}>} [tiers]
 * @param {number} [fallback]
 * @returns {number}
 */
export function multiplierFor(amount, tiers = DEFAULT_RECHARGE_TIERS, fallback = DEFAULT_RECHARGE_MULTIPLIER) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  const rate = tierRateFor(value, tiers);
  return rate === undefined ? fallback : 1 / rate;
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

/** Compact labels used by both the command and the model-list tool. */
export function contextSourceText(source) {
  switch (source) {
    case "known": return "内置记录";
    case "measured": return "历史记录";
    case "registry": return "参考";
    case "config":
    case "panel": return "设置";
    case "upstream": return "上游";
    default: return "默认";
  }
}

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
  "gpt-6",
  "o3",
  "o4",
];

/**
 * Families that reject `minimal`, with the levels they do accept.
 *
 * Probed against the gateway rather than guessed: sending `minimal` to
 * `gpt-6.2-sol` comes back as `gpt-6.2-sol does not support reasoning effort
 * "minimal"; use low, medium, high, xhigh or max`, and the model then refuses to
 * answer at all. Offering a level the upstream rejects is worse than offering
 * fewer levels, because the failure only shows up when the user sends a message.
 */
export const EFFORT_OVERRIDES = [
  { match: "gpt-6.2", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { match: "gpt-6.1", efforts: ["low", "medium", "high", "xhigh", "max"] },
];

/** Everything any family accepts, in ascending order. */
export const ALL_EFFORTS = [
  { id: "minimal", name: "极低", body: { reasoning_effort: "minimal" } },
  { id: "low", name: "低", body: { reasoning_effort: "low" } },
  { id: "medium", name: "中", body: { reasoning_effort: "medium" } },
  { id: "high", name: "高", body: { reasoning_effort: "high" } },
  { id: "xhigh", name: "很高", body: { reasoning_effort: "xhigh" } },
  { id: "max", name: "最高", body: { reasoning_effort: "max" } },
];

/**
 * The effort levels a model accepts.
 * @param {string} id
 * @returns {Array<{id: string, name: string, body: Record<string, string>}>}
 */
export function effortsFor(id) {
  const lower = String(id ?? "").toLowerCase();
  const override = EFFORT_OVERRIDES.find((entry) => lower.includes(entry.match));
  if (override === undefined) return STANDARD_EFFORTS;
  const allowed = new Set(override.efforts);
  return ALL_EFFORTS.filter((effort) => allowed.has(effort.id));
}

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
