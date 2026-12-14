/**
 * `/sub2api` — the account's state without opening the panel.
 *
 * Every answer is ONE line. The host renders a command result as a single compact row and
 * collapses the newlines inside it, so a multi-line answer arrives as one run-on sentence that
 * gets cut off mid-word: `余额 ¥0.00 · 1 个模型可选 · 密钥 sk-fak…Oodp 账号 cmd@example.com 余额 ¥0.00 密…`.
 * There is no way to opt out of that rendering, so the format follows it.
 *
 * A command runs on the host and answers with text, so it works in the
 * terminal client too, where the settings page has no surface.
 * @module dsh-sub2api/commands
 */

import { maskSecret } from "./util.js";

/**
 * One line, because the host renders a command result as a single compact row and truncates
 * whatever does not fit. A multi-line help used to arrive as
 * 「用法：/sub2api [status|models|models all|balance|recharge] status 账号、密钥… mod…」 —
 * the ellipsis fell in the middle of the second verb.
 */
const HELP = "用法 /sub2api [status|models|balance|recharge] · 界面版在 设置 → dsh-sub2api";

/**
 * @param {object} deps
 * @param {import("./sub2api/api.js").Sub2ApiApi} deps.api
 * @param {import("./sub2api/session.js").SessionStore} deps.session
 * @param {import("./sub2api/catalog.js").ModelCatalog} deps.catalog
 * @param {() => any} deps.cfg
 * @returns {{name: string, description: string, input: {hint: string}, handler: Function}}
 */
