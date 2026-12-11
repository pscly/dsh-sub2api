/**
 * Build `lib/model-registry.js` from the open-source registry plus measurements.
 *
 * Two sources, deliberately in this order:
 *
 *   1. Measured against our own gateway (`/tmp/ctx_*.json`). This is ground
 *      truth: it is what the upstream actually accepts.
 *   2. LiteLLM's `model_prices_and_context_window.json`, the de-facto open
 *      registry for model limits.
 *
 * Measurements win because the open registry is wrong in *both* directions for
 * this gateway — it advertised 922,000 for `gpt-6.2-astra`, which really takes
 * 524,288, and 500,000 for `grok-4.7`, which takes 131,072. Believing either
 * one makes the host compact too late and the upstream answer with a 400, so an
 * over-claim is the dangerous direction.
 *
 * Usage:
 *   node scripts/build-model-registry.mjs /tmp/lm_resume.json /tmp/ctx_*.json
 */

import { readFile, writeFile } from "node:fs/promises";

const argv = process.argv.slice(2);
const OUT = new URL("../lib/model-registry.js", import.meta.url);

/** Files that may not exist are skipped: a measurement run can be partial. */
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** @type {Map<string, {contextWindow: number, maxTokens?: number, source: string}>} */
const registry = new Map();

// ---- 1. open registry (lowest precedence) --------------------------------
const litellmPath = argv[0] ?? "/tmp/lm_resume.json";
const litellm = (await readJson(litellmPath)) ?? {};
let fromOpen = 0;

for (const rawKey of Object.keys(litellm)) {
  const value = litellm[rawKey];
  if (value === null || typeof value !== "object") continue;
  const contextWindow = Number(value.max_input_tokens ?? value.max_tokens);
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) continue;
  // The registry keys both bare ids and provider-prefixed ones; the bare id is
  // what the gateway lists, so strip a leading provider segment.
  const key = rawKey.toLowerCase();
  const id = key.includes("/") ? key.slice(key.indexOf("/") + 1) : key;
  if (id === "" || registry.has(id)) continue;
  registry.set(id, { contextWindow, source: "open" });
  // Deliberately lowercase: the open registry carries both `glm-5.3` and
  // `GLM-5.3`, and a case-sensitive hit on the second would serve its estimate
  // in place of our measurement. One key per model, measurements overwrite.
  fromOpen += 1;
}

// ---- 2. measurements (highest precedence) --------------------------------
let fromMeasurement = 0;
for (const path of argv.slice(1)) {
  const measured = await readJson(path);
  if (measured === undefined) continue;
  for (const [id, record] of Object.entries(measured)) {
    const contextWindow = Number(record?.context);
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) continue;
    registry.set(String(id).toLowerCase(), {
      contextWindow,
      ...(Number(record?.maxTokens) > 0 ? { maxTokens: Number(record.maxTokens) } : {}),
      source: "measured",
    });
    fromMeasurement += 1;
  }
}

// `--only <file>` trims the table to ids that matter for this gateway. The full
// registry is 3,600+ entries and 280 KB, which every DSH start would pay for;
// the gateway lists a few dozen models, and a 30 KB table covers them all.
let rows = [...registry].sort(([a], [b]) => a.localeCompare(b));
const onlyFlag = argv.indexOf("--only");
if (onlyFlag !== -1) {
  const listed = (await readJson(argv[onlyFlag + 1])) ?? [];
  const wanted = Array.isArray(listed) ? listed : Object.keys(listed);
  const keep = new Set();
  for (const id of wanted) {
    const lower = String(id).toLowerCase();
    for (const [known] of rows) {
      const name = known.toLowerCase();
      // Keep the id itself and every registry id it starts with, so prefix
      // lookups still resolve for provider-prefixed aliases.
      if (lower === name || lower.startsWith(name)) keep.add(known);
    }
  }
  rows = rows.filter(([id]) => keep.has(id));
  console.log(`trimmed to ${rows.length} ids for the ${wanted.length} models this gateway lists`);
}
// Counted *after* `--only` trims the table: the header used to print the totals from the
// full registry (3,561 open rows) while the file shipped 30, so anyone reading the generated
// file to judge its coverage was misled by its own front matter.
const keptMeasured = rows.filter(([, facts]) => facts.source === "measured").length;
const keptOpen = rows.length - keptMeasured;

