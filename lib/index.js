/**
 * Host entry: compose the provider route, the panel's HTTP surface and the
 * agent-facing tools.
 *
 * Registration order matters. The provider directory entry is what makes the
 * Models page render a card for this namespace; the adapter is what makes the
 * route answer; the routes are what the browser panel talks to. All three are
 * installed inside `ctx.effect` so a reload disposes them together.
 * @module dsh-sub2api
 */

import { API_KEY_REF, BUILTIN_MODEL, PLUGIN_NAME, PROVIDER, SETTINGS_NS } from "./constants.js";
import { readFileSync } from "node:fs";
import { resolveConfig } from "./config.js";
import { Sub2ApiAdapter } from "./adapter.js";
import { makeRoutes } from "./routes.js";
import { Sub2ApiApi } from "./sub2api/api.js";
import { ModelCatalog } from "./sub2api/catalog.js";
import { PanelStore } from "./panel-store.js";
import { applyCommands } from "./commands.js";
import { SessionStore } from "./sub2api/session.js";

export { Config } from "./schema.js";

/** Stable Cordis plugin name. */
export const name = PLUGIN_NAME;

/**
 * Nothing is a hard requirement.
 *
 * The panel is the part a user needs when something is wrong, so it must mount
 * even when the LLM seam is missing or a provider registration is rejected.
 * The provider route is installed later, once `llm` is actually available.
 */
export const inject = [];

/**
 * The running build's version, read from the package next to the module.
 *
 * The panel shows it, because "which version am I looking at" is otherwise
 * unanswerable from a screenshot — and a fix that shipped ten minutes ago is
 * indistinguishable from one that never arrived.
 */
export const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  } catch {
    return "unknown";
  }
})();

/** Order of the announcement section within the tool-guidance band. */
const SECTION_ORDER = 172;

const GUIDANCE =
  "本机已安装 dsh-sub2api 插件：它把 sub2api（sub.svpai.net）中转站接入 DSH。用户在 设置 → dsh-sub2api 用一个邮箱和密码完成登录或注册，插件会自动在该账号下创建名为 dsh 的 API 密钥、写入本机凭据库，并同步上游模型目录，模型随后出现在模型选择器的 dsh-sub2api 分组里。余额、订阅进度与充值入口也在同一面板；充值走 pay.svpai.net，点「去支付」会在新标签页打开。可用命令 /sub2api 查看状态。用户提到「sub2api / 中转站 / 我的网关 / 余额充值」时即指本插件。";

/**
 * Mount the provider, panel routes and tools.
 * @param {any} ctx host context
 * @param {any} rawConfig configuration row from the composition patch
 */
