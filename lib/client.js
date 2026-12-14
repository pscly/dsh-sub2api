/**
 * dsh-sub2api browser UI — DSH-native precision console.
 *
 * Design contract:
 * - THESIS: Replace 5 flat stacked accordions and double-nested model folding
 *   with a unified DSH-native account console (Hero status bar + 5-tab
 *   segmented workspace) so models, top-up, key/account, feedback, and diagnostics
 *   are each one click away inside DSH's 564px settings column.
 * - OWN-WORLD: Inherits DSH's bluish-neutral surface hierarchy
 *   (--dsw-alias-bg-layer-1/2 + --dsw-alias-bg-module-platform) and DeepSeek
 *   cobalt focus/selection accent across Light and Dark themes, paired with
 *   --ds-font-family-code, tabular numerals, uniform 1.5px stroke icons, and a
 *   locked radius scale (14px containers, 12px inset panels/tiles, 8px inputs
 *   & buttons, 6px micro-tags).
 * - SURFACES: Settings panel (authenticated console, login/register view,
 *   shaped skeleton, host-missing recovery), custom settings nav rail icon,
 *   composer balance badge, empty-chat login/zero-balance nudge (jumps right
 *   to Settings), and opt-in sidebar quota card.
 */
window.__ModuleLoader__.load({
  id: "dsh-sub2api",
  factory: (require) => {
    const react = require("react");
    var module = { exports: {} };
    var exports = module.exports;
    const h = react.createElement;
    const { Component, useCallback, useEffect, useMemo, useRef, useState } = react;

    // ---------------------------------------------------------------- api

    const PREFIX = "/api/sub2api";
    const PROVIDER_ID = "sub2api";
    const SECTION_ID = "sub2api";
    const SECTION_LABEL = "dsh-sub2api";

    class ApiError extends Error {
      constructor(message, code) {
        super(message);
        this.code = code;
      }
    }

    /**
     * Default deadline for one panel request.
     *
     * The browser had none: a route that never answered left the button spinning with no
     * way out but a page reload, and the 45-second poll could pile up behind it. The host
     * gives up on its own after requestTimeoutMs, but that can be five minutes.
     */
    const CALL_TIMEOUT_MS = 45000;

    async function call(path, options) {
      const init = { method: options?.method ?? "GET", headers: {} };
      if (options?.body !== undefined) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      // Long operations pass their own deadline; everything else gets the default.
      const limit = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : CALL_TIMEOUT_MS;
      const controller = typeof AbortController === "function" ? new AbortController() : undefined;
      let timer;
      if (controller !== undefined) {
        init.signal = controller.signal;
        timer = setTimeout(() => controller.abort(), limit);
      }
      let response;
      try {
        response = await fetch(PREFIX + path, init);
      } catch (error) {
        const aborted = controller !== undefined && controller.signal.aborted;
        throw new ApiError(
          aborted
            ? "等太久了，已放弃这次请求。网关可能很慢或卡住了；稍后重试，如果总是这样，可以调大插件配置里的 requestTimeoutMs。"
            : "网络请求失败：" + String(error && error.message ? error.message : error),
          aborted ? "client_timeout" : undefined,
        );
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        // A 404 here means the host half of the plugin never mounted: the
        // browser bundle loads independently, so the panel renders while every
        // route is missing. Say that instead of "响应不是 JSON".
        if (response.status === 404) {
          throw new ApiError(
            "插件后端没有加载：/api/sub2api 返回 404。请确认插件已启用，然后重启 DSH。",
            "host_missing",
          );
        }
        throw new ApiError(
          "HTTP " + response.status + "：响应不是 JSON（可能是网关或代理返回了错误页）",
          "not_json",
        );
      }
      if (!payload || payload.ok !== true) {
        throw new ApiError(
          payload && payload.error ? payload.error : "HTTP " + response.status,
          payload && payload.code,
        );
      }
      return payload.data;
    }

    function currentTheme() {
      if (typeof document === "undefined" || !document.body) return "light";
      return document.body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
    }

    function hostLabel(url) {
      if (typeof url !== "string" || url.trim() === "") return "";
      try {
        return new URL(url).host;
      } catch {
        return url.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      }
    }

    // -------------------------------------------------------------- store

    /**
     * One shared view of the account, polled once.
     *
     * The panel, balance badge, login nudge, and optional sidebar card mount in
     * different slots; sharing one store guarantees they never disagree or
     * duplicate `/status` polling.
     */
    const statusStore = {
      state: null,
      error: "",
      inflight: null,
      timer: null,
      listeners: new Set(),

      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },

      emit() {
        for (const fn of [...this.listeners]) {
          try { fn(); } catch { /* a broken subscriber must not stop the others */ }
        }
      },

      /** Read the account, sharing one request between concurrent callers. */
      async refresh() {
        if (this.inflight) return this.inflight;
        this.inflight = (async () => {
          try {
            this.state = await call("/status");
            this.error = "";
          } catch (e) {
            this.error = e instanceof Error ? e.message : String(e);
          } finally {
            this.inflight = null;
            this.emit();
          }
        })();
        return this.inflight;
      },

      /** Refresh on a slow cadence while any surface is mounted and visible. */
      startPolling() {
        if (this.timer !== null) return;
        this.timer = setInterval(() => {
          if (typeof document === "undefined" || document.visibilityState !== "hidden") {
            this.refresh();
          }
        }, 45000);
      },

      stopPolling() {
        if (this.timer === null) return;
        clearInterval(this.timer);
        this.timer = null;
      },

      /** Apply a response the caller already has, so the UI updates instantly. */
      accept(next) {
        if (next === undefined) return;
        this.state = next;
        this.error = "";
        this.emit();
      },
    };

    function useStatus() {
      const [snapshot, setSnapshot] = useState(() => ({
        state: statusStore.state,
        error: statusStore.error,
      }));

      useEffect(() => {
        const unsubscribe = statusStore.subscribe(() => {
          setSnapshot({ state: statusStore.state, error: statusStore.error });
        });
        statusStore.refresh();
        statusStore.startPolling();
        return () => {
          unsubscribe();
          if (statusStore.listeners.size === 0) statusStore.stopPolling();
        };
      }, []);

      return snapshot;
    }

    // --------------------------------------------------- host navigation

    let hostCtx = null;
    let hostSlots = null;
    const tabIntent = {
      pending: null,
      listeners: new Set(),
      request(tab) {
        this.pending = tab;
        for (const fn of [...this.listeners]) {
          try { fn(tab); } catch { /* ignore */ }
        }
      },
      consume() {
        const next = this.pending;
        this.pending = null;
        return next;
      },
      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },
    };

    /**
     * Open DSH Settings directly on the `dsh-sub2api` section.
     *
     * Uses the settings shell's published `sidebar.settings` store seat first,
     * falling back to the stable dialog trigger attribute for older hosts.
     * Never throws; returns `false` when no navigation route is available so
     * callers can surface an inline hint instead of failing silently.
     */
    function openPluginSettings(preferredTab) {
      if (preferredTab) tabIntent.request(preferredTab);

      // Route 1: DSH's published settings shell store seat.
      try {
        if (hostSlots && typeof hostSlots.entries === "function") {
          const seat = hostSlots.entries("sidebar.settings")?.[0]?.store;
          if (seat && typeof seat.create === "function") {
            const instance = seat.create();
            if (typeof instance?.actions?.openSection === "function") {
              instance.actions.openSection(SECTION_ID);
              return true;
            }
            if (typeof instance?.actions?.open === "function") {
              instance.actions.open();
              return true;
            }
          }
        }
      } catch {
        // Fall through to DOM route.
      }

      // Route 2: Fallback DOM trigger for hosts without the store seat.
      try {
        if (typeof document === "undefined") return false;
        const clickSectionRow = () => {
          const panel = document.querySelector('[data-shortcut-modal="settings"]');
          if (!panel) return false;
          const btn = Array.from(panel.querySelectorAll("button")).find(
            (el) => (el.textContent || "").trim() === SECTION_LABEL,
          );
          if (btn) {
            btn.click();
            return true;
          }
          return false;
        };

        if (clickSectionRow()) return true;

        const trigger = Array.from(
          document.querySelectorAll('button[aria-haspopup="dialog"][aria-expanded]'),
        ).find((btn) => btn.getAttribute("aria-expanded") !== "true");
        if (!trigger) return false;

        trigger.click();
        const delays = [0, 60, 140, 260];
        let done = false;
        for (const delay of delays) {
          setTimeout(() => {
            if (!done && clickSectionRow()) done = true;
          }, delay);
        }
        return true;
      } catch {
        return false;
      }
    }

    // -------------------------------------------------------------- toast

    const toastStore = {
      items: [],
      nextId: 1,
      listeners: new Set(),
      push(text, tone = "ok") {
        const item = { id: this.nextId++, text, tone };
        this.items = [...this.items.slice(-2), item];
        this.emit();
        setTimeout(() => this.dismiss(item.id), 2800);
      },
      dismiss(id) {
        this.items = this.items.filter((item) => item.id !== id);
        this.emit();
      },
      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },
      emit() {
        for (const fn of [...this.listeners]) {
          try { fn(); } catch { /* ignore */ }
        }
      },
    };

    function useToasts() {
      const [items, setItems] = useState(toastStore.items);
      useEffect(() => toastStore.subscribe(() => setItems(toastStore.items)), []);
      return items;
    }

    // --------------------------------------------------- section / tab state

    /**
     * Kept for backward compatibility with `test/client-load.mjs` and any
     * consumer inspecting persisted layout state.
     */
    const OPEN_KEY = "dsh-sub2api:sections";
    const DEFAULT_OPEN = { models: true, recharge: false, account: false, key: false, diagnose: false };

    function readOpenSections() {
      try {
        const raw = window.localStorage.getItem(OPEN_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === "object" ? { ...DEFAULT_OPEN, ...parsed } : DEFAULT_OPEN;
      } catch {
        return DEFAULT_OPEN;
      }
    }

    const TAB_KEY = "dsh-sub2api:tab";
    const VALID_TABS = ["models", "recharge", "account", "feedback", "diagnose"];

    function readActiveTab() {
      try {
        const raw = window.localStorage.getItem(TAB_KEY);
        return VALID_TABS.includes(raw) ? raw : "models";
      } catch {
        return "models";
      }
    }

    const DISMISSED_ANN_KEY = "dsh-sub2api:dismissed-ann";

    function readDismissedAnn() {
      try {
        return window.localStorage.getItem(DISMISSED_ANN_KEY) || "";
      } catch {
        return "";
      }
    }

    // --------------------------------------------- active session provider

    function injectModelDirectory(sessionId) {
      try {
        const md = typeof hostCtx?.get === "function"
          ? hostCtx.get("modelDirectories")
          : hostCtx?.modelDirectories;
        if (md && typeof md.directoryFor === "function" && sessionId !== undefined) {
          const dir = md.directoryFor(sessionId);
          if (dir && dir.store) return { sessionId, directory: dir.store };
        }
      } catch {
        // Session scope or modelDirectories service unavailable: fall back to useProjection.
      }
      return sessionId !== undefined ? { sessionId } : {};
    }

    /**
     * Resolve which provider the current conversation session is pointed at.
     *
     * Precedence matches DSH's composer model picker:
     * 1. `directory.pending` (optimistic selection the user just clicked)
     * 2. `projection.next ?? projection.lastUsed` (durable session selection)
     * 3. `directory.current` (resolved default model for brand-new blank sessions)
     */
    function resolveActiveProvider(projection, dirState) {
      const candidate =
        dirState?.pending?.provider
        ?? projection?.next?.provider
        ?? projection?.lastUsed?.provider
        ?? dirState?.current?.provider;
      return typeof candidate === "string" && candidate !== "" ? candidate : undefined;
    }

    /**
     * Gate conversation-scoped chrome (BalanceBadge / LoginNudge) to sessions
     * actually using a `sub2api` model.
     *
     * Returns `true` only when the active provider is `sub2api` (or when
     * mounted outside a DSH session host that provides neither `directory` nor
     * `useProjection`).
     */
    function useIsSub2ApiSession(props) {
      const directory = props?.directory;
      const useProjection = typeof props?.useProjection === "function" ? props.useProjection : null;
      const projection = useProjection ? useProjection("modelSelection") : undefined;

      const [dirState, setDirState] = useState(
        directory && typeof directory.getSnapshot === "function" ? directory.getSnapshot() : null,
      );

      useEffect(() => {
        if (!directory || typeof directory.subscribe !== "function") {
          setDirState(null);
          return undefined;
        }
        if (typeof directory.getSnapshot === "function") {
          setDirState(directory.getSnapshot());
        }
        return directory.subscribe(() => {
          if (typeof directory.getSnapshot === "function") {
            setDirState(directory.getSnapshot());
          }
        });
      }, [directory]);

      const hasSessionSignal = Boolean(directory || useProjection);
      if (!hasSessionSignal) return true;
      return resolveActiveProvider(projection, dirState) === PROVIDER_ID;
    }

    // -------------------------------------------------------------- styles

    const STYLE_ID = "sub2api-styles-v2";

    /**
     * Scoped DSH-native stylesheet.
     *
     * Every surface and ink color binds to DSH's `--dsw-alias-*` tokens so
     * Light and Dark modes stay cohesive. Notice `--dsw-alias-bg-module-platform`
     * is DSH's real inset grey (#f5f6f7 light / #353638 dark), unlike
     * `--dsw-alias-bg-layer-2` which resolves to pure white in light mode.
     */
    const STYLES_CSS = `
[data-sub2api] {
  /* Core inks & surfaces (Light default, inherits DSH tokens) */
  --s2a-ink: var(--dsw-alias-label-primary, #0f1115);
  --s2a-ink-2: var(--dsw-alias-label-secondary, #4b525c);
  --s2a-ink-3: color-mix(in srgb, var(--dsw-alias-label-tertiary, #646b76) 86%, var(--s2a-ink));
  --s2a-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --s2a-inset: var(--dsw-alias-bg-module-platform, #f4f5f7);
  --s2a-chip-bg: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.07));
  --s2a-border-1: var(--dsw-alias-border-l1, rgba(15, 17, 21, 0.06));
  --s2a-border-2: var(--dsw-alias-border-l2, rgba(15, 17, 21, 0.10));
  --s2a-border-3: var(--dsw-alias-border-l3, rgba(15, 17, 21, 0.15));
  --s2a-border-4: var(--dsw-alias-settings-card-stroke, rgba(15, 17, 21, 0.22));
  --s2a-hover: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
  --s2a-hover-solid: var(--dsw-alias-interactive-bg-hover-solid, #eff2f5);
  --s2a-disabled-bg: color-mix(in srgb, var(--s2a-inset) 70%, var(--s2a-surface));
  --s2a-disabled-ink: var(--s2a-ink-3);
  --s2a-tab-active: var(--s2a-surface);
  --s2a-primary-bg: var(--dsw-alias-button-primary-fill, #0f1115);
  --s2a-primary-hover: var(--dsw-alias-button-primary-hover, #2c313a);
  --s2a-primary-fg: var(--dsw-alias-label-primary-foreground, #ffffff);

  /* Semantic accents: raw tone for indicators/borders, -ink for AA text */
  --s2a-accent: var(--dsw-alias-state-business-primary, #3b6de0);
  --s2a-accent-ink: color-mix(in srgb, var(--s2a-accent) 84%, var(--s2a-ink));
  --s2a-accent-soft: color-mix(in srgb, var(--s2a-accent) 10%, transparent);
  --s2a-accent-border: color-mix(in srgb, var(--s2a-accent) 32%, transparent);
  --s2a-ok: var(--dsw-alias-state-success-primary, #16a34a);
  --s2a-ok-ink: color-mix(in srgb, var(--s2a-ok) 68%, var(--s2a-ink));
  --s2a-ok-soft: color-mix(in srgb, var(--s2a-ok) 11%, transparent);
  --s2a-ok-border: color-mix(in srgb, var(--s2a-ok) 28%, transparent);
  --s2a-warn: var(--dsw-alias-state-warn-primary, #d97706);
  --s2a-warn-ink: color-mix(in srgb, var(--dsw-alias-state-warn-label, #b45309) 82%, var(--s2a-ink));
  --s2a-warn-soft: color-mix(in srgb, var(--s2a-warn) 11%, transparent);
  --s2a-warn-border: color-mix(in srgb, var(--s2a-warn) 30%, transparent);
  --s2a-bad: var(--dsw-alias-state-error-primary, #dc2626);
  --s2a-bad-ink: color-mix(in srgb, var(--s2a-bad) 86%, var(--s2a-ink));
  --s2a-bad-soft: color-mix(in srgb, var(--s2a-bad) 10%, transparent);
  --s2a-bad-border: color-mix(in srgb, var(--s2a-bad) 28%, transparent);
  --s2a-bad-hover: var(--dsw-alias-interactive-bg-hover-danger, rgba(220, 38, 38, 0.09));

  /* Focus, elevation & geometry scale (4/8 rhythm) */
  --s2a-focus-ring: var(--dsw-focus-ring-color, var(--s2a-accent));
  --s2a-focus-halo: color-mix(in srgb, var(--s2a-focus-ring) 22%, transparent);
  --s2a-shadow-tab: 0 1px 2px rgba(15, 17, 21, 0.08), 0 0 0 1px var(--s2a-border-2);
  --s2a-shadow-toast: 0 8px 24px rgba(15, 17, 21, 0.18);
  --s2a-skeleton: var(--dsw-alias-bg-skeleton, rgba(15, 17, 21, 0.06));
  --s2a-r-lg: 14px;
  --s2a-r-md: 12px;
  --s2a-r-sm: 8px;
  --s2a-r-xs: 6px;
  --s2a-r-pill: 999px;
  --s2a-sp-1: 4px;
  --s2a-sp-2: 8px;
  --s2a-sp-3: 12px;
  --s2a-sp-4: 16px;
  --s2a-sp-5: 20px;
  --s2a-font: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif);
  --s2a-code: var(--ds-font-family-code, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace);
  --s2a-ease: cubic-bezier(0.2, 0.8, 0.2, 1);

  color: var(--s2a-ink);
  font-family: var(--s2a-font);
  -webkit-font-smoothing: antialiased;
}
body[data-ds-dark-theme] [data-sub2api] {
  --s2a-ink: var(--dsw-alias-label-primary, #eef1f6);
  --s2a-ink-2: color-mix(in srgb, var(--dsw-alias-label-secondary, #b2bac6) 86%, var(--s2a-ink));
  --s2a-ink-3: color-mix(in srgb, var(--dsw-alias-label-tertiary, #7c8594) 68%, var(--s2a-ink));
  --s2a-surface: var(--dsw-alias-bg-layer-1, #1a1c22);
  --s2a-inset: var(--dsw-alias-bg-module-platform, #242730);
  --s2a-chip-bg: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08));
  --s2a-border-1: var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.07));
  --s2a-border-2: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
  --s2a-border-3: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.18));
  --s2a-border-4: var(--dsw-alias-settings-card-stroke, rgba(255, 255, 255, 0.28));
  --s2a-hover: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.07));
  --s2a-hover-solid: var(--dsw-alias-interactive-bg-hover-solid, #2d313d);
  --s2a-disabled-bg: color-mix(in srgb, var(--s2a-inset) 78%, var(--s2a-surface));
  --s2a-disabled-ink: var(--s2a-ink-3);
  --s2a-tab-active: color-mix(in srgb, var(--s2a-inset) 88%, var(--s2a-ink));
  --s2a-primary-bg: var(--dsw-alias-button-primary-fill, #eef1f6);
  --s2a-primary-hover: var(--dsw-alias-button-primary-hover, #d8dee8);
  --s2a-primary-fg: var(--dsw-alias-label-primary-foreground, #111318);
  --s2a-accent: var(--dsw-alias-state-business-primary, #5b8ef5);
  --s2a-accent-ink: color-mix(in srgb, var(--s2a-accent) 60%, var(--s2a-ink));
  --s2a-accent-soft: color-mix(in srgb, var(--s2a-accent) 16%, transparent);
  --s2a-accent-border: color-mix(in srgb, var(--s2a-accent) 44%, transparent);
  --s2a-ok: var(--dsw-alias-state-success-primary, #34d399);
  --s2a-ok-ink: color-mix(in srgb, var(--s2a-ok) 68%, var(--s2a-ink));
  --s2a-ok-soft: color-mix(in srgb, var(--s2a-ok) 15%, transparent);
  --s2a-ok-border: color-mix(in srgb, var(--s2a-ok) 36%, transparent);
  --s2a-warn: var(--dsw-alias-state-warn-primary, #f59e0b);
  --s2a-warn-ink: color-mix(in srgb, var(--s2a-warn) 66%, var(--s2a-ink));
  --s2a-warn-soft: color-mix(in srgb, var(--s2a-warn) 16%, transparent);
  --s2a-warn-border: color-mix(in srgb, var(--s2a-warn) 38%, transparent);
  --s2a-bad: var(--dsw-alias-state-error-primary, #f87171);
  --s2a-bad-ink: color-mix(in srgb, var(--s2a-bad) 66%, var(--s2a-ink));
  --s2a-bad-soft: color-mix(in srgb, var(--s2a-bad) 16%, transparent);
  --s2a-bad-border: color-mix(in srgb, var(--s2a-bad) 40%, transparent);
  --s2a-bad-hover: var(--dsw-alias-interactive-bg-hover-danger, rgba(248, 113, 113, 0.16));
  --s2a-focus-ring: var(--dsw-focus-ring-color, #78a8ff);
  --s2a-focus-halo: color-mix(in srgb, var(--s2a-focus-ring) 34%, transparent);
  --s2a-shadow-tab: 0 1px 3px rgba(0, 0, 0, 0.36), 0 0 0 1px var(--s2a-border-2);
  --s2a-shadow-toast: 0 8px 24px rgba(0, 0, 0, 0.45);
  --s2a-skeleton: var(--dsw-alias-bg-skeleton, rgba(255, 255, 255, 0.08));
}
[data-sub2api],
[data-sub2api] *,
[data-sub2api] *::before,
[data-sub2api] *::after {
  box-sizing: border-box;
}
[data-sub2api]:focus-visible,
[data-sub2api] :focus-visible {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: 2px;
}
[data-sub2api] button:focus:not(:focus-visible),
[data-sub2api] a:focus:not(:focus-visible) {
  outline: none;
}

/* ---- Layout shell ---- */
[data-sub2api] .s2a-shell {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-4);
  padding: 2px 0 var(--s2a-sp-5);
  position: relative;
}
[data-sub2api] .s2a-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-3);
  min-height: 28px;
}
[data-sub2api] .s2a-topbar-left {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  min-width: 0;
}
[data-sub2api] .s2a-page-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 22px;
  letter-spacing: -0.015em;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-host-chip {
  display: inline-flex;
  align-items: center;
  max-width: 190px;
  padding: 2px 8px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
  font-family: var(--s2a-code);
  font-size: 11px;
  line-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-sub2api] .s2a-topbar-right {
  display: inline-flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  flex-shrink: 0;
}
[data-sub2api] .s2a-ver {
  font-family: var(--s2a-code);
  font-size: 11px;
  color: var(--s2a-ink-3);
}

/* ---- Buttons ---- */
[data-sub2api] .s2a-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms var(--s2a-ease), border-color 140ms var(--s2a-ease), color 140ms var(--s2a-ease), transform 110ms var(--s2a-ease);
}
[data-sub2api] .s2a-btn-sm {
  height: 32px;
  padding: 0 12px;
  font-size: 12.5px;
  border-radius: var(--s2a-r-sm);
  gap: 6px;
}
[data-sub2api] .s2a-btn-xs {
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  border-radius: var(--s2a-r-xs);
  gap: 4px;
}
[data-sub2api] .s2a-btn-primary {
  border-color: transparent;
  background: var(--s2a-primary-bg);
  color: var(--s2a-primary-fg);
}
[data-sub2api] .s2a-btn-ghost {
  border-color: transparent;
  background: transparent;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-btn-danger {
  border-color: var(--s2a-bad-border);
  background: var(--s2a-bad-soft);
  color: var(--s2a-bad-ink);
}
[data-sub2api] .s2a-btn-danger-ghost {
  border-color: transparent;
  background: transparent;
  color: var(--s2a-ink-2);
}
@media (hover: hover) {
  [data-sub2api] .s2a-btn:not(:disabled):hover {
    background: var(--s2a-hover-solid);
    border-color: var(--s2a-border-4);
  }
  [data-sub2api] .s2a-btn-primary:not(:disabled):hover {
    background: var(--s2a-primary-hover);
    border-color: transparent;
  }
  [data-sub2api] .s2a-btn-ghost:not(:disabled):hover {
    background: var(--s2a-hover);
    border-color: transparent;
    color: var(--s2a-ink);
  }
  [data-sub2api] .s2a-btn-danger:not(:disabled):hover {
    background: color-mix(in srgb, var(--s2a-bad) 18%, transparent);
    border-color: var(--s2a-bad-border);
  }
  [data-sub2api] .s2a-btn-danger-ghost:not(:disabled):hover {
    background: var(--s2a-bad-hover);
    border-color: transparent;
    color: var(--s2a-bad-ink);
  }
}
[data-sub2api] .s2a-btn:not(:disabled):active {
  transform: scale(0.98);
}
[data-sub2api] .s2a-btn:disabled {
  background: var(--s2a-disabled-bg);
  border-color: var(--s2a-border-2);
  color: var(--s2a-disabled-ink);
  cursor: not-allowed;
}
[data-sub2api] .s2a-btn-primary:disabled {
  background: var(--s2a-primary-bg);
  border-color: transparent;
  color: var(--s2a-primary-fg);
  opacity: 0.56;
}
[data-sub2api] .s2a-btn-ghost:disabled,
[data-sub2api] .s2a-btn-danger-ghost:disabled {
  background: transparent;
  border-color: transparent;
  color: var(--s2a-disabled-ink);
}
[data-sub2api] .s2a-btn-danger:disabled {
  background: var(--s2a-bad-soft);
  border-color: var(--s2a-bad-border);
  color: var(--s2a-bad-ink);
  opacity: 0.6;
}

/* ---- Inputs ---- */
[data-sub2api] .s2a-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
[data-sub2api] .s2a-label {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-field-hint {
  font-size: 11.5px;
  line-height: 17px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-field-hint[data-invalid="true"] {
  color: var(--s2a-bad-ink);
}
[data-sub2api] .s2a-input-box {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  height: 36px;
  padding: 0 10px 0 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  transition: border-color 140ms var(--s2a-ease), box-shadow 140ms var(--s2a-ease);
}
[data-sub2api] .s2a-input-box-sm {
  height: 32px;
  border-radius: var(--s2a-r-sm);
  padding: 0 8px 0 10px;
}
[data-sub2api] .s2a-input-box:focus-within {
  border-color: var(--s2a-focus-ring);
  box-shadow: 0 0 0 3px var(--s2a-focus-halo);
}
[data-sub2api] .s2a-input-box[data-invalid="true"] {
  border-color: var(--s2a-bad);
}
[data-sub2api] .s2a-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 13px;
}
[data-sub2api] .s2a-input:focus-visible {
  outline: none;
}
[data-sub2api] .s2a-input::placeholder,
[data-sub2api] .s2a-textarea::placeholder {
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-textarea {
  width: 100%;
  min-height: 120px;
  padding: 10px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
  transition: border-color 140ms var(--s2a-ease), box-shadow 140ms var(--s2a-ease);
}
[data-sub2api] .s2a-textarea:focus-visible {
  outline: none;
  border-color: var(--s2a-focus-ring);
  box-shadow: 0 0 0 3px var(--s2a-focus-halo);
}
[data-sub2api] .s2a-input-adorn {
  display: inline-flex;
  align-items: center;
  color: var(--s2a-ink-3);
  font-size: 13px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--s2a-r-xs);
  background: transparent;
  color: var(--s2a-ink-3);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms ease, color 120ms ease;
}
@media (hover: hover) {
  [data-sub2api] .s2a-icon-btn:hover {
    background: var(--s2a-hover);
    color: var(--s2a-ink);
  }
}

/* ---- Alerts ---- */
[data-sub2api] .s2a-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--s2a-r-md);
  font-size: 12.5px;
  line-height: 18.5px;
}
[data-sub2api] .s2a-alert-icon {
  display: inline-flex;
  flex-shrink: 0;
  margin-top: 2px;
}
[data-sub2api] .s2a-alert-body {
  flex: 1;
  min-width: 0;
}
[data-sub2api] .s2a-alert-title {
  font-weight: 600;
  margin-bottom: 2px;
}
[data-sub2api] .s2a-alert-error {
  background: var(--s2a-bad-soft);
  color: var(--s2a-bad-ink);
  border: 1px solid var(--s2a-bad-border);
}
[data-sub2api] .s2a-alert-warn {
  background: var(--s2a-warn-soft);
  color: var(--s2a-warn-ink);
  border: 1px solid var(--s2a-warn-border);
}
[data-sub2api] .s2a-alert-info {
  background: var(--s2a-accent-soft);
  color: var(--s2a-ink);
  border: 1px solid var(--s2a-accent-border);
}
[data-sub2api] .s2a-alert-info .s2a-alert-icon,
[data-sub2api] .s2a-alert-info .s2a-alert-title {
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-alert-ok {
  background: var(--s2a-ok-soft);
  color: var(--s2a-ok-ink);
  border: 1px solid var(--s2a-ok-border);
}

/* ---- Hero account summary ---- */
[data-sub2api] .s2a-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-4);
  padding: var(--s2a-sp-4);
  border-radius: var(--s2a-r-lg);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-hero[data-state="empty"] {
  border-color: var(--s2a-bad-border);
}
[data-sub2api] .s2a-hero-id {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-1);
  min-width: 0;
}
[data-sub2api] .s2a-hero-email-row {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  min-width: 0;
}
[data-sub2api] .s2a-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--s2a-r-pill);
  flex-shrink: 0;
}
[data-sub2api] .s2a-hero-email {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--s2a-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-sub2api] .s2a-hero-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-meta-sep {
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-hero-right {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-3);
  flex-shrink: 0;
}
[data-sub2api] .s2a-balance-block {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
[data-sub2api] .s2a-balance-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  line-height: 16px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-balance-refresh {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--s2a-ink-3);
  cursor: pointer;
  border-radius: var(--s2a-r-xs);
  transition: color 120ms ease, background-color 120ms ease;
}
@media (hover: hover) {
  [data-sub2api] .s2a-balance-refresh:not(:disabled):hover {
    color: var(--s2a-ink);
    background: var(--s2a-chip-bg);
  }
}
[data-sub2api] .s2a-balance-refresh:disabled {
  color: var(--s2a-disabled-ink);
  opacity: 0.65;
  cursor: default;
}
[data-sub2api] .s2a-inline-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-note {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-balance-val {
  display: inline-flex;
  align-items: baseline;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.025em;
  line-height: 28px;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-balance-cur {
  font-size: 14px;
  font-weight: 500;
  margin-right: 1px;
  opacity: 0.8;
}
[data-sub2api] .s2a-balance-int {
  font-size: 24px;
}
[data-sub2api] .s2a-balance-dec {
  font-size: 15px;
  opacity: 0.82;
}

/* ---- Segmented navigation ---- */
[data-sub2api] .s2a-tabs {
  display: flex;
  align-items: stretch;
  gap: var(--s2a-sp-1);
  padding: var(--s2a-sp-1);
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
}
[data-sub2api] .s2a-tab {
  flex: 1 1 0;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  padding: 0 8px;
  border: none;
  border-radius: var(--s2a-r-sm);
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  position: relative;
  transition: background 140ms var(--s2a-ease), color 140ms var(--s2a-ease), box-shadow 140ms var(--s2a-ease);
}
[data-sub2api] .s2a-tab:focus-visible {
  z-index: 1;
  outline-offset: -1px;
}
@media (hover: hover) {
  [data-sub2api] .s2a-tab:not([aria-selected="true"]):hover {
    color: var(--s2a-ink);
    background: color-mix(in srgb, var(--s2a-surface) 55%, transparent);
  }
}
[data-sub2api] .s2a-tab[aria-selected="true"] {
  background: var(--s2a-tab-active);
  color: var(--s2a-ink);
  box-shadow: var(--s2a-shadow-tab);
}
[data-sub2api] .s2a-tab-count {
  padding: 0 5px;
  min-width: 18px;
  height: 17px;
  border-radius: var(--s2a-r-pill);
  background: var(--s2a-chip-bg);
  color: var(--s2a-ink-2);
  font-size: 11px;
  font-weight: 500;
  line-height: 17px;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-tab[aria-selected="true"] .s2a-tab-count {
  background: var(--s2a-chip-bg);
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-tab-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--s2a-r-pill);
  background: var(--s2a-bad);
  flex-shrink: 0;
}

/* ---- Tab panel body ---- */
[data-sub2api] .s2a-pane {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-3);
}

/* ---- Models workspace ---- */
[data-sub2api] .s2a-toolbar {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-probe-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--s2a-sp-2) var(--s2a-sp-3);
  padding: 10px 12px;
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
}
[data-sub2api] .s2a-probe-bar .s2a-note {
  flex: 1 1 220px;
}
[data-sub2api] .s2a-list-frame {
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  overflow: hidden;
}
[data-sub2api] .s2a-list-scroll {
  max-height: 320px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
[data-sub2api] .s2a-model-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: var(--s2a-sp-2) var(--s2a-sp-3);
  transition: background 120ms ease;
}
[data-sub2api] .s2a-model-row + .s2a-model-row {
  border-top: 1px solid var(--s2a-border-1);
}
@media (hover: hover) {
  [data-sub2api] .s2a-model-row:hover {
    background: var(--s2a-hover);
  }
}
[data-sub2api] .s2a-check-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  cursor: pointer;
}
[data-sub2api] .s2a-check-native {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
[data-sub2api] .s2a-check-box {
  width: 16px;
  height: 16px;
  border-radius: 5px;
  border: 1px solid var(--s2a-border-4);
  background: var(--s2a-surface);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  transition: background 130ms var(--s2a-ease), border-color 130ms var(--s2a-ease);
  pointer-events: none;
}
[data-sub2api] .s2a-check-native:checked + .s2a-check-box {
  background: var(--s2a-accent);
  border-color: var(--s2a-accent);
}
[data-sub2api] .s2a-check-native:focus-visible + .s2a-check-box {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: 2px;
}
[data-sub2api] .s2a-model-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
[data-sub2api] .s2a-model-id {
  font-family: var(--s2a-code);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  color: var(--s2a-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-sub2api] .s2a-model-row[data-checked="false"] .s2a-model-id {
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-border-1);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-tag-bad {
  background: var(--s2a-bad-soft);
  border-color: var(--s2a-bad-border);
  color: var(--s2a-bad-ink);
}
[data-sub2api] .s2a-model-row[data-unavailable="true"] .s2a-model-id {
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-tag-accent {
  background: var(--s2a-accent-soft);
  border-color: var(--s2a-accent-border);
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-ctx-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 4px 0 8px;
  border: 1px solid transparent;
  border-radius: var(--s2a-r-xs);
  background: transparent;
  color: var(--s2a-ink);
  font-family: var(--s2a-font);
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms ease, border-color 120ms ease;
}
[data-sub2api] .s2a-ctx-btn:focus-visible {
  outline-offset: 1px;
}
@media (hover: hover) {
  [data-sub2api] .s2a-ctx-btn:hover {
    background: var(--s2a-inset);
    border-color: var(--s2a-border-2);
  }
}
[data-sub2api] .s2a-ctx-num {
  font-family: var(--s2a-code);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-ctx-src {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 19px;
  padding: 0 6px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
  font-family: var(--s2a-font);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}
[data-sub2api] .s2a-ctx-src[data-source="known"],
[data-sub2api] .s2a-ctx-src[data-source="measured"] {
  background: var(--s2a-ok-soft);
  border-color: var(--s2a-ok-border);
  color: var(--s2a-ok-ink);
}
[data-sub2api] .s2a-ctx-src[data-source="panel"],
[data-sub2api] .s2a-ctx-src[data-source="config"] {
  background: var(--s2a-accent-soft);
  border-color: var(--s2a-accent-border);
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-ctx-src[data-source="default"] {
  background: var(--s2a-warn-soft);
  border-color: var(--s2a-warn-border);
  color: var(--s2a-warn-ink);
}
[data-sub2api] .s2a-ctx-src[data-source="registry"] {
  background: transparent;
  border-color: var(--s2a-border-3);
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-ctx-src[data-source="upstream"] {
  background: var(--s2a-inset);
  border-color: var(--s2a-border-3);
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-ctx-edit {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-ctx-input {
  width: 68px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-ctx-input:focus-visible {
  outline: none;
  border-color: var(--s2a-focus-ring);
  box-shadow: 0 0 0 3px var(--s2a-focus-halo);
}
[data-sub2api] .s2a-list-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-3);
  padding: 10px var(--s2a-sp-3);
  border-top: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  flex-wrap: wrap;
}
[data-sub2api] .s2a-footer-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-sync-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 0 4px;
  font-size: 13px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
[data-sub2api] .s2a-link-action {
  border: none;
  padding: 3px 6px;
  border-radius: var(--s2a-r-xs);
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
@media (hover: hover) {
  [data-sub2api] .s2a-link-action:hover {
    background: var(--s2a-hover);
    color: var(--s2a-ink);
  }
}

/* ---- Empty states ---- */
[data-sub2api] .s2a-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: var(--s2a-sp-2);
  padding: 28px var(--s2a-sp-4);
}
[data-sub2api] .s2a-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-empty-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-empty-desc {
  max-width: 340px;
  font-size: 12px;
  line-height: 18px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-empty-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  margin-top: var(--s2a-sp-1);
}

/* ---- Recharge workspace ---- */
[data-sub2api] .s2a-rate-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--s2a-sp-1) var(--s2a-sp-3);
  font-size: 12px;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-amount-grid {
  display: grid;
  grid-template-columns: repeat(var(--s2a-cols, 5), minmax(0, 1fr));
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-amount-grid[data-layout="wrap"] {
  display: flex;
  flex-wrap: wrap;
}
[data-sub2api] .s2a-amount-grid[data-layout="wrap"] .s2a-amount-tile {
  flex: 1 1 112px;
}
[data-sub2api] .s2a-amount-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 60px;
  padding: var(--s2a-sp-2) 6px;
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 140ms var(--s2a-ease), background 140ms var(--s2a-ease), box-shadow 140ms var(--s2a-ease), transform 110ms var(--s2a-ease);
}
@media (hover: hover) {
  [data-sub2api] .s2a-amount-tile:hover {
    border-color: var(--s2a-border-4);
    background: var(--s2a-hover);
  }
}
[data-sub2api] .s2a-amount-tile:active {
  transform: scale(0.98);
}
[data-sub2api] .s2a-amount-tile[data-selected="true"] {
  border-color: var(--s2a-accent);
  background: var(--s2a-accent-soft);
  box-shadow: inset 0 0 0 0.5px var(--s2a-accent);
}
[data-sub2api] .s2a-amount-main {
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-amount-sub {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--s2a-ink-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
[data-sub2api] .s2a-amount-tile[data-selected="true"] .s2a-amount-sub {
  color: var(--s2a-accent-ink);
  font-weight: 500;
}
[data-sub2api] .s2a-checkout-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-3);
  padding: var(--s2a-sp-3) var(--s2a-sp-4);
  border-radius: var(--s2a-r-md);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-checkout-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
[data-sub2api] .s2a-checkout-label {
  font-size: 12px;
  line-height: 16px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-checkout-credit {
  font-size: 20px;
  font-weight: 600;
  line-height: 26px;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-checkout-hint {
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 16px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-redeem-error {
  margin: 0;
  padding: 6px 10px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-bad-border);
  background: var(--s2a-bad-soft);
  color: var(--s2a-bad-ink);
  font-size: 12px;
  line-height: 18px;
}
[data-sub2api] .s2a-redeem-box {
  padding-top: var(--s2a-sp-3);
  border-top: 1px solid var(--s2a-border-2);
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-2);
}

/* ---- Account & Key workspace ---- */
[data-sub2api] .s2a-block {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-3);
  padding: var(--s2a-sp-4);
  border-radius: var(--s2a-r-lg);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-block-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  color: var(--s2a-ink);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
[data-sub2api] .s2a-key-row {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-key-code {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 12.5px;
  line-height: 34px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-sub2api] .s2a-key-code[data-empty="true"] {
  border-style: dashed;
  border-color: var(--s2a-border-3);
  background: transparent;
  color: var(--s2a-ink-3);
  font-family: var(--s2a-font);
}
[data-sub2api] .s2a-stats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-stat-cell {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-1);
  padding: 10px var(--s2a-sp-3);
  border-radius: var(--s2a-r-sm);
  background: var(--s2a-surface);
  border: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-stat-label {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-stat-val {
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-sub-item {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-2);
  padding: var(--s2a-sp-3);
  border-radius: var(--s2a-r-sm);
  background: var(--s2a-surface);
  border: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-bar-track {
  height: 6px;
  border-radius: var(--s2a-r-pill);
  background: var(--s2a-inset);
  overflow: hidden;
}
[data-sub2api] .s2a-bar-fill {
  width: 100%;
  height: 100%;
  border-radius: var(--s2a-r-pill);
  transform-origin: left center;
  transition: transform 240ms var(--s2a-ease);
}
[data-sub2api] .s2a-kv-list {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-3);
  font-size: 12.5px;
  line-height: 18px;
}
[data-sub2api] .s2a-kv-k {
  color: var(--s2a-ink-3);
  flex-shrink: 0;
}
[data-sub2api] .s2a-kv-v {
  color: var(--s2a-ink);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- Diagnose checklist ---- */
[data-sub2api] .s2a-diag-idle {
  border-style: dashed;
  border-color: var(--s2a-border-3);
  background: var(--s2a-inset);
}
[data-sub2api] .s2a-diag-idle-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px var(--s2a-sp-3);
  border-bottom: 1px dashed var(--s2a-border-2);
  font-size: 12px;
  line-height: 16px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-diag-idle .s2a-diag-row {
  opacity: 0.78;
}
[data-sub2api] .s2a-diag-idle .s2a-diag-row + .s2a-diag-row {
  border-top-style: dashed;
}
[data-sub2api] .s2a-diag-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px var(--s2a-sp-3);
  font-size: 12.5px;
  line-height: 18px;
}
[data-sub2api] .s2a-diag-row + .s2a-diag-row {
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-diag-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-diag-label {
  width: 72px;
  flex-shrink: 0;
  color: var(--s2a-ink-2);
  font-weight: 500;
}
[data-sub2api] .s2a-diag-detail {
  flex: 1;
  min-width: 0;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
}

/* ---- Login / Onboarding ---- */
[data-sub2api] .s2a-login-wrap {
  max-width: 420px;
  margin: var(--s2a-sp-2) auto var(--s2a-sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-4);
}
[data-sub2api] .s2a-login-head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-brand-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--s2a-r-md);
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
  border: 1px solid var(--s2a-accent-border);
}
[data-sub2api] .s2a-login-card {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-3);
  padding: var(--s2a-sp-4);
  border-radius: var(--s2a-r-lg);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
}
/* 忘记密码 / 去注册: two exits from the sign-in card, styled like the existing text actions. */
[data-sub2api] .s2a-signin-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-top: 10px;
}
[data-sub2api] .s2a-signin-links a { text-decoration: none; }
[data-sub2api] .s2a-signin-links a:hover { text-decoration: underline; }
[data-sub2api] .s2a-signin-links a:focus-visible {
  outline: 2px solid var(--s2a-focus, currentColor);
  outline-offset: 2px;
  border-radius: 3px;
}

[data-sub2api] .s2a-reset-card {
  gap: var(--s2a-sp-3);
}
[data-sub2api] .s2a-stack {
  display: flex;
  flex-direction: column;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-login-hint {
  margin: -4px 0 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--s2a-ink-3);
  text-align: center;
}
[data-sub2api] .s2a-login-facts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px var(--s2a-sp-4);
  font-size: 12px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-login-fact {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* ---- Toast stack ---- */
/* 剪贴板不可用时的兜底：内容必须能被手动选中 */
[data-sub2api] .s2a-fallback-text {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: var(--s2a-sp-2);
}
[data-sub2api] .s2a-fallback-pre {
  margin: 0;
  max-height: 220px;
  overflow: auto;
  padding: 10px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 11.5px;
  line-height: 17px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
[data-sub2api] .s2a-fallback-pre:focus-visible {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: 1px;
}

[data-sub2api] .s2a-toasts {
  position: sticky;
  top: var(--s2a-sp-1);
  z-index: 10;
  height: 0;
  overflow: visible;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
}
[data-sub2api] .s2a-toast {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  padding: var(--s2a-sp-2) var(--s2a-sp-3);
  border-radius: var(--s2a-r-sm);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  background: var(--dsw-alias-toast-bg, #2d3036);
  color: var(--dsw-alias-toast-label, #ffffff);
  box-shadow: var(--s2a-shadow-toast);
  animation: s2a-toast-in 160ms var(--s2a-ease);
}
[data-sub2api] .s2a-toast-error {
  background: var(--s2a-bad);
  color: #ffffff;
}

/* ---- Ambient slot controls (Badge, Nudge, Sidebar) ---- */
[data-sub2api].s2a-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--s2a-r-pill);
  border: 1px solid var(--s2a-border-3);
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: var(--s2a-font);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms var(--s2a-ease), border-color 140ms var(--s2a-ease), color 140ms var(--s2a-ease);
}
[data-sub2api].s2a-badge[data-tone="bad"] {
  border-color: var(--s2a-bad-border);
  background: var(--s2a-bad-soft);
  color: var(--s2a-bad-ink);
}
[data-sub2api].s2a-badge[data-tone="warn"] {
  border-color: var(--s2a-warn-border);
  color: var(--s2a-warn-ink);
}
@media (hover: hover) {
  [data-sub2api].s2a-badge:hover {
    background: var(--s2a-hover);
    color: var(--s2a-ink);
  }
  [data-sub2api].s2a-badge[data-tone="bad"]:hover {
    background: color-mix(in srgb, var(--s2a-bad) 18%, transparent);
    color: var(--s2a-bad-ink);
  }
}

[data-sub2api].s2a-nudge {
  display: inline-flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  padding: 6px var(--s2a-sp-3);
  border-radius: var(--s2a-r-pill);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink-2);
  font-family: var(--s2a-font);
  font-size: 12.5px;
  line-height: 18px;
  cursor: pointer;
  max-width: 100%;
  transition: background 140ms var(--s2a-ease), border-color 140ms var(--s2a-ease), color 140ms var(--s2a-ease);
}
[data-sub2api].s2a-nudge[data-tone="bad"] {
  border-color: var(--s2a-bad-border);
  background: var(--s2a-bad-soft);
  color: var(--s2a-bad-ink);
}
@media (hover: hover) {
  [data-sub2api].s2a-nudge:hover {
    background: var(--s2a-hover);
    border-color: var(--s2a-border-4);
    color: var(--s2a-ink);
  }
  [data-sub2api].s2a-nudge[data-tone="bad"]:hover {
    background: color-mix(in srgb, var(--s2a-bad) 18%, transparent);
    color: var(--s2a-bad-ink);
  }
}
[data-sub2api] .s2a-nudge-cta {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-weight: 500;
  color: var(--s2a-accent-ink);
  flex-shrink: 0;
}
[data-sub2api].s2a-nudge[data-tone="bad"] .s2a-nudge-cta {
  color: var(--s2a-bad-ink);
}

[data-sub2api].s2a-sidebar {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  width: 100%;
  padding: var(--s2a-sp-2) 10px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink);
  font-family: var(--s2a-font);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  text-align: left;
  transition: background 140ms var(--s2a-ease), border-color 140ms var(--s2a-ease);
}
@media (hover: hover) {
  [data-sub2api].s2a-sidebar:hover {
    background: var(--s2a-hover);
    border-color: var(--s2a-border-3);
  }
}

/* ---- Skeleton & motion ---- */
[data-sub2api] .s2a-skel-note {
  margin: 0 0 var(--s2a-sp-2);
  font-size: 12.5px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-skel {
  border-radius: var(--s2a-r-sm);
  background: var(--s2a-skeleton);
  animation: s2a-pulse 1.8s ease-in-out infinite;
}
[data-sub2api] .s2a-spin {
  animation: s2a-rotate 750ms linear infinite;
}
@keyframes s2a-rotate {
  to { transform: rotate(360deg); }
}
@keyframes s2a-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
@keyframes s2a-toast-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}
@container (max-width: 460px) {
  [data-sub2api] .s2a-hero {
    flex-direction: column;
    align-items: stretch;
    gap: var(--s2a-sp-3);
  }
  [data-sub2api] .s2a-hero-right {
    justify-content: space-between;
  }
  [data-sub2api] .s2a-balance-block {
    align-items: flex-start;
  }
  [data-sub2api] .s2a-tabs {
    flex-wrap: wrap;
  }
  [data-sub2api] .s2a-tab {
    flex: 1 1 calc(33.333% - 4px);
  }
  [data-sub2api] .s2a-amount-grid {
    display: flex;
    flex-wrap: wrap;
  }
  [data-sub2api] .s2a-amount-tile {
    flex: 1 1 calc(33.333% - 8px);
    min-width: 96px;
  }
  [data-sub2api] .s2a-stats-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (prefers-reduced-motion: reduce) {
  [data-sub2api] *, [data-sub2api] {
    transition: none !important;
    animation: none !important;
  }
}
`;

    function installStyles(doc) {
      if (!doc || typeof doc.getElementById !== "function") return;
      if (doc.getElementById(STYLE_ID)) return;
      const style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = STYLES_CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }

    // -------------------------------------------------------------- icons

    function Svg({ size = 15, className, style, children }) {
      return h("svg", {
        width: size,
        height: size,
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
        className,
        style: { display: "block", flexShrink: 0, ...style },
      }, children);
    }

    /** Custom nav & brand glyph: two gateway nodes bridged cleanly. */
    function Sub2ApiIcon({ size = 16 }) {
      return h(Svg, { size },
        h("rect", { x: 2, y: 2.5, width: 5, height: 5, rx: 1.5 }),
        h("rect", { x: 9, y: 8.5, width: 5, height: 5, rx: 1.5 }),
        h("path", { d: "M7 5h3.5A1.5 1.5 0 0 1 12 6.5v2" }),
        h("path", { d: "M9 11H5.5A1.5 1.5 0 0 1 4 9.5v-2" }),
      );
    }

    function IconRefresh({ size = 14, spinning = false }) {
      return h(Svg, { size, className: spinning ? "s2a-spin" : undefined },
        h("path", { d: "M13.2 8a5.2 5.2 0 1 1-1.4-3.5" }),
        h("path", { d: "M13.5 2.5v2.8h-2.8" }),
      );
    }

    function IconSearch({ size = 14 }) {
      return h(Svg, { size },
        h("circle", { cx: 7.2, cy: 7.2, r: 4.5 }),
        h("path", { d: "M10.6 10.6 13.8 13.8" }),
      );
    }

    function IconX({ size = 13 }) {
      return h(Svg, { size },
        h("path", { d: "M4.5 4.5 11.5 11.5" }),
        h("path", { d: "M11.5 4.5 4.5 11.5" }),
      );
    }

    function IconCheck({ size = 12 }) {
      return h(Svg, { size, style: { strokeWidth: 2 } },
        h("path", { d: "M3.2 8.2 6.5 11.4 12.8 4.6" }),
      );
    }

    function IconCopy({ size = 14 }) {
      return h(Svg, { size },
        h("rect", { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.8 }),
        h("path", { d: "M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" }),
      );
    }

    function IconEye({ size = 15, open = false }) {
      if (open) {
        return h(Svg, { size },
          h("path", { d: "M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z" }),
          h("circle", { cx: 8, cy: 8, r: 1.8 }),
        );
      }
      return h(Svg, { size },
        h("path", { d: "M2 2 14 14" }),
        h("path", { d: "M6.7 4a6.4 6.4 0 0 1 1.3-.2c3.9 0 6.2 4.2 6.2 4.2a11 11 0 0 1-2.2 2.7" }),
        h("path", { d: "M9.3 12a6.4 6.4 0 0 1-1.3.2C4.1 12.2 1.8 8 1.8 8a11 11 0 0 1 2.4-2.8" }),
      );
    }

    function IconExternal({ size = 13 }) {
      return h(Svg, { size },
        h("path", { d: "M9.5 2.5h4v4" }),
        h("path", { d: "M13.5 2.5 7.5 8.5" }),
        h("path", { d: "M11.5 8.5v4A1.5 1.5 0 0 1 10 14H3.5A1.5 1.5 0 0 1 2 12.5V6A1.5 1.5 0 0 1 3.5 4.5h4" }),
      );
    }

    function IconKey({ size = 14 }) {
      return h(Svg, { size },
        h("circle", { cx: 5.5, cy: 8, r: 3 }),
        h("path", { d: "M8.5 8H14" }),
        h("path", { d: "M12 8v2.2" }),
        h("path", { d: "M14 8v1.6" }),
      );
    }

    function IconAlert({ size = 15 }) {
      return h(Svg, { size },
        h("circle", { cx: 8, cy: 8, r: 6 }),
        h("path", { d: "M8 5v3.5" }),
        h("circle", { cx: 8, cy: 11.2, r: 0.5, fill: "currentColor" }),
      );
    }

    function IconCheckCircle({ size = 15 }) {
      return h(Svg, { size },
        h("circle", { cx: 8, cy: 8, r: 6 }),
        h("path", { d: "M5.4 8.2 7.2 10 10.8 6.2" }),
      );
    }

    function IconInfo({ size = 15 }) {
      return h(Svg, { size },
        h("circle", { cx: 8, cy: 8, r: 6 }),
        h("path", { d: "M8 7.5v3.5" }),
        h("circle", { cx: 8, cy: 5.1, r: 0.5, fill: "currentColor" }),
      );
    }

    function IconChevronRight({ size = 13 }) {
      return h(Svg, { size },
        h("path", { d: "M6 3.5 10.5 8 6 12.5" }),
      );
    }

    function IconLogOut({ size = 14 }) {
      return h(Svg, { size },
        h("path", { d: "M6 2.5H3.5A1.5 1.5 0 0 0 2 4v8a1.5 1.5 0 0 0 1.5 1.5H6" }),
        h("path", { d: "M10.5 11 13.5 8l-3-3" }),
        h("path", { d: "M13.5 8H6" }),
      );
    }

    function IconGift({ size = 14 }) {
      return h(Svg, { size },
        h("rect", { x: 2.2, y: 6.5, width: 11.6, height: 7.2, rx: 1.5 }),
        h("path", { d: "M8 6.5v7.2" }),
        h("path", { d: "M2.2 6.5h11.6" }),
        h("path", { d: "M8 6.5H5.5a1.5 1.5 0 1 1 0-3C7.2 3.5 8 6.5 8 6.5Z" }),
        h("path", { d: "M8 6.5h2.5a1.5 1.5 0 1 0 0-3C8.8 3.5 8 6.5 8 6.5Z" }),
      );
    }

    function IconShield({ size = 14 }) {
      return h(Svg, { size },
        h("path", { d: "M8 2 13 4.2v3.6c0 3.1-2.1 5.4-5 6.2-2.9-.8-5-3.1-5-6.2V4.2L8 2Z" }),
        h("path", { d: "M5.8 8.2 7.3 9.7 10.4 6.5" }),
      );
    }

    // ------------------------------------------------------------ format

    function money(value) {
      const n = Number(value);
      return Number.isFinite(n) ? "¥" + n.toFixed(2) : "—";
    }

    function splitMoney(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return null;
      const [intPart, decPart] = n.toFixed(2).split(".");
      return { intPart, decPart };
    }

    function asText(value) {
      if (typeof value === "string") return value;
      if (value === null || value === undefined) return "";
      if (typeof value === "object") {
        if (typeof value.message === "string") return value.message;
        try {
          return JSON.stringify(value);
        } catch {
          return "";
        }
      }
      return String(value);
    }

    function pct(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return null;
      return Math.max(0, Math.min(100, n <= 1 ? n * 100 : n));
    }

    // --------------------------------------------------------- primitives

    function Button({ variant = "default", size = "md", className, children, ...rest }) {
      const classes = ["s2a-btn"];
      if (size === "sm") classes.push("s2a-btn-sm");
      else if (size === "xs") classes.push("s2a-btn-xs");
      if (variant !== "default") classes.push("s2a-btn-" + variant);
      if (className) classes.push(className);
      return h("button", { type: rest.type ?? "button", className: classes.join(" "), ...rest }, children);
    }

    function TextField({ label, hint, leading, trailing, size = "md", style, ...rest }) {
      const invalid = rest["aria-invalid"] === true;
      return h("label", { className: "s2a-field", style },
        label ? h("span", { className: "s2a-label" }, label) : null,
        h("div", {
          className: size === "sm" ? "s2a-input-box s2a-input-box-sm" : "s2a-input-box",
          "data-invalid": invalid ? "true" : undefined,
        },
          leading ? h("span", { className: "s2a-input-adorn" }, leading) : null,
          h("input", { className: "s2a-input", ...rest }),
          trailing ?? null,
        ),
        hint ? h("span", { className: "s2a-field-hint", "data-invalid": invalid ? "true" : undefined }, hint) : null,
      );
    }

    function EmptyState({ icon, title, description, action }) {
      return h("div", { className: "s2a-empty" },
        icon ? h("span", { className: "s2a-empty-icon", "aria-hidden": "true" }, icon) : null,
        h("div", { className: "s2a-empty-title" }, title),
        description ? h("div", { className: "s2a-empty-desc" }, description) : null,
        action ? h("div", { className: "s2a-empty-actions" }, action) : null,
      );
    }

    function Alert({ tone = "error", title, children, action, onDismiss }) {
      const IconComp = tone === "ok" ? IconCheckCircle : tone === "info" ? IconInfo : IconAlert;
      return h("div", { className: "s2a-alert s2a-alert-" + tone, role: tone === "error" ? "alert" : undefined },
        h("span", { className: "s2a-alert-icon" }, h(IconComp, { size: 15 })),
        h("div", { className: "s2a-alert-body" },
          title ? h("div", { className: "s2a-alert-title" }, title) : null,
          children,
        ),
        action ?? null,
        onDismiss
          ? h("button", {
              type: "button",
              className: "s2a-icon-btn",
              onClick: onDismiss,
              "aria-label": "关闭提示",
              style: { color: "currentColor", opacity: 0.7 },
            }, h(IconX, { size: 13 }))
          : null,
      );
    }

    function Bar({ label, value }) {
      const p = pct(value);
      if (p === null) return null;
      const fill = p >= 90 ? "var(--s2a-bad)" : p >= 70 ? "var(--s2a-warn)" : "var(--s2a-accent)";
      return h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
        h("div", {
          style: {
            display: "flex",
            justifyContent: "space-between",
            fontSize: 11.5,
            lineHeight: "16px",
            color: "var(--s2a-ink-2)",
            fontVariantNumeric: "tabular-nums",
          },
        },
          h("span", null, label),
          h("span", { style: { fontWeight: 500 } }, Math.round(p) + "%"),
        ),
        h("div", {
          role: "progressbar",
          "aria-label": label + "用量",
          "aria-valuenow": Math.round(p),
          "aria-valuemin": 0,
          "aria-valuemax": 100,
          className: "s2a-bar-track",
        },
          h("div", { className: "s2a-bar-fill", style: { transform: `scaleX(${p / 100})`, background: fill } }),
        ),
      );
    }

    function Toasts({ items }) {
      if (items.length === 0) return null;
      const worst = items.some((item) => item.tone === "error") ? "assertive" : "polite";
      return h("div", { role: "status", "aria-live": worst, "aria-atomic": "false", className: "s2a-toasts" },
        items.map((item) =>
          h("div", {
            key: item.id,
            className: item.tone === "error" ? "s2a-toast s2a-toast-error" : "s2a-toast",
          },
            // A warning is not a success: it gets the alert icon, without the error
            // styling that would make it read as a failure.
            item.tone === "error" || item.tone === "warn"
              ? h(IconAlert, { size: 14 })
              : h(IconCheckCircle, { size: 14 }),
            h("span", null, item.text),
          )),
      );
    }

    // ------------------------------------------------------------- error

    class Boundary extends Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error };
      }
      render() {
        if (this.state.error) {
          return h("div", { className: "s2a-shell" },
            h(Alert, { tone: "error", title: "dsh-sub2api 面板渲染失败" },
              asText(this.state.error) || "未知错误",
              h("div", { style: { marginTop: 4, opacity: 0.85 } }, "把这段信息发给维护者即可定位。"),
            ),
          );
        }
        return this.props.children;
      }
    }

    // -------------------------------------------------------- login view

    function PasswordInput({ value, onChange, placeholder, autoComplete, onEnter, label = "密码" }) {
      const [visible, setVisible] = useState(false);
      return h(TextField, {
        label,
        type: visible ? "text" : "password",
        value,
        placeholder,
        autoComplete,
        onChange: (e) => onChange(e.target.value),
        onKeyDown: (e) => { if (e.key === "Enter" && onEnter) onEnter(); },
        trailing: h("button", {
          type: "button",
          className: "s2a-icon-btn",
          onClick: () => setVisible((v) => !v),
          title: visible ? "隐藏密码" : "显示密码",
          "aria-label": visible ? "隐藏密码" : "显示密码",
        }, h(IconEye, { size: 15, open: visible })),
      });
    }

    function LoginView({ state, busy, onAuth }) {
      const [email, setEmail] = useState("");
      const [password, setPassword] = useState("");
      const [promo, setPromo] = useState("");
      const [showPromo, setShowPromo] = useState(false);
      /** Set when the site rejected the credentials and the user has not opted into registering. */
      const [needsRegister, setNeedsRegister] = useState(false);
      const [error, setError] = useState("");
      const host = hostLabel(state?.apiBase);
      /**
       * Password recovery, inside the same card.
       *
       * The site owns the flow — it mails a one-time token and consumes it — but sending the user
       * off to find that page was the whole experience before. `null` means "not in recovery", so
       * the sign-in form stays exactly as it was until asked.
       * @type {[any, Function]}
       */
      const [reset, setReset] = useState(null);

      /** Open the recovery form, asking the site first whether it even offers one. */
      const openReset = async () => {
        setError("");
        setReset({ step: "email", busy: false, message: "", error: "", token: "", password: "", confirm: "", policy: null });
        try {
          const policy = await call("/password/policy");
          setReset((prev) => (prev === null ? prev : { ...prev, policy }));
        } catch {
          // A policy we cannot read is not a reason to block: the send step will say what happened.
          setReset((prev) => (prev === null ? prev : { ...prev, policy: { passwordReset: true, probed: false } }));
        }
      };

      const sendResetLink = async () => {
        if (!reset || reset.busy) return;
        if (!email.trim()) {
          setReset({ ...reset, error: "先填上面的账号，重置链接会发到它绑定的邮箱" });
          return;
        }
        setReset({ ...reset, busy: true, error: "" });
        try {
          const result = await call("/password/forgot", { method: "POST", body: { email: email.trim() } });
          setReset((prev) => ({ ...prev, busy: false, step: "token", message: result?.message || "重置链接已发出。" }));
        } catch (e) {
          setReset((prev) => ({ ...prev, busy: false, error: e instanceof Error ? e.message : String(e) }));
        }
      };

      const submitReset = async () => {
        if (!reset || reset.busy) return;
        if (reset.password !== reset.confirm) {
          setReset({ ...reset, error: "两次输入的新密码不一致" });
          return;
        }
        setReset({ ...reset, busy: true, error: "" });
        try {
          const result = await call("/password/reset", {
            method: "POST",
            body: { email: email.trim(), token: reset.token.trim(), newPassword: reset.password },
          });
          setReset(null);
          setPassword("");
          setPromo("");
          toastStore.push(result?.message || "密码已重置，用新密码登录即可");
        } catch (e) {
          setReset((prev) => ({ ...prev, busy: false, error: e instanceof Error ? e.message : String(e) }));
        }
      };

      /**
       * Sign in. Registration is a second, explicit step: sending `allowRegister` up front meant a
       * typo in the address created a real account on the site and pointed the panel at an empty
       * one — the user had no way to tell that from "logged in".
       */
      const submit = useCallback(async (options) => {
        if (busy || !email.trim() || password.length < 6) return;
        setError("");
        setNeedsRegister(false);
        try {
          await onAuth({
            email: email.trim(),
            password,
            promoCode: promo.trim(),
            allowRegister: options && options.register === true,
          });
          setPassword("");
          setPromo("");
        } catch (e) {
          const said = e instanceof Error ? e.message : String(e);
          // The backend refuses to guess; it says the credentials were rejected. Offer the choice
          // instead of taking it.
          if (/邮箱或密码不正确|wrong_password/.test(said) && !(options && options.register === true)) {
            setNeedsRegister(true);
          }
          setError(said);
        }
      }, [busy, email, password, promo, onAuth]);

      /**
       * The recovery form, rendered in place of the sign-in fields.
       *
       * Two steps, because that is what the gateway does: mail a token, then consume it. Step one
       * is one button — the address is already in the field above, and asking for it twice is how
       * people end up resetting the wrong account. The success sentence is deliberately the same
       * whether or not the address exists: the site does not disclose that and neither do we.
       */
      const resetCard = reset === null ? null : (() => {
        const blocked = reset.policy !== null && reset.policy.passwordReset === false;
        return [
          h("div", { style: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 } },
            h("h3", { style: { margin: 0, fontSize: 14, fontWeight: 600 } }, "找回密码"),
            h("button", {
              type: "button",
              className: "s2a-link-action",
              onClick: () => { setReset(null); setError(""); },
            }, "返回登录")),

          blocked
            ? h(Alert, { tone: "warn", title: "这个站点没有开启密码重置" },
                "让管理员在站点后台打开「允许用户重置密码」，或用管理员账号帮你改。改完回来用新密码登录即可。")
            : null,

          reset.step === "email"
            ? h("div", { className: "s2a-stack" },
                // The account field lives here, not above: the sign-in form is replaced by this card,
                // so "fill it in above" pointed at nothing — measured in a real walkthrough.
                h(TextField, {
                  label: "账号",
                  placeholder: "邮箱或站点用户名",
                  value: email,
                  autoComplete: "username",
                  onChange: (e) => setEmail(e.target.value),
                  onKeyDown: (e) => { if (e.key === "Enter") sendResetLink(); },
                }),
                h("p", { style: { margin: 0, fontSize: 12.5, lineHeight: "19px", color: "var(--s2a-ink-2)" } },
                  email.trim()
                    ? `重置链接会发到 ${email.trim()} 绑定的邮箱。收不到就看一眼垃圾箱，或等一分钟再发。`
                    : "填上账号，重置链接会发到它绑定的邮箱。"),
                h(Button, {
                  variant: "primary",
                  disabled: reset.busy || blocked,
                  onClick: sendResetLink,
                  style: { width: "100%", height: 40 },
                }, reset.busy ? "正在发送…" : "发送重置链接"))
            : h("div", { className: "s2a-stack" },
                h(Alert, { tone: "ok", title: "重置链接已发出" },
                  `${reset.message || "如果这个账号存在，重置链接已经发出去了。"}正在重置：${email.trim() || "（未填账号）"}`),
                h(TextField, {
                  label: "邮件里的重置码",
                  hint: "邮件里的链接形如 …/reset-password?token=xxxx，把 token= 后面那一串粘进来，整条链接粘进来也可以。",
                  value: reset.token,
                  autoComplete: "one-time-code",
                  onChange: (e) => setReset({ ...reset, token: e.target.value }),
                }),
                h(PasswordInput, {
                  label: "新密码",
                  value: reset.password,
                  onChange: (value) => setReset({ ...reset, password: value }),
                  placeholder: "至少 6 位",
                  autoComplete: "new-password",
                }),
                h(PasswordInput, {
                  label: "确认新密码",
                  value: reset.confirm,
                  onChange: (value) => setReset({ ...reset, confirm: value }),
                  placeholder: "再输一次",
                  autoComplete: "new-password",
                }),
                h(Button, {
                  variant: "primary",
                  disabled: reset.busy || reset.token.trim() === "" || reset.password.length < 6,
                  onClick: submitReset,
                  style: { width: "100%", height: 40 },
                }, reset.busy ? "正在提交…" : "设置新密码")),

          reset.error ? h(Alert, { tone: "error" }, reset.error) : null,

          h("p", { className: "s2a-login-hint", style: { marginTop: 2 } },
            "站点不会告诉你某个地址是否注册过，这里也不会——所以上面那句「已发出」对两种情况都一样。"),
        ];
      })();

      return h("div", { className: "s2a-login-wrap" },
        h("div", { className: "s2a-login-head" },
          h("div", { style: { display: "flex", alignItems: "center", gap: 10 } },
            h("span", { className: "s2a-brand-badge" }, h(Sub2ApiIcon, { size: 20 })),
            h("div", null,
              h("h2", { style: { margin: 0, fontSize: 17, fontWeight: 600, lineHeight: "22px", letterSpacing: "-0.015em" } },
                "连接 dsh-sub2api"),
              host
                ? h("div", { style: { marginTop: 3 } },
                    h("span", { className: "s2a-host-chip" }, host))
                : null,
            ),
          ),
          h("p", { style: { margin: 0, fontSize: 13, lineHeight: "20px", color: "var(--s2a-ink-2)" } },
            "输入账号和密码即可使用：已有账号直接登录；站点上没有这个账号时，会先问你要不要注册。"),
        ),

        h("div", { className: reset === null ? "s2a-login-card" : "s2a-login-card s2a-reset-card" },
          reset === null ? [
              h(TextField, {
                label: "账号",
                // Not `type: "email"`: self-hosted deployments hand out plain usernames, and the browser
                // refused to submit those before the request was even made.
                type: "text",
                autoComplete: "username",
                placeholder: "邮箱或站点用户名",
                value: email,
                onChange: (e) => setEmail(e.target.value),
                onKeyDown: (e) => { if (e.key === "Enter") submit(); },
              }),
              h(PasswordInput, {
                value: password,
                onChange: setPassword,
                placeholder: "至少 6 位",
                autoComplete: "current-password",
                onEnter: submit,
              }),
              showPromo
                ? h(TextField, {
                    label: "优惠码（可选）",
                    placeholder: "新账号注册时使用",
                    value: promo,
                    onChange: (e) => setPromo(e.target.value),
                    onKeyDown: (e) => { if (e.key === "Enter") submit(); },
                  })
                : null,
              error ? h(Alert, { tone: "error" }, error) : null,
              // The site rejected these credentials. Ask whether this is a new account before creating
              // one — the previous build registered silently on any address it did not recognise.
              needsRegister
                // The gateway answers the same thing for "wrong password" and "no such account",
                // so the plugin cannot tell them apart — and saying both at once ("密码不正确"
                // above, "这个账号不存在" here) reads as a contradiction. One prompt, both cases.
                ? h(Alert, { tone: "warn", title: "站点没说清是哪种情况" }, [
                  h("div", null, "站点只回答「账号或密码不正确」，它不区分是密码错了还是这个账号还没注册。"),
                  h("div", { style: { marginTop: 4 } }, "已经注册过 → 改上面那栏的密码再试；确实是新邮箱 → 点下面这个建一个。"),
                  h("div", { style: { marginTop: 8, display: "flex", gap: 8 } },
                    h(Button, { size: "sm", variant: "ghost", onClick: () => setNeedsRegister(false) }, "我再检查一下"),
                    h(Button, { size: "sm", variant: "primary", onClick: () => submit({ register: true }), disabled: busy }, "注册并继续")),
                ])
                : null,
              h(Button, {
                variant: "primary",
                onClick: () => submit(),
                disabled: busy || !email.trim() || password.length < 6,
                style: { width: "100%", height: 40, marginTop: 2 },
              }, busy ? "正在连接…" : "继续"),
              !busy && (!email.trim() || password.length < 6)
                ? h("p", { className: "s2a-login-hint" },
                    !email.trim() ? "先填账号（邮箱或站点用户名）" : "密码至少 6 位")
                : null,
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
                h("span", { style: { fontSize: 12, color: "var(--s2a-ink-3)" } },
                  "密码不会保存到本地磁盘"),
                h("button", {
                  type: "button",
                  className: "s2a-link-action",
                  onClick: () => setShowPromo((v) => !v),
                }, showPromo ? "收起优惠码" : "有优惠码？"),
              ),
              // Resetting a password needs the mailbox, which this plugin neither has nor should have;
              // registering is now an explicit second step. Both are therefore links to the site.
              h("div", { className: "s2a-signin-links" },
                h("button", {
                  type: "button",
                  className: "s2a-link-action",
                  onClick: openReset,
                }, "忘记密码？"),
                // The site's own form stays reachable: an operator may have enabled recovery there but
                // not exposed the API switch this flow reads.
                state && state.resetPasswordUrl
                  ? h("a", {
                    className: "s2a-link-action",
                    href: state.resetPasswordUrl,
                    target: "_blank",
                    rel: "noopener noreferrer",
                  }, "去站点重置")
                  : null,
                h("a", {
                  className: "s2a-link-action",
                  href: `${String((state && state.apiBase) || "").replace(/\/+$/, "")}/register`,
                  target: "_blank",
                  rel: "noopener noreferrer",
                }, "还没有账号？去注册")),
              // One line of explanation instead of two links with no hierarchy: the form below is the
              // primary way in, and the site is where an operator-side change happens.
              h("p", { className: "s2a-login-hint", style: { marginTop: "6px" } },
                "充值在站点页面上做；改完密码回来用新密码登录，已建的密钥照旧可用。"),
          ] : resetCard,
        ),

        h("div", { className: "s2a-login-facts" },
          h("span", { className: "s2a-login-fact" },
            h(IconKey, { size: 13 }),
            h("span", null, `自动创建 ${state?.keyName || "dsh"} 密钥`),
          ),
          h("span", { className: "s2a-login-fact" },
            h(IconShield, { size: 13 }),
            h("span", null, "凭据仅存本机"),
          ),
        ),
      );
    }

    // ------------------------------------------------------------ header

    function HeroSummary({ state, canRecharge, busy, onRefresh, onOpenRecharge }) {
      const profile = state.profile || {};
      const usage = state.usage || {};
      const balance = Number(profile.balance);
      const known = Number.isFinite(balance);
      const low = known && balance <= 0;
      const thin = known && balance > 0 && balance < 5;
      const parts = splitMoney(balance);
      const modelsCount = state.models?.models?.length ?? 0;
      const pendingRecharge = state.models?.needsRecharge === true;

      const todayRaw = Number(usage.today_cost ?? usage.todayCost ?? usage.cost_today);
      const todayCost = Number.isFinite(todayRaw) ? money(todayRaw) : null;

      const dotColor = low ? "var(--s2a-bad)" : thin ? "var(--s2a-warn)" : "var(--s2a-ok)";
      const balanceColor = low ? "var(--s2a-bad-ink)" : thin ? "var(--s2a-warn-ink)" : "var(--s2a-ink)";

      return h("section", { className: "s2a-hero", "data-state": low ? "empty" : thin ? "warn" : "ok", "aria-label": "账户概览" },
        h("div", { className: "s2a-hero-id" },
          h("div", { className: "s2a-hero-email-row" },
            h("span", { className: "s2a-dot", style: { background: dotColor } }),
            h("span", { className: "s2a-hero-email", title: state.email || undefined },
              state.email || "已连接"),
          ),
          h("div", { className: "s2a-hero-meta" },
            h("span", { style: pendingRecharge ? { color: "var(--s2a-warn-ink)" } : undefined },
              pendingRecharge
                ? "余额为 0，补充额度后同步完整目录"
                : modelsCount > 0
                  ? `${modelsCount} 个模型在对话中可选`
                  : "尚未同步模型目录"),
            todayCost ? h("span", { className: "s2a-meta-sep" }, "·") : null,
            todayCost
              ? h("span", { style: { fontVariantNumeric: "tabular-nums" } }, `今日已用 ${todayCost}`)
              : null,
          ),
        ),

        h("div", { className: "s2a-hero-right" },
          h("div", { className: "s2a-balance-block" },
            h("span", { className: "s2a-balance-label" },
              // The group's consumption multiplier used to sit here as a "消耗 x6.67" chip. It was
              // accurate but useless: it is a config detail of the group, it changes nothing the
              // reader can act on, and next to the recharge card's "到账 2.4 倍" it reads like a
              // second price. Removed at the author's request - do not put it back.
              "当前余额",
              // The balance moves on its own — a top-up, a running request, the
              // gateway settling a reservation — and the panel only reads it on
              // its poll. A button here means the user can check before deciding
              // they are out of credit, which is exactly when they look.
              h("button", {
                type: "button",
                className: "s2a-balance-refresh",
                title: "刷新余额与用量",
                "aria-label": "刷新余额与用量",
                disabled: busy,
                onClick: async (event) => {
                  event.stopPropagation();
                  try {
                    await onRefresh();
                    toastStore.push("余额已刷新", "ok");
                  } catch (e) {
                    toastStore.push(e instanceof Error ? e.message : String(e), "error");
                  }
                },
              }, h(IconRefresh, { size: 12, spinning: busy })),
            ),
            parts
              ? h("span", { className: "s2a-balance-val", style: { color: balanceColor } },
                  h("span", { className: "s2a-balance-cur" }, "¥"),
                  h("span", { className: "s2a-balance-int" }, parts.intPart),
                  h("span", { className: "s2a-balance-dec" }, "." + parts.decPart),
                )
              : h("span", { className: "s2a-balance-val" }, "—"),
          ),
          canRecharge
            ? h(Button, {
                size: "sm",
                variant: low ? "primary" : "default",
                onClick: onOpenRecharge,
              }, low ? "去充值" : "充值")
            : low
              ? h(Button, { size: "sm", variant: "primary", onClick: onOpenRecharge }, "兑换码")
              : null,
        ),
      );
    }

    // ------------------------------------------------------------ models

    function contextLabel(source) {
      // Every value `catalog.resolveContext` can return needs a label: `config` (forced by
      // the plugin config) and `upstream` (declared by the endpoint) used to fall through to
      // null, so those models showed a number with no provenance at all — which is the one
      // thing this row exists to prevent.
      if (source === "default") return "默认";
      if (source === "known") return "实测";
      if (source === "measured") return "实测";
      if (source === "panel") return "手填";
      if (source === "registry") return "参考";
      if (source === "upstream") return "上游";
      if (source === "config") return "设置";
      return null;
    }

    function ModelRow({ model, shown, checked, onToggle, onSaveContext, unavailable }) {
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState("");
      const current = shown.find((m) => m.id === model.id) ?? model;
      const effective = current.contextWindow ? Math.round(Number(current.contextWindow) / 1000) : null;
      const source = current.contextSource;
      const srcLabel = contextLabel(source);
      const hasVision = shown.some((m) => m.id === model.id && m.vision);
      const reasoningCount = Array.isArray(current.reasoningEfforts) ? current.reasoningEfforts.length : 0;

      const saveValue = async (value) => {
        try {
          await onSaveContext(model.id, value);
          toastStore.push(value === null ? "已恢复默认上下文容量" : "上下文容量已保存");
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        }
        setEditing(false);
        setDraft("");
      };

      const submit = () => saveValue(draft.trim() === "" ? null : Number(draft) * 1000);

      const resetAuto = () => {
        setDraft("");
        return saveValue(null);
      };

      const cancel = () => {
        setEditing(false);
        setDraft("");
      };

      return h("div", {
        className: "s2a-model-row",
        "data-checked": checked ? "true" : "false",
        // A row the picker will not show: say it here, or the list contradicts the header.
        "data-unavailable": unavailable ? "true" : undefined,
      },
        h("label", { className: "s2a-check-wrap" },
          h("input", {
            type: "checkbox",
            className: "s2a-check-native",
            checked,
            onChange: () => onToggle(model.id),
            "aria-label": `${model.id} 是否显示在对话中`,
          }),
          h("span", { className: "s2a-check-box" }, checked ? h(IconCheck, { size: 11 }) : null),
        ),
        h("div", { className: "s2a-model-main" },
          h("span", {
            className: "s2a-model-id",
            title: model.name && model.name !== model.id ? `${model.id} (${model.name})` : model.id,
          }, model.id),
          unavailable
            ? h("span", {
                className: "s2a-tag s2a-tag-bad",
                title: unavailable.reason ? `网关现在路由不到这个模型：${unavailable.reason}` : "网关现在路由不到这个模型",
              }, "不可用")
            : null,
          model.builtin === true
            ? h("span", { className: "s2a-tag", title: "插件内置兜底，上游目录就绪后由真实目录覆盖" }, "内置")
            : null,
          reasoningCount > 0
            ? h("span", { className: "s2a-tag s2a-tag-accent", title: `支持 ${reasoningCount} 档思考强度` }, `思考 ${reasoningCount} 档`)
            : null,
          hasVision
            ? h("span", { className: "s2a-tag", title: "支持图片输入" }, "图片")
            : null,
        ),
        editing
          ? h("div", { className: "s2a-ctx-edit" },
              h("input", {
                type: "number",
                min: 1,
                step: 1,
                autoFocus: true,
                className: "s2a-ctx-input",
                placeholder: effective === null ? "128" : String(effective),
                value: draft,
                "aria-label": `${model.id} 上下文容量（单位 k）`,
                onChange: (e) => setDraft(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === "Enter") submit();
                  if (e.key === "Escape") cancel();
                },
              }),
              h("span", { style: { fontSize: 11.5, color: "var(--s2a-ink-3)" } }, "k"),
              h(Button, { size: "xs", variant: "primary", onClick: submit }, "保存"),
              h(Button, { size: "xs", variant: "default", onClick: resetAuto, title: "清空手填并恢复自动解析" }, "自动"),
              h(Button, { size: "xs", variant: "ghost", onClick: cancel }, "取消"),
            )
          : h("button", {
              type: "button",
              className: "s2a-ctx-btn",
              onClick: () => { setEditing(true); setDraft(effective === null ? "" : String(effective)); },
              title: "点击修改上下文窗口（留空保存可恢复自动解析）",
            },
              effective !== null
                ? h("span", { className: "s2a-ctx-num" }, effective + "k")
                : h("span", { className: "s2a-ctx-src" }, "设置容量"),
              effective !== null && srcLabel
                ? h("span", { className: "s2a-ctx-src", "data-source": source || undefined }, srcLabel)
                : null,
            ),
      );
    }

    function ModelsTab({ state, canRecharge, pending, onRefreshModels, onSaveVisible, onSaveContext, onCheckHealth, onMeasureContext, onGoRecharge }) {
      const models = state.models || { models: [], all: [], allowed: [], fetchedAt: 0, stale: false, error: null };
      const shown = models.models || [];
      const everything = models.all || [];
      const allowed = models.allowed || [];
      const showingAll = allowed.length === 0;
      const broken = Array.isArray(models.unavailable) ? models.unavailable : [];
      // Only these are worth measuring: a model with no known capacity is one
      // the picker would otherwise present as the 128k default.
      const unknownCapacity = shown.filter((m) => m.contextSource === "default");

      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [query, setQuery] = useState("");

      const checked = draft ?? (showingAll ? everything.map((m) => m.id) : allowed);
      const isOn = (id) => checked.includes(id);
      const dirty = draft !== null;

      const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (q === "") return everything;
        return everything.filter((m) =>
          m.id.toLowerCase().includes(q)
          || String(m.name ?? m.displayName ?? "").toLowerCase().includes(q),
        );
      }, [everything, query]);

      const toggle = (id) => {
        setDraft(isOn(id) ? checked.filter((x) => x !== id) : [...checked, id]);
      };

      const save = async () => {
        // "An empty list means show everything" is the stored convention, so sending `[]`
        // for "I unchecked all of them" did the opposite of what the button said: the list
        // came back fully checked and the toast announced "已显示全部模型". An empty
        // picker is not a usable state anyway — keep at least one model.
        if (checked.length === 0) {
          toastStore.push("至少保留一个模型；想全部显示请点「还原」", "error");
          return;
        }
        setSaving(true);
        try {
          const ids = checked.length === everything.length ? [] : checked;
          await onSaveVisible(ids);
          setDraft(null);
          toastStore.push(ids.length === 0 ? "已显示全部模型" : `对话里将显示 ${ids.length} 个模型`);
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setSaving(false);
        }
      };

      const reason = models.error?.message ?? "";

      const rechargeAlert = models.needsRecharge
        ? h(Alert, {
            tone: "warn",
            title: "余额不足，暂时无法拉取完整模型目录",
            action: h(Button, { size: "sm", variant: "primary", onClick: onGoRecharge },
              canRecharge ? "去充值" : "用兑换码"),
          },
            canRecharge
              ? "网关在余额为 0 时会拒绝 /v1/models；充值到账后会自动同步全部模型。"
              : "网关在余额为 0 时会拒绝 /v1/models；使用兑换码或联系管理员补充额度后自动同步。")
        : null;

      if (everything.length === 0) {
        // A zero balance already has its own alert above, with the button that fixes it.
        // Repeating "no models yet, top up and they appear" underneath said the same thing
        // twice on one screen. The empty state is for the other case: funded, synced, and
        // the gateway still lists nothing.
        return h("div", { className: "s2a-pane" },
          rechargeAlert,
          !models.needsRecharge && reason
            ? h(Alert, { tone: "error", title: "同步模型失败" }, reason)
            : null,
          models.needsRecharge
            ? null
            : h("div", { className: "s2a-list-frame" },
                h(EmptyState, {
                  icon: h(Sub2ApiIcon, { size: 16 }),
                  title: "尚未同步模型目录",
                  description: "当前还没有同步到可用模型，点下面的按钮从网关拉取目录。",
                  action: h(Button, {
                    size: "sm",
                    variant: "primary",
                    onClick: async () => {
                      try { await onRefreshModels(); } catch (e) { toastStore.push(e instanceof Error ? e.message : String(e), "error"); }
                    },
                    disabled: pending.models,
                  },
                    h(IconRefresh, { size: 13, spinning: pending.models }),
                    pending.models ? "正在同步…" : "同步模型目录"),
                }),
              ),
        );
      }

      return h("div", { className: "s2a-pane" },
        rechargeAlert,

        broken.length > 0
          ? h(Alert, {
              tone: "warn",
              title: `${broken.length} 个模型当前路由不可用，已自动隐藏`,
              action: h(Button, {
                size: "sm",
                disabled: pending.health,
                onClick: async () => {
                  try {
                    const result = await onCheckHealth();
                    toastStore.push(
                      result?.unavailable > 0 ? `仍有 ${result.unavailable} 个不可用` : "全部模型恢复可用",
                      result?.unavailable > 0 ? "error" : "ok",
                    );
                  } catch (e) {
                    toastStore.push(e instanceof Error ? e.message : String(e), "error");
                  }
                },
              }, pending.health ? "检查中…" : "重新检查"),
            },
              h("div", { style: { fontFamily: "var(--s2a-code)", fontSize: 11.5, marginTop: 2 } },
                broken.map((m) => m.id).join(" · ")))
          : null,

        // Offer the measurement only when something actually needs it. The row
        // itself explains the cost, because an accepted probe is billed.
        unknownCapacity.length > 0
          ? h("div", { className: "s2a-probe-bar" },
              h(Button, {
                size: "sm",
                disabled: pending.measure,
                onClick: async () => {
                  try {
                    const result = await onMeasureContext(unknownCapacity.map((m) => m.id));
                    const ok = result?.measured?.length ?? 0;
                    const failed = result?.failed?.length ?? 0;
                    toastStore.push(
                      ok === 0
                        ? `没有测出容量（${failed} 个失败）`
                        : `测到 ${ok} 个模型${failed > 0 ? `，${failed} 个失败` : ""}`,
                      ok === 0 ? "error" : "ok",
                    );
                  } catch (e) {
                    toastStore.push(e instanceof Error ? e.message : String(e), "error");
                  }
                },
              }, pending.measure ? "测量中…" : `测量这 ${unknownCapacity.length} 个模型的容量`),
              h("span", { className: "s2a-note" },
                "会向网关发超长请求试探上限：被拒绝的不计费，通过的那几次按实际输入计费。"))
          : null,

        h("div", { className: "s2a-toolbar" },
          everything.length > 4
            ? h("div", { style: { flex: 1, minWidth: 0 } },
                h(TextField, {
                  size: "sm",
                  "aria-label": "搜索模型",
                  placeholder: "搜索模型 ID 或名称…",
                  value: query,
                  onChange: (e) => setQuery(e.target.value),
                  leading: h(IconSearch, { size: 14 }),
                  trailing: query !== ""
                    ? h("button", {
                        type: "button",
                        className: "s2a-icon-btn",
                        onClick: () => setQuery(""),
                        "aria-label": "清空搜索",
                      }, h(IconX, { size: 13 }))
                    : null,
                }))
            : h("div", { style: { flex: 1, fontSize: 12.5, color: "var(--s2a-ink-2)" } },
                "勾选要在对话选择器中展示的模型，点击右侧数字可修改上下文容量。"),
          h(Button, {
            size: "sm",
            onClick: async () => {
              try {
                await onRefreshModels();
              } catch (e) {
                toastStore.push(e instanceof Error ? e.message : String(e), "error");
              }
            },
            disabled: pending.models,
            title: "从上游重新拉取模型目录并检测可用性",
          },
            h(IconRefresh, { size: 13, spinning: pending.models }),
            pending.models ? "同步中…" : "同步目录"),
        ),

        h("div", { className: "s2a-list-frame" },
          h("div", { className: "s2a-list-scroll" },
            filtered.length === 0
              ? h(EmptyState, {
                  icon: h(IconSearch, { size: 15 }),
                  title: `没有匹配「${query.trim()}」的模型`,
                  description: "可尝试缩短关键词，或清空搜索查看全部模型。",
                  action: h(Button, { size: "xs", onClick: () => setQuery("") }, "清空搜索"),
                })
              : filtered.map((model) =>
                  h(ModelRow, {
                    key: model.id,
                    model,
                    shown,
                    checked: isOn(model.id),
                    onToggle: toggle,
                    onSaveContext,
                    unavailable: broken.find((entry) => entry.id === model.id),
                  })),
          ),
          h("div", { className: "s2a-list-footer" },
            h("div", { className: "s2a-footer-left" },
              h("span", null,
                (() => {
                  // `everything` includes models the gateway cannot route; counting them as
                  // "已启用" contradicted the warning right above the list.
                  const usable = Math.max(0, everything.length - broken.length);
                  if (showingAll && !dirty) {
                    return broken.length > 0
                      ? `${usable} 个已启用 · ${broken.length} 个不可用`
                      : `全部 ${everything.length} 个已启用`;
                  }
                  return `已选 ${checked.length} / ${everything.length}`;
                })()),
              query.trim() !== ""
                ? h("span", { style: { color: "var(--s2a-ink-3)" } }, `（筛出 ${filtered.length}）`)
                : null,
              h("span", { className: "s2a-meta-sep" }, "·"),
              h("button", {
                type: "button",
                className: "s2a-link-action",
                onClick: () => setDraft(everything.map((m) => m.id)),
              }, "全选"),
              h("button", {
                type: "button",
                className: "s2a-link-action",
                onClick: () => setDraft([]),
              }, "全不选"),
              dirty
                ? h("button", {
                    type: "button",
                    className: "s2a-link-action",
                    onClick: () => setDraft(null),
                  }, "还原")
                : null,
            ),
            dirty || saving
              ? h(Button, {
                  size: "sm",
                  variant: "primary",
                  onClick: save,
                  disabled: saving,
                }, saving ? "保存中…" : "保存选择")
              : h("span", { className: "s2a-sync-state" },
                  h(IconCheck, { size: 12 }),
                  h("span", null, "已同步")),
          ),
        ),
      );
    }

    // ----------------------------------------------------------- recharge

    // Fallback amounts until the pay centre publishes its own preset list.
    const DEFAULT_PRESETS = [10, 20, 50, 100, 200];
    const ORDER_TTL_MS = 30 * 60 * 1000;

    function mmss(ms) {
      const total = Math.max(0, Math.floor(ms / 1000));
      const m = Math.floor(total / 60);
      const sec = total % 60;
      return `${m}:${String(sec).padStart(2, "0")}`;
    }

    /**
     * The live recharge order, kept outside the component.
     *
     * `SectionInner` mounts only the active tab, so switching to 模型 and back destroyed this
     * component — and with it the order, the countdown and the poll that refreshes the
     * balance the moment the payment lands. The user was left waiting for the 45-second
     * status poll, or never saw that the top-up had arrived at all.
     */
    const rechargeOrderStore = { order: null, status: null };

    function RechargeTab({ state, canRecharge, onRecharge, onPoll, onRefresh, onRedeem }) {
      /**
       * The selected amount starts unset and is filled from the pay centre's own presets.
       *
       * It used to be a hardcoded 20. On a site whose presets are [50, 100] that value is
       * not in the list, so no tile looks selected while the custom field shows 20 — a
       * quiet contradiction on the screen where money is chosen. `null` means "the user has
       * not picked yet", which is also what makes the smallest preset the default rather
       * than a number baked in here.
       */
      const [amount, setAmount] = useState(DEFAULT_PRESETS[0]);
      /** Whether the user has chosen an amount, so a late price table must not override it. */
      const amountChosen = useRef(false);
      const [custom, setCustom] = useState("");
      const [order, setOrderState] = useState(() => rechargeOrderStore.order);
      const [status, setStatusState] = useState(() => rechargeOrderStore.status);
      /** Write through to the module store so a remount picks the order back up. */
      const setOrder = (next) => { rechargeOrderStore.order = next; setOrderState(next); };
      const setStatus = (next) => { rechargeOrderStore.status = next; setStatusState(next); };
      const [code, setCode] = useState("");
      // Open by default for anyone who cannot pay their way in: no pay centre at
      // all, or a zero balance with a code in hand. A redeem field folded behind
      // a small link is the one thing that could unblock them, hidden.
      // Below the gateway's minimum top-up (¥1) the account cannot be rescued by
      // paying a little more, so a code is the realistic way through.
      const startingBalance = Number(state.profile?.balance);
      const broke = Number.isFinite(startingBalance) && startingBalance < 1;
      const [showRedeem, setShowRedeem] = useState(!canRecharge || broke);
      const [redeeming, setRedeeming] = useState(false);
      /** Stays under the code field until the next attempt. */
      const [redeemError, setRedeemError] = useState("");
      const [opening, setOpening] = useState(false);
      const [now, setNow] = useState(() => Date.now());
      const timer = useRef(null);

      // The pay centre publishes its own price table as JS literals in the
      // recharge page. Reading it means an operator editing the discount tiers
      // does not need the plugin rebuilt to stay honest; the configured values
      // are the fallback, not the source of truth.
      const [live, setLive] = useState(null);
      useEffect(() => {
        if (!canRecharge) return undefined;
        let alive = true;
        call("/recharge/pricing", { method: "POST", body: { theme: currentTheme() } })
          // Keep the answer either way: `source` says whether these numbers came from the
          // pay centre or from the plugin's own config, and a guess about money has to be
          // labelled as one. A self-hosted pay centre with a different template answers
          // "充值页没有公布价格表", which used to leave 2.40 倍 standing unqualified.
          .then((result) => {
            if (!alive || !result) return;
            setLive(result);
            // Adopt the smallest preset only while the user has not chosen one.
            const first = Array.isArray(result.presets) && result.presets.length > 0
              ? Number(result.presets[0])
              : undefined;
            // Adopt the site's smallest preset only while the user has not picked one.
            if (Number.isFinite(first) && !(amountChosen.current === true)) setAmount(first);
          })
          .catch(() => { /* the configured values remain */ });
        return () => { alive = false; };
      }, [canRecharge]);

      const baseMultiplier = Number(live?.multiplier ?? state.rechargeMultiplier) > 0
        ? Number(live?.multiplier ?? state.rechargeMultiplier)
        : 2;
      // Prefer the pay centre's current tiers over the configured fallback.
      const tiers = Array.isArray(live?.tiers) && live.tiers.length > 0
        ? live.tiers
        : Array.isArray(state.rechargeTiers) ? state.rechargeTiers : [];
      const PRESETS = Array.isArray(live?.presets) && live.presets.length > 0
        ? live.presets
        : DEFAULT_PRESETS;

      // The pay centre rounds the final credit, not the tier's reciprocal rate.
      const creditAt = (yuan) => {
        const n = Number(yuan);
        if (!Number.isFinite(n) || n <= 0) return 0;
        for (const tier of tiers) {
          const min = Number(tier?.minYuan);
          const rate = Number(tier?.rate);
          if (Number.isFinite(min) && Number.isFinite(rate) && rate > 0 && n >= min) {
            return Math.round((n / rate) * 100) / 100;
          }
        }
        return Math.round(n * baseMultiplier * 100) / 100;
      };

      const value = custom !== "" ? Number(custom) : amount;
      const validCustom = custom === "" || /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(custom);
      const validAmount = validCustom && Number.isFinite(value) && value > 0;
      const credit = validAmount ? creditAt(value) : 0;
      const multiplier = validAmount ? credit / value : baseMultiplier;

      // What the next tier is worth, so the discount is visible before paying.
      const nextTier = validAmount
        ? tiers
            .filter((t) => Number(t?.minYuan) > value)
            .sort((a, b) => Number(a.minYuan) - Number(b.minYuan))[0]
        : undefined;

      useEffect(() => {
        if (!canRecharge) setShowRedeem(true);
      }, [canRecharge]);

      useEffect(() => {
        if (!order) return undefined;
        const tick = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(tick);
      }, [order]);

      const expiresAt = order && order.createdAt ? order.createdAt + ORDER_TTL_MS : null;
      const leftMs = expiresAt === null ? null : expiresAt - now;
      const expired = leftMs !== null && leftMs <= 0;

      useEffect(() => {
        if (!order || expired) return undefined;
        timer.current = setInterval(async () => {
          try {
            const result = await onPoll(order.orderNo);
            setStatus(result);
            if (result.tone === "done" || result.tone === "error") {
              clearInterval(timer.current);
              timer.current = null;
              // Settled: the next mount starts from a clean slate instead of showing a
              // finished order forever.
              rechargeOrderStore.order = null;
              if (result.tone === "done") {
                toastStore.push(result.text || "充值已到账");
                await onRefresh();
              }
            }
          } catch (e) {
            clearInterval(timer.current);
            timer.current = null;
            toastStore.push(
              "查询订单失败：" + (e instanceof Error ? e.message : String(e)) + "；可点顶部「刷新」核对余额",
              "error",
            );
          }
        }, 5000);
        return () => { if (timer.current) clearInterval(timer.current); };
      }, [order, onPoll, onRefresh, expired]);

      const start = async () => {
        if (opening || !validAmount) return;
        const tab = window.open("", "_blank");
        setOpening(true);
        setStatus(null);
        try {
          const data = await onRecharge(value);
          const target = data.checkoutUrl || data.url;
          const opened = tab !== null;
          // The placeholder window is the only one opened inside the user's click; once
          // `onRecharge` has been awaited this is a background call and every browser
          // blocks it. Saying "已打开支付页" while nothing opened was a lie the panel told
          // for thirty minutes, polling an order the user never saw.
          if (opened) tab.location.href = target;
          else toastStore.push("浏览器拦截了支付页弹窗：允许弹窗后点「打开支付页」，或直接复制链接", "error");
          if (data.orderNo) {
            setNow(Date.now());
            setOrder({ ...data, createdAt: Date.now(), opened });
          }
        } catch (e) {
          if (tab) tab.close();
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setOpening(false);
        }
      };

      const reopen = () => {
        const target = order && (order.checkoutUrl || order.url);
        if (target) window.open(target, "_blank", "noopener");
        else toastStore.push("没有可用的支付链接，请重新下单", "error");
      };

      const redeem = async () => {
        const trimmed = code.trim();
        if (!trimmed || redeeming) return;
        setRedeeming(true);
        setRedeemError("");
        try {
          const result = await onRedeem(trimmed);
          setCode("");
          if (canRecharge) setShowRedeem(false);
          toastStore.push(result?.profile ? `兑换成功，余额 ${money(result.profile.balance)}` : "兑换成功");
          await onRefresh();
        } catch (e) {
          const said = e instanceof Error ? e.message : String(e);
          // A toast lives 2.8 s; a wrong code deserves to stay next to the field you have to
          // correct, exactly like a rejected password does on the sign-in card.
          setRedeemError(said);
          toastStore.push(said, "error");
        } finally {
          setRedeeming(false);
        }
      };

      const redeemBlock = h("div", { className: canRecharge ? "s2a-redeem-box" : "s2a-block" },
        canRecharge
          ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between" } },
              h("button", {
                type: "button",
                className: "s2a-link-action",
                style: { display: "inline-flex", alignItems: "center", gap: 6, paddingLeft: 2 },
                onClick: () => setShowRedeem((v) => !v),
              },
                h(IconGift, { size: 14 }),
                h("span", null, showRedeem ? "收起兑换码" : "使用兑换码")),
            )
          : h("div", { className: "s2a-block-head" },
              h("h4", { className: "s2a-block-title" },
                h(IconGift, { size: 14 }),
                h("span", null, "兑换码充值")),
            ),
        !canRecharge
          ? h("div", { style: { fontSize: 12.5, lineHeight: "18px", color: "var(--s2a-ink-2)" } },
              "当前网关未配置在线支付站，你可以直接输入兑换码增加余额，或联系站点管理员充值。")
          : null,
        showRedeem
          ? h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
              h("div", { style: { flex: 1, minWidth: 0 } },
                h(TextField, {
                  size: "sm",
                  "aria-label": "兑换码",
                  placeholder: "输入兑换码",
                  value: code,
                  onChange: (e) => setCode(e.target.value),
                  onKeyDown: (e) => { if (e.key === "Enter" && code.trim()) redeem(); },
                })),
              h(Button, {
                size: "sm",
                variant: code.trim() ? "primary" : "default",
                onClick: redeem,
                disabled: !code.trim() || redeeming,
              }, redeeming ? "兑换中…" : "兑换"),
            )
          : null,
        showRedeem && redeemError !== ""
          ? h("p", { className: "s2a-redeem-error", role: "alert" }, redeemError)
          : null,
      );

      if (!canRecharge) {
        return h("div", { className: "s2a-pane" }, redeemBlock);
      }

      const gridCols = PRESETS.length <= 5
        ? PRESETS.length
        : PRESETS.length === 6 ? 3 : PRESETS.length === 8 ? 4 : null;

      const rateSourceTag = live?.source === "live" ? "（来自支付站）" : "（按插件配置估算）";

      return h("div", { className: "s2a-pane" },
        h("div", { className: "s2a-rate-bar" },
          // The headline rate is the base one; a tiered amount is called out on
          // its own tile and in the estimate below, so naming the selected rate
          // here would contradict half the tiles.
          h("span", null,
            tiers.length === 0
              ? `当前汇率${rateSourceTag}· 1 元 = ${baseMultiplier.toFixed(2)} 元额度`
              : `基础汇率${rateSourceTag}· 1 元 = ${baseMultiplier.toFixed(2)} 元额度，单笔越高单价越低`),
          h("span", { style: { color: "var(--s2a-ink-3)" } }, "支付成功后自动同步余额"),
        ),

        h("div", {
          className: "s2a-amount-grid",
          role: "radiogroup",
          "aria-label": "充值金额",
          "data-layout": gridCols === null ? "wrap" : "row",
          style: gridCols !== null ? { "--s2a-cols": String(gridCols) } : undefined,
        },
          PRESETS.map((preset) => {
            const selected = custom === "" && amount === preset;
            return h("button", {
              key: preset,
              type: "button",
              role: "radio",
              "aria-checked": selected,
              "data-selected": selected ? "true" : "false",
              className: "s2a-amount-tile",
              onClick: () => { amountChosen.current = true; setAmount(preset); setCustom(""); },
            },
              h("span", { className: "s2a-amount-main" }, "¥" + preset),
              h("span", { className: "s2a-amount-sub" }, "得 " + money(creditAt(preset))),
            );
          }),
        ),

        h(TextField, {
          size: "sm",
          "aria-label": "自定义充值金额（元）",
          placeholder: "或输入自定义充值金额",
          inputMode: "decimal",
          value: custom,
          leading: h("span", { style: { fontWeight: 500 } }, "¥"),
          trailing: h("span", { style: { fontSize: 12, color: "var(--s2a-ink-3)", paddingRight: 4 } }, "元"),
          "aria-invalid": custom !== "" && !validAmount,
          hint: custom !== "" && !validAmount ? "请输入大于 0 的金额，最多保留两位小数" : undefined,
          onChange: (e) => { amountChosen.current = true; setCustom(e.target.value); },
        }),

        h("div", { className: "s2a-checkout-bar" },
          h("div", { className: "s2a-checkout-info" },
            h("div", { className: "s2a-checkout-label" },
              validAmount && multiplier !== baseMultiplier
                ? `预计到账额度 · ${multiplier.toFixed(2)} 倍${live?.source === "live" ? "" : "（按插件配置估算）"}`
                : "预计到账额度"),
            h("div", { className: "s2a-checkout-credit" }, validAmount ? money(credit) : "—"),
            // The discount is only a discount if the user can see it. Naming the
            // next threshold turns "单笔越高单价越低" from a claim into a choice.
            nextTier === undefined
              ? null
              : h("div", { className: "s2a-checkout-hint" },
                  `充到 ${money(Number(nextTier.minYuan))} 到账 `
                  + `${(creditAt(Number(nextTier.minYuan)) / Number(nextTier.minYuan)).toFixed(2)} 倍`
                  + `（${money(creditAt(Number(nextTier.minYuan)))}）`),
          ),
          h(Button, {
            variant: "primary",
            onClick: start,
            disabled: !state.loggedIn || !validAmount || opening,
          },
            opening ? "正在创建订单…" : "前往支付",
            !opening ? h(IconExternal, { size: 13 }) : null),
        ),

        order
          ? h(Alert, {
              tone: expired
                ? "warn"
                : status
                  ? status.tone === "done" ? "ok" : status.tone === "error" ? "error" : "info"
                  : "info",
              title: "订单 " + order.orderNo + (leftMs !== null && !expired ? ` · 剩余 ${mmss(leftMs)}` : " · 已过期"),
              action: h(Button, {
                size: "sm",
                variant: expired ? "primary" : "default",
                onClick: expired ? start : reopen,
                disabled: expired && (opening || !validAmount),
              }, expired ? "重新下单" : "打开支付页"),
            },
              expired
                ? "订单已超过 30 分钟有效期，未付款则已自动作废，可点击重新下单。"
                : status
                  ? status.text
                  : order.opened === false
                    ? "订单已创建，但支付页被浏览器拦住了：点「打开支付页」继续，到账后余额会自动刷新。"
                    : "已打开支付页，等待付款确认…到账后余额会自动刷新，无需守在此页。")
          : null,

        redeemBlock,
      );
    }

    // --------------------------------------------------- account & key

    function ProvisionReport({ steps, ready }) {
      if (!Array.isArray(steps)) return null;
      const notable = steps.filter((s) => !s.ok && s.tone !== "warn");
      if (notable.length === 0) return null;
      return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { style: { fontSize: 12, fontWeight: 600, color: "var(--s2a-warn-ink)" } },
          ready === false ? "开通未完成" : "部分开通步骤未完成"),
        notable.map((s) =>
          h(Alert, { key: s.id, tone: "error", title: s.label }, asText(s.error) || "失败")),
      );
    }

    function AccountKeyTab({ state, steps, ready, pending, onCreateKey, onReveal, onLogout }) {
      const [revealed, setRevealed] = useState("");
      const [copied, setCopied] = useState(false);
      const [confirming, setConfirming] = useState(false);
      const hideTimer = useRef(null);
      const copyTimer = useRef(null);

      useEffect(() => () => {
        if (hideTimer.current) clearTimeout(hideTimer.current);
        if (copyTimer.current) clearTimeout(copyTimer.current);
      }, []);

      const copy = async () => {
        let text = revealed;
        try {
          if (!text) text = (await onReveal()).key;
          setRevealed(text);
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
          return;
        }
        // Arm the hide timer before touching the clipboard. `navigator.clipboard` is
        // undefined in a non-secure context — which is exactly how DSH is reached over
        // http:// on a LAN or through a tunnel — and the old order left the plaintext key
        // on screen until the tab was closed, because the timer was only set after a
        // successful write. The user still gets the value to copy by hand.
        if (hideTimer.current) clearTimeout(hideTimer.current);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        hideTimer.current = setTimeout(() => setRevealed(""), 8000);
        copyTimer.current = setTimeout(() => setCopied(false), 2000);
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          toastStore.push("密钥已复制，8 秒后自动隐藏");
        } catch {
          toastStore.push("浏览器不允许写剪贴板，请手动选择上面的密钥（8 秒后自动隐藏）", "error");
        }
      };

      const confirmRebuild = async () => {
        setConfirming(false);
        setRevealed("");
        await onCreateKey();
      };

      const usage = state.usage || {};
      const subs = Array.isArray(state.subscriptions?.subscriptions) ? state.subscriptions.subscriptions : [];
      const cost = (key) => {
        const v = Number(usage[key]);
        return Number.isFinite(v) ? money(v) : null;
      };
      const today = cost("today_cost") ?? cost("todayCost") ?? cost("cost_today");
      const total = cost("total_cost") ?? cost("month_cost") ?? cost("cost_month");
      const reqNum = Number(usage.total_requests ?? usage.request_count);
      const requests = Number.isFinite(reqNum) ? String(reqNum) : null;
      const hasUsage = Boolean(today || total || requests);

      return h("div", { className: "s2a-pane" },
        // API Key block
        h("section", { className: "s2a-block", "aria-label": "API 密钥" },
          h("div", { className: "s2a-block-head" },
            h("h4", { className: "s2a-block-title" },
              h(IconKey, { size: 14 }),
              h("span", null, "API 密钥")),
            h("span", { className: "s2a-tag" }, state.keyName || "dsh"),
          ),
          h("div", { className: "s2a-key-row" },
            h("code", {
              className: "s2a-key-code",
              "data-empty": !state.hasKey ? "true" : undefined,
            }, revealed || state.keyMasked || "尚未创建"),
            h(Button, { onClick: copy, disabled: !state.hasKey },
              copied ? h(IconCheck, { size: 13 }) : h(IconCopy, { size: 13 }),
              copied ? "已复制" : "复制"),
            state.hasKey
              ? h(Button, {
                  variant: confirming ? "danger" : "default",
                  onClick: () => setConfirming((v) => !v),
                  disabled: pending.key,
                }, pending.key ? "处理中…" : "重建")
              : h(Button, {
                  variant: "primary",
                  onClick: onCreateKey,
                  disabled: pending.key,
                }, pending.key ? "创建中…" : "创建"),
          ),
          confirming
            ? h(Alert, {
                tone: "warn",
                title: "确认轮换密钥？",
                action: h("div", { style: { display: "flex", gap: 6, flexShrink: 0 } },
                  h(Button, { size: "sm", variant: "ghost", onClick: () => setConfirming(false) }, "取消"),
                  h(Button, { size: "sm", variant: "danger", onClick: confirmRebuild, disabled: pending.key }, "确认重建"),
                ),
              }, "系统会先新建密钥并写入本机凭据库，再作废旧密钥。")
            : h("p", { className: "s2a-note" },
                state.hasKey
                  ? "密钥存放在本机凭据库中，页面默认仅显示掩码。"
                  : "尚未创建 API 密钥。点击右侧「创建」将在网关生成专用密钥并写入本机凭据库。"),
        ),

        // Usage & subscriptions
        hasUsage || subs.length > 0
          ? h("section", { className: "s2a-block", "aria-label": "用量与订阅" },
              h("div", { className: "s2a-block-head" },
                h("h4", { className: "s2a-block-title" }, "用量与订阅"),
              ),
              hasUsage
                ? h("div", { className: "s2a-stats-grid" },
                    h("div", { className: "s2a-stat-cell" },
                      h("span", { className: "s2a-stat-label" }, "今日消费"),
                      h("span", {
                        className: "s2a-stat-val",
                        title: today === null ? "站点没有返回今日消费数据" : undefined,
                      }, today ?? "—"),
                    ),
                    h("div", { className: "s2a-stat-cell" },
                      h("span", { className: "s2a-stat-label" }, "累计消费"),
                      h("span", { className: "s2a-stat-val" }, total ?? "—"),
                    ),
                    h("div", { className: "s2a-stat-cell" },
                      h("span", { className: "s2a-stat-label" }, "请求次数"),
                      h("span", { className: "s2a-stat-val" }, requests ? requests + " 次" : "—"),
                    ),
                  )
                : null,
              subs.length > 0
                ? h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
                    subs.map((entry, idx) =>
                      h("div", { key: idx, className: "s2a-sub-item" },
                        h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
                          h("span", { style: { fontSize: 13, fontWeight: 500 } }, entry.group_name || "订阅套餐"),
                          entry.days_remaining !== null && entry.days_remaining !== undefined
                            ? h("span", { className: "s2a-tag" }, `剩余 ${entry.days_remaining} 天`)
                            : null,
                        ),
                        h(Bar, { label: "日额度", value: entry.daily_progress }),
                        h(Bar, { label: "周额度", value: entry.weekly_progress }),
                        h(Bar, { label: "月额度", value: entry.monthly_progress }),
                      )))
                : null,
            )
          : null,

        h(ProvisionReport, { steps, ready }),

        // Connection info & sign out
        h("section", { className: "s2a-block", "aria-label": "账户连接" },
          h("div", { className: "s2a-kv-list" },
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "登录邮箱"),
              h("span", { className: "s2a-kv-v" }, state.email || "已登录"),
            ),
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "中转网关"),
              h("code", { className: "s2a-kv-v", style: { fontFamily: "var(--s2a-code)", fontSize: 12 } },
                state.apiBase || "—"),
            ),
          ),
          h("div", {
            style: {
              display: "flex",
              justifyContent: "flex-end",
              paddingTop: 8,
              borderTop: "0.5px solid var(--s2a-border-2)",
            },
          },
            h(Button, {
              size: "sm",
              variant: "danger-ghost",
              onClick: onLogout,
              disabled: pending.logout,
            },
              h(IconLogOut, { size: 13 }),
              pending.logout ? "正在退出…" : "退出登录"),
          ),
        ),
      );
    }

    // ---------------------------------------------------------- diagnose

    const DEFAULT_DIAG_ITEMS = [
      { id: "login", label: "登录状态", detail: "检查本地会话记录" },
      { id: "token", label: "访问令牌", detail: "校验网关访问令牌是否有效" },
      { id: "key", label: "API 密钥", detail: "检查本机凭据库中的专用密钥" },
      { id: "profile", label: "账号资料", detail: "读取上游账号信息" },
      { id: "balance", label: "余额", detail: "确认账户是否存在可用余额" },
      { id: "group", label: "密钥分组", detail: "验证密钥是否已绑定可用分组" },
      { id: "catalog", label: "模型目录", detail: "测试 /v1/models 目录拉取" },
    ];

    function DiagnoseTab({ state, onDiagnose }) {
      const [result, setResult] = useState(null);
      const [busy, setBusy] = useState(false);

      const run = async () => {
        setBusy(true);
        try {
          setResult(await onDiagnose());
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setBusy(false);
        }
      };

      const rows = result && Array.isArray(result.checks) ? result.checks : null;

      return h("div", { className: "s2a-pane" },
        h("div", { className: "s2a-toolbar", style: { justifyContent: "space-between" } },
          h("span", { style: { fontSize: 12.5, color: "var(--s2a-ink-2)" } },
            "逐项核验连接、凭据、分组与模型目录，定位异常环节。"),
          h(Button, {
            size: "sm",
            variant: result ? "default" : "primary",
            onClick: run,
            disabled: busy || !state.loggedIn,
          },
            h(IconRefresh, { size: 13, spinning: busy }),
            busy ? "诊断中…" : result ? "重新诊断" : "运行诊断"),
        ),

        result
          ? h(Alert, { tone: result.ok ? "ok" : "warn" }, result.summary)
          : null,

        h("div", { className: rows ? "s2a-list-frame" : "s2a-list-frame s2a-diag-idle" },
          rows
            ? rows.map((check) =>
                h("div", { key: check.id, className: "s2a-diag-row" },
                  h("span", {
                    className: "s2a-diag-icon",
                    style: { color: check.ok ? "var(--s2a-ok-ink)" : "var(--s2a-warn-ink)" },
                  }, check.ok ? h(IconCheckCircle, { size: 15 }) : h(IconAlert, { size: 15 })),
                  h("span", { className: "s2a-diag-label" }, check.label),
                  h("span", {
                    className: "s2a-diag-detail",
                    style: { color: check.ok ? "var(--s2a-ink)" : "var(--s2a-warn-ink)" },
                  }, check.detail ?? (check.ok ? "正常" : "异常")),
                ))
            : [
                h("div", { key: "__idle_head__", className: "s2a-diag-idle-head" },
                  busy ? "正在逐项诊断…" : "尚未运行 · 点右上角「运行诊断」开始"),
                ...DEFAULT_DIAG_ITEMS.map((item) =>
                  h("div", { key: item.id, className: "s2a-diag-row" },
                    h("span", { className: "s2a-diag-icon" },
                      h("span", { className: "s2a-dot", style: { background: "var(--s2a-border-4)", width: 6, height: 6 } })),
                    h("span", { className: "s2a-diag-label" }, item.label),
                    h("span", { className: "s2a-diag-detail", style: { color: "var(--s2a-ink-3)" } }, item.detail),
                  )),
              ],
        ),
      );
    }

    // --------------------------------------------------------- skeleton

    /**
     * First-paint placeholder.
     *
     * A real gateway answers `/status` in 4–6 seconds (four control-plane reads behind one route),
     * and a bare stack of grey blocks for that long reads as "this thing is stuck". One sentence
     * plus a running second count costs nothing and answers the only question the user has.
     */
    function Skeleton() {
      const [elapsed, setElapsed] = useState(0);
      useEffect(() => {
        const timer = setInterval(() => setElapsed((n) => n + 1), 1000);
        return () => clearInterval(timer);
      }, []);
      return h("div", { className: "s2a-shell", "aria-busy": "true", "aria-label": "加载中" },
        h("p", { className: "s2a-skel-note", role: "status" },
          elapsed < 3
            ? "正在读取站点…"
            : `正在读取站点…已 ${elapsed} 秒。站点响应慢时会这样，稍等一会儿；一直不动点右上角「刷新」。`),
        h("div", { className: "s2a-topbar" },
          h("div", { className: "s2a-skel", style: { width: 130, height: 20 } }),
          h("div", { className: "s2a-skel", style: { width: 68, height: 28 } }),
        ),
        h("div", { className: "s2a-hero" },
          h("div", { style: { display: "flex", flexDirection: "column", gap: 8, flex: 1 } },
            h("div", { className: "s2a-skel", style: { width: "48%", height: 16 } }),
            h("div", { className: "s2a-skel", style: { width: "36%", height: 13 } }),
          ),
          h("div", { className: "s2a-skel", style: { width: 96, height: 32 } }),
        ),
        h("div", { className: "s2a-skel", style: { width: "100%", height: 38, borderRadius: 12 } }),
        h("div", { className: "s2a-list-frame", style: { padding: 12, display: "flex", flexDirection: "column", gap: 10 } },
          h("div", { className: "s2a-skel", style: { width: "86%", height: 18 } }),
          h("div", { className: "s2a-skel", style: { width: "74%", height: 18 } }),
          h("div", { className: "s2a-skel", style: { width: "80%", height: 18 } }),
        ),
      );
    }

    // ------------------------------------------------------------- root

    function SectionInner() {
      const { state, error } = useStatus();
      const toasts = useToasts();
      const [pending, setPending] = useState({});
      const [steps, setSteps] = useState(null);
      const [ready, setReady] = useState(undefined);
      const [announcements, setAnnouncements] = useState([]);
      const [dismissedAnn, setDismissedAnn] = useState(readDismissedAnn);
      const [annExpanded, setAnnExpanded] = useState(false);
      const [tab, setTab] = useState(() => tabIntent.consume() || readActiveTab());

      useEffect(() => {
        return tabIntent.subscribe((next) => {
          if (VALID_TABS.includes(next)) {
            tabIntent.consume();
            setTab(next);
          }
        });
      }, []);

      const selectTab = useCallback((next) => {
        setTab(next);
        try {
          window.localStorage.setItem(TAB_KEY, next);
        } catch {
          // Private mode or full quota: switching still works in memory.
        }
      }, []);

      const run = useCallback(async (key, fn) => {
        setPending((prev) => ({ ...prev, [key]: true }));
        try {
          return await fn();
        } finally {
          setPending((prev) => ({ ...prev, [key]: false }));
        }
      }, []);

      useEffect(() => {
        let cancelled = false;
        call("/announcements")
          .then((data) => { if (!cancelled) setAnnouncements(Array.isArray(data.items) ? data.items : []); })
          .catch(() => {});
        return () => { cancelled = true; };
      }, [state && state.loggedIn]);

      const onAuth = useCallback((input) => run("auth", async () => {
        const data = await call("/auth", { method: "POST", body: input, timeoutMs: 120000 });
        statusStore.accept(data.state);
        setSteps(data.steps ?? null);
        setReady(data.ready);
        toastStore.push(data.mode === "register" ? "注册成功，密钥已就绪" : "已登录");
        return data;
      }), [run]);

      const onLogout = useCallback(() => run("logout", async () => {
        const data = await call("/logout", { method: "POST", body: {} });
        statusStore.accept(data.state);
        setSteps(null);
        setReady(undefined);
        // The order belonged to the account that just left; keeping it would show its
        // number and checkout link to the next one.
        rechargeOrderStore.order = null;
        rechargeOrderStore.status = null;
        toastStore.push("已退出登录");
      }), [run]);

      const onCreateKey = useCallback(() => run("key", async () => {
        const force = !!statusStore.state?.hasKey;
        const data = await call("/key", { method: "POST", body: force ? { force: true } : {} });
        statusStore.accept(data.state);
        toastStore.push(force ? "密钥已重建" : "密钥已创建");
      }), [run]);

      const onReveal = useCallback(() => call("/key/reveal", { method: "POST", body: {} }), []);

      const onRefreshModels = useCallback(() => run("models", async () => {
        const result = await call("/models/refresh", { method: "POST", body: {}, timeoutMs: 120000 });
        await statusStore.refresh();
        if (result.error) toastStore.push(result.error.message || "同步失败", "error");
        else toastStore.push(`已同步 ${result.count} 个模型`);
        return result;
      }), [run]);

      const onSaveVisible = useCallback(async (ids) => {
        await call("/models/visible", { method: "POST", body: { ids } });
        await statusStore.refresh();
      }, []);

      const onSaveContext = useCallback(async (id, contextWindow) => {
        await call("/models/context", { method: "POST", body: { id, contextWindow } });
        await statusStore.refresh();
      }, []);

      const onCheckHealth = useCallback(() => run("health", async () => {
        const result = await call("/models/health", { method: "POST", body: {}, timeoutMs: 120000 });
        await statusStore.refresh();
        return result;
      }), [run]);

      /**
       * Measure context windows the shipped table does not know.
       *
       * The backend refuses to write an empty result, and a model that cannot be
       * reached is reported by id rather than failing the batch, so "two of five
       * measured" is a usable answer here.
       */
      const onMeasureContext = useCallback((ids) => run("measure", async () => {
        const result = await call("/models/measure", { method: "POST", body: { ids }, timeoutMs: 300000 });
        await statusStore.refresh();
        return result;
      }), [run]);

      const onDiagnose = useCallback(() => call("/diagnose"), []);

      const onRecharge = useCallback(async (amountYuan) => {
        const theme = currentTheme();
        try {
          return await call("/recharge", { method: "POST", body: { amountYuan, theme } });
        } catch (error) {
          // One graceful degradation, not a catch-all. Order creation can fail because the
          // pay centre has no configured base (`no_pay_center`, where a plain signed link
          // is still the best offer) or because the request was rejected — invalid amount,
          // expired token, 45-second timeout. Swallowing every failure turned all of them
          // into "opened the payment page", with no order to poll and no reason shown.
          if (!(error instanceof ApiError) || error.code !== "no_pay_center") throw error;
          const link = await call("/recharge/link", { method: "POST", body: { theme } });
          toastStore.push("这个网关没有在线支付站，已改为打开普通充值页；也可以直接用兑换码", "warn");
          return { url: link.url, orderNo: null };
        }
      }, []);

      const onPoll = useCallback((orderNo) => call("/recharge/status", { method: "POST", body: { orderNo } }), []);
      const onRedeem = useCallback((code) => call("/redeem", { method: "POST", body: { code } }), []);
      const onRefresh = useCallback(() => statusStore.refresh(), []);

      // Initial loading or missing host backend
      if (state === null) {
        if (error) {
          return h("div", { className: "s2a-shell" },
            h("div", { className: "s2a-topbar" },
              h("h2", { className: "s2a-page-title" }, "dsh-sub2api"),
            ),
            h(Alert, { tone: "error", title: "面板无法连接插件后端" }, error),
            h("div", { className: "s2a-block" },
              h("div", { style: { fontSize: 13, fontWeight: 500 } }, "常见排查步骤"),
              h("div", { style: { fontSize: 12.5, lineHeight: "19px", color: "var(--s2a-ink-2)" } },
                "1. 在终端运行 ",
                h("code", { style: { fontFamily: "var(--s2a-code)", fontSize: 12 } }, "dsh plugin list"),
                " 确认插件已正确安装并启用。"),
              h("div", { style: { fontSize: 12.5, lineHeight: "19px", color: "var(--s2a-ink-2)" } },
                "2. 完全重启 DSH 服务后重新打开本设置页。"),
              h("div", { style: { marginTop: 4 } },
                h(Button, { size: "sm", variant: "primary", onClick: () => statusStore.refresh() },
                  h(IconRefresh, { size: 13 }),
                  "重新检测")),
            ),
          );
        }
        return h(Skeleton, null);
      }

      // Unauthenticated view
      if (!state.loggedIn) {
        return h("div", { className: "s2a-shell" },
          h(Toasts, { items: toasts }),
          h(LoginView, { state, busy: pending.auth === true, onAuth }),
        );
      }

      const canRecharge = state.canRecharge !== false;
      const host = hostLabel(state.apiBase);
      const balance = state.profile ? Number(state.profile.balance) : NaN;
      const isZero = Number.isFinite(balance) && balance <= 0;
      const shownCount = state.models?.models?.length ?? 0;
      const unread = announcements.filter((item) => !item.is_read);
      const topAnn = unread[0] ?? null;
      const topAnnKey = topAnn ? String(topAnn.id ?? topAnn.title ?? asText(topAnn.content ?? topAnn.body ?? "").slice(0, 40)) : "";
      const topAnnText = topAnn ? asText(topAnn.content ?? topAnn.body ?? "").trim() : "";
      const topAnnLong = topAnnText.length > 130;
      const showAnn = Boolean(topAnn && topAnnKey !== dismissedAnn);

      const dismissAnnouncement = () => {
        setDismissedAnn(topAnnKey);
        try {
          window.localStorage.setItem(DISMISSED_ANN_KEY, topAnnKey);
        } catch {
          // Ignore storage failure.
        }
      };

      const tabs = [
        { id: "models", label: "模型", count: shownCount > 0 ? shownCount : null },
        { id: "recharge", label: canRecharge ? "充值" : "兑换码", alertDot: isZero },
        { id: "account", label: "密钥与账户" },
        { id: "feedback", label: "反馈" },
        { id: "diagnose", label: "诊断" },
      ];

      const onTabKeyDown = (event, index) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          selectTab(tabs[(index + 1) % tabs.length].id);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          selectTab(tabs[(index - 1 + tabs.length) % tabs.length].id);
        }
      };

      return h("div", { className: "s2a-shell" },
        h(Toasts, { items: toasts }),

        // Page title bar
        h("header", { className: "s2a-topbar" },
          h("div", { className: "s2a-topbar-left" },
            h("h2", { className: "s2a-page-title" }, "dsh-sub2api"),
            host ? h("span", { className: "s2a-host-chip", title: state.apiBase }, host) : null,
          ),
          h("div", { className: "s2a-topbar-right" },
            state.version ? h("span", { className: "s2a-ver" }, "v" + state.version) : null,
            h(Button, {
              size: "sm",
              variant: "ghost",
              onClick: () => run("manualRefresh", async () => {
                await statusStore.refresh();
                toastStore.push("状态已刷新");
              }),
              disabled: pending.manualRefresh === true,
              title: "重新读取余额、用量与模型状态",
            },
              h(IconRefresh, { size: 13, spinning: pending.manualRefresh === true }),
              pending.manualRefresh === true ? "刷新中…" : "刷新"),
          ),
        ),

        // Site announcement
        showAnn
          ? h(Alert, {
              tone: "info",
              title: topAnn.title ?? "站点公告",
              onDismiss: dismissAnnouncement,
            },
              h("span", null, !topAnnLong || annExpanded ? topAnnText : topAnnText.slice(0, 128) + "…"),
              topAnnLong
                ? h("button", {
                    type: "button",
                    className: "s2a-link-action",
                    style: { color: "var(--s2a-accent-ink)", marginLeft: 4, padding: "0 4px" },
                    onClick: () => setAnnExpanded((v) => !v),
                  }, annExpanded ? "收起" : "展开")
                : null)
          : null,

        // Hero account & balance summary
        h(HeroSummary, {
          state,
          canRecharge,
          busy: pending.status === true,
          onRefresh: () => run("status", () => statusStore.refresh()),
          onOpenRecharge: () => selectTab("recharge"),
        }),

        // The server distinguishes "the gateway rejected this token" from "the read failed
        // this once" and sends it as `sessionExpired`. The panel used to ignore it, so an
        // expired login looked exactly like an empty account: balance "—", the email still
        // shown, and no hint that the fix is to sign in again.
        state.sessionExpired === true
          ? h(Alert, {
              tone: "warn",
              title: "登录状态已过期",
              action: h(Button, {
                size: "sm",
                variant: "primary",
                disabled: pending.logout === true,
                onClick: () => onLogout(),
              // The button said "重新登录" but runs a logout, and while it ran the label changed to
              // "退出中…" — three different stories for one click. Say what it does: the sign-in form
              // is what appears next, and the key survives.
              }, pending.logout === true ? "正在退出…" : "退出并重新登录"),
            },
              "站点拒绝了当前的访问令牌（多半是太久没用或令牌被轮换）。"
              + "点「退出并重新登录」，用同一个账号和密码登录即可；密钥会保留，不用重建。")
          : null,

        // Segmented tab navigation
        h("div", { className: "s2a-tabs", role: "tablist", "aria-label": "dsh-sub2api 功能分区" },
          tabs.map((item, idx) =>
            h("button", {
              key: item.id,
              type: "button",
              role: "tab",
              id: "sub2api-tab-" + item.id,
              "aria-selected": tab === item.id,
              "aria-controls": "sub2api-panel-" + item.id,
              tabIndex: tab === item.id ? 0 : -1,
              className: "s2a-tab",
              onClick: () => selectTab(item.id),
              onKeyDown: (e) => onTabKeyDown(e, idx),
            },
              h("span", null, item.label),
              item.count !== null && item.count !== undefined
                ? h("span", { className: "s2a-tab-count" }, String(item.count))
                : null,
              item.alertDot ? h("span", { className: "s2a-tab-dot", "aria-hidden": "true" }) : null,
            )),
        ),

        // Active tab panel
        h("div", { role: "tabpanel", id: "sub2api-panel-" + tab, "aria-labelledby": "sub2api-tab-" + tab },
          tab === "models"
            ? h(ModelsTab, {
                state,
                canRecharge,
                pending: {
                  models: pending.models === true,
                  health: pending.health === true,
                  measure: pending.measure === true,
                },
                onRefreshModels,
                onSaveVisible,
                onSaveContext,
                onCheckHealth,
                onMeasureContext,
                onGoRecharge: () => selectTab("recharge"),
              })
            : null,
          tab === "recharge"
            ? h(RechargeTab, {
                state,
                canRecharge,
                onRecharge,
                onPoll,
                onRefresh,
                onRedeem,
              })
            : null,
          tab === "account"
            ? h(AccountKeyTab, {
                state,
                steps,
                ready,
                pending,
                onCreateKey,
                onReveal,
                onLogout,
              })
            : null,
          tab === "feedback"
            ? h(FeedbackTab, { state, onDiagnose })
            : null,
          tab === "diagnose"
            ? h(DiagnoseTab, { state, onDiagnose })
            : null,
        ),

        error ? h(Alert, { tone: "error" }, error) : null,
      );
    }

    /**
     * Feedback.
     *
     * There was no way to reach the operator at all: money could be paid in and nothing else
     * happened. This composes the whole context a maintainer would ask for — version, gateway,
     * account, model count, the diagnostics summary — and hands it to the mail client. Nothing
     * is sent silently: the user sees exactly what will go out, and the API key is never part
     * of it.
     */
    function FeedbackTab({ state, onDiagnose }) {
      const [text, setText] = useState("");
      const [contact, setContact] = useState("");
      const [copied, setCopied] = useState(false);
      // Shown when the clipboard is refused: the composed text has to be reachable somehow.
      const [showText, setShowText] = useState(false);
      const [diag, setDiag] = useState(null);
      const [busy, setBusy] = useState(false);
      const to = typeof state.feedbackEmail === "string" && state.feedbackEmail !== ""
        ? state.feedbackEmail
        : "pscly@outlook.com";

      useEffect(() => {
        if (typeof onDiagnose !== "function") return undefined;
        let alive = true;
        setBusy(true);
        Promise.resolve(onDiagnose())
          .then((result) => { if (alive) setDiag(result ?? null); })
          .catch(() => {})
          .finally(() => { if (alive) setBusy(false); });
        return () => { alive = false; };
      }, []);

      const compose = () => {
        const lines = [
          text.trim() === "" ? "（请在这里写你的反馈）" : text.trim(),
          "",
          "—— 以下信息由插件自动附上，不含密钥 ——",
          `插件版本：${state.version ?? "未知"}`,
          `中转站：${state.apiBase ?? "未知"}`,
          `账号：${state.email ?? contact.trim() ?? "未登录"}`,
          `可选模型：${(state.models && state.models.models ? state.models.models.length : 0)} 个`,
          `最近目录状态：${state.models && state.models.error ? String(state.models.error.message ?? state.models.error).slice(0, 120) : "正常"}`,
        ];
        if (diag && Array.isArray(diag.checks)) {
          const broken = diag.checks.filter((check) => check.ok !== true);
          lines.push(`自检：${diag.summary ?? `${broken.length} 项异常`}`);
          for (const check of broken.slice(0, 5)) lines.push(`  · ${check.label}：${String(check.detail ?? "").slice(0, 90)}`);
        }
        return lines.join("\n");
      };

      const mailto = () => {
        const subject = `[dsh-sub2api 反馈] v${state.version ?? "?"} · ${state.email ?? "未登录"}`;
        return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(compose())}`;
      };

      /**
       * Put the composed message on the clipboard, and never fail silently.
       *
       * `navigator.clipboard` only exists in a secure context, and rejects even where it exists
       * (Permissions Policy). DSH is usually opened over `http://192.168.x.x:3081`, which is
       * exactly a non-secure context — the button used to do nothing at all there: no copy, no
       * toast, no fallback. So: try the modern API, fall back to the old `execCommand` path, and
       * when both are refused show the text on screen so it can be selected by hand.
       */
      const copy = async () => {
        const payload = `收件人：${to}\n\n${compose()}`;
        let done = false;
        try {
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(payload);
            done = true;
          }
        } catch {
          // fall through to the legacy path
        }
        if (!done && typeof document !== "undefined") {
          try {
            const area = document.createElement("textarea");
            area.value = payload;
            area.setAttribute("readonly", "readonly");
            area.style.position = "fixed";
            area.style.opacity = "0";
            document.body.appendChild(area);
            area.select();
            done = document.execCommand?.("copy") === true;
            area.remove();
          } catch {
            done = false;
          }
        }
        setCopied(done);
        if (done) {
          setTimeout(() => setCopied(false), 3000);
          return;
        }
        setShowText(true);
        toastStore.push("浏览器不允许写剪贴板，下面这段可以直接手动选中复制", "error");
      };

      return h("div", { className: "s2a-pane" },
        h("section", { className: "s2a-block", "aria-label": "反馈" },
          h("div", { className: "s2a-block-head" },
            h("h4", { className: "s2a-block-title" }, "反馈与客服"),
            h("span", { className: "s2a-tag" }, "20 元红包"),
          ),
          h(Alert, { tone: "warn", title: "合理反馈送 20 元额度红包" },
            h("div", null,
              "遇到报错、模型不可用、计费看不懂，或者想加功能，都写在这里发给我。",
              "只要反馈说得清、对我有帮助，就充值 20 元额度到你的账号。",
            ),
          ),
          h("div", { className: "s2a-field" },
            h("span", { className: "s2a-label" }, "你的反馈"),
            h("textarea", {
              className: "s2a-textarea",
              // The visible label above is a sibling `span`, so it names nothing; without
              // this the field is announced as an unnamed edit box.
              "aria-label": "你的反馈",
              rows: 5,
              placeholder: "发生了什么？什么时候开始的？点了什么之后出现的？越具体越好",
              value: text,
              onChange: (event) => setText(event.target.value),
            }),
          ),
          h(TextField, {
            label: "联系方式（选填，方便我回你）",
            placeholder: state.email ?? "邮箱 / QQ / 微信",
            value: contact,
            onChange: (event) => setContact(event.target.value),
          }),
          h("div", { className: "s2a-inline-row" },
            h("a", {
              className: "s2a-btn s2a-btn-primary",
              href: mailto(),
              onClick: () => { /* the href does the work; keep default navigation */ },
            }, h(IconExternal, { size: 13 }), "打开邮件发送"),
            // Not disabled when the box is empty: the composed message already carries the
            // environment block, and someone asking for help often has nothing to type yet —
            // a dead button there is the same as no button. Empty text becomes the placeholder
            // line 「（请在这里写你的反馈）」.
            h(Button, { onClick: copy },
              copied ? h(IconCheck, { size: 13 }) : h(IconCopy, { size: 13 }),
              copied ? "已复制" : "复制内容"),
            busy ? h("span", { className: "s2a-note" }, "正在收集自检信息…") : null,
          ),
          h("p", { className: "s2a-note" },
            `收件地址：${to}。上面这些信息会一起带过去——版本、中转站、账号、模型数和自检结论，`,
            "不包含 API 密钥，也不包含你的对话内容。没有邮件客户端时用「复制内容」自己发一封就行。",
          ),
          showText
            ? h("div", { className: "s2a-fallback-text" },
                h("div", { className: "s2a-note" }, "剪贴板不可用（这个页面不是 https），下面是完整内容，选中复制即可："),
                h("pre", { className: "s2a-fallback-pre", tabIndex: 0 }, `收件人：${to}\n\n${compose()}`))
            : null,
        ),
      );
    }

    function Section() {
      useEffect(() => {
        installStyles(typeof document === "undefined" ? undefined : document);
      }, []);
      return h("div", { "data-sub2api": "" }, h(Boundary, null, h(SectionInner, null)));
    }

    // ------------------------------------------------------ login nudge

    function LoginNudgeInner() {
      const { state } = useStatus();
      const [fallbackHint, setFallbackHint] = useState(false);

      useEffect(() => {
        installStyles(typeof document === "undefined" ? undefined : document);
      }, []);

      useEffect(() => {
        if (!fallbackHint) return undefined;
        const id = setTimeout(() => setFallbackHint(false), 4000);
        return () => clearTimeout(id);
      }, [fallbackHint]);

      if (state === null) return null;

      const canRecharge = state.canRecharge !== false;

      if (state.loggedIn === true && state.hasKey !== true) {
        // Signed in but with no key on this profile. That is a different fix from a login:
        // the account tab's 创建 button, not the login form. Checked before balance because
        // without a key nothing else can work, whatever the balance says.
        return h("button", {
          type: "button",
          "data-sub2api": "",
          className: "s2a-nudge",
          "data-tone": "warn",
          onClick: () => {
            if (!openPluginSettings("account")) setFallbackHint(true);
          },
        },
          h("span", { className: "s2a-dot", style: { width: 7, height: 7, background: "var(--s2a-warn)" } }),
          h("span", null,
            fallbackHint
              ? "请打开左下角 设置 → dsh-sub2api →「密钥与账户」点「创建」"
              : "已登录，当前配置缺少 API 密钥"),
          !fallbackHint
            ? h("span", { className: "s2a-nudge-cta" }, "去创建", h(IconChevronRight, { size: 12 }))
            : null,
        );
      }

      if (state.loggedIn === true) {
        const balance = Number(state.profile?.balance);
        if (Number.isFinite(balance) && balance <= 0) {
          return h("button", {
            type: "button",
            "data-sub2api": "",
            className: "s2a-nudge",
            "data-tone": "bad",
            onClick: () => {
              if (!openPluginSettings("recharge")) setFallbackHint(true);
            },
          },
            h("span", { className: "s2a-dot", style: { width: 7, height: 7, background: "var(--s2a-bad)" } }),
            h("span", null,
              fallbackHint
                ? "请打开左下角 设置 → dsh-sub2api 补充额度"
                : canRecharge
                  ? "dsh-sub2api 余额为 0，暂无法调用模型"
                  : "dsh-sub2api 余额为 0，需要兑换码或联系管理员"),
            !fallbackHint
              ? h("span", { className: "s2a-nudge-cta" },
                  // The gateway has promo codes enabled, so "去充值" alone names
                  // only the paid exit and hides the free one.
                  canRecharge ? "充值或兑换码" : "去设置",
                  h(IconChevronRight, { size: 12 }))
              : null,
          );
        }
        return null;
      }

      return h("button", {
        type: "button",
        "data-sub2api": "",
        className: "s2a-nudge",
        onClick: () => {
          if (!openPluginSettings("models")) setFallbackHint(true);
        },
      },
        h("span", { className: "s2a-dot", style: { width: 7, height: 7, background: "var(--s2a-warn)" } }),
        h("span", null,
          fallbackHint
            ? "请点击左下角 设置 → dsh-sub2api 登录"
            : "尚未登录 dsh-sub2api，登录后即可使用网关模型"),
        !fallbackHint
          ? h("span", { className: "s2a-nudge-cta" },
              "去登录",
              h(IconChevronRight, { size: 12 }))
          : null,
      );
    }

    function LoginNudge(props) {
      const isSub2Api = useIsSub2ApiSession(props);
      if (!isSub2Api) return null;
      return h(LoginNudgeInner, null);
    }

    // ------------------------------------------------------------ badge

    function BalanceBadgeInner() {
      const { state } = useStatus();
      const [busy, setBusy] = useState(false);

      useEffect(() => {
        installStyles(typeof document === "undefined" ? undefined : document);
      }, []);

      if (!state || !state.loggedIn) return null;

      const canRecharge = state.canRecharge !== false;
      const balance = state.profile ? Number(state.profile.balance) : NaN;
      const known = Number.isFinite(balance);
      const low = known && balance <= 0;
      const thin = known && balance > 0 && balance < 5;
      const dot = low ? "var(--s2a-bad)" : thin ? "var(--s2a-warn)" : "var(--s2a-ok)";
      const tone = low ? "bad" : thin ? "warn" : "ok";

      const models = state.models?.models?.length ?? 0;
      const pendingRecharge = state.models?.needsRecharge === true;
      // The click opens the panel's recharge tab, where paying and redeeming sit side by
      // side — saying "打开支付页" described a jump this button never makes.
      const actionHint = low
        ? (canRecharge ? "点击打开充值页" : "点击打开兑换码")
        : "点击刷新余额";

      const detail = [
        known ? `余额 ${money(balance)}` : "余额未知",
        state.email ? `账号 ${state.email}` : null,
        models > 0 ? `可用模型 ${models} 个` : pendingRecharge ? "补充额度后自动同步模型" : "尚未同步模型",
        actionHint,
      ].filter(Boolean).join("\n");

      const onClick = async () => {
        if (busy) return;
        if (low) {
          // A zero balance has two exits, and one of them is free: the gateway has
          // promo codes enabled. Opening the payment page straight away picks the
          // paid exit on the user's behalf, so go to the panel where both sit side
          // by side — paying is still one click from there.
          openPluginSettings("recharge");
          return;
        }
        setBusy(true);
        try {
          await statusStore.refresh();
        } finally {
          setBusy(false);
        }
      };

      return h("button", {
        type: "button",
        "data-sub2api": "",
        "data-tone": tone,
        className: "s2a-badge",
        title: detail,
        "aria-label": `dsh-sub2api ${known ? "余额 " + money(balance) : "余额未知"}，${actionHint}`,
        onClick,
      },
        h("span", { className: "s2a-dot", style: { width: 6, height: 6, background: dot } }),
        h("span", null, known ? money(balance) : "余额"),
        low ? h("span", null, canRecharge ? "去充值" : "余额不足") : null,
      );
    }

    /**
     * Provider-scoped gate for the composer balance badge.
     *
     * Only mounts `BalanceBadgeInner` (and only subscribes/polls `/status`)
     * while the current conversation session is actually using a `sub2api`
     * model. Switching to DeepSeek official or another provider hides it
     * immediately so the composer stays uncluttered.
     */
    function BalanceBadge(props) {
      const isSub2Api = useIsSub2ApiSession(props);
      if (!isSub2Api) return null;
      return h(BalanceBadgeInner, null);
    }

    // ---------------------------------------------------------- sidebar

    function SidebarCard() {
      const { state } = useStatus();

      useEffect(() => {
        installStyles(typeof document === "undefined" ? undefined : document);
      }, []);

      if (!state || !state.loggedIn || state.showSidebarQuota !== true) return null;

      const balance = state.profile ? Number(state.profile.balance) : NaN;
      const known = Number.isFinite(balance);
      const low = known && balance <= 0;
      const thin = known && balance > 0 && balance < 5;
      const dot = low ? "var(--s2a-bad)" : thin ? "var(--s2a-warn)" : "var(--s2a-ok)";

      return h("button", {
        type: "button",
        "data-sub2api": "",
        className: "s2a-sidebar",
        onClick: () => openPluginSettings(low ? "recharge" : "models"),
        title: "打开 dsh-sub2api 设置",
      },
        h("span", { className: "s2a-dot", style: { width: 7, height: 7, background: dot } }),
        h("span", { style: { fontWeight: 600, color: "var(--s2a-ink)" } }, "sub2api"),
        h("span", {
          style: {
            marginLeft: "auto",
            fontVariantNumeric: "tabular-nums",
            fontWeight: 500,
            color: low ? "var(--s2a-bad-ink)" : "var(--s2a-ink-2)",
          },
        }, known ? (low ? "余额不足" : money(balance)) : "已登录"),
      );
    }

    // ----------------------------------------------------------- plugin

    const inject = ["slots"];

    function apply(ctx) {
      hostCtx = ctx ?? null;
      hostSlots = ctx?.slots ?? null;

      try {
        ctx.slots.inject("settings.section", () =>
          ctx.slots.register(
            { name: "settings.section", id: SECTION_ID, order: 300, label: () => SECTION_LABEL },
            Section,
          ),
        );
      } catch (error) {
        console.warn("[dsh-sub2api] 设置页注册失败：", error);
      }
      try {
        ctx.slots.inject("settings.section.icon", () =>
          ctx.slots.register(
            { name: "settings.section.icon", id: SECTION_ID },
            Sub2ApiIcon,
          ),
        );
      } catch {
        // Older hosts without custom section icons fall back to the default glyph.
      }
      try {
        ctx.slots.inject("sidebar.footer.action", () =>
          ctx.slots.register({ name: "sidebar.footer.action", id: "sub2api-quota" }, SidebarCard),
        );
      } catch {
        // The sidebar slot is optional.
      }
      try {
        ctx.slots.inject("conversation.hero.options", () =>
          ctx.slots.register(
            { name: "conversation.hero.options", id: "sub2api-login", inject: injectModelDirectory },
            LoginNudge,
          ),
        );
      } catch {
        // Older hosts without the hero slot simply do not show the reminder.
      }
      try {
        ctx.slots.inject("conversation.input.right", () =>
          ctx.slots.register(
            { name: "conversation.input.right", id: "sub2api-balance", inject: injectModelDirectory },
            BalanceBadge,
          ),
        );
      } catch {
        // Older hosts without the chat composer slot keep the panel only.
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.Section = Section;
    exports.RechargeTab = RechargeTab;
    // Exported so it can be rendered outside the settings page — the reference screenshots
    // in this repository are produced by rendering these components, and a component that
    // cannot be rendered on its own cannot be photographed either.
    exports.ModelsTab = ModelsTab;
    exports.FeedbackTab = FeedbackTab;
    // Exported so the render test can assert the balance strip without mounting
    // the whole panel: it is where the refresh button lives.
    exports.HeroSummary = HeroSummary;
    // The badge and the nudge read the shared status store, so a render test has
    // to seed it — exporting both beats reimplementing useStatus in the harness.
    exports.statusStore = statusStore;
    exports.BalanceBadgeInner = BalanceBadgeInner;
    exports.BalanceBadge = BalanceBadge;
    exports.LoginNudge = LoginNudge;
    exports.SidebarCard = SidebarCard;
    exports.Sub2ApiIcon = Sub2ApiIcon;
    // Exported for the same reason as ModelsTab: the login card is the first screen a user
    // sees, and the recovery form inside it is the only way to photograph that state.
    exports.LoginView = LoginView;
    // Exposed for the load test: pure read/write of the remembered layout.
    exports.__sections = {
      readOpenSections,
      DEFAULT_OPEN,
      OPEN_KEY,
      readActiveTab,
      TAB_KEY,
      resolveActiveProvider,
    };
    return module.exports;
  },
});
