/**
 * Provisioning: turn a fresh login into a working provider.
 *
 * After a successful sign-in the plugin needs four things before the model
 * picker can offer anything: the account snapshot, the groups the account may
 * bind to, one API key in that group, and the upstream catalog behind it.
 * Each step reports its own outcome so a partial failure still leaves a usable
 * panel — a missing catalog is recoverable, a missing key is not.
 * @module dsh-sub2api/sub2api/provision
 */

import { publicGroupLabel } from "../constants.js";
import { isManagedKeyId, Sub2ApiError } from "../util.js";

/** @typedef {{id: string, label: string, ok: boolean, detail?: string, error?: string}} ProvisionStep */

/**
 * @param {object} deps
 * @param {import("./api.js").Sub2ApiApi} deps.api
 * @param {(key: string) => Promise<void>} deps.saveApiKey
 * @param {(apiKey: string, groupId?: number) => Promise<number>} deps.refreshCatalog resolves the model count
 * @param {() => number | undefined} [deps.managedKeyId]
 * @param {(id: number) => Promise<void>} [deps.recordManagedKey]
 * @param {() => Promise<void>} [deps.clearManagedKeyId]
 * @param {string} deps.keyName name given to the provisioned key
 * @param {number} [deps.groupId] forced group, overriding automatic selection
 * @param {{info: Function, warn: Function}} [deps.logger]
 * @param {string} deps.accessToken
 * @returns {Promise<{steps: ProvisionStep[], key?: string, groupId?: number, models: number, ready: boolean}>}
 */