export function commandDefinition(deps) {
  return {
    name: "sub2api",
    description: "dsh-sub2api 中转站：账号、密钥、余额与可用模型",
    input: { hint: "[status|models|models all|balance|recharge]" },
    handler: async (invocation) => {
      const verb = String(invocation?.rawInput ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      try {
        if (verb === "help" || verb === "-h" || verb === "--help") {
          return { kind: "success", text: HELP };
        }
        if (verb === "recharge") return { kind: "success", text: await rechargeText(deps) };
        if (verb === "models") {
          const rest = String(invocation?.rawInput ?? "").trim().split(/\s+/).slice(1);
          return { kind: "success", text: await modelsText(deps, rest.includes("all")) };
        }
        if (verb === "balance") return { kind: "success", text: await balanceText(deps) };
        return { kind: "success", text: await statusText(deps) };
      } catch (error) {
        return {
          kind: "error",
          text: `dsh-sub2api：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  };
}

/**
 * Register the command when the host has a command runtime.
 * @param {any} ctx
 * @param {object} deps
 */
export function applyCommands(ctx, deps) {
  const commands = safeGet(ctx, "commands");
  if (commands === undefined || typeof commands.register !== "function") return undefined;
  return commands.register(commandDefinition(deps));
}

async function statusText(deps) {
  const session = await deps.session.read();
  const apiKey = await deps.session.apiKey();
  await deps.catalog.load();

  if (session === undefined) {
    return `尚未登录 dsh-sub2api · 在 设置 → dsh-sub2api 用一个邮箱和密码登录或注册（${deps.cfg().apiBase}）`;
  }

  const token = await deps.session.accessToken().catch(() => undefined);
  const profile = token ? await safe(() => deps.api.profile(token)) : undefined;
  const models = deps.catalog.visible();

  // One line, in the order a reader cares about: how much is left, is anything selectable,
  // which key, which account.
  const bits = [
    `余额 ${money(profile?.balance)}`,
    `${models.length} 个模型可选`,
    `密钥 ${apiKey ? maskSecret(apiKey) : "未创建"}`,
    profile?.email ?? session.email ?? "已登录",
  ];

  const catalogError = deps.catalog.lastError;
  if (catalogError) {
    // The row has one line and the balance is already at the front, so a full paragraph about
    // "top up and it comes back" only pushes the useful part off the edge. Two words is enough.
    const said = String(catalogError.message ?? "");
    const blocked = catalogError.code === "INSUFFICIENT_BALANCE" || /余额不足|insufficient.*balance/i.test(said);
    bits.push(blocked ? "模型目录 待充值" : `模型目录 ${said.slice(0, 22)}`);
  }

  const subscription = token ? await safe(() => deps.api.subscriptionSummary(token)) : undefined;
  const active = subscription?.subscriptions;
  if (Array.isArray(active) && active.length > 0) {
    bits.push(active.map((entry) => `${entry.group_name || "订阅"} 剩余 ${entry.days_remaining ?? "?"} 天`).join("、"));
  }
  return bits.join(" · ");
}

async function balanceText(deps) {
  const token = await deps.session.accessToken();
  const [profile, subscription] = await Promise.all([
    deps.api.profile(token).catch(() => undefined),
    deps.api.subscriptionSummary(token).catch(() => undefined),
  ]);
  const bits = [`余额 ${money(profile?.balance)}`];
  const active = subscription?.subscriptions;
  if (Array.isArray(active) && active.length > 0) {
    for (const entry of active) {
      let bit = `${entry.group_name || "订阅"} 剩余 ${entry.days_remaining ?? "?"} 天`;
      if (entry.daily_progress !== null && entry.daily_progress !== undefined) {
        bit += `（日 ${percent(entry.daily_progress)} 周 ${percent(entry.weekly_progress)} 月 ${percent(entry.monthly_progress)}）`;
      }
      bits.push(bit);
    }
  }
  return bits.join(" · ");
}

/**
 * Say where a capacity figure came from, because they are not equally trustworthy.
 *
 * The gateway reports no `context_length` at all, so a model's window is either
 * measured against this endpoint, taken from the open registry, set in the panel, or
 * a default. Printing all four as a bare "1000k" hands the agent an estimate dressed
 * as a fact, and over-claiming is the direction that breaks a long session.
 * @param {string} [source]
 * @returns {string}
 */
function sourceSuffix(source) {
  // The keys come from resolveContext: config, panel, upstream, registry, known,
  // default. "registry" is the open catalogue's estimate and "known" is what this
  // endpoint was measured at — the distinction the panel already draws.
  if (source === "known") return "（实测）";
  if (source === "registry") return "（参考）";
  if (source === "config" || source === "panel") return "（设置）";
  if (source === "upstream") return "（上游）";
  return "（默认）";
}

/**
 * At most this many models in the slash-command output.
 *
 * A self-hosted gateway can advertise hundreds; printing them all puts a wall of text into
 * the conversation and spends context on a list the picker already shows. Measured with a
 * 500-model catalogue: 501 lines and 14,400 characters.
 */
const MODELS_SHOWN = 50;

async function modelsText(deps, showAll = false) {
  await deps.catalog.load();
  const models = deps.catalog.visible();
  if (models.length === 0) {
    const reason = deps.catalog.lastError?.message;
    return reason
      ? `没有可用模型：${reason}`
      : "没有可用模型。登录后在 设置 → dsh-sub2api 里点「刷新模型」。";
  }
  const shown = showAll ? models : models.slice(0, MODELS_SHOWN);
  const describe = (model) => {
    const bits = [`${Math.round((model.contextWindow ?? 0) / 1000)}k${sourceSuffix(model.contextSource)}`];
    if (model.vision) bits.push("图片");
    return `${model.id} ${bits.join(" · ")}`;
  };
  // Everything on one line, because the host collapses newlines anyway. Short catalogues get
  // every name with its window; long ones get the first few plus the count, since the picker is
  // the place to read a full list.
  const lineFor = (list) => list.map((model) => describe(model)).join("、");
  // `models all` means all of them: the caller asked for the long row on purpose.
  if (showAll || shown.length <= 6) return `共 ${models.length} 个模型：${lineFor(shown)}`;
  const rest = models.length - 6;
  return `共 ${models.length} 个模型：${lineFor(models.slice(0, 6))} 等（还有 ${rest} 个，看选择器或面板）`;
}

async function rechargeText(deps) {
  const session = await deps.session.read();
  const userId = session?.user?.id;
  const token = await deps.session.accessToken().catch(() => undefined);
  if (!session || !token || userId === undefined) {
    return "尚未登录，无法生成充值入口。";
  }
  // An empty payBase means this gateway has no pay centre — a self-hosted one,
  // usually. Building a URL from it throws, so say what is true instead.
  const payBase = deps.cfg().payBase;
  if (typeof payBase !== "string" || payBase === "") {
    return "这个网关没有配置在线充值站点 · 有兑换码可在面板里兑换，否则联系站点管理员充值";
  }
  // The panel opens this in a tab; the command can only hand over the URL.
  const url = new URL(`${payBase}/embedded/sub-recharge`);
  url.searchParams.set("user_id", String(userId));
  url.searchParams.set("token", token);
  url.searchParams.set("ui_mode", "embedded");
  url.searchParams.set("lang", "zh");
  // The link is the answer; the warning about the token rides along on the same row.
  return `充值入口 ${url.toString()} （链接含访问令牌，用完关掉；面板里的「去支付」会替你处理）`;
}

/** Quota is yuan-denominated: one unit equals one yuan on this gateway. */
function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `¥${n.toFixed(2)}` : "—";
}

function percent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${(n * 100).toFixed(0)}%` : "—";
}

async function safe(run) {
  try {
    return await run();
  } catch {
    return undefined;
  }
}

function safeGet(ctx, name) {
  try {
    return ctx?.get?.(name);
  } catch {
    return undefined;
  }
}
