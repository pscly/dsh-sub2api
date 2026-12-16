/**
 * Panel-owned state: which models to show, and per-model corrections.
 *
 * Neither belongs in the settings document. A list of upstream ids is not a
 * schema, and a per-model number the operator never set is noise in a YAML
 * file. Both live in one small sidecar next to the catalog cache instead.
 * @module dsh-sub2api/panel-store
 */

import { mkdir, readFile } from "node:fs/promises";
import { isManagedKeyId, writeFileAtomic } from "./util.js";
import { dirname } from "node:path";

/** @typedef {{visible: string[], contextOverrides: Record<string, number>}} PanelState */

export class PanelStore {
  /**
   * @param {object} deps
   * @param {() => string} deps.path where the sidecar lives
   * @param {() => string} [deps.legacyPath] older allowlist-only file to migrate from
   * @param {{warn: Function}} [deps.logger]
   */
  constructor(deps) {
    this.deps = deps;
    this.logger = deps.logger ?? { warn() {} };
    /** @type {PanelState} */
    this.state = { visible: [], contextOverrides: {}, measuredContexts: {}, defaultModelApplied: false };
    this.loaded = false;
    /** @type {Promise<PanelState> | undefined} */
    this.loading = undefined;
  }

  async load() {
    if (this.loaded) return this.state;
    // One read shared by every caller. Setting `loaded` before the await let a second
    // caller return the empty default state while the first was still reading, so for one
    // request the saved allowlist looked like "show everything" and a recorded key id
    // looked absent — the same trap the catalog carries a comment about.
    if (this.loading !== undefined) return this.loading;

    this.loading = (async () => {
      try {
        await this.#read();
      } finally {
        this.loaded = true;
        this.loading = undefined;
      }
      return this.state;
    })();

    return this.loading;
  }

  /** Read the sidecar (or the files an older version wrote) into `state`. */
  async #read() {
    const fromJson = async (path) => {
      try {
        return JSON.parse(await readFile(path, "utf8"));
      } catch {
        return undefined;
      }
    };

    const parsed = await fromJson(this.deps.path());
    if (parsed !== undefined) {
      this.state = normalizeState(parsed);
      return;
    }

    // Only the allowlist is portable. Key ownership and quota estimates are not.
    const sharedPath = this.deps.sharedPath?.();
    if (sharedPath) {
      const shared = await fromJson(sharedPath);
      if (shared !== undefined) {
        this.state = normalizeState({ visible: shared.visible ?? shared.ids });
        await this.#persist().catch(() => {});
        return;
      }
    }

    // Migrate the allowlist-only file written by 0.1.6 and earlier.
    const legacyPath = this.deps.legacyPath?.();
    if (legacyPath) {
      const legacy = await fromJson(legacyPath);
      if (Array.isArray(legacy?.ids)) {
        this.state = normalizeState({ visible: legacy.ids });
        await this.#persist();
      }
    }
  }

  /**
   * Whether this install already pointed DSH's default model here.
   *
   * Once only: if the user later picks another provider on purpose, the plugin
   * must not fight them for it on every start.
   * @returns {boolean}
   */
  defaultModelApplied() {
    return this.state.defaultModelApplied === true;
  }

  /** @returns {Promise<void>} */
  async markDefaultModelApplied() {
    if (this.state.defaultModelApplied === true) return;
    this.state.defaultModelApplied = true;
    await this.#persist();
  }

  /**
   * The id of the API key this plugin created, when it knows one.
   *
   * Matching by name is not ownership: `dsh` is a plausible name for a key someone made
   * by hand, and provisioning deletes an ungrouped key before creating a replacement. A
   * deleted secret cannot be recovered, so the deletion is limited to keys whose id was
   * recorded here.
   * @returns {number | undefined}
   */
  managedKeyId() {
    const id = this.state.managedKeyId;
    return isManagedKeyId(id) ? id : undefined;
  }

  async clearManagedKeyId() {
    await this.load();
    if (this.state.managedKeyId === undefined) return;
    delete this.state.managedKeyId;
    await this.#persist();
  }

  /** @param {number | undefined} id */
  async setManagedKeyId(id) {
    await this.load();
    if (!isManagedKeyId(id)) return this.clearManagedKeyId();
    this.state.managedKeyId = id;
    await this.#persist();
  }

  /** @returns {string[]} allowlist; empty means "show every model" */
  visible() {
    return this.state.visible;
  }

  /** @param {string} id @returns {number | undefined} */
  contextOverride(id) {
    const value = this.state.contextOverrides[id];
    return typeof value === "number" && value > 0 ? value : undefined;
  }

  /** @returns {Record<string, number>} */
  contextOverrides() {
    return { ...this.state.contextOverrides };
  }

  /**
   * Whether this model's window was measured here rather than typed in.
   *
   * Both end up in `contextOverrides`, but they are not the same kind of fact: a
   * measurement is evidence and a hand edit is a claim. The panel labels them differently
   * for exactly the reason the shipped table has two provenances.
   * @param {string} id
   * @returns {boolean}
   */
  contextMeasured(id) {
    return this.state.measuredContexts?.[String(id ?? "").trim()] === true;
  }

  /**
   * @param {string[]} ids an empty list restores "show all"
   * @returns {Promise<string[]>}
   */
  async setVisible(ids) {
    this.state.visible = cleanIds(ids);
    await this.#persist();
    return this.state.visible;
  }

  /**
   * @param {string} id model id
   * @param {number | null | undefined} value positive tokens, or null/undefined to clear
   * @param {{measured?: boolean}} [options] `measured` marks a probed value, not a typed one
   * @returns {Promise<Record<string, number>>}
   */
  async setContextOverride(id, value, options = {}) {
    const modelId = String(id ?? "").trim();
    if (modelId === "") return this.contextOverrides();

    if (value === null || value === undefined || value === "") {
      delete this.state.contextOverrides[modelId];
      delete this.state.measuredContexts[modelId];
    } else {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) {
        throw new TypeError(`上下文窗口必须是正数，收到 ${String(value)}`);
      }
      this.state.contextOverrides[modelId] = Math.trunc(n);
      if (options.measured === true) this.state.measuredContexts[modelId] = true;
      else delete this.state.measuredContexts[modelId];
    }
    await this.#persist();
    return this.contextOverrides();
  }

  snapshot() {
    return {
      visible: [...this.state.visible],
      contextOverrides: { ...this.state.contextOverrides },
      measuredContexts: { ...this.state.measuredContexts },
      defaultModelApplied: this.state.defaultModelApplied === true,
    };
  }

  async #persist() {
    try {
      await mkdir(dirname(this.deps.path()), { recursive: true });
      await writeFileAtomic(this.deps.path(), JSON.stringify(this.state, null, 0), { mode: 0o600 });
    } catch (error) {
      this.logger.warn?.(
        `[sub2api] 面板状态保存失败：${error instanceof Error ? error.message : error}`,
      );
    }
  }
}