export async function provisionAccount(deps) {
  const { api, accessToken, keyName } = deps;
  const logger = deps.logger ?? { info() {}, warn() {} };
  const steps = [];

  // 1) Account snapshot. Balance is what the panel shows first, so a failure
  //    here degrades the header rather than blocking the flow.
  // Independent, read-only lookups share the same login. Keep their step
  // order deterministic without adding three round trips to first use.
  const [profile, groupsResult, keysResult] = await Promise.all([
    attempt(() => api.profile(accessToken)),
    attempt(() => api.groups(accessToken)),
    attempt(() => api.listKeys(accessToken)),
  ]);
  steps.push(
    profile.ok
      ? step("profile", "账号信息", true, profile.value?.email ?? undefined)
      : step("profile", "账号信息", false, undefined, describe(profile.error)),
  );

  // 2) Groups decide where the key lives; the site may hand back none at all.
  const groups = groupsResult.ok && Array.isArray(groupsResult.value) ? groupsResult.value : [];
  steps.push(
    groupsResult.ok
      ? step("groups", "可用分组", true, groups.length === 0 ? "默认分组" : `${groups.length} 个`)
      : step("groups", "可用分组", false, undefined, describe(groupsResult.error)),
  );

  // 3) An existing key with our name is reused, so re-login never piles up keys.
  //
  //    The group this account wants is decided before the key is picked, because the pick
  //    has to prefer a key that is *already where it belongs*: taking the first name match
  //    meant that once a key sat in a different group (an operator added `keyGroup`, or the
  //    account's default group changed), every single sign-in created another `dsh` key and
  //    left the previous one behind. Measured: four keys after three sign-ins.
  const wantedGroup = chooseGroup({
    forced: deps.groupId,
    groups,
    allowed: profile.ok ? profile.value?.allowed_groups : undefined,
    preferred: deps.keyGroup,
  });

  const items = keysResult.value?.items;
  if (!keysResult.ok || !Array.isArray(items) || Number(keysResult.value.total) > items.length) {
    steps.push(step("key", "API 密钥", false, undefined, "密钥列表暂时无法完整读取，未新建密钥，请稍后重试"));
    return { steps, ready: false, models: 0 };
  }
  const requested = deps.groupId != null || (deps.keyGroup != null && deps.keyGroup !== "");
  if (deps.groupId == null && requested && !matchesPreference(groups, deps.keyGroup, wantedGroup)) {
    steps.push(step("key", "API 密钥", false, undefined, "无法确认指定分组，未切换密钥。请核对站点分组。"));
    return { steps, ready: false, models: 0 };
  }
  const rawId = deps.managedKeyId?.();
  const recordedId = isManagedKeyId(rawId) ? rawId : undefined;
  const existing = pickKey(
    items,
    keyName,
    { wantGroup: requested ? wantedGroup : undefined, managedId: recordedId },
  );

  if (blockedTarget(items, keyName, requested ? wantedGroup : undefined, existing)) {
    steps.push(step("key", "API 密钥", false, undefined, "同名密钥不可用、已隐藏或分组信息不一致，未重复创建。请到站点核对密钥和分组。"));
    return { steps, ready: false, models: 0 };
  }
  let key = existing?.key;
  let retireAfterSave;
  let newKey;
  // `?? undefined` normalises both null and undefined; the gateway sends null.
  const rawGroup = existing?.group_id;
  let groupId = rawGroup === null || rawGroup === undefined ? undefined : rawGroup;

  // A key that exists but carries no group is unusable: the gateway answers
  // every request with 403 "API Key is not assigned to any group". Reusing it
  // because the name matches would look like a successful login and fail on the
  // first message, so an ungrouped key is treated as one that needs replacing.
  const ungrouped = typeof key === "string" && key !== "" && groupId === undefined;

  if (typeof key === "string" && key !== "" && !ungrouped) {
    steps.push(step("key", "API 密钥", true, `复用已有密钥 ${keyName}`));
  } else {
    const chosenGroup = wantedGroup;
    if (ungrouped) {
      // Only a key this plugin created is ours to remove. Matching on the name alone is
      // not ownership — `dsh` is a plausible name for a key someone made by hand, and a
      // deleted secret cannot be recovered. Without a recorded id the old key is left
      // alone and a fresh one is created beside it.
      const ours = recordedId !== undefined && existing !== undefined && existing.id === recordedId;
      if (ours) {
        retireAfterSave = existing.id;
      } else {
        steps.push(
          step(
            "key",
            "API 密钥",
            true,
            `同名密钥 ${keyName} 未绑定分组，但不是本插件创建的，已保留它并另建一个新密钥`,
            undefined,
            "warn",
          ),
        );
      }
    }
    key = undefined;
    if (chosenGroup == null && !groupsResult.ok) {
      steps.push(step("key", "API 密钥", false, undefined, "暂时无法读取分组，未创建无分组密钥，请稍后重试"));
      return { steps, ready: false, models: 0 };
    }
    const created = await attempt(() =>
      api.createKey(accessToken, { name: keyName, groupId: chosenGroup }),
    );
    if (created.ok && usableSecret(created.value?.key) && !matchesNewGroup(created.value, chosenGroup)) {
      steps.push(step("key", "API 密钥", false, undefined, "无法确认新密钥的分组，未替换原凭据。请先到站点核对密钥，避免重复创建"));
      return { steps, ready: false, models: 0 };
    }
    if (created.ok && usableSecret(created.value?.key)) {
      key = created.value.key;
      newKey = created.value;
      groupId = created.value.group_id ?? chosenGroup ?? undefined;
      steps.push(
        step("key", "API 密钥", true, `已创建密钥 ${keyName}${groupLabel(groups, groupId)}`),
      );
    } else {
      steps.push(
        step(
          "key",
          "API 密钥",
          false,
          undefined,
          created.ok ? "创建成功但未返回密钥值" : describe(created.error),
        ),
      );
    }
  }

  // An operator can ask for the key to live in a particular group (`keyGroup`). When the
  // existing key sits elsewhere, a new one is created there and adopted — silently, since
  // the user asked for the plugin to handle this. The old key is left alone: deleting a
  // secret someone else may already be using cannot be undone, and it costs nothing to keep.
  //
  // This branch only runs for a key that predates the preference (the pick above already
  // prefers one in `wantedGroup`), so it moves the key once instead of once per sign-in.
  if (
    requested && existing && typeof key === "string" && key !== "" && !ungrouped
    && wantedGroup !== undefined && groupId !== wantedGroup
  ) {
    const moved = await attempt(() =>
      api.createKey(accessToken, { name: keyName, groupId: wantedGroup }),
    );
    if (moved.ok && usableSecret(moved.value?.key) && matchesNewGroup(moved.value, wantedGroup)) {
      key = moved.value.key;
      groupId = moved.value.group_id ?? wantedGroup;
      newKey = moved.value;
      steps.push(
        step("key", "API 密钥", true, `已切换${groupLabel(groups, groupId)}，旧密钥保留`),
      );
    } else {
      key = undefined;
      steps.push(step("key", "API 密钥", false, undefined, "未能确认新密钥分组，已保留原密钥。请到站点核对密钥和分组权限"));
    }
  }

  // 4) Persist. Without this the adapter has no credential to resolve and every
  //    request fails, so it is the one step that gates `ready`.
  if (typeof key === "string" && key !== "") {
    const saved = await attempt(() => deps.saveApiKey(key));
    // Keep the last working credential and its ownership paired, even after a failed write.
    // A gateway may omit the id or return the same id on rotation. Never delete in either case.
    if (saved.ok && isManagedKeyId(newKey?.id)) {
      await deps.recordManagedKey?.(newKey.id);
      if (retireAfterSave != null && retireAfterSave !== newKey.id && groupId != null && key !== existing.key) {
        await attempt(() => api.deleteKey?.(accessToken, retireAfterSave));
      }
    } else if (saved.ok && (newKey || existing?.id !== recordedId)) {
      await deps.clearManagedKeyId?.();
    }
    if (!saved.ok) key = undefined;
    steps.push(
      saved.ok
        ? step("credential", "保存凭据", true, "已写入本机凭据库")
        : step("credential", "保存凭据", false, undefined, describe(saved.error)),
    );
  }

  // 5) Catalog. A failure here is retryable from the panel, not fatal — and a
  //    zero-balance account is the expected case, not an error: sub2api answers
  //    `/v1/models` with INSUFFICIENT_BALANCE until the account is topped up.
  let models = 0;
  if (typeof key === "string" && key !== "") {
    const catalog = await attempt(() => deps.refreshCatalog(key, groupId));
    models = catalog.ok ? catalog.value : 0;
    if (catalog.ok) {
      steps.push(step("catalog", "同步模型", true, `${models} 个模型`));
    } else if (isInsufficientBalance(catalog.error)) {
      steps.push(
        step("catalog", "同步模型", false, "余额不足", "充值后会自动同步模型", "warn"),
      );
    } else {
      steps.push(step("catalog", "同步模型", false, undefined, describe(catalog.error)));
    }
  }

  const blocking = steps.filter(
    (entry) => !entry.ok && (entry.id === "key" || entry.id === "credential"),
  );

  if (blocking.length > 0) {
    logger.warn("[sub2api] 自动开通未完成，失败步骤为" + blocking.map(entry => entry.label).join("、"));
  }

  return { steps, key, groupId, models, ready: blocking.length === 0 };
}

