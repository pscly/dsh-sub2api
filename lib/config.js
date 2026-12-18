/**
 * Plugin configuration: defaults plus a tolerant reader.
 *
 * The loader may hand `apply()` either plain values or volatile references
 * (`{ get() }`), depending on how the row was written. Everything here reads
 * through {@link field} so both shapes work, and so a settings-page write is
 * visible on the next read without re-applying the plugin.
 * @module dsh-sub2api/config
 */

import { dirname, join } from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import {
  API_KEY_REF,
  DEFAULT_FEEDBACK_EMAIL,
  DEFAULT_RECHARGE_MULTIPLIER,
  DEFAULT_RECHARGE_TIERS,
  KEY_NAME,
  MODELS_CACHE_FILE,
  PANEL_FILE,
  SELECTION_FILE,
} from "./constants.js";
import { normalizeBaseUrl } from "./util.js";

/**
 * Read one configuration field, unwrapping a volatile reference when present.
 * @template T
 * @param {any} config raw or volatile configuration
 * @param {string} key field name
 * @param {T} fallback value used when the field is absent or blank
 * @returns {T}
 */
export function field(config, key, fallback) {
  let value = config?.[key];
  if (value !== null && typeof value === "object" && typeof value.get === "function") {
    value = value.get();
  }
  if (value === undefined || value === null || value === "") return fallback;
  return value;
}

/**
 * Resolve the raw configuration into the facts the rest of the plugin uses.
 * @param {any} config configuration handed to `apply()`
 * @returns {{
 *   apiBase: string,
 *   payBase: string,
 *   apiKeyEnv: string,
 *   groupId: number | undefined,
 *   keyName: string,
 *   requestTimeoutMs: number,
 *   streamIdleTimeoutMs: number,
 *   modelsCachePath: string,
 *   showSidebarQuota: boolean,
 *   visibleModels: string[],
 *   contextWindow: number | undefined,
 *   autoProvision: boolean,
 *   announceToAgent: boolean,
 * }}
 */
/**
 * Hosts this plugin used to ship with, and where they moved.
 *
 * A user who configured the plugin before the move has the old host written
 * into their profile config, so changing the default alone would leave them
 * pointing at a domain that no longer resolves. The old host is only rewritten
 * when the configured value still names it — a self-hosted gateway is left
 * completely alone.
 * @type {Record<string, string>}
 */
export const MOVED_HOSTS = {
  "sub.pscly.cc": "sub.svpai.net",
  "pay.pscly.cc": "pay.svpai.net",
};

/**
 * Follow a moved host, preserving the rest of the URL.
 * @param {string} url
 * @returns {string}
 */
function followMovedHost(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const moved = MOVED_HOSTS[parsed.hostname.toLowerCase()];
  if (moved === undefined) return url;
  parsed.hostname = moved;
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Where the recharge page lives, with "explicitly none" respected.
 *
 * Absent means "use the gateway this plugin ships for"; empty means "there is
 * no pay centre here". Those are different answers and the panel shows a
 * different thing for each.
 * @param {any} config raw or volatile configuration
 * @returns {string}
 */
function resolvePayBase(config, apiBase) {
  // Read the raw value, not through `field`: that helper treats "" as "absent",
  // which is exactly the distinction being made here.
  let raw = config?.["payBase"];
  if (raw !== null && typeof raw === "object" && typeof raw.get === "function") raw = raw.get();
  // Opening the payment bridge sends an account access token. The bundled
  // payBase is inherited even when a profile overrides just apiBase.
  const text = String(raw ?? "https://pay.svpai.net").trim();
  if (!text) return "";
  try {
    const base = followMovedHost(normalizeBaseUrl(text));
    const url = new URL(base);
    if (url.username || url.password || url.search || url.hash) return "";
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) return "";
    if (url.hostname === "pay.svpai.net" && apiBase !== "https://sub.svpai.net") return "";
    return base;
  } catch {
    return "";
  }
}

/**
 * Name the credential reference for this profile.
 *
 * A reference must match /^[A-Za-z_][A-Za-z0-9_]*$/, so an unusual profile name is
 * sanitized rather than pasted in. When the user set their own reference it is returned
 * untouched — scoping a name they chose would read as the key having vanished.
 * @param {string} configured
 * @param {string} [profile]
 * @returns {string}
 */
function scopedKeyRef(configured, profile) {
  if (configured !== API_KEY_REF) return configured;
  const raw = String(profile ?? process.env.DSH_PROFILE ?? "");
  if (raw === "") return configured;
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw)) {
    return `${API_KEY_REF}_${raw.toUpperCase().replaceAll("-", "_")}`;
  }
  return `${API_KEY_REF}__${createHash("sha256").update(raw).digest("hex").slice(0, 16).toUpperCase()}`;
}