export function apply(ctx, rawConfig = {}) {
  const logger = {
    info: (message) => safeLog(ctx, "info", message),
    warn: (message) => safeLog(ctx, "warn", message),
  };

  /** Read the configuration fresh: the settings page may rewrite it in place. */
  const cfg = () => resolveConfig(rawConfig, profileName());

  const api = new Sub2ApiApi({
    apiBase: () => cfg().apiBase,
    timeoutMs: () => cfg().requestTimeoutMs,
  });

/**
 * The profile this instance is running as, when the host says.
 *
 * `profileContext` is provided by the host at boot; tests and tooling do not have it,
 * which is why every use is optional and falls back to the shared, unscoped names.
 * @returns {string | undefined}
 */
function profileName() {
  const context = optional(ctx, "profileContext");
  const name = context?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

  const session = new SessionStore({
    credentials: () => optional(ctx, "credentials"),
    api,
    // Both are scoped to the running profile: the credential store is one file shared by
    // every profile on the machine, so a fixed name made a second profile wear the first
    // one's account and sign-out propagate across profiles. resolveConfig knows the
    // profile, so the reference it returns is already the scoped one.
    apiKeyEnv: () => cfg().apiKeyEnv,
    // The reference a pre-0.16.22 install used. Read-only: it is adopted, never deleted,
    // because another profile may still depend on it.
    legacyKeyEnv: () => (cfg().apiKeyEnv === API_KEY_REF ? undefined : API_KEY_REF),
    keyName: () => cfg().keyName,
    listKeys: (token) => api.listKeys(token).then((listed) => listed?.items ?? []),
    profile: profileName,
    logger,
  });

  /** Panel-owned state: the model allowlist and per-model capacity fixes. */
  const panel = new PanelStore({
    path: () => cfg().panelPath,
    legacyPath: () => cfg().selectionPath,
    // Only meaningful when the panel path is scoped to a profile and differs from it.
    sharedPath: () => {
      const shared = cfg().sharedPanelPath;
      return shared === cfg().panelPath ? undefined : shared;
    },
    logger,
  });

  /**
   * Tell the host the catalog changed.
   *
   * The model picker rebuilds itself from `llm/adapters-updated` (and the
   * credential events), not from our HTTP routes. Without this a session that
   * opened before the first sync keeps showing an empty provider until the page
   * is reloaded. `replace()` on the registration handle is the documented way
   * to publish that event.
   */
  const announceCatalog = () => {
    try {
      adapterHandle?.replace?.([PROVIDER]);
    } catch {
      // A disposed registration is not an error worth failing a refresh over.
    }
  };

  const catalog = new ModelCatalog({
    api,
    cachePath: () => cfg().modelsCachePath,
    visibleModels: () => cfg().visibleModels,
    selection: () => panel.visible(),
    contextOverride: (id) => panel.contextOverride(id),
    // Whether that override came from the 测量 button or from typing a number.
    measuredContext: (id) => panel.contextMeasured(id),
    contextWindow: () => cfg().contextWindow,
    defaultContextWindow: () => cfg().defaultContextWindow,
    reasoningModels: () => cfg().reasoningModels,
    defaultReasoningEffort: () => cfg().defaultReasoningEffort,
    apiKey: () => session.apiKey(),
    // A self-hosted gateway need not serve the built-in model at all; an
    // operator who knows it does not can turn the fallback off entirely.
    builtinModel: () => cfg().builtinModel,
    apiBase: () => cfg().apiBase,
    logger,
  });

  // Last balance the panel saw. The gateway rejects a request when
  // `balance - inflight < estimate`, which arrives as the *same*
  // INSUFFICIENT_BALANCE code a genuinely empty account produces. Telling the
  // two apart needs this number, and the adapter cannot poll for it mid-stream —
  // so the status route records what it read and the message reads it here.
  /** @type {{value?: number}} */
  const lastBalance = {};

  // `@deepseek-ai/dsh-llm` is a required peer of this package and `adapter.js` imports it
  // statically, so by the time this module runs the class is always present. The optional
  // guard that used to sit here described a decoupling the module graph does not have: a
  // missing host package fails the whole plugin load, before `apply` is reached.
  const adapter = new Sub2ApiAdapter({
    ctx,
    catalog,
    apiBase: () => cfg().apiBase,
    apiKeyEnv: () => cfg().apiKeyEnv,
    // The transport prefers the host's credential service; this is the
    // fallback when that service is not reachable from the adapter.
    session: () => session,
    timeoutMs: () => cfg().requestTimeoutMs,
    idleTimeoutMs: () => cfg().streamIdleTimeoutMs,
    transportRetries: () => cfg().retries,
    balance: () => lastBalance.value,
    logger,
  });

  const deps = { api, session, catalog, adapter, cfg, logger, lastBalance };

  // 1) Provider directory + adapter, installed once the LLM seam exists.
  //
  //    This is deliberately a nested injection rather than a top-level
  //    `inject`: a rejected registration (a duplicate route from a second
  //    install, an older host without the directory API) must not take the
  //    panel down with it. Without the panel the user cannot even see why.
  //    Note the scope: it keeps a *registration* failure away from the panel, not a missing
  //    host package — that fails the whole module load, which the host reports by itself.
  /** @type {{replace?: (providers: string[]) => void} | undefined} */
  let adapterHandle;
  const mountProvider = (llmCtx) => {
    llmCtx.effect(() => {
      try {
        const providers = llmCtx.llm.registerConfigurableProviders([
          {
            provider: PROVIDER,
            displayName: "dsh-sub2api",
            settingsNs: SETTINGS_NS,
            settingsPath: [],
          },
        ]);
        const adapters = llmCtx.llm.registerAdapter([PROVIDER], adapter);
        adapterHandle = adapters;
        return () => {
          adapterHandle = undefined;
          adapters?.();
          providers?.();
        };
      } catch (error) {
        logger.warn(
          `[sub2api] provider 注册失败，面板仍可用：${error instanceof Error ? error.message : error}`,
        );
        return () => {};
      }
    }, "sub2api: provider");
  };

  // `ctx.inject` is the modern way to wait for a service; older hosts only have
  // `ctx.get`, and a missing method here would abort apply and take the panel
  // down with it.
  if (typeof ctx.inject === "function") {
    ctx.inject(["llm"], mountProvider);
  } else if (optional(ctx, "llm") !== undefined) {
    mountProvider(ctx);
  } else {
    logger.warn("[sub2api] 宿主没有 llm 服务，provider 未注册（面板仍可用）");
  }

  // 2) Model discovery for the Models page's probe button.
  const mountDiscovery = (llmCtx) => llmCtx.effect(() => {
    if (typeof llmCtx.llm.registerModelDiscovery !== "function") return () => {};
    const dispose = llmCtx.llm.registerModelDiscovery(SETTINGS_NS, async (request, signal) => {
      // A draft probe carries its own one-shot key and endpoint; a configured
      // route falls back to the stored credential and this plugin's apiBase.
      const key = request?.apiKey ?? (await session.apiKey());
      if (!key) return [];
      const payload = await api.gatewayModels(key, signal, request?.baseURL);
      const { normalizeModels } = await import("./sub2api/catalog.js");
      return normalizeModels(payload).map((model) => ({
        id: model.id,
        ...(model.name === undefined ? {} : { name: model.name }),
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
        ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
        ...(model.vision === true ? { inputModalities: ["text", "image"] } : {}),
      }));
    });
    return () => dispose?.();
  }, "sub2api: discovery");

  if (typeof ctx.inject === "function") ctx.inject(["llm"], mountDiscovery);
  else if (optional(ctx, "llm") !== undefined) mountDiscovery(ctx);

  // 2.4) Keep the catalogue and its availability fresh in the background.
  //
  //      The gateway's model list changes when the operator adds or removes an
  //      upstream, and models go down and come back. Neither is something a
  //      user should have to notice, let alone click: the picker is rebuilt
  //      quietly and the announcement event makes it live.
  ctx.effect(() => {
    /** One sweep in flight at a time; a slow gateway must not stack them. */
    let busy = false;
    let stopped = false;
    // Declared before `tick` reads them: `let` bindings sit in a temporal dead
    // zone until their declaration runs, and `tick` closes over both.
    let lastHealthAt = 0;
    let lastBrokenCount = -1;

    const tick = async () => {
      if (busy || stopped) return;
      const key = await session.apiKey().catch(() => undefined);
      if (key === undefined) return;

      busy = true;
      try {
        // Refresh only when the catalogue is stale, so an idle session does not
        // re-fetch the list every couple of minutes for nothing.
        if (catalog.stale) {
          const before = catalog.models.map((model) => model.id).join(",");
          await catalog.refresh(key);
          const after = catalog.models.map((model) => model.id).join(",");
          if (before !== after) {
            logger.info(`[sub2api] 模型目录已更新：${catalog.models.length} 个`);
            announceCatalog?.();
          }
        }
        // Availability is checked less often: it costs one token per model.
        if (Date.now() - lastHealthAt > 15 * 60_000) {
          lastHealthAt = Date.now();
          const broken = await catalog.sweepHealth(key);
          if (broken !== lastBrokenCount) {
            lastBrokenCount = broken;
            logger.info(`[sub2api] ${broken} 个模型当前路由不到`);
            announceCatalog?.();
          }
        }
      } catch (error) {
        logger.warn?.(`[sub2api] 后台同步失败：${error instanceof Error ? error.message : error}`);
      } finally {
        busy = false;
      }
    };

    // First sweep shortly after start so the picker is truthful early, then
    // every five minutes; the work itself is gated by staleness.
    const first = setTimeout(tick, 20_000);
    const timer = setInterval(tick, 5 * 60_000);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, "sub2api: auto-sync");

  // 2.5) Default model for new conversations.
  //
  //      This used to call `agentDefaultModel.saveSelection()` on first start — before the user had
  //      logged in, and writing into the *profile*, which outlives the plugin. Two consequences,
  //      both real: a fresh install silently replaced the user's own default provider, and after an
  //      uninstall every message failed with `no adapter registered for provider "sub2api"` because
  //      the profile still pointed at a provider that no longer existed.
  //
  //      The default now ships in this package's own `cordis.patch.yml`, so it applies exactly while
  //      the bundle is installed and disappears with it. What remains here is the one case a patch
  //      cannot express: point the host at this provider when nothing else claims the selection.
  /**
   * The host's `agentDefaultModel` service, captured where it is actually reachable.
   *
   * `optional(ctx, "agentDefaultModel")` returns undefined in this scope — the service only exists
   * inside the `inject` callback — and reading it there was why the "repair a dangling default"
   * step silently did nothing.
   * @type {any}
   */
  let defaultModelService;

  if (typeof ctx.inject === "function") {
    ctx.inject(["agentDefaultModel"], (defaultCtx) => {
      defaultCtx.effect(() => {
        defaultCtx.on?.("dispose", () => { defaultModelService = undefined; });
        let cancelled = false;
        void (async () => {
          try {
            const service =
              typeof defaultCtx.get === "function"
                ? defaultCtx.get("agentDefaultModel")
                : defaultCtx.agentDefaultModel;
            if (service === undefined) return;
            defaultModelService = service;
            const current = typeof service.currentSelection === "function" ? service.currentSelection() : undefined;
            if (current?.provider !== undefined && current.provider !== "") return;
            await service.saveSelection({ provider: PROVIDER, model: BUILTIN_MODEL.id });
            logger.info(`[sub2api] 本机此前没有默认模型，设为 ${PROVIDER}/${BUILTIN_MODEL.id}`);
          } catch (error) {
            logger.warn(
              `[sub2api] 设置默认模型失败（不影响使用）：${error instanceof Error ? error.message : error}`,
            );
          }
        })();
        return () => {
          cancelled = true;
        };
      }, "sub2api: default-model");
    });
  }

  // 3) Browser routes.
  //
  //    `webServer` is registered by another plugin, so at this moment it may not
  //    exist yet: reading it once here is why a correctly installed plugin could
  //    answer 404. `ctx.inject` waits for the service before mounting.
  /**
   * Keep the default model pointing at something that exists.
   *
   * The bundle patch ships `sub2api/deepseek-flash`, which is the built-in placeholder shown to a
   * zero-balance account. As soon as a real catalogue arrives that placeholder is gone — and the
   * selection was left dangling, so the composer showed 「请选择模型」 on a profile with four
   * perfectly good models. Only a selection that is already ours is touched; another provider's
   * choice is never second-guessed.
   */
  const ensureDefaultModelResolvable = async () => {
    try {
      const service = defaultModelService;
      if (service === undefined || typeof service.saveSelection !== "function") return;
      const current = typeof service.currentSelection === "function" ? service.currentSelection() : undefined;
      if (current?.provider !== PROVIDER) return;
      const ids = catalog.visible().map((model) => model.id).filter((id) => typeof id === "string" && id !== "");
      if (ids.length === 0) return;
      if (typeof current.model === "string" && ids.includes(current.model)) return;
      const next = ids.includes(BUILTIN_MODEL.id) ? BUILTIN_MODEL.id : ids[0];
      await service.saveSelection({ provider: PROVIDER, model: next });
      logger.info(`[sub2api] 默认模型 ${current.model ?? "(空)"} 已不在目录里，改指 ${next}`);
    } catch (error) {
      logger.warn(`[sub2api] 校正默认模型失败（不影响使用）：${error instanceof Error ? error.message : error}`);
    }
  };

  const mountRoutes = (webCtx) => webCtx.effect(() => {
    const webServer = webCtx.webServer;
    if (webServer === undefined || typeof webServer.register !== "function") {
      logger.warn("[sub2api] 宿主的 webServer 不可用，面板路由未注册（设置页会显示 404）");
      return () => {};
    }
    const routes = makeRoutes({
      ...deps,
      cfg,
      panel,
      // The listener's own bind address, for the opt-in `strictHost` fence: it is one of
      // the two authorities a request's Host may legitimately name.
      bindHost: () => webServer.host,
      version: VERSION,
      announceCatalog,
      ensureDefaultModel: ensureDefaultModelResolvable,
      refreshCatalog: async (key) => {
        const count = await catalog.refresh(key);
        announceCatalog();
        void ensureDefaultModelResolvable();
        return count;
      },
    });
    const disposers = routes.map((route) => webServer.register(route));
    logger.info(`[sub2api] 面板路由已注册：${routes.length} 条（v${VERSION}）`);
    return () => disposers.forEach((dispose) => dispose?.());
  }, "sub2api: routes");

  if (typeof ctx.inject === "function") ctx.inject(["webServer"], mountRoutes);
  else if (optional(ctx, "webServer") !== undefined) mountRoutes(ctx);
  else logger.warn("[sub2api] 宿主没有 webServer 服务，面板路由未注册（设置页会显示 404）");

  // 4) Slash command for the terminal surface, where the panel does not exist.
  ctx.effect(() => {
    const dispose = applyCommands(ctx, { api, session, catalog, cfg });
    return () => dispose?.();
  }, "sub2api: command");

  // 5) Agent tools: read-only status so the model can answer "how much is left".
  //    Imported lazily: a deployment without @deepseek-ai/dsh-tools still gets
  //    the provider and the panel, just no tools.
  ctx.effect(() => {
    let cancelled = false;
    let disposers = [];
    void import("./tools.js")
      .then((module) => {
        if (cancelled) return;
        const tools = optional(ctx, "tools");
        if (tools === undefined || typeof tools.register !== "function") return;
        disposers = module
          .buildTools({ api, session, catalog, cfg })
          .map((tool) => tools.register(tool));
      })
      .catch((error) => logger.warn(`[sub2api] 工具未注册：${describe(error)}`));
    return () => {
      cancelled = true;
      disposers.forEach((dispose) => dispose?.());
    };
  }, "sub2api: tools");

  // 6) Warm the catalog so the first picker open is not empty, and read the panel's
  //    sidecar so the allowlist, the per-model corrections and the id of the key this
  //    plugin created are in force from the first request.
  //
  //    The panel state used to be read only inside the `agentDefaultModel` step below. On
  //    a host without that service nothing ever loaded it, so after a restart the saved
  //    allowlist was ignored (every model shown) and `managedKeyId()` was undefined — which
  //    also disabled the "only delete keys we created" rule, leaving orphaned keys behind
  //    on every upgrade. Loading it once here fixes both, independently of that service.
  ctx.effect(() => {
    void panel.load().catch(() => {});
    void catalog.load().then(() => catalog.ensureFresh()).catch(() => {});
    return () => {};
  }, "sub2api: warm");

  // 7) Agent guidance, so the model knows the panel exists.
  ctx.effect(() => {
    if (cfg().announceToAgent !== true) return () => {};
    const systemPrompt = optional(ctx, "systemPrompt");
    if (systemPrompt === undefined || typeof systemPrompt.section !== "function") return () => {};
    return systemPrompt.section({
      name: "plugin:sub2api",
      order: SECTION_ORDER,
      text: GUIDANCE,
    });
  }, "sub2api: guidance");
}

/** A short message for a failed dynamic import. */
function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Read an optional host service without letting its absence throw. */
function optional(ctx, serviceName) {
  try {
    return ctx.get?.(serviceName);
  } catch {
    return undefined;
  }
}

/** Log through the host logger when it exists, and never let logging break a mount. */
function safeLog(ctx, level, message) {
  try {
    const logger = ctx.logger;
    if (typeof logger?.[level] === "function") logger[level](message);
    else if (level === "warn") console.warn(message);
  } catch {
    // A logger failure must not affect the plugin.
  }
}