const entries = rows
  .map(([id, facts]) => {
    const parts = [`contextWindow: ${facts.contextWindow}`];
    if (facts.maxTokens !== undefined) parts.push(`maxTokens: ${facts.maxTokens}`);
    parts.push(`source: ${JSON.stringify(facts.source)}`);
    return `  ${JSON.stringify(id)}: { ${parts.join(", ")} },`;
  })
  .join("\n");

// The gateway these measurements came from. A window probed here says nothing about a
// different deployment serving a model with the same id, so the constant is written into
// the table and consulted at resolve time.
const measuredBase = process.env.SUB2API_MEASURE_BASE ?? "https://sub.svpai.net";

const file = `/**
 * Model facts: context window and output cap, per model id.
 *
 * Generated by \`scripts/build-model-registry.mjs\` — do not edit by hand.
 *
 * Sub2API's \`/v1/models\` returns ids only, with no capacity field at all, so
 * this table is the only thing that lets the picker show a truthful number.
 *
 * Two sources with different standing:
 *
 * - \`source: "measured"\` — probed against this gateway. Ground truth.
 * - \`source: "open"\` — from LiteLLM's public registry. A hint, not a fact: for
 *   this gateway it over-claimed by up to 397,712 tokens (\`gpt-6.2-astra\`,
 *   really 524,288) and under-claimed elsewhere. An over-claim makes the host
 *   compact too late and the upstream answer with a 400, so measurements always
 *   replace it when one exists.
 *
 * ${keptMeasured} measured, ${keptOpen} from the open registry (${rows.length} rows in this
 * trimmed table; the full registry has ${fromOpen} open entries, of which the ids this gateway
 * lists are kept).
 *
 * @type {Record<string, {contextWindow: number, maxTokens?: number, source: "measured"|"open"}>}
 */
export const MEASURED_BASE = ${JSON.stringify(measuredBase)};

export const MODEL_REGISTRY = {
${entries}
};

/**
 * Facts for \`id\`: an exact hit, else the longest registry id it extends.
 *
 * The gateway lists both \`deepseek-v4-pro\` and \`deepseek/deepseek-v4-pro\`, so a
 * prefix match covers provider-prefixed aliases without duplicating rows.
 * @param {string} id
 * @returns {{contextWindow: number, maxTokens?: number, source: "measured"|"open"} | undefined}
 */
export function registryFacts(id) {
  // Keys are stored lowercase on purpose; a gateway is free to return any case.
  const key = String(id ?? "").trim().toLowerCase();
  if (key === "") return undefined;
  const exact = MODEL_REGISTRY[key];
  if (exact !== undefined) return exact;

  const lower = key;
  let best;
  for (const [known, facts] of Object.entries(MODEL_REGISTRY)) {
    const name = known.toLowerCase();
    if (!lower.startsWith(name)) continue;
    const next = lower.charAt(name.length);
    // A prefix match must stop at a model boundary, not inside a version.
    // "glm-5" is not "glm-5.2": a dot or digit after a known id that itself ends
    // in a digit is a version continuation, so the shorter id does not describe
    // the longer one. A dot stays a valid separator for namespaces such as
    // "zai-org.GLM", which do not end in a digit.
    if (next !== "") {
      const endsInDigit = /[0-9]$/.test(name);
      const versionish = next === "." || /[0-9]/.test(next);
      if (versionish && endsInDigit) continue;
      if (!versionish && !"-_@/:".includes(next)) continue;
    }
    if (best === undefined || name.length > best.length) best = { length: name.length, facts };
  }
  return best?.facts;
}
`;

// Refuse to ship an empty table. Getting the arguments wrong used to write a
// valid but empty registry, which silently turns every model back into the 128k
// default — a worse outcome than a script that fails loudly.
if (rows.length === 0) {
  console.error(
    "拒绝写入空注册表：一个模型都没有解析到。\n" +
      "用法：node scripts/build-model-registry.mjs <开放注册表.json> <实测.json> [更多实测.json] [--only <模型id.json>]",
  );
  process.exit(1);
}

await writeFile(OUT, file, "utf8");
console.log(`wrote ${rows.length} entries (${fromMeasurement} measured, ${fromOpen} open) to lib/model-registry.js`);