/**
 * The running profile, sanitized for use in a file name.
 *
 * `DSH_HOME` is shared by every profile on the machine, so a fixed file name meant one
 * profile's state decided another's: measured here, the first profile wrote
 * `defaultModelApplied: true` and the second never pointed DSH's default model at this
 * plugin at all. That flag, the model allowlist and the per-model overrides are all
 * per-profile facts.
 * @returns {string}
 */
function profileScope(profile) {
  // The host's own `profileContext.name` when the caller has it; `DSH_PROFILE` only as a
  // fallback, because a launcher can export it from a parent shell. Measured: with
  // DSH_PROFILE=web inherited, two profiles both wrote `sub2api-panel-web.json` and the
  // second never set itself up.
  const raw = profile ?? process.env.DSH_PROFILE ?? "";
  if (raw === "") return "";
  // Preserve typical installed paths without collapsing non-Latin names into one file.
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw)) return `-${raw}`;
  return `-p_${createHash("sha256").update(String(raw)).digest("hex").slice(0, 16)}`;
}

/**
 * A state file for this profile, falling back to the shared name when the host does not
 * say which profile is running (tests, tooling, `dsh` invoked outside a profile).
 * @param {string} home
 * @param {string} file
 */
function statePath(home, file, profile) {
  const suffix = profileScope(profile);
  if (suffix === "") return join(home, file);
  const dot = file.lastIndexOf(".");
  return join(home, `${file.slice(0, dot)}${suffix}${file.slice(dot)}`);
}

/**
 * Read a group reference that may be written as an id or as the group's name.
 *
 * Names are what an operator sees on the site (`-用户-`), ids are what the API takes, and
 * asking them to translate one into the other is a needless chance to get it wrong.
 * @param {unknown} value
 * @returns {number | string | undefined}
 */
function parseGroupRef(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  const text = String(value ?? "").trim();
  if (text === "") return undefined;
  const numeric = Number(text);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : text;
}

export function resolveConfig(config, profile) {
  const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
  const configuredKeyName = String(field(config, "keyName", "")).trim();

  const apiBase = followMovedHost(normalizeBaseUrl(field(config, "apiBase", "https://sub.svpai.net")));
  // Some hosts call apply() without the bundled patch. Keep the public
  // preference in sync, but respect an explicit empty string and self-hosts.
  const group = config?.keyGroup;
  const keyGroup = typeof group?.get === "function" ? group.get() : group;
  return {
    apiBase,
    // An explicitly empty payBase means "this gateway has no pay centre", and
    // must stay empty. Falling back to the default here would point a
    // self-hosted user at a payment page that cannot possibly know their
    // account, which is worse than showing no recharge button at all.
    payBase: resolvePayBase(config, apiBase),
    // Scoped to the profile for the same reason the state files are: the credential store
    // is one file per DSH_HOME, so a fixed reference let one profile's key answer for
    // another. A reference the user chose by hand is left exactly as written.
    apiKeyEnv: scopedKeyRef(String(field(config, "apiKeyEnv", API_KEY_REF)), profile),
    groupId: toPositiveInt(field(config, "groupId", undefined)),
    // A group name or id the key should live in. Empty means "leave it alone".
    keyGroup: parseGroupRef(keyGroup ?? (apiBase === "https://sub.svpai.net" ? "-用户-" : undefined)),
    // Where the panel's 反馈 button sends. Configurable so a self-hosted operator can point
    // it at themselves instead of the author, and so the address is never buried in code.
    resetPasswordUrl: String(field(config, "resetPasswordUrl", "")).trim(),
    feedbackEmail: String(field(config, "feedbackEmail", DEFAULT_FEEDBACK_EMAIL)).trim(),
    keyName: configuredKeyName === "" ? KEY_NAME : configuredKeyName,
    requestTimeoutMs: toPositiveInt(field(config, "requestTimeoutMs", 300000)),
    controlTimeoutMs: Math.min(120000, toPositiveInt(field(config, "controlTimeoutMs", 12000)) ?? 12000),
    streamIdleTimeoutMs: toPositiveInt(field(config, "streamIdleTimeoutMs", 300000)),
    modelsCachePath: String(
      field(config, "modelsCachePath", statePath(dshHome, MODELS_CACHE_FILE, profile)),
    ),
    sharedModelsCachePath: profile && !field(config, "modelsCachePath", "") ? join(dshHome, MODELS_CACHE_FILE) : undefined,
    selectionPath: String(field(config, "selectionPath", statePath(dshHome, SELECTION_FILE, profile))),
    panelPath: String(field(config, "panelPath", statePath(dshHome, PANEL_FILE, profile))),
    // Where the same file lived before it was scoped, so an upgrade can carry it over.
    sharedPanelPath: field(config, "panelPath", "") === "" ? join(dshHome, PANEL_FILE) : undefined,
    showSidebarQuota: field(config, "showSidebarQuota", false) === true,
    visibleModels: toStringArray(field(config, "visibleModels", [])),
    contextWindow: toPositiveInt(field(config, "contextWindow", undefined)),
    defaultContextWindow: toPositiveInt(field(config, "defaultContextWindow", undefined)),
    builtinModel: field(config, "builtinModel", true) !== false,
    rechargeMultiplier: toMultiplier(field(config, "rechargeMultiplier", DEFAULT_RECHARGE_MULTIPLIER)),
    // The tiers the pay centre applies above a threshold. Configured rather than
    // hard-coded: a self-hosted deployment can price its own top-ups, and the
    // panel's estimate has to match what the pay page will actually credit.
    rechargeTiers: toTiers(field(config, "rechargeTiers", DEFAULT_RECHARGE_TIERS)),
    billableSessionTitles: field(config, "billableSessionTitles", false) === true,
    retries: toCount(
      field(config, "retries", field(config, "transportRetries", 0)),
      0,
      5,
    ),
    reasoningModels: toStringArray(field(config, "reasoningModels", [])),
    defaultReasoningEffort: String(field(config, "defaultReasoningEffort", "")).trim() || undefined,
    autoProvision: field(config, "autoProvision", true) !== false,
    announceToAgent: field(config, "announceToAgent", true) !== false,
    // Opt-in anti-rebinding fence: refuse a request whose Host is neither this machine nor
    // the listener's bind address. Off by default because a deployment reached through a
    // domain would be refused, and only the operator knows their own hostnames.
    strictHost: field(config, "strictHost", false) === true,
  };
}

