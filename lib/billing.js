import { USAGE_PAGE_SIZE } from "./constants.js";

/** Public billing fields. Neither the control-plane profile nor a raw log belongs in the browser. */
function finite(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function formatCredit(value) {
  const amount = finite(value);
  if (amount == null) return "—";
  if (amount === 0) return "0.00 额度";
  const cleaned = Number(amount.toPrecision(15));
  const abs = Math.abs(cleaned);
  const sign = cleaned < 0 ? "-" : "";
  if (abs < 1e-10 || abs >= 1e21) return `${sign}${abs.toExponential(2).replace(/\.?0+e/, "e")} 额度`;
  return `${sign}${abs.toFixed(10).replace(/(\.\d{2}\d*?)0+$/, "$1")} 额度`;
}

/** Basic cost is the price before the group multiplier. Never apply today's
 * rate to yesterday's requests or treat a missing actual amount as zero. */
export function usageSummary(data) {
  if (!data || typeof data !== "object") return null;
  const today = finite(data.today_actual_cost);
  const total = finite(data.total_actual_cost);
  const todayBase = finite(data.today_cost ?? data.todayCost ?? data.cost_today);
  const totalBase = finite(data.total_cost);
  return {
    today_requests: finite(data.today_requests),
    total_requests: finite(data.total_requests ?? data.request_count),
    today_tokens: finite(data.today_tokens),
    total_tokens: finite(data.total_tokens),
    today_actual_cost: today,
    total_actual_cost: total,
    today_base_cost: todayBase,
    total_base_cost: totalBase,
    // Keep older clients showing the billed figure whenever known.
    today_cost: today ?? todayBase,
    total_cost: total ?? totalBase,
  };
}

export function accountView(profile) {
  if (!profile || typeof profile !== "object") return null;
  const { id, email, username, status } = profile;
  return { id, email, username, status, balance: finite(profile.balance) };
}

/** A successful redemption may grant a subscription instead of balance.
 * Never coerce a missing receipt into a zero amount or pass through raw fields. */
export function redemptionView(result) {
  const receipt = {};
  if (typeof result?.type === "string") receipt.type = result.type;
  for (const field of ["value", "new_balance", "amount", "balance"]) {
    const n = finite(result?.[field]);
    if (n !== null) receipt[field] = n;
  }
  return receipt;
}

// Sub2API installations can send epoch seconds, milliseconds or RFC 3339.
// Ignore local times without offsets. Guessing the server timezone can merge
// two unrelated minutes, especially around a daylight-saving transition.
function historySeconds(value) {
  if (typeof value === "number" || (typeof value === "string" && /^\d{10}(?:\.\d+|\d{3})?$/.test(value))) {
    const n = Number(value);
    return n >= 1e12 ? n / 1000 : n;
  }
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  return Date.parse(value) / 1000;
}

/**
 * One clue from the visible page of an account's history. It cannot identify
 * the caller, a device, a specific key, intent or even whether money was spent.
 * Do not fetch more data, guess a missing stream flag or total partial costs.
 */
function recentBurst(items) {
  const minutes = new Map();
  for (const row of items) {
    if (row.stream !== false) continue;
    const model = row.model?.trim();
    const seconds = historySeconds(row.createdAt);
    if (!model || !Number.isFinite(seconds) || seconds < 1e9 || seconds >= 1e10) continue;
    const minuteStart = Math.floor(seconds / 60) * 60;
    const group = minutes.get(minuteStart) ?? { models: new Set(), count: 0 };
    group.models.add(model);
    group.count++;
    minutes.set(minuteStart, group);
  }
  let latest;
  for (const [minuteStart, { models, count }] of minutes) {
    if (models.size >= 8 && (!latest || minuteStart > latest.minuteStart)) {
      latest = { minuteStart, modelCount: models.size, recordCount: count };
    }
  }
  return latest;
}

export function usageHistory(data) {
  const rows = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) return null;
  const total = finite(data.total);
  if (rows.length === 0 && total > 0) return null;
  const items = rows.slice(0, USAGE_PAGE_SIZE).map((row) => ({
    createdAt: typeof row.created_at === "string" || typeof row.created_at === "number" ? row.created_at : null,
    model: typeof row.model === "string" ? row.model.slice(0, 160) : null,
    inputTokens: finite(row.input_tokens),
    outputTokens: finite(row.output_tokens),
    baseCost: finite(row.total_cost),
    actualCost: finite(row.actual_cost),
    multiplier: finite(row.rate_multiplier),
    stream: typeof row.stream === "boolean" ? row.stream : null,
  }));
  const burst = recentBurst(items);
  return {
    items,
    ...(burst && { recentBurst: burst }),
    total: Math.max(total ?? 0, rows.length),
  };
}