/** @returns {PanelState} */
function normalizeState(raw) {
  /** @type {PanelState} */
  const state = {
    visible: [],
    contextOverrides: {},
    measuredContexts: {},
    defaultModelApplied: raw?.defaultModelApplied === true,
  };
  if (isManagedKeyId(raw?.managedKeyId)) {
    state.managedKeyId = raw.managedKeyId;
  }

  const list = Array.isArray(raw?.visible) ? raw.visible : Array.isArray(raw?.ids) ? raw.ids : [];
  state.visible = cleanIds(list);

  const overrides = raw?.contextOverrides;
  if (overrides !== null && typeof overrides === "object") {
    for (const [id, value] of Object.entries(overrides)) {
      const clamped = clampContext(value);
      if (typeof id === "string" && id !== "" && clamped !== undefined) {
        state.contextOverrides[id] = clamped;
      }
    }
  }

  // A marker without a value is meaningless, so keep only the ids that still have one.
  const measured = raw?.measuredContexts;
  if (measured !== null && typeof measured === "object") {
    for (const [id, flag] of Object.entries(measured)) {
      if (flag === true && typeof id === "string" && state.contextOverrides[id] !== undefined) {
        state.measuredContexts[id] = true;
      }
    }
  }
  return state;
}

/** @param {unknown} ids @returns {string[]} */
/** Longest model id worth keeping; anything longer is a corrupt line, not a model. */
const MAX_ID_LENGTH = 200;
/** Most ids to keep, so a runaway file cannot make the picker enormous. */
const MAX_IDS = 2000;

function cleanIds(ids) {
  if (!Array.isArray(ids)) return [];
  // Only strings: `String(id)` turned `1` into "1" and `{}` into "[object Object]",
  // putting junk into the allowlist that can never match a model. A hand-edited or
  // partly written file is the realistic way this arrives.
  return [...new Set(
    ids
      .filter((id) => typeof id === "string")
      .map((id) => id.trim())
      .filter((id) => id !== "" && id.length <= MAX_ID_LENGTH),
  )].slice(0, MAX_IDS);
}

/**
 * Clamp a per-model capacity to something a real model could have.
 *
 * The file is editable by hand and a typo should not become a promise the host acts on:
 * a capacity of `1e300` makes compaction never fire, and over-claiming is the direction
 * that breaks a long session with a 400 from upstream. 10M is far above the largest
 * window in use; below 1k no model is usable.
 */
function clampContext(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  const whole = Math.trunc(n);
  if (whole < 1024) return undefined;
  return Math.min(whole, 10_000_000);
}