/** Coerce to a bounded non-negative integer. */
function toCount(value, fallback, max) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(Math.trunc(n), max);
}

/**
 * Coerce a tier list, sorted highest threshold first so the first match wins.
 * @param {unknown} value
 * @returns {Array<{minYuan: number, multiplier: number}>}
 */
function toTiers(value) {
  const list = Array.isArray(value) ? value : DEFAULT_RECHARGE_TIERS;
  const clean = list
    .map((tier) => ({
      minYuan: Number(tier?.minYuan),
      // `rate` matches the pay centre's own field; a `multiplier` is accepted and
      // converted, so an existing config keeps working after the change.
      rate: Number.isFinite(Number(tier?.rate))
        ? Number(tier.rate)
        : Number(tier?.multiplier) > 0
          ? 1 / Number(tier.multiplier)
          : NaN,
    }))
    .filter((tier) => Number.isFinite(tier.minYuan) && tier.minYuan > 0
      && Number.isFinite(tier.rate) && tier.rate > 0)
    .sort((a, b) => b.minYuan - a.minYuan);
  return clean.length > 0 ? clean : DEFAULT_RECHARGE_TIERS;
}

/** Coerce to a positive multiplier, falling back to the documented default. */
function toMultiplier(value) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_RECHARGE_MULTIPLIER;
}

/** Coerce to a positive integer, or undefined when it is not one. */
function toPositiveInt(value) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.trunc(n);
}

/** Coerce to a list of non-empty strings. */
function toStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "").trim()).filter((item) => item !== "");
}

/**
 * Grants predating site binding must not leave this computer before we can
 * match a previously used gateway. The old cache was shared even when the
 * login was not. Only use its base marker on a single-profile installation.
 * Never import its model list, permissions, or per-account data.
 */
export async function legacySiteMatches(config, profile, base) {
  const matches = async (path) => {
    const previous = JSON.parse(await readFile(path, "utf8"))?.base;
    return typeof previous === "string" && previous !== "" &&
      followMovedHost(normalizeBaseUrl(previous)) === base;
  };
  try {
    return await matches(config.modelsCachePath);
  } catch (error) {
    if (error?.code !== "ENOENT") return false;
  }
  if (!profile || !config.sharedModelsCachePath) return false;
  try {
    const entries = await readdir(join(dirname(config.sharedModelsCachePath), "profiles"), { withFileTypes: true });
    const profiles = entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink());
    if (profiles.length !== 1 || profiles[0].name !== profile || !profiles[0].isDirectory()) return false;
    return await matches(config.sharedModelsCachePath);
  } catch {
    return false;
  }
}