/** Do not let ordering, disabled entries or a fallback pick decide a named group. */
export function matchesPreference(groups, preferred, id) {
  if (!Array.isArray(groups) || !Number.isSafeInteger(id) || id <= 0) return false;
  const matches = groups.filter(group => group && group.status !== "disabled"
    && (typeof preferred === "string" ? group.name === preferred : group.id === preferred));
  return matches.length === 1 && matches[0].id === id;
}

/** An unusable target must not cause another key to be created on each sign-in. */
export function blockedTarget(items, keyName, groupId, existing) {
  if (existing && (groupId == null || existing.group_id === groupId)) return false;
  if (!existing) return items.some(item => item?.name === keyName);
  // A gateway can report different IDs in the row and its nested group. Either
  // field is enough to stop creation, never enough on its own to adopt a key.
  const pointsToTarget = id => id === groupId
    || (typeof id === "string" && /^\d+$/.test(id.trim()) && Number(id) === groupId);
  return items.some(item => item?.name === keyName
    && (pointsToTarget(item.group_id) || pointsToTarget(item.group?.id)));
}

/** A request is not evidence of where the site actually bound the new key. */
export function matchesNewGroup(key, requested) {
  const id = key?.group_id;
  return Number.isSafeInteger(id) && id > 0 && (requested == null || requested === id)
    && (key.group?.id == null || key.group.id === id)
    && (key.status == null || ["active", "enabled", 1].includes(key.status));
}

/** Reject placeholders from gateways that mask secrets in list responses. */
export function usableSecret(value) {
  return typeof value === "string" && value.trim() !== "" && !/(?:\*{2,}|•{2,}|…)/.test(value);
}

/**
 * Identify the group of this exact credential. A valid key in another
 * profile can have the same name, mask and billing rate. Do not guess when
 * the site masks its keys or returns partial or contradictory metadata.
 * Only the public gateway's two known public group names may reach the UI.
 * @param {{items?: any[], total?: number}} listed
 * @param {string} key
 * @param {{apiBase?: string, groupId?: number, keyGroup?: string | number}} config
 */
export function boundKeyGroup(listed, key, config = {}) {
  const records = listed?.items;
  if (!usableSecret(key) || !Array.isArray(records)) return null;
  if (listed.total != null && Number(listed.total) !== records.length) return null;
  const matches = records.filter((entry) => entry?.key === key);
  if (matches.length !== 1) return null;
  const { group_id: id, group } = matches[0];
  if (!Number.isSafeInteger(id) || id <= 0 || (group?.id != null && group.id !== id)) return null;
  const name = group?.id === id && typeof group.name === "string" ? group.name.trim() : "";
  const expected = config.groupId ?? config.keyGroup;
  const mismatch = typeof expected === "number"
    ? expected !== id
    : Boolean(expected && name && expected !== name);
  const showName = publicGroupLabel(config.apiBase, name);
  return { id, ...(showName ? { name } : {}), mismatch };
}

/**
 * The requested billing group wins over a previous managed ID. Within
 * that group prefer the managed key. An ungrouped key needs replacing.
 */
export function pickKey(items, keyName, prefer = {}) {
  const named = (Array.isArray(items) ? items : []).filter((item) =>
    item?.name === keyName && usableSecret(item.key) &&
    (item.group?.id == null || item.group.id === item.group_id) &&
    (item.status == null || ["active", "enabled", 1].includes(item.status)));
  const target = prefer.wantGroup == null ? [] : named.filter((item) => item.group_id === prefer.wantGroup);
  const grouped = named.filter((item) => item.group_id != null);
  const choices = target.length ? target : grouped.length ? grouped : named;
  return (prefer.managedId != null ? choices.find((item) => item.id === prefer.managedId) : undefined) ?? choices[0];
}

/**
 * Pick the group a new key belongs to.
 *
 * Leaving it unset is not a neutral default: an ungrouped key is rejected by
 * the gateway's permission check, so the catalog never loads and the panel
 * shows a failure nobody can act on. The order is therefore explicit and always
 * lands on a real group when one exists.
 *
 * Preference: the operator's forced id, the account's own allowed group, the
 * only group on offer, then a group that speaks the protocol this plugin does
 * (an OpenAI-compatible route cannot serve a message from a group whose
 * platform is something else), then the first non-exclusive one.
 * @param {{forced?: number, groups: any[], allowed?: number[]}} input
 * @returns {number | undefined}
 */
export function chooseGroup(input) {
  const { forced, groups, allowed, preferred } = input;
  if (typeof forced === "number") return forced;

  const available = (Array.isArray(groups) ? groups : []).filter(
    (group) => group && typeof group.id === "number" && group.status !== "disabled",
  );
  if (available.length === 0) return undefined;

  // An operator naming the group wins over every heuristic below. Written as a name or an
  // id, because the site shows names and the API takes ids; a name that this account cannot
  // see falls through rather than being invented.
  if (typeof preferred === "number" || (typeof preferred === "string" && preferred.trim() !== "")) {
    const wanted = typeof preferred === "number" ? preferred : preferred.trim();
    const hit = available.find((group) => (typeof wanted === "number" ? group.id === wanted : group.name === wanted));
    if (hit) return hit.id;
  }

  if (Array.isArray(allowed) && allowed.length > 0) {
    const match = available.find((group) => allowed.includes(group.id));
    if (match) return match.id;
  }
  if (available.length === 1) return available[0].id;

  // Deliberately not the cheapest. Measured on a live gateway, a normal account sees four
  // groups: the user-facing one at 6.67× and two at 1.00× that exist for other purposes —
  // one is another product line, the other says in its own description that it is only for
  // internal model checks and is not distributed. Picking by price would route real
  // traffic onto those. Protocol is the honest signal for "this group serves the models
  // this plugin is for"; cheapness is not.
  const sameProtocol = available.find(
    (group) => String(group.platform ?? "").toLowerCase() === "openai",
  );
  if (sameProtocol) return sameProtocol.id;

  const open = available.find((group) => group.is_exclusive !== true);
  if (open) return open.id;

  return available[0].id;
}

/** Render the group name for a step detail, when one is known. */
function groupLabel(groups, groupId) {
  if (typeof groupId !== "number") return "";
  const match = (Array.isArray(groups) ? groups : []).find((group) => group?.id === groupId);
  return match?.name ? `（分组：${match.name}）` : "";
}

/** Whether a failure is the expected zero-balance state rather than a fault. */
export function isInsufficientBalance(error) {
  return error instanceof Sub2ApiError && error.code === "INSUFFICIENT_BALANCE";
}

/**
 * @param {string} id
 * @param {string} label
 * @param {boolean} ok
 * @param {string} [detail]
 * @param {string} [error]
 * @param {"error" | "warn"} [tone] how the panel should color a failed step
 * @returns {ProvisionStep}
 */
function step(id, label, ok, detail, error, tone) {
  const entry = { id, label, ok };
  if (detail !== undefined) entry.detail = detail;
  if (error !== undefined) entry.error = error;
  if (tone !== undefined) entry.tone = tone;
  return entry;
}

/** Run one step without letting its failure escape the pipeline. */
async function attempt(run) {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * A short, redacted description of a failure.
 *
 * `String(object)` is "[object Object]", which is what the panel used to show
 * when a lower layer threw a plain object rather than an Error.
 */
export function describe(error) {
  if (typeof error === "string") return error;
  if (error instanceof Sub2ApiError) return error.message;
  if (error instanceof Error) return error.message || error.name || "未知错误";
  if (error !== null && typeof error === "object") {
    for (const key of ["message", "error", "detail", "code"]) {
      const value = error[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    try {
      return JSON.stringify(error).slice(0, 300);
    } catch {
      return "未知错误";
    }
  }
  return String(error);
}
