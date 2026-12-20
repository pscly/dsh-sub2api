/**
 * dsh-sub2api browser UI — native DSH settings console.
 *
 * Scoped under `[data-sub2api]` so host styles stay untouched.
 * Inherits DSH `--dsw-alias-*` light/dark tokens, native blue action accents,
 * tabular numerals, uniform 1.5px stroke icons, and container-responsive layout
 * from 320px to wide viewports.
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
    const ACCOUNT_VIEW_HEADER = "X-DSH-Account-View";
    const PROVIDER_ID = "sub2api";
    const SECTION_ID = "sub2api";
    const SECTION_LABEL = "dsh-sub2api";
    const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
    const CALL_TIMEOUT_MS = 45000;
    const ORDER_TTL_MS = 30 * 60 * 1000;
    const DEFAULT_PRESETS = [10, 20, 50, 100, 200];
    const OFFICIAL_PUBLIC_BASE = "https://sub.svpai.net";
    const OFFICIAL_CATALOG_SAMPLE = Object.freeze({
      date: "2026-12-16",
      models: Object.freeze(["DeepSeek V4.1 Flash", "GLM-5.3", "Kimi K3"]),
    });

    class ApiError extends Error {
      constructor(message, code, data, status) {
        super(message);
        this.code = code;
        if (data !== undefined) this.data = data;
        if (status !== undefined) this.status = status;
      }
    }

    function readJsonWithAbortSignal(response, signal) {
      if (!signal) return response.json();
      if (signal.aborted) return Promise.reject(new Error("aborted"));
      if (typeof signal.addEventListener !== "function") return response.json();
      return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          if (typeof signal.removeEventListener === "function") {
            signal.removeEventListener("abort", onAbort);
          }
        };
        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error("aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        Promise.resolve()
          .then(() => response.json())
          .then(
            (value) => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve(value);
            },
            (error) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(error);
            },
          );
      });
    }

    // DSH commits the active conversation and the new-session default separately.
    // Wake on the actual directory transition. Never retry the user's write.
    function waitForProjection(store, inspect, timeoutMs, cancelRef) {
      return new Promise((resolve) => {
        let done = false;
        let release;
        let timer;
        const finish = (result) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (cancelRef?.current === cancel) cancelRef.current = null;
          try { release?.(); } catch { /* host already detached */ }
          resolve(result);
        };
        const cancel = () => finish("abort");
        const read = () => {
          if (done) return;
          try {
            const result = inspect();
            if (result !== "wait") finish(result);
          } catch { finish("abort"); }
        };
        read();
        if (done) return;
        if (cancelRef) cancelRef.current = cancel;
        timer = setTimeout(() => { read(); finish("wait"); }, timeoutMs);
        try {
          const handle = store?.subscribe?.(read);
          release = typeof handle === "function" ? handle : () => handle?.unsubscribe?.();
          if (done) release();
          else read(); // Close the read/subscribe race.
        } catch { cancel(); }
      });
    }

    // The host already broadcasts credential and settings changes to its model
    // picker. React to those signals without reading their payloads. /view only
    // checks the local login generation and the saved default. It never renews a
    // credential, queries a gateway, sends a prompt or writes a setting.
    let viewSync = null;
    function watchView(ctx) {
      const store = statusStore;
      let stopped = false;
      let pending = false;
      let again = false;
      let changing = 0;
      let changeCheck;
      let generation = 0;
      let retryTimer;
      let target;
      const cleanup = [];
      const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
      const clearTarget = () => {
        clearTimeout(retryTimer);
        target = undefined;
      };
      const check = async (hostEvent = false, recheckPending = false) => {
        if (stopped || (!hostEvent && !visible()) || store.changeNotice) return;
        const viewId = readViewId(store.state);
        if (!viewId) return;
        if (changing && !recheckPending) {
          // A credential event usually precedes this page's own response. If
          // the response stalls, do not leave the previous user's details on
          // screen until the write times out. A guest has no previous account.
          if (store.state?.loggedIn && changeCheck === undefined) {
            changeCheck = setTimeout(() => {
              changeCheck = undefined;
              void check(true, true);
            }, 700);
          }
          return;
        }
        if (pending) { again = true; return; }
        pending = true;
        const started = generation;
        const current = () => !stopped && started === generation && viewId === readViewId(store.state);
        try {
          const { modelChoice: choice } = await call("/view", { viewId, timeoutMs: 3000 });
          if (!current() || !choice || typeof choice.supported !== "boolean"
            || typeof choice.missing !== "boolean"
            || !(choice.current === null || typeof choice.current === "string")) return;
          const prior = store.state.modelChoice;
          if (!prior || prior.current !== choice.current || prior.missing !== choice.missing
            || prior.supported !== choice.supported) {
            store.state = { ...store.state, modelChoice: choice };
            store.emit();
          }
          if (target && (target.view !== viewId || target.model === choice.current)) clearTarget();
        } catch (error) {
          if (current() && (error?.code === "account_changed" || error?.code === "site_changed"
            || error?.code === "dsh_access_required" || error?.status === 401 || error?.status === 403)) {
            clearTarget();
            store.blockChangedView(viewId);
          }
        } finally {
          pending = false;
          if (again) {
            again = false;
            void check(true);
          }
        }
      };
      const refresh = () => { void check(); };
      const onHostChange = () => { void check(true); };
      const observer = {
        refresh,
        // The request can change its own login generation. Validate its reply
        // before accepting it, and do not confuse it with an external change.
        begin() {
          generation++;
          changing++;
          store.inflight = null;
          clearTarget();
          return () => {
            changing--;
            if (!changing) {
              generation++;
              clearTimeout(changeCheck);
              changeCheck = undefined;
              if (!stopped) setTimeout(refresh, 0);
            }
          };
        },
        confirm(model) {
          clearTarget();
          const view = readViewId(store.state);
          if (!view || !model || store.state.modelChoice?.current === model) return;
          const job = { view, model };
          target = job;
          const delays = [120, 420, 1250, 2400];
          const next = () => {
            if (stopped || target !== job || readViewId(store.state) !== view) return;
            refresh();
            if (delays.length) retryTimer = setTimeout(next, delays.shift());
            else target = undefined;
          };
          next();
        },
      };
      viewSync = observer;
      const listen = (object, event) => {
        object?.addEventListener?.(event, refresh);
        cleanup.push(() => object?.removeEventListener?.(event, refresh));
      };
      listen(window, "pageshow");
      listen(window, "focus");
      listen(window, "online");
      if (typeof document !== "undefined") listen(document, "visibilitychange");
      let subscribed = false;
      try {
        const remote = ctx.get?.("remote") ?? ctx.remote;
        if (typeof remote?.$on === "function") {
          for (const name of ["settings/document-updated", "credentials/record-updated",
            "credentials/reference-updated", "llm/adapters-updated", "llm/models-updated"]) {
            const off = remote.$on(name, onHostChange);
            if (typeof off === "function") cleanup.push(off);
          }
          subscribed = true;
        }
        const off = ctx.on?.("connection/reset", onHostChange);
        if (typeof off === "function") cleanup.push(off);
      } catch { /* older host without a remote event service */ }
      if (!subscribed) {
        const fallback = setInterval(refresh, 2000);
        cleanup.push(() => clearInterval(fallback));
      }
      return () => {
        if (stopped) return;
        stopped = true;
        if (viewSync === observer) viewSync = null;
        clearTimeout(changeCheck);
        clearTarget();
        for (const dispose of cleanup) {
          try { dispose(); } catch { /* host already detached */ }
        }
      };
    }

    async function call(path, options) {
      if (!viewSync || options?.method !== "POST"
        || !["/auth", "/logout", "/key", "/key/delete", "/site/base"].includes(path)) {
        return request(path, options);
      }
      const release = viewSync.begin();
      const before = readViewId(statusStore.state);
      try {
        const result = await request(path, options);
        const after = readViewId(result?.state);
        if (after && after !== before) {
          try {
            await request("/view", { viewId: after, timeoutMs: 3000 });
          } catch {
            statusStore.blockChangedView(before);
            throw new ApiError("登录状态仍需核对。请先刷新面板，避免重复提交。", "response_superseded");
          }
          const active = readViewId(statusStore.state);
          if (active !== before && active !== after) {
            throw new ApiError("登录已变更，已忽略旧页面的结果。", "response_superseded");
          }
        }
        return result;
      } finally {
        release();
      }
    }

    async function request(path, options) {
      const method = String(options?.method ?? "GET").toUpperCase();
      const submittedView = method === "POST" && typeof options?.body?.expectedViewId === "string"
        ? options.body.expectedViewId.trim()
        : "";
      const init = { method, headers: {} };
      const isSameOriginPluginPath = typeof path === "string" && path.startsWith("/") && !path.startsWith("//");
      const pathOnly = isSameOriginPluginPath
        ? (path.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/")
        : "";
      const requestedViewId = method === "GET"
        && isSameOriginPluginPath
        && pathOnly !== "/status"
        && typeof options?.viewId === "string"
        ? options.viewId.trim()
        : "";
      if (requestedViewId !== "") {
        init.headers[ACCOUNT_VIEW_HEADER] = requestedViewId;
      }
      if (options?.body !== undefined) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      const limit = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : CALL_TIMEOUT_MS;
      const controller = typeof AbortController === "function" ? new AbortController() : undefined;
      let timer;
      if (controller !== undefined) {
        init.signal = controller.signal;
        timer = setTimeout(() => controller.abort(), limit);
      }
      let response;
      let payload;
      try {
        try {
          response = await fetch(PREFIX + path, init);
        } catch {
          const aborted = controller !== undefined && controller.signal.aborted;
          throw new ApiError(
            aborted
              ? "请求超时，网关响应较慢或连接中断，请稍后重试，或在插件配置中调大 requestTimeoutMs。"
              : "网络请求失败，请检查与 DSH 的连接。",
            aborted ? "client_timeout" : undefined,
          );
        }
        try {
          payload = await readJsonWithAbortSignal(response, controller?.signal);
        } catch {
          const aborted = controller !== undefined && controller.signal.aborted;
          if (aborted) {
            throw new ApiError(
              "请求超时，网关响应较慢或连接中断，请稍后重试，或在插件配置中调大 requestTimeoutMs。",
              "client_timeout",
            );
          }
          if (response.status === 404) {
            throw new ApiError(
              "插件后端未加载（/api/sub2api 返回 404）。请确认插件已启用并重启 DSH。",
              "host_missing",
            );
          }
          throw new ApiError(
            "HTTP " + response.status + " 返回内容不是有效 JSON（网关或代理可能返回了错误页）",
            "not_json",
          );
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      // A different browser can finish a login after the server has already handled
      // this write. Do not let its late reply replace the new view or expose old data.
      // A poll may also have observed this very operation's resulting view first.
      if (submittedView) {
        const current = readViewId(statusStore.state);
        const returned = payload?.ok === true ? readViewId(payload.data?.state) : "";
        if (current !== submittedView && (!current || current !== returned)) {
          throw new ApiError(
            "登录状态已变化，已忽略旧页面的操作结果。请先在原账号核对，避免重复提交。",
            "response_superseded",
          );
        }
      }

      if (!payload || payload.ok !== true) {
        const errCode = payload && payload.code
          ? payload.code
          : (requestedViewId !== "" && response.status === 409 ? "account_changed" : undefined);
        if (errCode === "account_changed") {
          throw new ApiError("账号已切换，请刷新面板后重试", "account_changed", undefined, response.status || 409);
        }
        throw new ApiError(
          payload && payload.error ? payload.error : "HTTP " + response.status,
          errCode,
          payload && payload.data,
          response.status,
        );
      }
      if (requestedViewId !== "") {
        const respViewId = typeof payload.data?.viewId === "string" ? payload.data.viewId.trim() : "";
        if (respViewId === "" || respViewId !== requestedViewId) {
          throw new ApiError("账号状态已变化，请刷新面板后重试", "account_changed", undefined, 409);
        }
      }
      return payload.data;
    }

    // ------------------------------------------------------------- helpers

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

    const FINITE_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

    /** Strict finite number parser: rejects [], whitespace, booleans, hex/binary/octal, and non-finite values. */
    function parseFiniteNumber(value) {
      if (typeof value === "number") return Number.isFinite(value) ? value : null;
      if (typeof value !== "string") return null;
      const trimmed = value.trim();
      if (!FINITE_NUMBER_RE.test(trimmed)) return null;
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : null;
    }

    /** Format real RMB payment amounts (always prefixed with ¥). */
    function moneyYuan(value) {
      const n = parseFiniteNumber(value);
      return n !== null ? "¥" + n.toFixed(2) : "—";
    }

    function formatYuanCompact(value) {
      const n = parseFiniteNumber(value);
      if (n === null) return "";
      if (Number.isInteger(n)) return String(n);
      return n.toFixed(2).replace(/\.?0+$/, "");
    }

    /**
     * Format in-site account balance / credit quota / usage cost (never confused with ¥ cash).
     * Preserves significant fractional precision up to 10 decimal places without rounding
     * micro-balances (e.g. 0.99987094) or micro-charges (e.g. 0.0001290645) to 1.00 / 0.00.
     */
    function formatQuota(value, minDecimals = 2) {
      const n = parseFiniteNumber(value);
      if (n === null) return "—";
      if (Object.is(n, -0) || n === 0) {
        return minDecimals > 0 ? "0." + "0".repeat(minDecimals) : "0";
      }
      const sign = n < 0 ? "-" : "";
      const abs = Math.abs(n);
      const fixed = abs.toFixed(10);
      const dot = fixed.indexOf(".");
      const intPart = dot === -1 ? fixed : fixed.slice(0, dot);
      let frac = dot === -1 ? "" : fixed.slice(dot + 1).replace(/0+$/, "");
      if (intPart === "0" && frac === "") {
        return sign + "<0.0000000001";
      }
      if (frac.length < minDecimals) {
        frac = frac.padEnd(minDecimals, "0");
      }
      return frac.length > 0 ? `${sign}${intPart}.${frac}` : `${sign}${intPart}`;
    }

    function splitQuota(value) {
      const text = formatQuota(value, 2);
      if (text === "—") return null;
      if (text.includes("<")) return { intPart: text, decPart: "" };
      const dot = text.indexOf(".");
      if (dot === -1) return { intPart: text, decPart: "" };
      return { intPart: text.slice(0, dot), decPart: text.slice(dot + 1) };
    }

    function formatMultiplier(value) {
      const n = parseFiniteNumber(value);
      if (n === null || n <= 0) return null;
      const text = n.toFixed(4).replace(/\.?0+$/, "");
      return `${text}×`;
    }

    function formatTokens(value) {
      const n = parseFiniteNumber(value);
      if (n === null) return "—";
      return Math.round(n).toLocaleString("en-US");
    }

    function formatUsageTime(raw) {
      if (raw === null || raw === undefined || raw === "") return "—";
      const str = String(raw).trim();
      const num = typeof raw === "number" ? raw : (/^\d+(?:\.\d+)?$/.test(str) ? Number(str) : NaN);
      const d = Number.isFinite(num)
        ? new Date(num < 1e12 ? num * 1000 : num)
        : new Date(str);
      if (Number.isNaN(d.getTime())) return str;
      const pad = (v) => String(v).padStart(2, "0");
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    const LOCAL_REQ_PURPOSE = {
      chat: "对话",
      "tool-followup": "工具返回后续答",
      "session-title": "会话标题",
      compaction: "上下文压缩",
      "auto-review": "自动审查",
      "timeline-report": "时间线报告",
    };

    const LOCAL_REQ_OUTCOME = {
      ok: "正常",
      interrupted: "中断",
      failed: "失败",
      aborted: "取消",
      retried: "准备重试",
    };

    function formatLocalReqTime(raw) {
      const num = parseFiniteNumber(raw);
      if (num === null) return "—";
      const d = new Date(num);
      if (Number.isNaN(d.getTime())) return "—";
      const pad = (v) => String(v).padStart(2, "0");
      return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    const USAGE_EPOCH_RE = /^\d{10}(?:\.\d+|\d{3})?$/;
    const USAGE_ISO_TZ_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

    /** Parse a usage row timestamp to epoch seconds, matching lib/billing.js (requires explicit offset for ISO). */
    function usageRowSeconds(value) {
      if (typeof value === "number") {
        if (!Number.isFinite(value)) return NaN;
        return value >= 1e12 ? value / 1000 : value;
      }
      if (typeof value !== "string") return NaN;
      if (USAGE_EPOCH_RE.test(value)) {
        const n = Number(value);
        return n >= 1e12 ? n / 1000 : n;
      }
      if (!USAGE_ISO_TZ_RE.test(value)) return NaN;
      return Date.parse(value) / 1000;
    }

    /** Whether a usage row belongs to the exact minute-aligned non-stream burst (matches lib/billing.js). */
    function isUsageBurstRow(row, minuteStart) {
      if (!row || typeof row !== "object" || Array.isArray(row) || row.stream !== false) return false;
      const model = typeof row.model === "string" ? row.model.trim() : "";
      if (!model) return false;
      const seconds = usageRowSeconds(row.createdAt);
      if (!Number.isFinite(seconds) || seconds < 1e9 || seconds >= 1e10) return false;
      return Math.floor(seconds / 60) * 60 === minuteStart;
    }

    /** Validate optional backend recentBurst summary against the visible page rows. */
    function parseRecentBurst(raw, items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(items) || items.length === 0) {
        return null;
      }
      const minuteStart = parseFiniteNumber(raw.minuteStart);
      const modelCount = parseFiniteNumber(raw.modelCount);
      const recordCount = parseFiniteNumber(raw.recordCount);
      if (
        minuteStart === null
        || !Number.isInteger(minuteStart)
        || minuteStart < 1e9
        || minuteStart >= 1e10
        || minuteStart % 60 !== 0
        || Number.isNaN(new Date(minuteStart * 1000).getTime())
      ) {
        return null;
      }
      if (
        modelCount === null
        || !Number.isInteger(modelCount)
        || modelCount < 8
        || recordCount === null
        || !Number.isInteger(recordCount)
        || recordCount < modelCount
        || modelCount > items.length
        || recordCount > items.length
      ) {
        return null;
      }
      const matchedModels = new Set();
      let matchedCount = 0;
      for (const row of items) {
        if (!isUsageBurstRow(row, minuteStart)) continue;
        matchedModels.add(row.model.trim());
        matchedCount += 1;
      }
      if (matchedModels.size !== modelCount || matchedCount !== recordCount) return null;
      return { minuteStart, modelCount, recordCount };
    }

    /** Pick actual billed usage cost first; only fall back to base cost when actual is missing. */
    function pickUsageCost(usage, kind) {
      if (!usage || typeof usage !== "object") return null;
      if (kind === "today") {
        const actual = parseFiniteNumber(usage.today_actual_cost);
        if (actual !== null) return { amount: actual, isBase: false };
        const base = parseFiniteNumber(usage.today_base_cost);
        if (base !== null) return { amount: base, isBase: true };
        const legacy = parseFiniteNumber(usage.today_cost ?? usage.todayCost ?? usage.cost_today);
        if (legacy !== null) return { amount: legacy, isBase: false };
        return null;
      }
      const actual = parseFiniteNumber(usage.total_actual_cost);
      if (actual !== null) return { amount: actual, isBase: false };
      const base = parseFiniteNumber(usage.total_base_cost);
      if (base !== null) return { amount: base, isBase: true };
      const legacy = parseFiniteNumber(usage.total_cost ?? usage.month_cost ?? usage.cost_month);
      if (legacy !== null) return { amount: legacy, isBase: false };
      return null;
    }

    /** Attach the currently displayed site/account fence to mutating/scoped POST bodies. */
    function expectedFence(state) {
      const fence = {};
      const viewId = readViewId(state);
      if (viewId) fence.expectedViewId = viewId;
      if (typeof state?.apiBase === "string" && state.apiBase !== "") {
        fence.expectedBase = state.apiBase;
      }
      if (state?.user?.id !== null && state?.user?.id !== undefined) {
        fence.expectedUserId = state.user.id;
      }
      return fence;
    }

    function modelFence(state) {
      return { ...expectedFence(state), expectedGroupRevision: state?.groupRevision };
    }

    function checkoutFence(state) {
      return { ...expectedFence(state), expectedPayBase: state?.payBase };
    }

    function isStaleContextError(error) {
      return error instanceof ApiError && (error.code === "site_changed" || error.code === "account_changed");
    }

    /** Memory-only account view token from backend status; never persist, log, or display. */
    function readViewId(state) {
      return typeof state?.viewId === "string" ? state.viewId.trim() : "";
    }

    /** Memory-only key for resetting ephemeral tab state; never used for persisted order scopes. */
    function memoryViewKey(state) {
      return `${accountScopeKey(state)}|${readViewId(state)}`;
    }

    // Login steps can contain a name, balance or an account-specific error.
    // Never render them across a view change, even before effects run.
    function reportForView(state, report) {
      return state?.loggedIn === true && report?.viewId && report.viewId === readViewId(state)
        ? report
        : null;
    }

    function userIdentity(state) {
      return state?.user?.id !== undefined && state?.user?.id !== null
        ? String(state.user.id)
        : String(state?.email ?? "");
    }

    function hasVisibleRealModel(modelsList, modelId) {
      if (!Array.isArray(modelsList) || typeof modelId !== "string" || modelId === "") return false;
      return modelsList.some((m) => m && m.builtin !== true && typeof m.id === "string" && m.id === modelId);
    }

    function safeStaleMessage(error) {
      if (error instanceof ApiError && error.code === "site_changed") {
        return "站点已切换，请刷新面板后重试";
      }
      return "账号已切换，请刷新面板后重试";
    }

    function sanitizeAlertMessage(error, fallback) {
      if (isStaleContextError(error)) return safeStaleMessage(error);
      const raw = error instanceof Error ? error.message : String(error ?? "");
      const firstLine = raw.split(/\r?\n/, 1)[0].trim();
      if (
        firstLine === ""
        || /\bat\s+\S+\s*\(/.test(raw)
        || /(?:^|\s)(?:TypeError|ReferenceError|SyntaxError|RangeError|Error)\s*[:：]/i.test(firstLine)
        || /\/(?:Users|home|var|opt|srv|etc|app|node_modules)\//.test(firstLine)
        || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(firstLine)
      ) {
        return fallback;
      }
      return firstLine.replace(/[：:]/g, " ").replace(/[；;]/g, "，").slice(0, 160);
    }

    function assertMatchedViewId(data, expectedViewId) {
      if (expectedViewId === "") return;
      const respViewId = typeof data?.viewId === "string" ? data.viewId.trim() : "";
      if (respViewId === "" || respViewId !== expectedViewId) {
        throw new ApiError("账号状态已变化，请刷新面板后重试", "account_changed", undefined, 409);
      }
    }

    function revealElementInView(el, actionsEl, shouldFocus) {
      if (!el) return;
      try {
        el.scrollIntoView?.({ block: "center", inline: "nearest", behavior: "auto" });
      } catch {
        try { el.scrollIntoView?.(); } catch { /* ignore */ }
      }
      try {
        if (
          actionsEl
          && typeof window !== "undefined"
          && typeof actionsEl.getBoundingClientRect === "function"
        ) {
          const rect = actionsEl.getBoundingClientRect();
          const vh = Number(window.innerHeight) || 0;
          if (vh > 0 && rect.bottom > vh - 8) {
            actionsEl.scrollIntoView?.({ block: "end", inline: "nearest", behavior: "auto" });
          }
        }
      } catch { /* ignore */ }
      if (shouldFocus) {
        try {
          el.focus?.({ preventScroll: true });
        } catch { /* ignore */ }
      }
    }

    /** Convert Unix-second (or ms) expiry timestamp to ms. */
    function expiresToMs(expires) {
      const n = parseFiniteNumber(expires);
      if (n === null || n <= 0) return null;
      return n < 1e12 ? n * 1000 : n;
    }

    function mmss(ms) {
      const total = Math.max(0, Math.floor(ms / 1000));
      const m = Math.floor(total / 60);
      const sec = total % 60;
      return `${m}:${String(sec).padStart(2, "0")}`;
    }

    /** Format token context windows cleanly (e.g. 1048576 -> 1M, 131072 -> 128k). */
    function formatContextWindow(tokens) {
      const n = parseFiniteNumber(tokens);
      if (n === null || n <= 0) return null;
      if (n === 1048576 || n === 1000000) return "1M";
      if (n >= 1000000) {
        const binM = n / 1048576;
        if (Math.abs(binM - Math.round(binM)) < 0.01) return `${Math.round(binM)}M`;
        const decM = n / 1000000;
        return Number.isInteger(decM) ? `${decM}M` : `${decM.toFixed(1).replace(/\.0$/, "")}M`;
      }
      if (n >= 1000) {
        const binK = n / 1024;
        if (Number.isInteger(binK) && [16, 32, 64, 128, 192, 200, 256, 384, 512, 768].includes(binK)) {
          return `${binK}k`;
        }
        const decK = n / 1000;
        return Number.isInteger(decK) ? `${decK}k` : `${Math.round(decK)}k`;
      }
      return String(Math.round(n));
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
      const n = parseFiniteNumber(value);
      if (n === null) return null;
      return Math.max(0, Math.min(100, n <= 1 ? n * 100 : n));
    }

    function accountScopeKey(state) {
      if (!state || !state.loggedIn) return "";
      const base = String(state.apiBase ?? "").trim().toLowerCase().replace(/\/+$/, "");
      const pay = String(state.payBase ?? "").trim().toLowerCase().replace(/\/+$/, "");
      const uid = state.user?.id !== undefined && state.user?.id !== null
        ? String(state.user.id)
        : String(state.email ?? "").trim().toLowerCase();
      return `${base}|${pay}|${uid}`;
    }

    function isBalanceBlockedError(error) {
      if (!error) return false;
      if (String(error.code ?? "") === "INSUFFICIENT_BALANCE") return true;
      return /insufficient[\s._-]*(?:account[\s._-]*)?balance|余额不足/i.test(String(error.message ?? ""));
    }

    function isLoopbackHostname(hostname) {
      const normalized = String(hostname ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
      return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
    }

    function isSafePayBase(payBase) {
      const text = typeof payBase === "string" ? payBase.trim() : "";
      if (text === "") return false;
      try {
        const parsed = new URL(text);
        if (parsed.username !== "" || parsed.password !== "") return false;
        return parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname));
      } catch {
        return false;
      }
    }

    /**
     * Validate a payment or token-carrying external URL before opening a new tab
     * or rendering an anchor. Prevents redirecting or leaking access tokens to
     * unknown domains or insecure non-loopback HTTP origins.
     */
    function validatePayUrl(rawUrl, payBase, options) {
      const requireSameOrigin = options?.requireSameOrigin !== false;
      const carriesAccessToken = options?.carriesAccessToken === true;
      const text = typeof rawUrl === "string" ? rawUrl.trim() : "";
      if (text === "" || text.startsWith("//")) return null;
      const baseText = typeof payBase === "string" ? payBase.trim() : "";
      if (text.startsWith("/") && !carriesAccessToken && baseText === "") {
        return text;
      }
      let target;
      try {
        target = baseText !== "" ? new URL(text, baseText) : new URL(text);
      } catch {
        return null;
      }
      if (target.username !== "" || target.password !== "") return null;
      const secureScheme = target.protocol === "https:"
        || (target.protocol === "http:" && isLoopbackHostname(target.hostname));
      if (!secureScheme) return null;
      if (baseText !== "") {
        let expected;
        try {
          expected = new URL(baseText);
        } catch {
          return null;
        }
        if (requireSameOrigin && target.origin !== expected.origin) return null;
      } else if (carriesAccessToken) {
        return null;
      }
      return target.toString();
    }

    function safeSiteUrl(rawUrl) {
      const text = typeof rawUrl === "string" ? rawUrl.trim() : "";
      if (text === "" || text.startsWith("//")) return null;
      try {
        const parsed = new URL(text);
        if (parsed.username !== "" || parsed.password !== "") return null;
        if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))) {
          return null;
        }
        return parsed.toString();
      } catch {
        return null;
      }
    }

    /**
     * Validate a normal site web link returned by `/recharge/link`.
     * Must be same-origin with `state.apiBase`, carry no URL credentials, and use
     * HTTPS (or loopback HTTP). Note: validated against `apiBase`, NOT `payBase`.
     */
    function validateSiteLinkUrl(rawUrl, apiBase) {
      const text = typeof rawUrl === "string" ? rawUrl.trim() : "";
      const baseText = typeof apiBase === "string" ? apiBase.trim() : "";
      if (text === "" || text.startsWith("//") || baseText === "") return null;
      let target;
      let expected;
      try {
        expected = new URL(baseText);
        target = new URL(text, expected);
      } catch {
        return null;
      }
      if (target.username !== "" || target.password !== "") return null;
      const secureScheme = target.protocol === "https:"
        || (target.protocol === "http:" && isLoopbackHostname(target.hostname));
      if (!secureScheme) return null;
      if (target.origin !== expected.origin) return null;
      return target.toString();
    }

    function isOfficialPublicBase(apiBase) {
      return String(apiBase ?? "") === OFFICIAL_PUBLIC_BASE;
    }

    const SAFE_DIAG_LABELS = Object.freeze({
      login: "登录状态",
      token: "访问令牌",
      key: "API 密钥",
      profile: "账号资料",
      balance: "余额状态",
      group: "密钥分组",
      catalog: "模型目录",
      streams: "最近流式",
      cache: "提示词缓存",
    });

    function safeVersionText(version) {
      const raw = typeof version === "string" ? version.trim() : "";
      if (raw === "" || raw.toLowerCase() === "unknown") return "未知";
      return /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/.test(raw) ? raw : "未知";
    }

    function safeSiteSummary(apiBase) {
      return isOfficialPublicBase(apiBase) ? OFFICIAL_PUBLIC_BASE : "自定义站点";
    }

    function safeCatalogCount(state) {
      const rawList = Array.isArray(state?.models?.all)
        ? state.models.all
        : Array.isArray(state?.models?.models)
          ? state.models.models
          : [];
      return rawList.filter((m) => m && m.builtin !== true && typeof m.id === "string" && m.id !== "").length;
    }

    function isUnknownBalanceCheck(check) {
      if (!check || check.id !== "balance") return false;
      return check.known === false
        || (check.known !== true && String(check.detail ?? "").trim() === "未知");
    }

    function safeDiagCheckStatus(check) {
      if (check?.ok === true) return "正常";
      if (isUnknownBalanceCheck(check)) return "未知";
      return "需关注";
    }

    /** Build a strictly whitelisted support summary without raw URLs, user IDs, secrets, balances, or free text. */
    function buildSafeSummaryLines(state, diag) {
      const ver = safeVersionText(state?.version);
      const lines = [
        `插件：${SECTION_LABEL}`,
        `版本：${ver === "未知" ? "未知" : "v" + ver}`,
        `站点：${safeSiteSummary(state?.apiBase)}`,
        `目录模型数：${safeCatalogCount(state)}`,
        `会话标题使用模型：${state?.billableSessionTitles === true ? "是" : "否"}`,
      ];
      if (diag && Array.isArray(diag.checks)) {
        const items = diag.checks.filter((c) => c && typeof c === "object");
        const abnormalCount = items.filter((c) => c.ok !== true).length;
        lines.push(`自检状态：${abnormalCount === 0 ? "全部正常" : `${abnormalCount} 项需关注`}`);
        for (const check of items) {
          const id = typeof check.id === "string" ? check.id : "";
          const label = Object.prototype.hasOwnProperty.call(SAFE_DIAG_LABELS, id)
            ? SAFE_DIAG_LABELS[id]
            : "其他项目";
          lines.push(`- ${label}：${safeDiagCheckStatus(check)}`);
        }
      }
      return lines;
    }

    function validateFeedbackContact(raw) {
      if (typeof raw !== "string") return { filled: false, valid: true, value: "" };
      if (/[\x00-\x1f\x7f]/.test(raw)) return { filled: true, valid: false, value: "" };
      const value = raw.trim();
      if (value === "") return { filled: false, valid: true, value: "" };
      if (value.length < 3 || value.length > 120) return { filled: true, valid: false, value: "" };
      if (!/[0-9A-Za-z\u4e00-\u9fa5]/.test(value)) return { filled: true, valid: false, value: "" };
      if (/^[^\s:：]+@/.test(value) && !EMAIL_RE.test(value)) return { filled: true, valid: false, value: "" };
      return { filled: true, valid: true, value };
    }

    /**
     * Legacy DSH 0.2.1-rc.2 narrow-screen compatibility:
     * Only collapses an unambiguously expanded legacy 3-column AppFrame sidebar
     * squeezing chat width below 320px on viewports < 600px.
     */
    function collapseLegacyNarrowSidebar(layoutSvc) {
      if (typeof layoutSvc?.toggleSidebar !== "function" || typeof layoutSvc?.panelInfo?.getSnapshot !== "function") {
        return false;
      }
      if (typeof window === "undefined" || typeof window.getComputedStyle !== "function" || typeof document === "undefined") {
        return false;
      }
      const vw = Number(window.innerWidth);
      if (!Number.isFinite(vw) || vw <= 0 || vw >= 600) return false;

      const panelSnap = layoutSvc.panelInfo.getSnapshot();
      if (!panelSnap || typeof panelSnap !== "object" || panelSnap.activePanelId !== null) return false;
      if (document.querySelector?.("[data-sidebar-drawer], [data-sidebar-mask]")) return false;

      const nodes = document.querySelectorAll?.('div[data-rightbar-collapsed="true"]') ?? [];
      const candidates = [];
      for (const el of nodes) {
        if (typeof el?.style?.gridTemplateColumns === "string" && el.style.gridTemplateColumns.trim() !== "") {
          candidates.push(el);
        }
      }
      if (candidates.length !== 1) return false;

      const root = candidates[0];
      if (
        typeof root.hasAttribute !== "function"
        || root.hasAttribute("data-sidebar-collapsed")
        || root.hasAttribute("data-sidebar-drawer")
        || root.hasAttribute("data-sidebar-mask")
        || root.hasAttribute("data-dragging")
        || root.hasAttribute("data-animating")
      ) {
        return false;
      }

      const rect = root.getBoundingClientRect?.();
      if (
        !rect
        || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)
        || rect.width <= 0 || rect.height <= 0
        || Math.abs(rect.width - vw) > 2
      ) {
        return false;
      }

      const cs = window.getComputedStyle(root);
      if (!cs || (cs.display !== "grid" && cs.display !== "inline-grid")) return false;
      const match = /^(\d+(?:\.\d+)?)px\s+(\d+(?:\.\d+)?)px\s+(\d+(?:\.\d+)?)px$/i.exec(
        String(cs.gridTemplateColumns ?? "").trim(),
      );
      if (!match) return false;

      const col1 = Number(match[1]);
      const col2 = Number(match[2]);
      if (!Number.isFinite(col1) || !Number.isFinite(col2) || col1 < 264 || col1 > 420) return false;
      if (col2 >= 320 || rect.width - col1 >= 320) return false;

      const maybePromise = layoutSvc.toggleSidebar();
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => {});
      }
      return true;
    }

    function getSelfHostedModelPlazaUrl(state, policy) {
      const rawBase = String(state?.apiBase ?? "");
      if (rawBase === "" || isOfficialPublicBase(rawBase)) return null;
      if (state?.modelPlazaEnabled !== true && policy?.modelPlazaEnabled !== true) return null;
      const trimmed = rawBase.trim().replace(/\/+$/, "");
      return validateSiteLinkUrl(`${trimmed}/model-plaza`, rawBase);
    }

    async function copyPlainText(text) {
      let done = false;
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          done = true;
        }
      } catch {
        // Fall through to execCommand fallback.
      }
      if (!done && typeof document !== "undefined") {
        const host = document.body || document.documentElement;
        if (host) {
          let area = null;
          try {
            area = document.createElement("textarea");
            area.value = text;
            area.setAttribute("readonly", "readonly");
            area.setAttribute("aria-hidden", "true");
            area.tabIndex = -1;
            area.style.position = "fixed";
            area.style.top = "-9999px";
            area.style.left = "-9999px";
            area.style.width = "1px";
            area.style.height = "1px";
            area.style.opacity = "0";
            area.style.pointerEvents = "none";
            host.appendChild(area);
            area.focus?.({ preventScroll: true });
            area.select();
            area.setSelectionRange?.(0, text.length);
            done = document.execCommand?.("copy") === true;
          } catch {
            done = false;
          } finally {
            if (area) {
              try { area.value = ""; } catch { /* ignore */ }
              try { area.remove(); } catch { /* ignore */ }
            }
          }
        }
      }
      return done;
    }

    /** Fixed user-facing error copy for API key reveal/copy; never exposes raw server exception text. */
    function safeRevealErrorMessage(error) {
      if (isStaleContextError(error)) {
        return "站点或账号已切换，请刷新面板后重试";
      }
      const code = String(error?.code ?? "");
      const status = Number(error?.status ?? 0);
      if (code === "client_timeout") {
        return "读取 API 密钥超时，请稍后重试";
      }
      if (code === "host_missing") {
        return "插件服务未就绪，请稍后重试";
      }
      if (code === "key_missing" || code === "not_found" || status === 404) {
        return "当前尚未配置可用 API 密钥，请先创建密钥";
      }
      if (code === "session_expired" || status === 401 || status === 403) {
        return "登录状态已失效，请重新登录后重试";
      }
      return "获取 API 密钥失败，请稍后重试";
    }

    /**
     * Prepare a blank tab synchronously inside a user gesture for an async URL.
     * Avoids passing `noopener` in features (which forces `window.open` to return null even
     * when the tab opened), instead severing `opener` and adding a `no-referrer` meta tag.
     */
    function prepareExternalTab() {
      if (typeof window === "undefined" || typeof window.open !== "function") return null;
      // An offline placeholder cannot navigate reliably. Keep the original
      // order and its in-panel link available without opening a blank tab.
      if (window.navigator?.onLine === false) return null;
      let tab = null;
      try {
        tab = window.open("about:blank", "_blank");
      } catch {
        return null;
      }
      if (tab) {
        try { tab.opener = null; } catch { /* ignore */ }
        try {
          if (tab.document && typeof tab.document.open === "function") {
            tab.document.open();
            tab.document.write(
              '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">'
              + '<title>正在安全跳转…</title>'
              + '<body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#4b525c;font-size:14px">正在安全打开目标页面…</body>',
            );
            tab.document.close();
          }
        } catch { /* ignore */ }
      }
      return tab;
    }

    function navigatePreparedTab(tab, url) {
      if (!tab || tab.closed || typeof url !== "string" || url.trim() === "") return false;
      try { tab.opener = null; } catch { /* ignore */ }
      try {
        // Navigate from the prepared document. Assigning location from
        // the parent can send the DSH origin even with a no-referrer meta.
        if (tab.document && typeof tab.document.createElement === "function") {
          const link = tab.document.createElement("a");
          link.rel = "noreferrer noopener";
          link.referrerPolicy = "no-referrer";
          link.href = url;
          link.click();
          return true;
        }
        if (typeof tab.location?.replace === "function") {
          tab.location.replace(url);
          return true;
        }
        if (tab.location) {
          tab.location.href = url;
          return true;
        }
      } catch { /* ignore */ }
      return false;
    }

    function closeTabQuietly(tab) {
      if (!tab) return;
      try { tab.close?.(); } catch { /* ignore */ }
    }

    /** Order-independent tier credit calculation matching pay centre division logic. */
    function creditAt(yuan, tiers, baseMultiplier) {
      const n = parseFiniteNumber(yuan);
      if (n === null || n <= 0) return 0;
      let bestRate;
      let bestMin = -Infinity;
      for (const tier of tiers) {
        const min = parseFiniteNumber(tier?.minYuan);
        const rate = parseFiniteNumber(tier?.rate);
        if (min !== null && rate !== null && rate > 0 && n >= min && min > bestMin) {
          bestMin = min;
          bestRate = rate;
        }
      }
      const credit = bestRate !== undefined ? n / bestRate : n * baseMultiplier;
      return Math.round(Number((credit * 100).toPrecision(15))) / 100;
    }

    function buildPresets(live, minYuan, maxYuan) {
      const raw = Array.isArray(live?.presets) && live.presets.length > 0
        ? live.presets
        : DEFAULT_PRESETS;
      const list = raw
        .map((v) => parseFiniteNumber(v))
        .filter((v) => v !== null && v > 0
          && (minYuan === null || v >= minYuan)
          && (maxYuan === null || v <= maxYuan));
      // Honor exact site minimum (including < ¥1), or offer a compliant small entry
      // when only a ceiling limit exists and no default preset fits.
      if (minYuan !== null && minYuan > 0 && (maxYuan === null || minYuan <= maxYuan)) {
        list.unshift(minYuan);
      } else if (list.length === 0 && minYuan === null && maxYuan !== null && maxYuan > 0) {
        list.push(Math.min(1, maxYuan));
      }
      const unique = [];
      for (const v of list.sort((a, b) => a - b)) {
        if (!unique.some((u) => Math.abs(u - v) < 1e-9)) unique.push(v);
      }
      if (unique.length > 0) return unique;
      return minYuan === null && maxYuan === null ? DEFAULT_PRESETS : [];
    }

    // -------------------------------------------------------------- store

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
          try { fn(); } catch { /* a broken subscriber must not stop others */ }
        }
      },

      // A checkout must stay hidden until the owner reads a fresh status.
      // Closing settings, a timer or a late reply from the old view cannot unlock it.
      checkoutView: "",
      changeNotice: "",

      blockChangedView(viewId) {
        if (!viewId || viewId !== readViewId(this.state)) return;
        this.blockCheckout(memoryViewKey(this.state), false);
      },

      blockCheckout(view, changedSite) {
        if (!this.state || memoryViewKey(this.state) !== view) return;
        this.inflight = null;
        this.state = null;
        this.error = "";
        this.changeNotice = changedSite ? "站点已切换" : "账号已切换或登录状态已变化";
        toastStore.clear();
        rechargeOrderStore.clear();
        this.emit();
      },

      // A group move leaves the checkout and account intact. Discard the
      // previous quote and any older status response even if the new read
      // fails. Do not wait for the next sidebar poll to rebuild the picker.
      refreshGroup(viewId) {
        if (!viewId || this.changeNotice || readViewId(this.state) !== viewId) return;
        this.inflight = null;
        this.state = {
          ...this.state,
          rateMultiplier: undefined,
          models: { models: [], all: [], allowed: [], fetchedAt: 0, stale: true, error: null },
        };
        this.emit();
        void this.refresh();
      },

      async refresh(explicit = false) {
        if (this.changeNotice && explicit !== true) return;
        if (this.inflight) return this.inflight;
        const request = (async () => {
          try {
            const before = this.state;
            const next = await call("/status");
            if (this.inflight !== request) return;
            if (readViewId(before) && viewSync && !explicit
              && readViewId(before) !== readViewId(next)) {
              this.blockChangedView(readViewId(before));
              return;
            }
            if (before && readViewId(before) === readViewId(next) && this.state?.modelChoice
              && before.modelChoice !== this.state.modelChoice) {
              next.modelChoice = this.state.modelChoice;
            }
            const id = next?.user?.id;
            const incomplete = this.changeNotice && next?.loggedIn && (
              typeof next.apiBase !== "string" || !next.apiBase.trim() || !readViewId(next)
              || !(typeof id === "string" ? id.trim() : Number.isSafeInteger(id) && id > 0)
            );
            if (!next || typeof next.loggedIn !== "boolean" || incomplete) {
              throw new Error("未能读取当前账号，请稍后刷新面板。");
            }
            const previous = this.state;
            if (
              previous?.loggedIn && next.loggedIn
              && this.checkoutView === memoryViewKey(previous)
              && accountScopeKey(previous) !== accountScopeKey(next)
            ) {
              this.blockCheckout(this.checkoutView, previous.apiBase !== next.apiBase || previous.payBase !== next.payBase);
              return;
            }
            this.state = next;
            this.error = "";
            this.changeNotice = "";
          } catch (e) {
            if (this.inflight === request) this.error = e instanceof Error ? e.message : String(e);
          } finally {
            if (this.inflight === request) {
              this.inflight = null;
              this.emit();
            }
          }
        })();
        this.inflight = request;
        return request;
      },

      startPolling() {
        if (this.timer !== null) return;
        // Move one scheduled status read forward when a visible, signed-in
        // browser regains its connection. Never replay an interrupted write.
        const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
        let offline = false;
        let due = false;
        const period = 45000;
        const now = () => window.performance?.now?.() ?? Date.now();
        // Only one scheduled read may be borrowed. Keep the original budget
        // even when a flaky connection keeps moving the timer forward.
        let nextAdvance = now();
        let advanced = false;
        let waiting = null;
        const read = () => {
          due = false;
          nextAdvance = Math.max(nextAdvance + period, now());
          void this.refresh();
        };
        const tick = () => {
          advanced = false;
          if (visible()) read();
        };
        const resume = () => {
          if (!due || offline || advanced || !visible() || !this.state?.loggedIn || now() < nextAdvance) return;
          if (this.inflight) {
            if (waiting !== this.inflight) {
              waiting = this.inflight;
              void waiting.then(resume);
            }
            return;
          }
          // Restart the cadence here. Skipping the next tick in place could
          // keep another account's data visible for almost two periods.
          advanced = true;
          clearInterval(this.timer);
          this.timer = setInterval(tick, period);
          read();
        };
        const lost = () => { offline = true; };
        const restored = () => {
          if (!offline) return;
          offline = false;
          due = this.state?.loggedIn === true;
          resume();
        };
        window.addEventListener?.("offline", lost);
        window.addEventListener?.("online", restored);
        if (typeof document !== "undefined") document.addEventListener?.("visibilitychange", resume);
        this.detachPolling = () => {
          due = false;
          window.removeEventListener?.("offline", lost);
          window.removeEventListener?.("online", restored);
          if (typeof document !== "undefined") document.removeEventListener?.("visibilitychange", resume);
        };
        this.timer = setInterval(tick, period);
      },

      stopPolling() {
        if (this.timer === null) return;
        clearInterval(this.timer);
        this.timer = null;
        this.detachPolling?.();
        this.detachPolling = null;
      },

      accept(next) {
        if (next === undefined || this.changeNotice) return;
        this.inflight = null;
        this.state = next;
        this.error = "";
        this.emit();
      },
    };

    function useStatus(refreshOnOpen = false) {
      const [snapshot, setSnapshot] = useState(() => ({
        state: statusStore.state,
        error: statusStore.error,
        changeNotice: statusStore.changeNotice,
      }));

      useEffect(() => {
        const unsubscribe = statusStore.subscribe(() => {
          setSnapshot({ state: statusStore.state, error: statusStore.error, changeNotice: statusStore.changeNotice });
        });
        // Composer badges can remount whenever a model selection changes.
        // Share their live snapshot. Only opening settings needs fresh balances.
        if (refreshOnOpen || !statusStore.state || statusStore.timer === null) void statusStore.refresh();
        else if (snapshot.state !== statusStore.state) {
          setSnapshot({ state: statusStore.state, error: statusStore.error, changeNotice: statusStore.changeNotice });
        }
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

    function openPluginSettings(preferredTab) {
      if (preferredTab) tabIntent.request(preferredTab);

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
      timers: new Map(),
      listeners: new Set(),
      push(text, tone = "ok") {
        const msg = String(text ?? "").trim();
        if (!msg) return;
        for (const t of this.timers.values()) clearTimeout(t);
        this.timers.clear();
        const item = { id: this.nextId++, text: msg, tone };
        this.items = [item];
        this.emit();
        const tid = setTimeout(() => this.dismiss(item.id), 3200);
        this.timers.set(item.id, tid);
      },
      dismiss(id) {
        const tid = this.timers.get(id);
        if (tid !== undefined) {
          clearTimeout(tid);
          this.timers.delete(id);
        }
        const next = this.items.filter((item) => item.id !== id);
        if (next.length === this.items.length) return;
        this.items = next;
        this.emit();
      },
      clear(tone) {
        if (this.items.length === 0) return;
        if (tone === undefined) {
          for (const t of this.timers.values()) clearTimeout(t);
          this.timers.clear();
          this.items = [];
          this.emit();
          return;
        }
        const keep = [];
        for (const item of this.items) {
          if (item.tone === tone) {
            const tid = this.timers.get(item.id);
            if (tid !== undefined) {
              clearTimeout(tid);
              this.timers.delete(item.id);
            }
          } else {
            keep.push(item);
          }
        }
        if (keep.length !== this.items.length) {
          this.items = keep;
          this.emit();
        }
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

    // Old preferences could contain a title or message and did not identify the
    // announcement's audience. Keep the old slot untouched, never reuse it.
    const DISMISSED_ANN_KEY = "dsh-sub2api:dismissed-ann-v2";

    async function readAnnouncement(state, items) {
      if (!state?.loggedIn || !Array.isArray(items)) return null;
      const item = items.find((row) => row && !row.is_read
        && [row.title, row.content, row.body].some((v) => typeof v === "string" && v.trim() !== ""));
      if (!item) return null;
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const text = [item.content, item.body].find((v) => typeof v === "string" && v.trim() !== "")?.trim() || "";
      const notice = { view: memoryViewKey(state), title, text, preference: "" };
      const user = state.user?.id;
      const validId = (value) => (Number.isSafeInteger(value) && value > 0)
        || (typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value));
      if (!validId(user) || !validId(item.id) || !state.apiBase) return notice;
      try {
        // Store one local preference, with no content, credentials, email or view token.
        const scope = JSON.stringify([state.apiBase, String(user), String(item.id)]);
        const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope));
        const preference = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
        if (window.localStorage.getItem(DISMISSED_ANN_KEY) === preference) return null;
        return { ...notice, preference };
      } catch {
        // Insecure contexts and browsers with storage disabled can still dismiss in memory.
        return notice;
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
        // Fall back to useProjection.
      }
      return sessionId !== undefined ? { sessionId } : {};
    }

    function resolveActiveProvider(projection, dirState) {
      const candidate =
        dirState?.pending?.provider
        ?? projection?.next?.provider
        ?? projection?.lastUsed?.provider
        ?? dirState?.current?.provider;
      return typeof candidate === "string" && candidate !== "" ? candidate : undefined;
    }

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

    // ----------------------------------------- host conversation switching

    const EMPTY_HOST_CONV = Object.freeze({
      supported: false,
      ready: false,
      reason: "unsupported",
      sessionId: null,
    });

    const EMPTY_HOST_DIR = Object.freeze({
      ready: false,
      status: "",
      hasPending: false,
      hasSelect: false,
      currentProvider: "",
      currentModel: "",
      currentReasoningEffort: "",
      modelIdsKey: "",
    });

    function getHostService(name) {
      if (!hostCtx) return null;
      try {
        if (typeof hostCtx.get === "function") {
          const svc = hostCtx.get(name);
          if (svc !== undefined && svc !== null) return svc;
        }
      } catch {
        // Older hosts may not register optional services.
      }
      try {
        const direct = hostCtx[name];
        return direct !== undefined && direct !== null ? direct : null;
      } catch {
        return null;
      }
    }

    function safeUnsubscribe(handle) {
      try {
        if (typeof handle === "function") handle();
        else if (handle && typeof handle.unsubscribe === "function") handle.unsubscribe();
      } catch {
        // Ignore host store cleanup failures.
      }
    }

    const HOST_SESSIONS_STARTUP_WAIT_MS = 4000;

    function readHostSessionsStartupPending() {
      try {
        const list = getHostService("sessions")?.list;
        if (typeof list?.getSnapshot !== "function" || typeof list?.subscribe !== "function") {
          return { pending: false, list: null };
        }
        const snap = list.getSnapshot();
        const pending = Boolean(snap && typeof snap === "object")
          && snap.phase === "pending"
          && (snap.state == null || snap.state === "idle" || snap.state === "loading");
        return { pending, list: pending ? list : null };
      } catch {
        return { pending: false, list: null };
      }
    }

    function useHostSessionsStartupPending() {
      const [pending, setPending] = useState(() => readHostSessionsStartupPending().pending);
      useEffect(() => {
        if (!pending) return undefined;
        const { pending: active, list } = readHostSessionsStartupPending();
        if (!active || !list) { setPending(false); return undefined; }

        let done = false;
        let unsub = null;
        let timer = null;
        const stop = (release) => {
          if (done) return;
          done = true;
          if (timer !== null) clearTimeout(timer);
          timer = null;
          const handle = unsub;
          unsub = null;
          if (handle != null) safeUnsubscribe(handle);
          if (release) setPending(false);
        };
        const sync = () => {
          if (!done && !readHostSessionsStartupPending().pending) stop(true);
        };

        try {
          const handle = list.subscribe(sync);
          if (done) { safeUnsubscribe(handle); return undefined; }
          unsub = handle;
        } catch {
          stop(true);
          return undefined;
        }

        sync(); // Re-check after subscribe to close the read-then-subscribe race window.
        if (!done) timer = setTimeout(() => stop(true), HOST_SESSIONS_STARTUP_WAIT_MS);
        return () => stop(false);
      }, [pending]);
      return pending;
    }

    function readHostConversationState() {
      const sessionsSvc = getHostService("sessions");
      const layoutSvc = getHostService("layout");
      const mdSvc = getHostService("modelDirectories");

      const listStore = sessionsSvc?.list;
      const panelStore = layoutSvc?.panelInfo;

      if (
        typeof listStore?.getSnapshot !== "function"
        || typeof panelStore?.getSnapshot !== "function"
        || typeof mdSvc?.directoryFor !== "function"
      ) {
        return EMPTY_HOST_CONV;
      }

      let panelSnap = null;
      try {
        panelSnap = panelStore.getSnapshot();
      } catch {
        return EMPTY_HOST_CONV;
      }
      if (!panelSnap || typeof panelSnap !== "object" || panelSnap.activePanelId !== null) {
        return { supported: true, ready: false, reason: "not_chat_panel", sessionId: null };
      }

      let listSnap = null;
      try {
        listSnap = listStore.getSnapshot();
      } catch {
        return { supported: true, ready: false, reason: "sessions_not_ready", sessionId: null };
      }
      if (!listSnap || typeof listSnap !== "object" || listSnap.phase !== "ready") {
        return { supported: true, ready: false, reason: "sessions_not_ready", sessionId: null };
      }

      const byId = listSnap.byId;
      if (!byId || typeof byId !== "object") {
        return { supported: true, ready: false, reason: "no_session", sessionId: null };
      }

      const retained = [];
      for (const entry of Object.values(byId)) {
        if (!entry || typeof entry !== "object") continue;
        const mainCount = entry.retainedBy?.mainView;
        if (typeof mainCount === "number" && Number.isFinite(mainCount) && mainCount > 0) {
          retained.push(entry);
        }
      }

      if (retained.length === 0) {
        return { supported: true, ready: false, reason: "no_session", sessionId: null };
      }
      if (retained.length > 1) {
        return { supported: true, ready: false, reason: "ambiguous_session", sessionId: null };
      }

      const session = retained[0];
      const sessionId = typeof session.id === "string" && session.id.trim() !== "" ? session.id : null;
      if (!sessionId) {
        return { supported: true, ready: false, reason: "no_session", sessionId: null };
      }
      if (session.parentId !== null && session.parentId !== undefined && session.parentId !== "") {
        return { supported: true, ready: false, reason: "subagent", sessionId: null };
      }
      if (session.formatStatus === "migration-required") {
        return { supported: true, ready: false, reason: "migration_required", sessionId: null };
      }
      if (session.running !== false) {
        return { supported: true, ready: false, reason: "running", sessionId: null };
      }

      return { supported: true, ready: true, reason: "ok", sessionId };
    }

    function readHostDirectoryForSession(sessionId) {
      if (typeof sessionId !== "string" || sessionId === "") return null;
      const mdSvc = getHostService("modelDirectories");
      if (typeof mdSvc?.directoryFor !== "function") return null;
      try {
        const dir = mdSvc.directoryFor(sessionId);
        return dir && typeof dir === "object" ? dir : null;
      } catch {
        return null;
      }
    }

    function readHostDirectoryState(dir) {
      if (!dir || typeof dir !== "object" || typeof dir.store?.getSnapshot !== "function") {
        return EMPTY_HOST_DIR;
      }
      let snap = null;
      try {
        snap = dir.store.getSnapshot();
      } catch {
        return EMPTY_HOST_DIR;
      }
      if (!snap || typeof snap !== "object") {
        return EMPTY_HOST_DIR;
      }

      const status = typeof snap.status === "string" ? snap.status : "";
      const hasPending = snap.pending !== null && snap.pending !== undefined;
      const hasSelect = typeof dir.select === "function";
      const cur = snap.current && typeof snap.current === "object" ? snap.current : null;
      const currentProvider = typeof cur?.provider === "string" ? cur.provider : "";
      const currentModel = typeof cur?.model === "string" ? cur.model : "";
      const currentReasoningEffort = typeof cur?.reasoningEffort === "string" ? cur.reasoningEffort : "";

      const ids = [];
      if (Array.isArray(snap.groups)) {
        const group = snap.groups.find((g) => g && g.id === PROVIDER_ID);
        if (group && Array.isArray(group.models)) {
          const seen = new Set();
          for (const item of group.models) {
            const id = typeof item?.id === "string" ? item.id : "";
            if (id !== "" && !seen.has(id)) {
              seen.add(id);
              ids.push(id);
            }
          }
        }
      }
      ids.sort();

      return {
        ready: status === "ready" && !hasPending && hasSelect,
        status,
        hasPending,
        hasSelect,
        currentProvider,
        currentModel,
        currentReasoningEffort,
        modelIdsKey: ids.join("\u0000"),
      };
    }

    function sameHostConv(a, b) {
      return a.supported === b.supported
        && a.ready === b.ready
        && a.reason === b.reason
        && a.sessionId === b.sessionId;
    }

    function sameHostDir(a, b) {
      return a.ready === b.ready
        && a.status === b.status
        && a.hasPending === b.hasPending
        && a.hasSelect === b.hasSelect
        && a.currentProvider === b.currentProvider
        && a.currentModel === b.currentModel
        && a.currentReasoningEffort === b.currentReasoningEffort
        && a.modelIdsKey === b.modelIdsKey;
    }

    /** Fixed user-facing error copy for host dir.select; never exposes raw host errors or session data. */
    function safeHostSwitchErrorMessage(errOrResult) {
      const raw = typeof errOrResult === "string"
        ? errOrResult
        : String(errOrResult?.error?.message ?? errOrResult?.error ?? errOrResult?.message ?? "");
      const code = String(errOrResult?.code ?? errOrResult?.error?.code ?? "").toLowerCase();
      if (
        /disconnect|network|socket|closed|abort|timeout|offline|transport|rpc|connection/i.test(raw)
        || /disconnect|network|timeout|offline|transport/.test(code)
      ) {
        return "与宿主连接已中断，请稍后重试或在对话输入框手动切换";
      }
      if (/running|busy|pending|in[_\s-]?progress|active/i.test(raw) || /running|busy|pending/.test(code)) {
        return "当前对话正忙，请等待空闲后重试";
      }
      if (/not[_\s-]?found|unknown|invalid|unavailable|missing/i.test(raw) || /not_found|unknown|unavailable/.test(code)) {
        return "所选模型暂不可切换，请同步目录后重试或在输入框手动选择";
      }
      return "未能切换当前对话模型，请稍后重试或在对话输入框手动选择";
    }

    /**
     * Subscribes strictly to the minimal host state needed for the unique main conversation.
     * Shallow primitive comparison avoids re-rendering the panel when chat messages stream.
     */
    function useHostChatModelControl(enabled) {
      const [conv, setConv] = useState(() => (enabled ? readHostConversationState() : EMPTY_HOST_CONV));
      const convRef = useRef(conv);
      convRef.current = conv;

      const [dirState, setDirState] = useState(() => {
        if (!enabled) return EMPTY_HOST_DIR;
        const initConv = readHostConversationState();
        if (!initConv.ready || !initConv.sessionId) return EMPTY_HOST_DIR;
        return readHostDirectoryState(readHostDirectoryForSession(initConv.sessionId));
      });
      const dirRef = useRef(dirState);
      dirRef.current = dirState;

      useEffect(() => {
        if (!enabled) {
          if (!sameHostConv(convRef.current, EMPTY_HOST_CONV)) {
            convRef.current = EMPTY_HOST_CONV;
            setConv(EMPTY_HOST_CONV);
          }
          return undefined;
        }

        const syncConv = () => {
          const next = readHostConversationState();
          if (!sameHostConv(convRef.current, next)) {
            convRef.current = next;
            setConv(next);
          }
        };

        syncConv();

        const unsubs = [];
        const sessionsList = getHostService("sessions")?.list;
        if (typeof sessionsList?.subscribe === "function") {
          try {
            const unsub = sessionsList.subscribe(syncConv);
            if (typeof unsub === "function") unsubs.push(unsub);
          } catch { /* ignore */ }
        }
        const panelInfo = getHostService("layout")?.panelInfo;
        if (typeof panelInfo?.subscribe === "function") {
          try {
            const unsub = panelInfo.subscribe(syncConv);
            if (typeof unsub === "function") unsubs.push(unsub);
          } catch { /* ignore */ }
        }

        return () => {
          for (const unsub of unsubs) {
            try { unsub(); } catch { /* ignore */ }
          }
        };
      }, [enabled]);

      useEffect(() => {
        if (!enabled || !conv.ready || !conv.sessionId) {
          if (!sameHostDir(dirRef.current, EMPTY_HOST_DIR)) {
            dirRef.current = EMPTY_HOST_DIR;
            setDirState(EMPTY_HOST_DIR);
          }
          return undefined;
        }

        const dir = readHostDirectoryForSession(conv.sessionId);
        if (!dir || typeof dir.store?.getSnapshot !== "function") {
          if (!sameHostDir(dirRef.current, EMPTY_HOST_DIR)) {
            dirRef.current = EMPTY_HOST_DIR;
            setDirState(EMPTY_HOST_DIR);
          }
          return undefined;
        }

        const syncDir = () => {
          const next = readHostDirectoryState(dir);
          if (!sameHostDir(dirRef.current, next)) {
            dirRef.current = next;
            setDirState(next);
          }
        };

        syncDir();

        let unsub = null;
        if (typeof dir.store.subscribe === "function") {
          try {
            unsub = dir.store.subscribe(syncDir);
          } catch {
            unsub = null;
          }
        }

        return () => {
          if (typeof unsub === "function") {
            try { unsub(); } catch { /* ignore */ }
          }
        };
      }, [enabled, conv.ready, conv.sessionId]);

      const modelIds = useMemo(
        () => new Set(dirState.modelIdsKey ? dirState.modelIdsKey.split("\u0000") : []),
        [dirState.modelIdsKey],
      );

      return { conv, dir: dirState, modelIds };
    }

    // ----------------------------------------- scoped recharge order store

    /**
     * Only explicit settlement (`tone === "done"` with approved payment and
     * succeeded delivery when raw fields are present) counts as credited.
     * Progress, notified, delayed, unknown, cancelled, expired, and paid
     * delivery failure states are NEVER treated as settled.
     */
    function isOrderSettled(status) {
      if (!status || status.tone !== "done") return false;
      const rawStatus = String(status.raw?.status ?? "").toLowerCase();
      const rawDelivery = String(status.raw?.delivery_status ?? "").toLowerCase();
      if (rawStatus !== "" && rawStatus !== "approved") return false;
      if (rawDelivery !== "" && rawDelivery !== "succeeded") return false;
      return true;
    }

    /**
     * Only explicit paid confirmation (`paid === true`, `raw.status === "approved"`,
     * or `isOrderSettled`) indicates payment was received. `tone === "progress"` alone
     * does NOT confirm payment.
     */
    function isOrderPaid(status) {
      if (!status) return false;
      const rawStatus = String(status.raw?.status ?? "").toLowerCase();
      return status.paid === true
        || status.raw?.paid === true
        || rawStatus === "approved"
        || isOrderSettled(status);
    }

    // Only a positive waiting-for-payment response authorizes a signed
    // checkout URL. Missing, contradictory and processing states never do.
    function isConfirmedWaiting(status) {
      return status?.tone === "pending"
        && String(status.raw?.status ?? "").toLowerCase() === "pending"
        && ["", "pending"].includes(String(status.raw?.delivery_status ?? "").toLowerCase())
        && !isOrderPaid(status) && !status.notified && !status.raw?.is_expired && !status.raw?.payment_notified_at;
    }

    function isOrderInProgress(status) {
      if (!status) return false;
      return status.tone === "progress";
    }

    function isOrderPaidDeliveryError(status) {
      if (!status) return false;
      return status.tone === "error" && isOrderPaid(status);
    }

    function isOrderServerExpired(status) {
      if (!status || isOrderPaid(status)) return false;
      return status.raw?.is_expired === true
        || String(status.raw?.status ?? "").toLowerCase() === "expired";
    }

    function isOrderCancelled(status) {
      if (!status || isOrderPaid(status)) return false;
      const rawStatus = String(status.raw?.status ?? "").toLowerCase();
      return rawStatus === "cancelled" || rawStatus === "canceled";
    }

    function isOrderFailed(status) {
      if (!status) return false;
      return status.tone === "error" && !isOrderServerExpired(status) && !isOrderCancelled(status);
    }

    /**
     * Scoped by `gateway|user` with a monotonic generation counter so switching
     * accounts or logging out wipes any pending order immediately and ignores
     * late responses belonging to a previous account.
     */
    const rechargeOrderStore = {
      scope: "",
      generation: 0,
      order: null,
      status: null,
      // Keep an unresolved submission across tab changes, in this page only.
      review: null,
      unpaidConfirmed: false,
      listeners: new Set(),

      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },

      emit() {
        for (const fn of [...this.listeners]) {
          try { fn(); } catch { /* ignore */ }
        }
      },

      setScope(nextScope) {
        const normalized = String(nextScope || "");
        if (normalized === this.scope) return;
        this.scope = normalized;
        this.generation += 1;
        this.order = null;
        this.status = null;
        this.review = null;
        this.unpaidConfirmed = false;
        this.emit();
      },

      setReview(next, expected = null) {
        if (this.review !== expected) return false;
        if (next && (next.scope !== this.scope || next.gen !== this.generation)) return false;
        this.review = next;
        this.emit();
        return true;
      },

      setOrder(next, scope, gen) {
        if (scope !== undefined && scope !== this.scope) return false;
        if (gen !== undefined && gen !== this.generation) return false;
        this.order = next;
        this.unpaidConfirmed = false;
        this.emit();
        return true;
      },

      setStatus(next, scope, gen, unpaidConfirmed) {
        if (scope !== undefined && scope !== this.scope) return false;
        if (gen !== undefined && gen !== this.generation) return false;
        this.status = next;
        if (unpaidConfirmed !== undefined) this.unpaidConfirmed = unpaidConfirmed;
        this.emit();
        return true;
      },

      clear() {
        this.generation += 1;
        this.order = null;
        this.status = null;
        this.review = null;
        this.unpaidConfirmed = false;
        this.emit();
      },
    };

    function getOrderExpiresAtMs(order) {
      if (!order) return null;
      const fromUnix = expiresToMs(order.expires);
      if (fromUnix !== null) return fromUnix;
      const created = parseFiniteNumber(order.createdAt);
      return created !== null ? created + ORDER_TTL_MS : null;
    }

    function hasActiveOrderSnapshot(scope) {
      if (scope !== undefined && rechargeOrderStore.scope !== scope) return false;
      const o = rechargeOrderStore.order;
      const s = rechargeOrderStore.status;
      if (!o || !o.orderNo) return false;
      if (isOrderSettled(s)) return false;
      if (isOrderPaidDeliveryError(s)) return true;
      if (isOrderPaid(s) || isOrderInProgress(s)) return true;
      if (isOrderFailed(s) || isOrderCancelled(s) || isOrderServerExpired(s)) return false;
      const exp = getOrderExpiresAtMs(o);
      if (exp !== null && Date.now() >= exp && rechargeOrderStore.unpaidConfirmed) return false;
      return true;
    }

    // -------------------------------------------------------------- styles

    const STYLE_ID = "sub2api-styles-v6";

    const STYLES_CSS = `
[data-sub2api] {
  color-scheme: light;
  --s2a-ink: var(--dsw-alias-label-primary, #111318);
  --s2a-ink-2: #3f4856;
  --s2a-ink-3: #525b69;
  --s2a-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --s2a-inset: var(--dsw-alias-bg-module-platform, #f5f7fa);
  --s2a-chip-bg: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.065));
  --s2a-border-1: var(--dsw-alias-border-l1, rgba(17, 19, 24, 0.07));
  --s2a-border-2: var(--dsw-alias-border-l2, rgba(17, 19, 24, 0.11));
  --s2a-border-3: var(--dsw-alias-border-l3, rgba(17, 19, 24, 0.17));
  --s2a-border-4: var(--dsw-alias-settings-card-stroke, rgba(17, 19, 24, 0.25));
  --s2a-hover: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.055));
  --s2a-hover-solid: var(--dsw-alias-interactive-bg-hover-solid, #eef1f6);
  --s2a-disabled-bg: color-mix(in srgb, var(--s2a-inset) 75%, var(--s2a-surface));
  --s2a-disabled-ink: var(--s2a-ink-3);
  --s2a-tab-active: var(--s2a-surface);

  --s2a-accent: #2355c8;
  --s2a-accent-hover: #1b46ab;
  --s2a-accent-ink: #1e4fc2;
  --s2a-accent-soft: color-mix(in srgb, var(--s2a-accent) 9%, transparent);
  --s2a-accent-border: color-mix(in srgb, var(--s2a-accent) 30%, transparent);

  --s2a-primary-bg: #2355c8;
  --s2a-primary-hover: #1b46ab;
  --s2a-primary-fg: #ffffff;

  --s2a-ok: var(--dsw-alias-state-success-primary, #16a34a);
  --s2a-ok-ink: #116634;
  --s2a-ok-soft: color-mix(in srgb, var(--s2a-ok) 10%, transparent);
  --s2a-ok-border: color-mix(in srgb, var(--s2a-ok) 28%, transparent);
  --s2a-warn: var(--dsw-alias-state-warn-primary, #d97706);
  --s2a-warn-ink: #8f4704;
  --s2a-warn-soft: color-mix(in srgb, var(--s2a-warn) 10%, transparent);
  --s2a-warn-border: color-mix(in srgb, var(--s2a-warn) 30%, transparent);
  --s2a-bad: var(--dsw-alias-state-error-primary, #dc2626);
  --s2a-bad-ink: #b41e1e;
  --s2a-bad-soft: color-mix(in srgb, var(--s2a-bad) 8%, transparent);
  --s2a-bad-border: color-mix(in srgb, var(--s2a-bad) 28%, transparent);
  --s2a-bad-hover: var(--dsw-alias-interactive-bg-hover-danger, rgba(220, 38, 38, 0.09));
  --s2a-toast-err-bg: #b41e1e;
  --s2a-toast-err-fg: #ffffff;
  --s2a-toast-err-border: #991b1b;

  --s2a-focus-ring: var(--dsw-focus-ring-color, #2355c8);
  --s2a-focus-halo: color-mix(in srgb, var(--s2a-focus-ring) 22%, transparent);
  --s2a-shadow-tab: 0 1px 2px rgba(15, 17, 21, 0.06), 0 0 0 1px var(--s2a-border-2);
  --s2a-shadow-toast: 0 6px 20px rgba(15, 17, 21, 0.16);
  --s2a-skeleton: var(--dsw-alias-bg-skeleton, rgba(15, 17, 21, 0.06));

  --s2a-r-lg: 12px;
  --s2a-r-md: 10px;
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
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
body[data-ds-dark-theme] [data-sub2api] {
  color-scheme: dark;
  --s2a-ink: var(--dsw-alias-label-primary, #eff2f7);
  --s2a-ink-2: #c4cddb;
  --s2a-ink-3: #9ea9ba;
  --s2a-surface: var(--dsw-alias-bg-layer-1, #1c1f26);
  --s2a-inset: var(--dsw-alias-bg-module-platform, #252932);
  --s2a-chip-bg: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08));
  --s2a-border-1: var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.08));
  --s2a-border-2: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.13));
  --s2a-border-3: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.2));
  --s2a-border-4: var(--dsw-alias-settings-card-stroke, rgba(255, 255, 255, 0.28));
  --s2a-hover: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.07));
  --s2a-hover-solid: var(--dsw-alias-interactive-bg-hover-solid, #2f3440);
  --s2a-disabled-bg: color-mix(in srgb, var(--s2a-inset) 78%, var(--s2a-surface));
  --s2a-disabled-ink: var(--s2a-ink-3);
  --s2a-tab-active: color-mix(in srgb, var(--s2a-inset) 86%, var(--s2a-ink));

  --s2a-accent: #5b8ef5;
  --s2a-accent-hover: #74a1f8;
  --s2a-accent-ink: #8eb8ff;
  --s2a-accent-soft: color-mix(in srgb, var(--s2a-accent) 16%, transparent);
  --s2a-accent-border: color-mix(in srgb, var(--s2a-accent) 44%, transparent);

  --s2a-primary-bg: #2558cc;
  --s2a-primary-hover: #1e4bb3;
  --s2a-primary-fg: #ffffff;

  --s2a-ok: var(--dsw-alias-state-success-primary, #34d399);
  --s2a-ok-ink: #6ee7b7;
  --s2a-ok-soft: color-mix(in srgb, var(--s2a-ok) 14%, transparent);
  --s2a-ok-border: color-mix(in srgb, var(--s2a-ok) 36%, transparent);
  --s2a-warn: var(--dsw-alias-state-warn-primary, #f59e0b);
  --s2a-warn-ink: #fbbf24;
  --s2a-warn-soft: color-mix(in srgb, var(--s2a-warn) 15%, transparent);
  --s2a-warn-border: color-mix(in srgb, var(--s2a-warn) 38%, transparent);
  --s2a-bad: var(--dsw-alias-state-error-primary, #f87171);
  --s2a-bad-ink: #fca5a5;
  --s2a-bad-soft: color-mix(in srgb, var(--s2a-bad) 15%, transparent);
  --s2a-bad-border: color-mix(in srgb, var(--s2a-bad) 40%, transparent);
  --s2a-bad-hover: var(--dsw-alias-interactive-bg-hover-danger, rgba(248, 113, 113, 0.16));
  --s2a-toast-err-bg: #9f1b1b;
  --s2a-toast-err-fg: #ffffff;
  --s2a-toast-err-border: rgba(252, 165, 165, 0.36);
  --s2a-focus-ring: var(--dsw-focus-ring-color, #8eb8ff);
  --s2a-focus-halo: color-mix(in srgb, var(--s2a-focus-ring) 32%, transparent);
  --s2a-shadow-tab: 0 1px 2px rgba(0, 0, 0, 0.34), 0 0 0 1px var(--s2a-border-2);
  --s2a-shadow-toast: 0 6px 20px rgba(0, 0, 0, 0.44);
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

/* ---- Shell & Topbar ---- */
[data-sub2api] .s2a-shell {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 2px 0 var(--s2a-sp-5);
  position: relative;
  min-width: 0;
}
[data-sub2api] .s2a-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-2);
  min-height: 28px;
  flex-wrap: nowrap;
}
[data-sub2api] .s2a-topbar-left {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  min-width: 0;
  flex: 1 1 auto;
}
[data-sub2api] .s2a-page-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  line-height: 24px;
  letter-spacing: -0.015em;
  color: var(--s2a-ink);
  flex-shrink: 0;
}
[data-sub2api] .s2a-host-chip {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 240px;
  padding: 2px 8px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
  font-family: var(--s2a-code);
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-sub2api] .s2a-topbar-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-ver {
  font-family: var(--s2a-code);
  font-size: 12px;
  color: var(--s2a-ink-3);
  font-variant-numeric: tabular-nums;
}

/* ---- Buttons ---- */
[data-sub2api] .s2a-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 38px;
  padding: 0 15px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 130ms var(--s2a-ease), border-color 130ms var(--s2a-ease), color 130ms var(--s2a-ease), transform 100ms var(--s2a-ease);
}
[data-sub2api] .s2a-btn-sm {
  height: 34px;
  padding: 0 13px;
  font-size: 13.5px;
  border-radius: var(--s2a-r-sm);
  gap: 5px;
}
[data-sub2api] .s2a-btn-xs {
  height: 28px;
  padding: 0 10px;
  font-size: 12.5px;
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
    background: color-mix(in srgb, var(--s2a-bad) 16%, transparent);
    border-color: var(--s2a-bad-border);
  }
  [data-sub2api] .s2a-btn-danger-ghost:not(:disabled):hover {
    background: var(--s2a-bad-hover);
    border-color: transparent;
    color: var(--s2a-bad-ink);
  }
}
[data-sub2api] .s2a-btn:not(:disabled):active {
  transform: scale(0.985);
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
  opacity: 0.45;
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
  opacity: 0.55;
}

/* ---- Inputs ---- */
[data-sub2api] .s2a-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
[data-sub2api] .s2a-label {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 20px;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-field-hint {
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-field-hint[data-invalid="true"] {
  color: var(--s2a-bad-ink);
  font-weight: 500;
}
[data-sub2api] .s2a-input-box {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  height: 38px;
  padding: 0 10px 0 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  transition: border-color 130ms var(--s2a-ease), box-shadow 130ms var(--s2a-ease);
}
[data-sub2api] .s2a-input-box-sm {
  height: 34px;
  border-radius: var(--s2a-r-sm);
  padding: 0 8px 0 11px;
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
  font-size: 14px;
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
  min-height: 108px;
  padding: 10px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 14px;
  line-height: 21px;
  resize: vertical;
  transition: border-color 130ms var(--s2a-ease), box-shadow 130ms var(--s2a-ease);
}
[data-sub2api] .s2a-textarea:focus-visible {
  outline: none;
  border-color: var(--s2a-focus-ring);
  box-shadow: 0 0 0 3px var(--s2a-focus-halo);
}
[data-sub2api] .s2a-input-adorn {
  display: inline-flex;
  align-items: center;
  color: var(--s2a-ink-2);
  font-size: 14px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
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

/* ---- Alerts & Quiet Footnotes ---- */
[data-sub2api] .s2a-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 13px;
  border-radius: var(--s2a-r-md);
  font-size: 13.5px;
  line-height: 20px;
}
[data-sub2api] .s2a-alert-icon {
  display: inline-flex;
  flex-shrink: 0;
  margin-top: 2px;
}
[data-sub2api] .s2a-alert-body {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-alert-title {
  font-weight: 600;
  margin-bottom: 2px;
}
[data-sub2api] .s2a-alert-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 9px;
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
[data-sub2api] .s2a-ann {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--s2a-r-sm);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-ann-title {
  font-weight: 600;
  color: var(--s2a-ink);
  margin-right: 6px;
}
[data-sub2api] .s2a-footnote {
  margin: 0;
  font-size: 12.5px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}

/* ---- Hero Account Summary ---- */
[data-sub2api] .s2a-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-4);
  padding: 14px 16px;
  border-radius: var(--s2a-r-lg);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-hero[data-state="warn"] {
  border-color: var(--s2a-warn-border);
}
[data-sub2api] .s2a-hero-id {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}
[data-sub2api] .s2a-hero-email-row {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--s2a-r-pill);
  flex-shrink: 0;
}
[data-sub2api] .s2a-hero-email-row .s2a-dot {
  margin-top: 6px;
}
[data-sub2api] .s2a-hero-email {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 20px;
  color: var(--s2a-ink);
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  flex: 1 1 160px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-hero-meta {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px 12px;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-hero-meta-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  min-width: 0;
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
  gap: 4px;
  font-size: 12px;
  line-height: 16px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-balance-refresh {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--s2a-ink-2);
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
  opacity: 0.6;
  cursor: default;
}
[data-sub2api] .s2a-balance-val {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  justify-content: flex-end;
  max-width: 100%;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 26px;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-balance-unknown {
  font-size: 14px;
  font-weight: 500;
  line-height: 26px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-balance-int {
  font-size: 21px;
}
[data-sub2api] .s2a-balance-dec {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-balance-unit {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--s2a-ink-2);
  margin-left: 4px;
  letter-spacing: 0;
}
[data-sub2api] .s2a-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--s2a-r-pill);
  border: 1px solid var(--s2a-accent-border);
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
[data-sub2api] .s2a-inline-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-note {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}

/* ---- Segmented Navigation ---- */
[data-sub2api] .s2a-tabs {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  align-items: stretch;
  gap: 3px;
  padding: 3px;
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
}
[data-sub2api] .s2a-tab {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 34px;
  padding: 0 6px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  position: relative;
  transition: background 130ms var(--s2a-ease), color 130ms var(--s2a-ease), box-shadow 130ms var(--s2a-ease);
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
  font-weight: 600;
  box-shadow: var(--s2a-shadow-tab);
}
[data-sub2api] .s2a-tab-count {
  padding: 0 5px;
  min-width: 18px;
  height: 17px;
  border-radius: var(--s2a-r-pill);
  background: var(--s2a-chip-bg);
  color: var(--s2a-ink-2);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 17px;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-tab[aria-selected="true"] .s2a-tab-count {
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-tab-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--s2a-r-pill);
  background: var(--s2a-accent);
  flex-shrink: 0;
}
[data-sub2api] .s2a-tab-dot[data-tone="warn"] {
  background: var(--s2a-warn);
}

/* ---- Tab Panel ---- */
[data-sub2api] .s2a-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

/* ---- Models Workspace ---- */
[data-sub2api] .s2a-toolbar {
  display: flex;
  align-items: center;
  gap: var(--s2a-sp-2);
  flex-wrap: wrap;
}
[data-sub2api] .s2a-toolbar-grow {
  flex: 1 1 160px;
  min-width: 0;
}
[data-sub2api] .s2a-filter-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  padding: 0 11px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}
[data-sub2api] .s2a-filter-toggle[aria-pressed="true"] {
  background: var(--s2a-accent-soft);
  border-color: var(--s2a-accent-border);
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-list-frame {
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  overflow: hidden;
  overflow: clip;
}
[data-sub2api] .s2a-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s2a-sp-2);
  padding: 8px 13px;
  border-bottom: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-list-head > span {
  white-space: nowrap;
  flex-shrink: 0;
}
[data-sub2api] .s2a-list-scroll {
  max-height: min(360px, 48vh);
  overflow-y: auto;
  overscroll-behavior: contain;
}
[data-sub2api] .s2a-model-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  min-width: 0;
  max-width: 100%;
  padding: 7px 13px;
  transition: background 110ms ease;
}
[data-sub2api] .s2a-model-row + .s2a-model-row {
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-model-row[data-active-chat="true"] {
  background: color-mix(in srgb, var(--s2a-accent-soft) 55%, transparent);
}
[data-sub2api] .s2a-model-row[data-pending-use="true"] {
  background: var(--s2a-accent-soft);
}
@media (hover: hover) {
  [data-sub2api] .s2a-model-row:hover {
    background: var(--s2a-hover);
  }
  [data-sub2api] .s2a-model-row[data-pending-use="true"]:hover {
    background: var(--s2a-accent-soft);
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
[data-sub2api] .s2a-check-wrap[data-disabled="true"] {
  cursor: default;
  opacity: 0.6;
}
[data-sub2api] .s2a-check-native {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  cursor: inherit;
}
[data-sub2api] .s2a-check-box {
  width: 16px;
  height: 16px;
  border-radius: 4.5px;
  border: 1px solid var(--s2a-border-4);
  background: var(--s2a-surface);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  transition: background 120ms var(--s2a-ease), border-color 120ms var(--s2a-ease);
  pointer-events: none;
}
[data-sub2api] .s2a-check-native:checked + .s2a-check-box {
  background: var(--s2a-primary-bg);
  border-color: var(--s2a-primary-bg);
  color: var(--s2a-primary-fg);
}
[data-sub2api] .s2a-check-native:focus-visible + .s2a-check-box {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: 2px;
}
[data-sub2api] .s2a-model-main {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
}
[data-sub2api] .s2a-model-id {
  font-family: var(--s2a-code);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 20px;
  color: var(--s2a-ink);
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  min-width: 0;
  max-width: 100%;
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
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  background: var(--s2a-chip-bg);
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-tag-accent {
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-tag-ok {
  background: var(--s2a-ok-soft);
  color: var(--s2a-ok-ink);
}
[data-sub2api] .s2a-tag-warn {
  background: var(--s2a-warn-soft);
  color: var(--s2a-warn-ink);
}
[data-sub2api] .s2a-tag-current {
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
  border: 1px solid var(--s2a-accent-border);
}
[data-sub2api] .s2a-model-end {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
  flex-shrink: 0;
  max-width: 100%;
  margin-left: auto;
}
[data-sub2api] .s2a-use-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-accent-border);
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms var(--s2a-ease), border-color 120ms var(--s2a-ease), color 120ms var(--s2a-ease);
}
[data-sub2api] .s2a-use-btn[data-state="active"] {
  border-color: var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-use-btn[data-state="pending"] {
  border-color: transparent;
  background: var(--s2a-primary-bg);
  color: var(--s2a-primary-fg);
}
@media (hover: hover) {
  [data-sub2api] .s2a-use-btn:not(:disabled):hover {
    background: color-mix(in srgb, var(--s2a-accent) 16%, transparent);
    border-color: var(--s2a-accent);
  }
  [data-sub2api] .s2a-use-btn[data-state="active"]:not(:disabled):hover {
    background: var(--s2a-hover-solid);
    border-color: var(--s2a-border-4);
  }
  [data-sub2api] .s2a-use-btn[data-state="pending"]:not(:disabled):hover {
    background: var(--s2a-primary-hover);
    border-color: transparent;
  }
}
[data-sub2api] .s2a-use-btn:disabled {
  background: var(--s2a-disabled-bg);
  border-color: var(--s2a-border-2);
  color: var(--s2a-disabled-ink);
  cursor: not-allowed;
}
[data-sub2api] .s2a-bar-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
[data-sub2api] .s2a-bar-divider {
  height: 1px;
  background: var(--s2a-border-1);
  margin: 2px 0;
}
[data-sub2api] .s2a-switch-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 13px;
  border-top: 1px solid var(--s2a-accent-border);
  background: color-mix(in srgb, var(--s2a-accent-soft) 45%, var(--s2a-surface));
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
  scroll-margin-block: 16px;
}
[data-sub2api] .s2a-switch-confirm:focus {
  outline: none;
}
[data-sub2api] .s2a-switch-confirm:focus-visible {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: -2px;
}
[data-sub2api] .s2a-switch-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 6px;
  font-size: 13px;
  font-weight: 600;
  line-height: 19px;
  color: var(--s2a-ink);
  min-width: 0;
}
[data-sub2api] .s2a-switch-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}

/* ---- Default Model Bar & Inline Confirmation ---- */
[data-sub2api] .s2a-default-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 13px;
  border-radius: var(--s2a-r-md);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-default-bar[data-tone="warn"] {
  background: var(--s2a-warn-soft);
  border-color: var(--s2a-warn-border);
}
[data-sub2api] .s2a-default-bar[data-tone="accent"] {
  border-color: var(--s2a-accent-border);
}
[data-sub2api] .s2a-default-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
[data-sub2api] .s2a-default-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  flex: 1 1 200px;
}
[data-sub2api] .s2a-default-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 19px;
  color: var(--s2a-ink);
  flex-shrink: 0;
}
[data-sub2api] .s2a-default-code {
  font-family: var(--s2a-code);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
  word-break: break-word;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-default-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-select-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
}
[data-sub2api] .s2a-select {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 32px 0 11px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 13px;
  line-height: 1.4;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: border-color 130ms var(--s2a-ease), box-shadow 130ms var(--s2a-ease);
}
[data-sub2api] .s2a-select option {
  background: var(--s2a-surface);
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-select:focus-visible {
  outline: none;
  border-color: var(--s2a-focus-ring);
  box-shadow: 0 0 0 3px var(--s2a-focus-halo);
}
[data-sub2api] .s2a-select:disabled {
  background: var(--s2a-disabled-bg);
  color: var(--s2a-disabled-ink);
  cursor: not-allowed;
}
[data-sub2api] .s2a-select-caret {
  position: absolute;
  right: 10px;
  pointer-events: none;
  color: var(--s2a-ink-2);
  display: inline-flex;
}
[data-sub2api] .s2a-confirm-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
  scroll-margin-block: 16px;
}
[data-sub2api] .s2a-confirm-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
[data-sub2api] .s2a-consent-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink);
  cursor: pointer;
  user-select: none;
}
[data-sub2api] .s2a-consent-row .s2a-check-wrap {
  margin-top: 1px;
}
[data-sub2api] .s2a-page-foot {
  padding-top: 2px;
}
[data-sub2api] .s2a-ctx-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 5px 0 7px;
  border: 1px solid transparent;
  border-radius: var(--s2a-r-xs);
  background: transparent;
  color: var(--s2a-ink);
  font-family: var(--s2a-font);
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 110ms ease, border-color 110ms ease;
}
@media (hover: hover) {
  [data-sub2api] .s2a-ctx-btn:hover {
    background: var(--s2a-inset);
    border-color: var(--s2a-border-2);
  }
}
[data-sub2api] .s2a-ctx-num {
  font-family: var(--s2a-code);
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-ctx-src {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 32px;
  height: 19px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--s2a-chip-bg);
  color: var(--s2a-ink-2);
  font-family: var(--s2a-font);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}
[data-sub2api] .s2a-ctx-src[data-source="known"],
[data-sub2api] .s2a-ctx-src[data-source="measured"] {
  background: var(--s2a-ok-soft);
  color: var(--s2a-ok-ink);
}
[data-sub2api] .s2a-ctx-src[data-source="panel"],
[data-sub2api] .s2a-ctx-src[data-source="config"] {
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-ctx-src[data-source="default"] {
  background: var(--s2a-warn-soft);
  color: var(--s2a-warn-ink);
}
[data-sub2api] .s2a-ctx-edit {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  flex-shrink: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-ctx-input {
  width: 68px;
  height: 28px;
  padding: 0 7px;
  border-radius: var(--s2a-r-xs);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 12.5px;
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
  gap: var(--s2a-sp-2);
  padding: 9px 13px;
  border-top: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  flex-wrap: wrap;
}
[data-sub2api] .s2a-footer-left {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  font-size: 13px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-sync-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 2px;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  white-space: nowrap;
}
[data-sub2api] .s2a-link-action {
  border: none;
  padding: 3px 6px;
  border-radius: var(--s2a-r-xs);
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
  transition: background 110ms ease, color 110ms ease;
}
@media (hover: hover) {
  [data-sub2api] .s2a-link-action:hover {
    background: var(--s2a-hover);
    color: var(--s2a-ink);
  }
}

/* ---- Empty States ---- */
[data-sub2api] .s2a-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 7px;
  padding: 26px 16px;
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
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-empty-desc {
  max-width: 360px;
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-empty-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 4px;
}
[data-sub2api] .s2a-empty-extra {
  width: 100%;
  max-width: 400px;
  margin-top: 8px;
}
[data-sub2api] .s2a-preview-box {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  text-align: left;
}
[data-sub2api] .s2a-preview-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 12px;
  line-height: 17px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-preview-models {
  font-family: var(--s2a-code);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-preview-note {
  font-size: 12px;
  line-height: 17px;
  color: var(--s2a-ink-3);
}

/* ---- Recharge Workspace ---- */
[data-sub2api] .s2a-rate-bar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 3px 12px;
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-rate-note {
  font-size: 12.5px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-group-rate-tip {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 11px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
  font-size: 12.5px;
  line-height: 18px;
}
[data-sub2api] .s2a-group-rate-tip svg {
  margin-top: 2px;
  color: var(--s2a-accent-ink);
}
[data-sub2api] .s2a-group-rate-val {
  color: var(--s2a-ink);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-amount-grid {
  display: grid;
  grid-template-columns: repeat(var(--s2a-cols, 4), minmax(0, 1fr));
  gap: var(--s2a-sp-2);
}
[data-sub2api] .s2a-amount-grid[data-layout="wrap"] {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
[data-sub2api] .s2a-amount-grid[data-custom-span="full"] .s2a-amount-custom-tile {
  grid-column: 1 / -1;
  min-height: 44px;
  flex-direction: row;
  gap: 8px;
}
[data-sub2api] .s2a-amount-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 54px;
  padding: 8px 6px;
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 130ms var(--s2a-ease), background 130ms var(--s2a-ease), box-shadow 130ms var(--s2a-ease), transform 100ms var(--s2a-ease);
}
[data-sub2api] .s2a-amount-custom-tile {
  border-style: dashed;
  border-color: var(--s2a-border-3);
  background: var(--s2a-inset);
}
[data-sub2api] .s2a-amount-custom-tile[data-selected="true"] {
  border-style: solid;
}
@media (hover: hover) {
  [data-sub2api] .s2a-amount-tile:hover {
    border-color: var(--s2a-border-4);
    background: var(--s2a-hover);
  }
}
[data-sub2api] .s2a-amount-tile:active {
  transform: scale(0.985);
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
  line-height: 15px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
  white-space: normal;
  word-break: keep-all;
  text-align: center;
}
[data-sub2api] .s2a-amount-tile[data-selected="true"] .s2a-amount-sub {
  color: var(--s2a-accent-ink);
  font-weight: 500;
}
[data-sub2api] .s2a-checkout-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 13px 15px;
  border-radius: var(--s2a-r-md);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-2);
  flex-wrap: wrap;
}
[data-sub2api] .s2a-checkout-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 240px;
}
[data-sub2api] .s2a-checkout-metrics {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 20px;
}
[data-sub2api] .s2a-checkout-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
[data-sub2api] .s2a-checkout-pay-label,
[data-sub2api] .s2a-checkout-label {
  font-size: 12px;
  line-height: 16px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-checkout-pay-val {
  font-size: 18px;
  font-weight: 600;
  line-height: 24px;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-checkout-credit {
  font-size: 18px;
  font-weight: 600;
  line-height: 24px;
  letter-spacing: -0.015em;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-accent-ink);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-checkout-hint {
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-order-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 13px 15px;
  border-radius: var(--s2a-r-md);
  border: 1px solid var(--s2a-accent-border);
  background: var(--s2a-accent-soft);
  font-size: 13.5px;
  line-height: 20px;
}
[data-sub2api] .s2a-order-card[data-tone="warn"] {
  border-color: var(--s2a-warn-border);
  background: var(--s2a-warn-soft);
}
[data-sub2api] .s2a-order-card[data-tone="ok"] {
  border-color: var(--s2a-ok-border);
  background: var(--s2a-ok-soft);
}
[data-sub2api] .s2a-order-card[data-tone="error"] {
  border-color: var(--s2a-bad-border);
  background: var(--s2a-bad-soft);
}
[data-sub2api] .s2a-order-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
[data-sub2api] .s2a-order-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  color: var(--s2a-ink);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-order-card[data-tone="ok"] .s2a-order-title svg {
  color: var(--s2a-ok-ink);
}
[data-sub2api] .s2a-credited-val {
  color: var(--s2a-ok-ink);
}
[data-sub2api] .s2a-order-meta {
  font-size: 12.5px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-order-facts {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 16px;
  padding: 8px 11px;
  border-radius: var(--s2a-r-sm);
  background: var(--s2a-surface);
  border: 1px solid var(--s2a-border-1);
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-order-fact {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-order-no {
  font-family: var(--s2a-code);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--s2a-ink);
  user-select: all;
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-order-fact-val {
  font-weight: 600;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-order-guidance {
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-order-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
[data-sub2api] .s2a-order-manage {
  margin-top: 2px;
  padding-top: 10px;
  border-top: 1px solid var(--s2a-border-2);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-redeem-error {
  margin: 0;
  padding: 8px 11px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-bad-border);
  background: var(--s2a-bad-soft);
  color: var(--s2a-bad-ink);
  font-size: 13px;
  line-height: 19px;
}
[data-sub2api] .s2a-redeem-box {
  padding-top: 12px;
  border-top: 1px solid var(--s2a-border-2);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
[data-sub2api] .s2a-redeem-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

/* ---- Flat Hairline Section Blocks (Account, Feedback) ---- */
[data-sub2api] .s2a-block {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 15px 16px;
  border-radius: var(--s2a-r-lg);
  background: var(--s2a-surface);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px var(--s2a-sp-2);
  min-width: 0;
}
[data-sub2api] .s2a-block-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--s2a-ink);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  white-space: nowrap;
}
[data-sub2api] .s2a-block-head > .s2a-tag {
  display: inline-block;
  height: auto;
  min-height: 20px;
  padding: 2px 7px;
  line-height: 16px;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  flex-shrink: 1;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-key-row {
  display: flex;
  align-items: flex-start;
  gap: var(--s2a-sp-2);
  flex-wrap: wrap;
}
[data-sub2api] .s2a-key-code {
  flex: 1 1 200px;
  min-width: 0;
  min-height: 36px;
  padding: 7px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 13px;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}
[data-sub2api] .s2a-key-code[data-revealed="true"] {
  white-space: pre-wrap;
  word-break: break-all;
  overflow-wrap: anywhere;
  overflow: visible;
  text-overflow: clip;
  border-color: var(--s2a-border-3);
}
[data-sub2api] .s2a-key-code[data-empty="true"] {
  border-style: dashed;
  border-color: var(--s2a-border-3);
  background: transparent;
  color: var(--s2a-ink-3);
  font-family: var(--s2a-font);
}
[data-sub2api] .s2a-key-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-key-eye-btn {
  width: 34px;
  min-width: 34px;
  padding: 0;
}
[data-sub2api] .s2a-stats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  overflow: hidden;
}
[data-sub2api] .s2a-stat-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 13px;
}
[data-sub2api] .s2a-stat-cell + .s2a-stat-cell {
  border-left: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-stat-label {
  font-size: 12px;
  line-height: 16px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-stat-val {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 21px;
  font-variant-numeric: tabular-nums;
  color: var(--s2a-ink);
  overflow-wrap: anywhere;
  min-width: 0;
}
[data-sub2api] .s2a-usage-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  max-width: 100%;
  padding-top: 8px;
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-usage-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px;
  border: none;
  background: transparent;
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
[data-sub2api] .s2a-usage-toggle-left {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
[data-sub2api] .s2a-usage-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--s2a-ink-3);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-usage-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-usage-toggle-meta {
  font-size: 12px;
  font-weight: 400;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-usage-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-usage-guide {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-usage-guide-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-height: 24px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-usage-scope {
  font-size: 12px;
  line-height: 17px;
  color: var(--s2a-ink-3);
}
[data-sub2api] .s2a-usage-burst {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 10px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink-2);
  font-size: 12px;
  line-height: 18px;
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-usage-burst-body {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex: 1 1 200px;
  min-width: 0;
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-usage-burst-body svg {
  margin-top: 2px;
  color: var(--s2a-accent-ink);
  flex-shrink: 0;
}
[data-sub2api] .s2a-usage-burst-num {
  color: var(--s2a-ink);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-usage-burst-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  margin-left: auto;
  flex-shrink: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-usage-filter-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
  min-height: 26px;
  padding: 3px 9px;
  border: 1px solid var(--s2a-border-3);
  border-radius: var(--s2a-r-xs);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 110ms ease, border-color 110ms ease, color 110ms ease;
}
[data-sub2api] .s2a-usage-filter-btn[aria-pressed="true"] {
  border-color: var(--s2a-accent-border);
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
  font-weight: 600;
}
[data-sub2api] .s2a-usage-filter-note {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--s2a-ink-3);
  min-width: 0;
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-usage-guide-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  min-height: 26px;
  padding: 3px 6px;
  border: none;
  border-radius: var(--s2a-r-xs);
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 110ms ease, color 110ms ease;
}
[data-sub2api] .s2a-usage-burst .s2a-usage-guide-btn {
  color: var(--s2a-accent-ink);
}
@media (hover: hover) {
  [data-sub2api] .s2a-usage-filter-btn:hover {
    background: var(--s2a-hover-solid);
    border-color: var(--s2a-border-4);
  }
  [data-sub2api] .s2a-usage-filter-btn[aria-pressed="true"]:hover {
    background: color-mix(in srgb, var(--s2a-accent) 16%, transparent);
    border-color: var(--s2a-accent);
  }
  [data-sub2api] .s2a-usage-guide-btn:hover {
    background: var(--s2a-hover);
    color: var(--s2a-ink);
  }
  [data-sub2api] .s2a-usage-burst .s2a-usage-guide-btn:hover {
    color: var(--s2a-accent-hover);
  }
}
[data-sub2api] .s2a-usage-list {
  display: flex;
  flex-direction: column;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  overflow: hidden;
  max-height: 340px;
  overflow-y: auto;
}
[data-sub2api] .s2a-usage-list:focus-visible {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: 2px;
  border-color: var(--s2a-focus-ring);
  box-shadow: 0 0 0 3px var(--s2a-focus-halo);
}
[data-sub2api] .s2a-usage-list:focus:not(:focus-visible) {
  outline: none;
}
[data-sub2api] .s2a-usage-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 11px;
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-usage-row + .s2a-usage-row {
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-usage-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
[data-sub2api] .s2a-usage-model {
  font-family: var(--s2a-code);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--s2a-ink);
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
  min-width: 0;
  flex: 1 1 auto;
}
[data-sub2api] .s2a-usage-cost {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--s2a-ink);
  flex-shrink: 0;
  max-width: 100%;
  text-align: right;
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-usage-bot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 12px;
  line-height: 17px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-usage-tags {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
[data-sub2api] .s2a-usage-meta-text {
  font-size: 11.5px;
  color: var(--s2a-ink-3);
  font-variant-numeric: tabular-nums;
}
[data-sub2api] .s2a-usage-help {
  padding: 9px 11px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  font-size: 12px;
  line-height: 18px;
  color: var(--s2a-ink-2);
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-usage-help-list {
  margin: 0;
  padding-left: 15px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
[data-sub2api] .s2a-usage-help-list li {
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-usage-help-list strong {
  color: var(--s2a-ink);
  font-weight: 600;
}
[data-sub2api] .s2a-local-reqs {
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  min-width: 0;
  max-width: 100%;
}
[data-sub2api] .s2a-local-reqs-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  color: var(--s2a-ink-2);
  cursor: pointer;
  list-style: none;
  user-select: none;
  border-radius: var(--s2a-r-sm);
}
[data-sub2api] .s2a-local-reqs-summary::-webkit-details-marker {
  display: none;
}
[data-sub2api] .s2a-local-reqs-summary::before {
  content: "▸";
  font-size: 11px;
  color: var(--s2a-ink-3);
  flex-shrink: 0;
  transition: transform 120ms var(--s2a-ease);
}
[data-sub2api] .s2a-local-reqs[open] > .s2a-local-reqs-summary::before {
  transform: rotate(90deg);
}
[data-sub2api] .s2a-local-reqs-summary:focus-visible {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: -2px;
}
[data-sub2api] .s2a-local-reqs-title {
  color: var(--s2a-ink);
  min-width: 0;
}
[data-sub2api] .s2a-local-reqs-body {
  border-top: 1px solid var(--s2a-border-1);
  padding: 8px 11px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
[data-sub2api] .s2a-local-reqs-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 17px;
  color: var(--s2a-ink-3);
  overflow-wrap: anywhere;
}
[data-sub2api] .s2a-local-reqs-list {
  list-style: none;
  margin: 0 -11px;
  padding: 0;
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-web-reg-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 13px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
}
[data-sub2api] .s2a-sub-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
[data-sub2api] .s2a-sub-item {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 10px;
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-sub-item:first-child {
  padding-top: 0;
  border-top: none;
}
[data-sub2api] .s2a-bar-track {
  height: 5px;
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
  gap: 9px;
}
[data-sub2api] .s2a-kv {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 13.5px;
  line-height: 20px;
}
[data-sub2api] .s2a-kv-k {
  color: var(--s2a-ink-2);
  flex-shrink: 0;
}
[data-sub2api] .s2a-kv-v {
  color: var(--s2a-ink);
  min-width: 0;
  text-align: right;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}
[data-sub2api] .s2a-block-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 11px;
  border-top: 1px solid var(--s2a-border-1);
}

/* ---- Diagnose Checklist ---- */
[data-sub2api] .s2a-diag-idle {
  background: var(--s2a-surface);
}
[data-sub2api] .s2a-diag-idle-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 13px;
  border-bottom: 1px solid var(--s2a-border-1);
  background: var(--s2a-inset);
  font-size: 12.5px;
  line-height: 18px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-diag-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 13px;
  font-size: 13.5px;
  line-height: 20px;
}
[data-sub2api] .s2a-diag-row + .s2a-diag-row {
  border-top: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-diag-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
[data-sub2api] .s2a-diag-label {
  width: 82px;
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

/* ---- Login / Register / Recovery ---- */
[data-sub2api] .s2a-login-wrap {
  width: 100%;
  max-width: 448px;
  margin: 4px auto var(--s2a-sp-3);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
[data-sub2api] .s2a-login-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
[data-sub2api] .s2a-login-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
[data-sub2api] .s2a-brand-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: var(--s2a-r-md);
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
  border: 1px solid var(--s2a-accent-border);
  flex-shrink: 0;
}
[data-sub2api] .s2a-login-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  font-size: 12.5px;
  color: var(--s2a-ink-2);
  min-width: 0;
}
[data-sub2api] .s2a-login-intro {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
[data-sub2api] .s2a-login-headline {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--s2a-ink);
}
[data-sub2api] .s2a-login-desc {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--s2a-ink-2);
}
[data-sub2api] .s2a-login-card {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 18px;
  border-radius: var(--s2a-r-lg);
  background: var(--s2a-surface);
  border: 1px solid var(--s2a-border-2);
}
[data-sub2api] .s2a-auth-switch {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: var(--s2a-r-sm);
  background: var(--s2a-inset);
  border: 1px solid var(--s2a-border-1);
}
[data-sub2api] .s2a-auth-mode {
  height: 33px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--s2a-ink-2);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 130ms var(--s2a-ease), color 130ms var(--s2a-ease), box-shadow 130ms var(--s2a-ease);
}
[data-sub2api] .s2a-auth-mode[aria-selected="true"] {
  background: var(--s2a-tab-active);
  color: var(--s2a-ink);
  font-weight: 600;
  box-shadow: var(--s2a-shadow-tab);
}
[data-sub2api] .s2a-signin-links {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding-top: 2px;
}
[data-sub2api] .s2a-stack {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

/* ---- Clipboard Fallback & Toasts ---- */
[data-sub2api] .s2a-fallback-text {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}
[data-sub2api] .s2a-fallback-pre {
  margin: 0;
  max-height: 220px;
  overflow: auto;
  padding: 10px 12px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink);
  font-family: var(--s2a-code);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
[data-sub2api] .s2a-fallback-pre:focus-visible {
  outline: 2px solid var(--s2a-focus-ring);
  outline-offset: 1px;
}
[data-sub2api] .s2a-toasts {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
}
[data-sub2api] .s2a-toast {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(100%, 460px);
  padding: 8px 13px;
  border-radius: var(--s2a-r-sm);
  font-size: 13px;
  font-weight: 500;
  line-height: 19px;
  background: var(--dsw-alias-toast-bg, #23262d);
  color: var(--dsw-alias-toast-label, #ffffff);
  box-shadow: var(--s2a-shadow-toast);
  animation: s2a-toast-in 150ms var(--s2a-ease);
}
[data-sub2api] .s2a-toast-error {
  background: var(--s2a-toast-err-bg);
  color: var(--s2a-toast-err-fg);
  border: 1px solid var(--s2a-toast-err-border);
}

/* ---- Ambient Slot Controls (Badge, Nudge, Sidebar) ---- */
[data-sub2api].s2a-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 29px;
  padding: 0 11px;
  border-radius: var(--s2a-r-pill);
  border: 1px solid var(--s2a-border-3);
  background: var(--s2a-surface);
  color: var(--s2a-ink-2);
  font-family: var(--s2a-font);
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background 130ms var(--s2a-ease), border-color 130ms var(--s2a-ease), color 130ms var(--s2a-ease);
}
[data-sub2api].s2a-badge[data-tone="warn"] {
  border-color: var(--s2a-warn-border);
  background: var(--s2a-warn-soft);
  color: var(--s2a-warn-ink);
}
[data-sub2api].s2a-badge[data-tone="accent"] {
  border-color: var(--s2a-accent-border);
  background: var(--s2a-accent-soft);
  color: var(--s2a-accent-ink);
}
@media (hover: hover) {
  [data-sub2api].s2a-badge:hover {
    background: var(--s2a-hover);
    color: var(--s2a-ink);
  }
  [data-sub2api].s2a-badge[data-tone="warn"]:hover {
    background: color-mix(in srgb, var(--s2a-warn) 16%, transparent);
    color: var(--s2a-warn-ink);
  }
  [data-sub2api].s2a-badge[data-tone="accent"]:hover {
    background: color-mix(in srgb, var(--s2a-accent) 16%, transparent);
    color: var(--s2a-accent-ink);
  }
}

[data-sub2api].s2a-nudge {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  padding: 7px 13px;
  border-radius: var(--s2a-r-pill);
  border: 1px solid var(--s2a-accent-border);
  background: var(--s2a-surface);
  color: var(--s2a-ink);
  font-family: var(--s2a-font);
  font-size: 13px;
  line-height: 19px;
  text-align: left;
  cursor: pointer;
  max-width: 100%;
  transition: background 130ms var(--s2a-ease), border-color 130ms var(--s2a-ease);
}
[data-sub2api].s2a-nudge[data-tone="warn"] {
  border-color: var(--s2a-warn-border);
  background: var(--s2a-warn-soft);
  color: var(--s2a-warn-ink);
}
@media (hover: hover) {
  [data-sub2api].s2a-nudge:hover {
    background: var(--s2a-accent-soft);
    border-color: var(--s2a-accent);
  }
  [data-sub2api].s2a-nudge[data-tone="warn"]:hover {
    background: color-mix(in srgb, var(--s2a-warn) 16%, transparent);
  }
}
[data-sub2api] .s2a-nudge-cta {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-weight: 600;
  color: var(--s2a-accent-ink);
  flex-shrink: 0;
}
[data-sub2api].s2a-nudge[data-tone="warn"] .s2a-nudge-cta {
  color: var(--s2a-warn-ink);
}

[data-sub2api].s2a-sidebar {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--s2a-r-sm);
  border: 1px solid var(--s2a-border-2);
  background: var(--s2a-inset);
  color: var(--s2a-ink);
  font-family: var(--s2a-font);
  font-size: 12.5px;
  line-height: 18px;
  cursor: pointer;
  text-align: left;
  transition: background 130ms var(--s2a-ease), border-color 130ms var(--s2a-ease);
}
[data-sub2api].s2a-sidebar[data-tone="accent"] {
  border-color: var(--s2a-accent-border);
}
[data-sub2api].s2a-sidebar[data-tone="warn"] {
  border-color: var(--s2a-warn-border);
}
@media (hover: hover) {
  [data-sub2api].s2a-sidebar:not(:disabled):hover {
    background: var(--s2a-hover);
    border-color: var(--s2a-border-4);
  }
}
[data-sub2api].s2a-sidebar:disabled {
  background: var(--s2a-disabled-bg);
  border-color: var(--s2a-border-2);
  color: var(--s2a-disabled-ink);
  cursor: not-allowed;
}
[data-sub2api].s2a-sidebar:disabled .s2a-sidebar-name,
[data-sub2api].s2a-sidebar:disabled .s2a-sidebar-val {
  color: var(--s2a-disabled-ink);
}
[data-sub2api] .s2a-sidebar-name {
  font-weight: 600;
  color: var(--s2a-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
[data-sub2api] .s2a-sidebar-val {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  color: var(--s2a-ink-2);
}

/* ---- Skeleton & Motion ---- */
[data-sub2api] .s2a-skel-note {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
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

/* ---- Responsive Container Queries (320px -> Wide) ---- */
@container (max-width: 450px) {
  [data-sub2api] .s2a-shell {
    gap: 10px;
  }
  [data-sub2api] .s2a-page-title {
    font-size: 15.5px;
    line-height: 22px;
  }
  [data-sub2api] .s2a-host-chip {
    max-width: 168px;
    font-size: 11.5px;
    padding: 1px 6px;
  }
  [data-sub2api] .s2a-ver {
    display: none;
  }
  [data-sub2api] .s2a-ann {
    padding: 6px 10px;
    font-size: 12.5px;
    line-height: 18px;
  }
  [data-sub2api] .s2a-hero {
    flex-direction: column;
    align-items: stretch;
    gap: 7px;
    padding: 10px 12px;
  }
  [data-sub2api] .s2a-hero-id {
    gap: 2px;
  }
  [data-sub2api] .s2a-hero-email {
    font-size: 14px;
  }
  [data-sub2api] .s2a-hero-meta {
    font-size: 12px;
    line-height: 17px;
  }
  [data-sub2api] .s2a-hero-right {
    justify-content: space-between;
    padding-top: 6px;
    border-top: 1px solid var(--s2a-border-1);
    gap: 8px;
  }
  [data-sub2api] .s2a-balance-block {
    flex-direction: row;
    align-items: baseline;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
    flex: 1 1 auto;
  }
  [data-sub2api] .s2a-balance-val {
    justify-content: flex-start;
    line-height: 22px;
  }
  [data-sub2api] .s2a-balance-int {
    font-size: 18px;
  }
  [data-sub2api] .s2a-balance-dec {
    font-size: 12.5px;
  }
  [data-sub2api] .s2a-balance-unknown {
    font-size: 13px;
    line-height: 22px;
  }
  [data-sub2api] .s2a-tabs {
    display: flex;
    align-items: stretch;
    gap: 2px;
    padding: 2px;
  }
  [data-sub2api] .s2a-tab {
    flex: 1 0 auto;
    height: 34px;
    padding: 0 5px;
    gap: 3px;
    font-size: 12.5px;
  }
  [data-sub2api] .s2a-tab-count {
    min-width: 15px;
    height: 15px;
    padding: 0 4px;
    font-size: 11.5px;
    line-height: 15px;
  }
  [data-sub2api] .s2a-pane {
    gap: 10px;
  }
  [data-sub2api] .s2a-amount-grid,
  [data-sub2api] .s2a-amount-grid[data-layout="wrap"] {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }
  [data-sub2api] .s2a-amount-grid[data-narrow="even"],
  [data-sub2api] .s2a-amount-grid[data-narrow="even-custom-span"] {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  [data-sub2api] .s2a-amount-grid[data-narrow="even-custom-span"] .s2a-amount-custom-tile {
    grid-column: 1 / -1;
    min-height: 40px;
    flex-direction: row;
    gap: 8px;
  }
  [data-sub2api] .s2a-amount-grid[data-narrow="single"] {
    grid-template-columns: minmax(0, 1fr);
  }
  [data-sub2api] .s2a-amount-tile {
    min-height: 44px;
    padding: 6px 5px;
  }
  [data-sub2api] .s2a-amount-main {
    font-size: 14px;
    line-height: 18px;
  }
  [data-sub2api] .s2a-amount-sub {
    font-size: 11px;
    line-height: 14px;
  }
  [data-sub2api] .s2a-checkout-bar {
    padding: 10px 12px;
    gap: 9px;
  }
  [data-sub2api] .s2a-checkout-pay-val,
  [data-sub2api] .s2a-checkout-credit {
    font-size: 16.5px;
    line-height: 22px;
  }
  [data-sub2api] .s2a-redeem-box {
    padding-top: 10px;
  }
  [data-sub2api] .s2a-key-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  [data-sub2api] .s2a-key-code {
    flex: 0 0 auto;
    width: 100%;
  }
  [data-sub2api] .s2a-key-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
  }
  [data-sub2api] .s2a-key-actions .s2a-btn-sm {
    height: 38px;
    min-height: 38px;
  }
  [data-sub2api] .s2a-key-eye-btn {
    width: 40px;
    min-width: 40px;
    padding: 0;
    flex-shrink: 0;
  }
  [data-sub2api] .s2a-key-copy-btn {
    flex: 1 1 0;
    min-width: 0;
  }
  [data-sub2api] .s2a-key-manage-btn {
    flex: 0 0 auto;
    padding: 0 14px;
  }
  [data-sub2api] .s2a-stats-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  [data-sub2api] .s2a-stat-cell {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 2px 12px;
    padding: 8px 12px;
  }
  [data-sub2api] .s2a-stat-cell + .s2a-stat-cell {
    border-left: none;
    border-top: 1px solid var(--s2a-border-1);
  }
  [data-sub2api] .s2a-stat-label {
    flex-shrink: 0;
    font-size: 12.5px;
    line-height: 18px;
  }
  [data-sub2api] .s2a-stat-val {
    font-size: 13.5px;
    line-height: 19px;
    text-align: right;
    margin-left: auto;
    max-width: 100%;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  [data-sub2api] .s2a-usage-toggle {
    min-height: 34px;
  }
  [data-sub2api] .s2a-usage-bar-actions .s2a-link-action {
    min-height: 34px;
    padding: 4px 6px;
  }
  [data-sub2api] .s2a-usage-burst {
    gap: 6px;
  }
  [data-sub2api] .s2a-usage-burst-actions {
    width: 100%;
    justify-content: space-between;
    margin-left: 0;
  }
  [data-sub2api] .s2a-usage-guide-btn,
  [data-sub2api] .s2a-usage-filter-btn {
    min-height: 34px;
    padding: 6px 10px;
  }
  [data-sub2api] .s2a-usage-help {
    padding: 8px 10px;
  }
  [data-sub2api] .s2a-usage-top {
    flex-wrap: wrap;
    gap: 2px 8px;
  }
  [data-sub2api] .s2a-usage-model {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  [data-sub2api] .s2a-default-bar {
    padding: 9px 11px;
    gap: 6px;
  }
  [data-sub2api] .s2a-list-scroll {
    max-height: min(300px, 42vh);
  }
  [data-sub2api] .s2a-model-row {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  [data-sub2api] .s2a-model-id {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  [data-sub2api] .s2a-use-btn {
    min-height: 36px;
    height: auto;
    padding: 6px 12px;
    font-size: 12.5px;
  }
  [data-sub2api] .s2a-ctx-btn {
    min-height: 34px;
    height: auto;
  }
  [data-sub2api] .s2a-switch-confirm {
    padding: 10px 12px;
    gap: 7px;
  }
  [data-sub2api] .s2a-switch-actions .s2a-btn {
    min-height: 36px;
    height: auto;
    padding: 7px 14px;
    font-size: 13px;
  }
  [data-sub2api] .s2a-default-head .s2a-btn {
    min-height: 34px;
    height: auto;
    padding: 6px 11px;
  }
  [data-sub2api] .s2a-confirm-box .s2a-btn {
    min-height: 36px;
    height: auto;
    padding: 7px 14px;
  }
  [data-sub2api] .s2a-alert-actions .s2a-btn {
    min-height: 34px;
    height: auto;
    padding: 6px 12px;
  }
  [data-sub2api] .s2a-diag-row {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  [data-sub2api] .s2a-diag-label {
    width: auto;
  }
}
@container (max-width: 400px) {
  [data-sub2api] .s2a-model-end[data-has-use="true"] {
    width: 100%;
    padding-left: 28px;
    justify-content: space-between;
    margin-top: 2px;
  }
}
@container (max-width: 345px) {
  [data-sub2api] .s2a-host-chip {
    max-width: 118px;
  }
  [data-sub2api] .s2a-tab {
    padding: 0 4px;
  }
  [data-sub2api] .s2a-tab-count {
    display: none;
  }
  [data-sub2api] .s2a-kv {
    flex-direction: column;
    gap: 2px;
  }
  [data-sub2api] .s2a-kv-v {
    text-align: left;
    max-width: 100%;
  }
  [data-sub2api] .s2a-redeem-row {
    flex-direction: column;
    align-items: stretch;
  }
  [data-sub2api] .s2a-credited-actions,
  [data-sub2api] .s2a-switch-actions {
    flex-direction: column;
    align-items: stretch;
  }
  [data-sub2api] .s2a-credited-actions .s2a-btn,
  [data-sub2api] .s2a-switch-actions .s2a-btn {
    width: 100%;
  }
}
/* ---- Legacy DSH 0.2.1-rc.2 Narrow Settings Modal (only when showing this plugin) ---- */
@media (max-width: 600px) {
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) {
    box-sizing: border-box;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-rows: auto minmax(0, 1fr);
    width: calc(100vw - 8px);
    max-width: calc(100vw - 8px);
    height: min(860px, calc(100vh - 8px));
    height: min(860px, calc(100dvh - 8px));
    max-height: calc(100vh - 8px);
    max-height: calc(100dvh - 8px);
    overflow: hidden;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > nav:first-child {
    grid-row: 1;
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    height: auto;
    padding: 0;
    gap: 0;
    border-right: none;
    border-bottom: 1px solid rgba(128, 128, 128, 0.18);
    flex-shrink: 0;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > nav:first-child > div:first-child[id][tabindex="-1"] {
    box-sizing: border-box;
    min-height: 44px;
    padding: 8px 168px 6px 14px;
    margin: 0;
    display: flex;
    align-items: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > nav:first-child > div:last-child {
    box-sizing: border-box;
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 4px;
    width: 100%;
    min-width: 0;
    padding: 4px 10px 8px;
    margin: 0;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > nav:first-child > div:last-child > button {
    flex: 0 0 auto;
    width: auto;
    min-height: 34px;
    padding: 6px 10px;
    white-space: nowrap;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > div:last-child {
    display: contents;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > div:last-child > div:first-child {
    grid-row: 1;
    grid-column: 2;
    align-self: start;
    justify-self: end;
    z-index: 2;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-height: 44px;
    height: 44px;
    padding: 0 10px 0 6px;
    margin: 0;
    flex-shrink: 0;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > div:last-child > div:first-child button {
    white-space: nowrap;
    flex-shrink: 0;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) > div:last-child > div:last-child {
    grid-row: 2;
    grid-column: 1 / -1;
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    min-height: 0;
    padding: 10px 12px 20px;
    overflow-y: auto;
    overflow-x: hidden;
    -webkit-overflow-scrolling: touch;
  }
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) [data-slot="settings.section"],
  [data-shortcut-modal="settings"][role="dialog"]:has(> nav:first-child + div:last-child [data-slot="settings.section"]):has(> nav:first-child + div:last-child [data-sub2api-section]) [data-sub2api-section] {
    width: 100%;
    min-width: 0;
    max-width: 100%;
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

    function IconClock({ size = 14 }) {
      return h(Svg, { size },
        h("circle", { cx: 8, cy: 8, r: 6 }),
        h("path", { d: "M8 4.8V8l2.2 1.4" }),
      );
    }

    function IconChevronRight({ size = 13 }) {
      return h(Svg, { size },
        h("path", { d: "M6 3.5 10.5 8 6 12.5" }),
      );
    }

    function IconChevronDown({ size = 13 }) {
      return h(Svg, { size },
        h("path", { d: "M3.5 6 8 10.5 12.5 6" }),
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

    // --------------------------------------------------------- primitives

    function Button({ variant = "default", size = "md", className, children, ...rest }) {
      const classes = ["s2a-btn"];
      if (size === "sm") classes.push("s2a-btn-sm");
      else if (size === "xs") classes.push("s2a-btn-xs");
      if (variant !== "default") classes.push("s2a-btn-" + variant);
      if (className) classes.push(className);
      return h("button", { type: rest.type ?? "button", className: classes.join(" "), ...rest }, children);
    }

    function TextField({ label, hint, leading, trailing, size = "md", style, inputRef, ...rest }) {
      const invalid = rest["aria-invalid"] === true;
      return h("label", { className: "s2a-field", style },
        label ? h("span", { className: "s2a-label" }, label) : null,
        h("div", {
          className: size === "sm" ? "s2a-input-box s2a-input-box-sm" : "s2a-input-box",
          "data-invalid": invalid ? "true" : undefined,
        },
          leading ? h("span", { className: "s2a-input-adorn" }, leading) : null,
          h("input", { ref: inputRef, className: "s2a-input", ...rest }),
          trailing ?? null,
        ),
        hint ? h("span", { className: "s2a-field-hint", "data-invalid": invalid ? "true" : undefined }, hint) : null,
      );
    }

    function EmptyState({ icon, title, description, action, extra }) {
      return h("div", { className: "s2a-empty" },
        icon ? h("span", { className: "s2a-empty-icon", "aria-hidden": "true" }, icon) : null,
        h("div", { className: "s2a-empty-title" }, title),
        description ? h("div", { className: "s2a-empty-desc" }, description) : null,
        action ? h("div", { className: "s2a-empty-actions" }, action) : null,
        extra ? h("div", { className: "s2a-empty-extra" }, extra) : null,
      );
    }

    function CatalogPreviewNote({ state, policy }) {
      if (isOfficialPublicBase(state?.apiBase)) {
        return h("div", { className: "s2a-preview-box", "aria-label": "公共站目录示例" },
          h("div", { className: "s2a-preview-head" },
            h("span", null, `${OFFICIAL_CATALOG_SAMPLE.date} 公共站目录示例`),
            h("span", { className: "s2a-preview-models" }, OFFICIAL_CATALOG_SAMPLE.models.join(" · ")),
          ),
          h("span", { className: "s2a-preview-note" }, "分组与目录可能变化，实际可用模型以登录后同步结果为准。"),
        );
      }
      const plazaUrl = getSelfHostedModelPlazaUrl(state, policy);
      if (plazaUrl) {
        return h("div", { className: "s2a-preview-box", "aria-label": "站点模型广场" },
          h("div", { className: "s2a-preview-head" },
            h("span", null, "可前往站点查看当前开放的模型清单"),
            h("a", {
              className: "s2a-link-action",
              href: plazaUrl,
              target: "_blank",
              rel: "noopener noreferrer",
              referrerPolicy: "no-referrer",
            }, "模型广场"),
          ),
        );
      }
      return null;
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
              style: { color: "currentColor" },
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
            fontSize: 12.5,
            lineHeight: "18px",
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
            item.tone === "error" || item.tone === "warn"
              ? h(IconAlert, { size: 14 })
              : item.tone === "info"
                ? h(IconInfo, { size: 14 })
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
            h(Alert, { tone: "error", title: "dsh-sub2api 面板渲染异常" },
              asText(this.state.error) || "未知错误",
              h("div", { style: { marginTop: 4, opacity: 0.85 } }, "可将这段信息发送给维护者定位。"),
            ),
          );
        }
        return this.props.children;
      }
    }

    // -------------------------------------------------------- login view

    function PasswordInput({ value, onChange, placeholder, autoComplete, onEnter, label = "密码", hint, invalid }) {
      const [visible, setVisible] = useState(false);
      return h(TextField, {
        label,
        hint,
        "aria-invalid": invalid ? true : undefined,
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

    function LoginView({ state, busy, onAuth, onRefresh }) {
      const [authMode, setAuthMode] = useState("login");
      const [email, setEmail] = useState("");
      const [password, setPassword] = useState("");
      const [confirmPassword, setConfirmPassword] = useState("");
      const [promo, setPromo] = useState("");
      const [needsRegister, setNeedsRegister] = useState(false);
      const [error, setError] = useState("");
      const [staleError, setStaleError] = useState("");
      const [policy, setPolicy] = useState(null);
      const [reset, setReset] = useState(null);
      const loginModeRef = useRef(null);
      const registerModeRef = useRef(null);

      const apiBase = String(state?.apiBase ?? "");
      const host = hostLabel(apiBase);
      const trimmedAccount = email.trim();
      const isEmailFormat = EMAIL_RE.test(trimmedAccount);
      const registerBlocked = policy !== null && policy.registration === false;
      const requiresWebRegistration = policy !== null && policy.requiresWebRegistration === true;
      const promoHidden = policy !== null && policy.promoEnabled === false;
      const passwordResetBlocked = policy !== null && policy.passwordReset === false;
      const safeResetUrl = safeSiteUrl(state?.resetPasswordUrl);
      const safeRegisterUrl = apiBase ? safeSiteUrl(`${apiBase.replace(/\/+$/, "")}/register`) : null;

      useEffect(() => {
        let cancelled = false;
        setPolicy(null);
        setReset(null);
        setError("");
        setStaleError("");
        setNeedsRegister(false);
        call("/password/policy")
          .then((result) => {
            if (!cancelled && result && typeof result === "object") {
              setPolicy(result);
              if (result.registration === false) setAuthMode("login");
            }
          })
          .catch(() => {
            if (!cancelled) setPolicy({ passwordReset: true, registration: true, promoEnabled: true, probed: false });
          });
        return () => { cancelled = true; };
      }, [apiBase]);

      const probePolicy = useCallback(async () => {
        if (policy !== null) return policy;
        try {
          const result = await call("/password/policy");
          setPolicy(result);
          if (result && result.registration === false) setAuthMode("login");
          return result;
        } catch {
          const fallback = { passwordReset: true, registration: true, promoEnabled: true, probed: false };
          setPolicy(fallback);
          return fallback;
        }
      }, [policy]);

      const switchMode = useCallback((next, moveFocus) => {
        if (next === "register" && registerBlocked) {
          setAuthMode("login");
          return;
        }
        setAuthMode(next);
        setError("");
        setStaleError("");
        setNeedsRegister(false);
        if (next === "register") {
          setConfirmPassword("");
          void probePolicy();
        }
        if (moveFocus) {
          const target = next === "register" ? registerModeRef.current : loginModeRef.current;
          target?.focus?.();
        }
      }, [probePolicy, registerBlocked]);

      const openReset = async () => {
        setError("");
        setStaleError("");
        setNeedsRegister(false);
        setReset({ step: "email", busy: false, message: "", error: "", stale: false, token: "", password: "", confirm: "", policy });
        const loaded = await probePolicy();
        setReset((prev) => (prev === null ? prev : { ...prev, policy: loaded }));
      };

      const sendResetLink = async () => {
        if (!reset || reset.busy || reset.policy === null || reset.policy.passwordReset === false) return;
        if (!email.trim()) {
          setReset({ ...reset, error: "请先填写账号，重置链接将发送到绑定邮箱", stale: false });
          return;
        }
        setReset({ ...reset, busy: true, error: "", stale: false });
        try {
          const result = await call("/password/forgot", {
            method: "POST",
            body: { ...expectedFence(state), email: email.trim() },
          });
          setReset((prev) => ({ ...prev, busy: false, step: "token", message: result?.message || "重置链接已发出。" }));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          setReset((prev) => ({ ...prev, busy: false, error: msg, stale: isStaleContextError(e) }));
        }
      };

      const submitReset = async () => {
        if (!reset || reset.busy) return;
        if (reset.password !== reset.confirm) {
          setReset({ ...reset, error: "两次输入的新密码不一致", stale: false });
          return;
        }
        setReset({ ...reset, busy: true, error: "", stale: false });
        try {
          const result = await call("/password/reset", {
            method: "POST",
            body: { ...expectedFence(state), email: email.trim(), token: reset.token.trim(), newPassword: reset.password },
          });
          setReset(null);
          setAuthMode("login");
          setPassword("");
          setConfirmPassword("");
          setPromo("");
          toastStore.push(result?.message || "密码已重置，请用新密码登录");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          setReset((prev) => ({ ...prev, busy: false, error: msg, stale: isStaleContextError(e) }));
        }
      };

      const submit = useCallback(async () => {
        const wantRegister = authMode === "register";
        if (busy || !trimmedAccount || password.length < 6) return;
        if (wantRegister) {
          if (registerBlocked) {
            setError("当前站点未开放自助注册，请联系站点管理员创建账号");
            return;
          }
          if (requiresWebRegistration) {
            setError("当前站点需在网页端完成注册验证，请点上方按钮前往站点注册后再回来登录");
            return;
          }
          if (!isEmailFormat) {
            setError("注册新账号需要使用有效邮箱地址");
            return;
          }
          if (password !== confirmPassword) {
            setError("两次输入的密码不一致");
            return;
          }
        }
        setError("");
        setStaleError("");
        setNeedsRegister(false);
        try {
          await onAuth({
            email: trimmedAccount,
            password,
            promoCode: wantRegister && !promoHidden ? promo.trim() : "",
            allowRegister: wantRegister,
          });
          setPassword("");
          setConfirmPassword("");
          setPromo("");
        } catch (e) {
          const said = e instanceof Error ? e.message : String(e);
          if (isStaleContextError(e)) {
            setStaleError(said || "站点或账号状态已变化，请刷新面板后重试");
            return;
          }
          if (/邮箱或密码不正确|wrong_password/.test(said) && !wantRegister) {
            setNeedsRegister(true);
          }
          setError(said);
        }
      }, [authMode, busy, registerBlocked, requiresWebRegistration, promoHidden, trimmedAccount, isEmailFormat, password, confirmPassword, promo, onAuth]);

      const canSubmitLogin = !busy && trimmedAccount !== "" && password.length >= 6;
      const confirmMismatch = authMode === "register" && confirmPassword !== "" && password !== confirmPassword;
      const canSubmitRegister = !busy && !registerBlocked && !requiresWebRegistration && isEmailFormat && password.length >= 6 && confirmPassword === password;
      const emailTakenError = authMode === "register" && /已注册/.test(error);

      const resetCard = reset === null ? null : (() => {
        const probing = reset.policy === null;
        const blocked = !probing && reset.policy.passwordReset === false;
        const unknownPolicy = !probing && reset.policy.probed === false;
        return [
          h("div", { key: "r-head", style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
            h("h3", { style: { margin: 0, fontSize: 15, fontWeight: 600 } }, "找回密码"),
            h("button", {
              type: "button",
              className: "s2a-link-action",
              onClick: () => { setReset(null); setError(""); },
            }, "返回登录")),

          probing
            ? h("p", { key: "r-loading", className: "s2a-note", role: "status" }, "正在检查站点是否支持自助重置密码…")
            : blocked
              ? [
                  h(Alert, { key: "r-blocked", tone: "warn", title: "当前站点未开启密码重置" },
                    "该站点已关闭自助密码重置，无法通过此面板找回密码。请联系站点管理员协助重置，完成后返回此处登录。"),
                  h(Button, {
                    key: "r-back",
                    variant: "default",
                    onClick: () => { setReset(null); setError(""); },
                    style: { width: "100%", height: 38 },
                  }, "返回登录"),
                ]
              : reset.step === "email"
                ? h("div", { key: "r-step1", className: "s2a-stack" },
                    h(TextField, {
                      label: "账号",
                      placeholder: "邮箱或站点用户名",
                      value: email,
                      autoComplete: "username",
                      onChange: (e) => setEmail(e.target.value),
                      onKeyDown: (e) => { if (e.key === "Enter") sendResetLink(); },
                    }),
                    h("p", { className: "s2a-note" },
                      unknownPolicy
                        ? "未能读取站点重置开关；若该站点已开启重置功能，链接将发往账号绑定邮箱。"
                        : trimmedAccount
                          ? `重置链接将发往 ${trimmedAccount} 绑定邮箱；收不到请检查垃圾箱。`
                          : "重置链接将发送到账号绑定邮箱。"),
                    h(Button, {
                      variant: "primary",
                      disabled: reset.busy,
                      onClick: sendResetLink,
                      style: { width: "100%", height: 40 },
                    }, reset.busy ? "正在发送…" : "发送重置链接"))
                : h("div", { key: "r-step2", className: "s2a-stack" },
                    h(Alert, { tone: "ok", title: "已提交重置请求" },
                      `${reset.message || "如果该账号存在，重置链接已发送。"}（${trimmedAccount || "未填账号"}）`),
                    h(TextField, {
                      label: "邮件里的重置码",
                      hint: "可粘贴链接中 token= 后的字符，或直接粘贴整条链接。",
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
                      placeholder: "再次输入新密码",
                      autoComplete: "new-password",
                      invalid: reset.confirm !== "" && reset.password !== reset.confirm,
                      hint: reset.confirm !== "" && reset.password !== reset.confirm ? "两次输入的新密码不一致" : undefined,
                    }),
                    h(Button, {
                      variant: "primary",
                      disabled: reset.busy || reset.token.trim() === "" || reset.password.length < 6 || reset.password !== reset.confirm,
                      onClick: submitReset,
                      style: { width: "100%", height: 40 },
                    }, reset.busy ? "正在提交…" : "设置新密码")),

          reset.error
            ? h(Alert, {
                key: "r-err",
                tone: reset.stale ? "warn" : "error",
                title: reset.stale ? "站点或账号状态已变化" : undefined,
                action: reset.stale && typeof onRefresh === "function"
                  ? h(Button, { size: "xs", variant: "default", onClick: () => { setReset(null); void onRefresh(); } }, "刷新面板")
                  : null,
              }, reset.error)
            : null,

          h("div", { key: "r-foot", className: "s2a-signin-links" },
            h("span", { className: "s2a-footnote" }, "重置后已有密钥照常有效。"),
            !blocked && safeResetUrl
              ? h("a", {
                  className: "s2a-link-action",
                  href: safeResetUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  referrerPolicy: "no-referrer",
                }, "前往站点重置页")
              : null,
          ),
        ];
      })();

      const showSigninFooter = authMode === "login"
        ? !passwordResetBlocked
        : !requiresWebRegistration;

      const isExpiredLogin = state?.loggedIn === false && state?.sessionExpired === true && authMode === "login";

      return h("div", { className: "s2a-login-wrap" },
        h("div", { className: "s2a-login-head" },
          h("div", { className: "s2a-login-brand" },
            h("span", { className: "s2a-brand-badge" }, h(Sub2ApiIcon, { size: 19 })),
            h("div", { style: { minWidth: 0 } },
              h("h2", { className: "s2a-page-title" }, SECTION_LABEL),
              host
                ? h("div", { className: "s2a-login-sub" },
                    h("span", null, "接入目标"),
                    h("span", { className: "s2a-host-chip", title: state?.apiBase }, host))
                : null,
            ),
          ),
          state?.version ? h("span", { className: "s2a-ver" }, "v" + state.version) : null,
        ),

        h("div", { className: "s2a-login-intro" },
          h("h3", { className: "s2a-login-headline" },
            isExpiredLogin ? "登录已过期" : "连接中转站，在 DSH 使用更多模型"),
          h("p", { className: "s2a-login-desc" },
            isExpiredLogin
              ? "请使用原站点账号重新登录并核对余额，无需重新注册或重复充值。"
              : "登录后同步模型目录，支持逐笔核对用量并按需充值。"),
        ),

        h(CatalogPreviewNote, { state, policy }),

        h("div", { className: "s2a-login-card" },
          reset === null ? [
            !registerBlocked
              ? h("div", {
                  key: "auth-switch",
                  className: "s2a-auth-switch",
                  role: "tablist",
                  "aria-label": "登录或注册",
                },
                  h("button", {
                    ref: loginModeRef,
                    type: "button",
                    role: "tab",
                    "aria-selected": authMode === "login",
                    tabIndex: authMode === "login" ? 0 : -1,
                    className: "s2a-auth-mode",
                    onClick: () => switchMode("login", false),
                    onKeyDown: (e) => {
                      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                        e.preventDefault();
                        switchMode("register", true);
                      }
                    },
                  }, "登录已有账号"),
                  h("button", {
                    ref: registerModeRef,
                    type: "button",
                    role: "tab",
                    "aria-selected": authMode === "register",
                    tabIndex: authMode === "register" ? 0 : -1,
                    className: "s2a-auth-mode",
                    onClick: () => switchMode("register", false),
                    onKeyDown: (e) => {
                      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                        e.preventDefault();
                        switchMode("login", true);
                      }
                    },
                  }, "注册新账号"),
                )
              : h("div", { key: "login-only-head", style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" } },
                  h("h3", { style: { margin: 0, fontSize: 15, fontWeight: 600, flexShrink: 0 } }, "登录已有账号"),
                  h("span", { className: "s2a-tag" }, "站点已关闭自助注册"),
                ),

            staleError
              ? h(Alert, {
                  key: "stale-err",
                  tone: "warn",
                  title: "站点或账号状态已变化",
                  action: typeof onRefresh === "function"
                    ? h(Button, { size: "xs", variant: "default", onClick: () => { setStaleError(""); void onRefresh(); } }, "刷新面板")
                    : null,
                }, staleError)
              : null,

            authMode === "register" && requiresWebRegistration
              ? h("div", { key: "web-reg", className: "s2a-web-reg-box" },
                  h("div", { style: { fontSize: 14, fontWeight: 600, color: "var(--s2a-ink)" } }, "先在站点网页完成注册"),
                  h("p", { className: "s2a-note" },
                    policy?.emailVerify === true
                      ? "当前站点开启了人机或邮箱验证。请先前往站点创建账号，完成后点下方按钮返回此处登录。"
                      : "当前站点开启了网页注册验证。请先前往站点创建账号，完成后点下方按钮返回此处登录。"),
                  h("div", { className: "s2a-inline-row" },
                    safeRegisterUrl
                      ? h("a", {
                          className: "s2a-btn s2a-btn-sm s2a-btn-primary",
                          href: safeRegisterUrl,
                          target: "_blank",
                          rel: "noopener noreferrer",
                          referrerPolicy: "no-referrer",
                        }, h(IconExternal, { size: 13 }), "前往站点注册")
                      : null,
                    h(Button, {
                      size: "sm",
                      variant: safeRegisterUrl ? "default" : "primary",
                      onClick: () => switchMode("login", true),
                    }, "我已注册，返回登录"),
                  ),
                )
              : [
                  h(TextField, {
                    key: "field-account",
                    label: authMode === "register" ? "注册邮箱" : "账号",
                    type: authMode === "register" ? "email" : "text",
                    autoComplete: authMode === "register" ? "email" : "username",
                    placeholder: authMode === "register" ? "name@example.com" : "邮箱或站点用户名",
                    value: email,
                    "aria-invalid": authMode === "register" && trimmedAccount !== "" && !isEmailFormat,
                    hint: authMode === "register" && trimmedAccount !== "" && !isEmailFormat
                      ? "注册需填写有效邮箱地址（已有用户名请切回登录）"
                      : undefined,
                    onChange: (e) => { setEmail(e.target.value); if (needsRegister) setNeedsRegister(false); },
                    onKeyDown: (e) => {
                      if (e.key === "Enter" && (authMode === "login" ? canSubmitLogin : canSubmitRegister)) submit();
                    },
                  }),

                  h(PasswordInput, {
                    key: "field-pass",
                    label: authMode === "register" ? "设置密码" : "密码",
                    value: password,
                    onChange: setPassword,
                    placeholder: authMode === "register" ? "至少 6 位，不要与邮箱相同" : "至少 6 位",
                    autoComplete: authMode === "register" ? "new-password" : "current-password",
                    onEnter: () => { if (authMode === "login" ? canSubmitLogin : canSubmitRegister) submit(); },
                  }),

                  authMode === "register"
                    ? h(PasswordInput, {
                        key: "field-confirm",
                        label: "确认密码",
                        value: confirmPassword,
                        onChange: setConfirmPassword,
                        placeholder: "再次输入密码",
                        autoComplete: "new-password",
                        invalid: confirmMismatch,
                        hint: confirmMismatch ? "两次输入的密码不一致" : undefined,
                        onEnter: () => { if (canSubmitRegister) submit(); },
                      })
                    : null,

                  authMode === "register" && !promoHidden
                    ? h(TextField, {
                        key: "field-promo",
                        label: "优惠码（选填）",
                        placeholder: "没有可留空",
                        value: promo,
                        onChange: (e) => setPromo(e.target.value),
                        onKeyDown: (e) => { if (e.key === "Enter" && canSubmitRegister) submit(); },
                      })
                    : null,

                  error && !needsRegister
                    ? h(Alert, {
                        key: "auth-err",
                        tone: "error",
                        action: emailTakenError
                          ? h(Button, { size: "xs", variant: "default", onClick: () => switchMode("login", false) }, "切回登录")
                          : null,
                      }, error)
                    : null,

                  needsRegister
                    ? h(Alert, { key: "needs-reg", tone: "warn", title: "账号或密码未通过验证" }, [
                        h("div", { key: "r1" },
                          registerBlocked
                            ? (passwordResetBlocked
                                ? "账号或密码不正确。当前站点未开放自助注册与重置，请核对或联系管理员。"
                                : "账号或密码不正确。当前站点未开放自助注册，请核对密码或找回。")
                            : requiresWebRegistration
                              ? "站点不区分密码错误或尚未注册：已注册请核对密码，新用户请先前往站点注册页完成验证再回来登录。"
                              : (passwordResetBlocked
                                  ? "站点不区分密码错误或尚未注册：已注册请核对密码（忘记密码请联系管理员），新邮箱可前往注册页确认密码注册。"
                                  : "站点不区分密码错误或尚未注册：已注册请核对密码或找回，新邮箱可前往注册页确认密码注册。")),
                        h("div", { key: "r2", className: "s2a-alert-actions" },
                          !registerBlocked
                            ? (requiresWebRegistration && safeRegisterUrl
                                ? h("a", {
                                    className: "s2a-btn s2a-btn-xs s2a-btn-primary",
                                    href: safeRegisterUrl,
                                    target: "_blank",
                                    rel: "noopener noreferrer",
                                    referrerPolicy: "no-referrer",
                                  }, h(IconExternal, { size: 12 }), "去站点注册")
                                : h(Button, {
                                    size: "xs",
                                    variant: "primary",
                                    onClick: () => switchMode("register", false),
                                    disabled: busy,
                                  }, isEmailFormat ? "以此邮箱注册" : "切换到邮箱注册"))
                            : null,
                          !passwordResetBlocked
                            ? h(Button, { size: "xs", variant: "default", onClick: openReset }, "忘记密码")
                            : null,
                          h(Button, { size: "xs", variant: "ghost", onClick: () => setNeedsRegister(false) }, "关闭"),
                        ),
                      ])
                    : null,

                  h(Button, {
                    key: "submit-btn",
                    variant: "primary",
                    onClick: () => submit(),
                    disabled: authMode === "login" ? !canSubmitLogin : !canSubmitRegister,
                    style: { width: "100%", height: 40, marginTop: 2 },
                  },
                    busy
                      ? (authMode === "register" ? "正在注册并配置密钥…" : "正在登录并配置密钥…")
                      : (authMode === "register" ? "注册并连接" : "登录")),
                ],

            showSigninFooter
              ? h("div", { key: "links", className: "s2a-signin-links" },
                  authMode === "login"
                    ? h("button", { type: "button", className: "s2a-link-action", onClick: openReset }, "忘记密码")
                    : h("span", { className: "s2a-footnote" }, "注册成功后将自动写入当前 DSH 配置"),
                  authMode === "register" && !registerBlocked && safeRegisterUrl
                    ? h("a", {
                        className: "s2a-link-action",
                        href: safeRegisterUrl,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        referrerPolicy: "no-referrer",
                      }, "去站点网页注册")
                    : null,
                )
              : null,
          ] : resetCard,
        ),

        h("p", { className: "s2a-footnote" },
          state?.billableSessionTitles === true
            ? "凭据保存在 DSH 凭据库，密码不落盘，不自动更改默认模型。登录、同步目录与诊断均不调用模型，实际对话、模型生成标题与上下文压缩按站点规则计费。"
            : state?.billableSessionTitles === false
              ? "凭据保存在 DSH 凭据库，密码不落盘，不自动更改默认模型。登录、同步目录与诊断均不调用模型，未启用模型标题时本地生成，实际对话与上下文压缩按站点规则计费。"
              : "凭据保存在 DSH 凭据库，密码不落盘，不自动更改默认模型。登录、同步目录与诊断均不调用模型，实际对话、上下文压缩及已启用的模型标题按站点规则计费。"),
      );
    }

    // ------------------------------------------------------------ header

    function HeroSummary({
      state,
      canRecharge,
      busy,
      statusError,
      hasPendingOrder,
      activeTab,
      hideRechargeAction,
      onRefresh,
      onOpenRecharge,
      onOpenAccount,
    }) {
      const profile = state.profile || {};
      const usage = state.usage || {};
      const balance = parseFiniteNumber(profile.balance);
      const known = balance !== null;
      const expired = state.sessionExpired === true;
      const missingKey = state.hasKey === false;
      const hasSubs = Array.isArray(state.subscriptions?.subscriptions) && state.subscriptions.subscriptions.length > 0;
      const negative = !expired && known && balance < 0;
      const exactZero = !expired && known && balance === 0;
      const thin = !expired && known && balance > 0 && balance < 5;
      const parts = known ? splitQuota(balance) : null;

      const allModels = state.models?.all || [];
      const shownModels = state.models?.models || [];
      const realAll = allModels.filter((m) => m.builtin !== true);
      const realShown = shownModels.filter((m) => m.builtin !== true);
      const catalogErr = state.models?.error;
      const hasNonBalanceCatalogErr = Boolean(
        catalogErr && !state.models?.needsRecharge && !isBalanceBlockedError(catalogErr) && catalogErr.code !== "empty_catalog",
      );

      const todayPick = pickUsageCost(usage, "today");
      const todayCost = todayPick !== null
        ? `${todayPick.isBase ? "今日基础" : "今日实扣"} ${formatQuota(todayPick.amount)}`
        : null;

      const heroState = expired || missingKey ? "warn" : "ok";
      const dotColor = expired || missingKey || negative
        ? "var(--s2a-warn)"
        : !known || exactZero
          ? "var(--s2a-ink-3)"
          : thin
            ? "var(--s2a-warn)"
            : "var(--s2a-ok)";

      const metaItems = [];
      if (expired) {
        metaItems.push({ key: "status", text: "登录已过期，请重新登录", warn: true });
      } else if (missingKey) {
        metaItems.push({ key: "status", text: "缺少 API 密钥", warn: true });
      } else if (statusError && !known) {
        metaItems.push({ key: "status", text: "状态读取失败，请刷新重试", warn: false });
      } else {
        if (hasNonBalanceCatalogErr) {
          metaItems.push({ key: "status", text: "目录同步异常", warn: false });
        } else if (negative) {
          metaItems.push({ key: "status", text: "余额为负，请核对", warn: true });
        } else if (exactZero && !hasSubs) {
          metaItems.push({ key: "status", text: "待补充额度", warn: false });
        }
        if (todayCost) {
          metaItems.push({ key: "today", text: todayCost, warn: false, title: `${todayCost}（站点额度）` });
        }
        if (metaItems.length === 0) {
          metaItems.push({
            key: "fallback",
            text: realAll.length > 0 ? `${realShown.length} 个模型可用` : (!known ? "请刷新核对额度" : "目录未同步"),
            warn: false,
          });
        }
      }

      const showRechargeBtn = !expired
        && !missingKey
        && activeTab !== "recharge"
        && hideRechargeAction !== true
        && (canRecharge || exactZero);

      return h("section", { className: "s2a-hero", "data-state": heroState, "aria-label": "账户概览" },
        h("div", { className: "s2a-hero-id" },
          h("div", { className: "s2a-hero-email-row" },
            h("span", { className: "s2a-dot", style: { background: dotColor } }),
            h("span", { className: "s2a-hero-email", title: state.email || undefined },
              state.email || "已连接"),
            hasPendingOrder && activeTab !== "recharge"
              ? h("button", {
                  type: "button",
                  className: "s2a-status-pill",
                  onClick: onOpenRecharge,
                  title: "查看进行中的充值订单",
                }, h(IconClock, { size: 12 }), "待付订单")
              : null,
          ),
          h("div", { className: "s2a-hero-meta" },
            metaItems.map((item) =>
              h("span", {
                key: item.key,
                className: "s2a-hero-meta-item",
                title: item.title,
                style: item.warn ? { color: "var(--s2a-warn-ink)" } : undefined,
              }, item.text)),
          ),
        ),

        h("div", { className: "s2a-hero-right" },
          h("div", { className: "s2a-balance-block" },
            h("span", { className: "s2a-balance-label", title: "站点计费额度（非现金）" },
              "剩余额度",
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
                    toastStore.push("余额与状态已刷新", "ok");
                  } catch (e) {
                    toastStore.push(e instanceof Error ? e.message : String(e), "error");
                  }
                },
              }, h(IconRefresh, { size: 13, spinning: busy })),
            ),
            parts && !expired
              ? h("span", {
                  className: "s2a-balance-val",
                  style: thin ? { color: "var(--s2a-warn-ink)" } : undefined,
                  title: `${formatQuota(balance)} 站点额度（非现金）`,
                },
                  // Keep the signed number in one text run. Firefox can otherwise
                  // put even the ".00" of a short quota on a line of its own.
                  h("bdi", { dir: "ltr" },
                    h("span", { className: "s2a-balance-int" }, parts.intPart),
                    parts.decPart ? h("span", { className: "s2a-balance-dec" }, "." + parts.decPart) : null,
                  ),
                )
              : h("span", { className: "s2a-balance-unknown" },
                  expired ? "—" : statusError ? "读取失败" : "额度不明"),
          ),
          missingKey && activeTab !== "account" && onOpenAccount
            ? h(Button, { size: "sm", variant: "primary", onClick: onOpenAccount }, "创建密钥")
            : showRechargeBtn
              ? h(Button, {
                  size: "sm",
                  variant: "default",
                  onClick: onOpenRecharge,
                }, canRecharge ? (exactZero ? "充值或兑换" : "充值") : "使用兑换码")
              : null,
        ),
      );
    }

    // ------------------------------------------------------------ models

    function contextHint(source) {
      if (source === "known") return "插件内置的历史容量记录，本次未调用模型。";
      if (source === "measured") return "旧版保存在本机的容量记录，本次未调用模型。";
      if (source === "registry") return "根据相近型号、其他站点记录或公开资料估算。请以当前站点为准。";
      if (source === "upstream") return "当前站点提供的容量。";
      if (source === "default") return "缺少该型号的容量信息，暂用默认值。";
      return "";
    }

    function contextLabel(source) {
      if (source === "default") return "默认";
      if (source === "known") return "内置";
      if (source === "measured") return "历史";
      if (source === "panel") return "手填";
      if (source === "registry") return "参考";
      if (source === "upstream") return "上游";
      if (source === "config") return "设置";
      return null;
    }

    function ModelRow({
      model,
      shown,
      checked,
      isDefault,
      isActiveInChat,
      canUseInChat,
      isPendingUse,
      useDisabled,
      canReturnToChat,
      onToggle,
      onSaveContext,
      onRequestUse,
      onReturnToChat,
    }) {
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState("");
      const current = shown.find((m) => m.id === model.id) ?? model;
      const rawWindow = parseFiniteNumber(current.contextWindow);
      const formattedWindow = formatContextWindow(rawWindow);
      const editDefaultK = rawWindow !== null ? Math.round(rawWindow / 1000) : null;
      const source = current.contextSource;
      const srcLabel = contextLabel(source);
      const hasVision = shown.some((m) => m.id === model.id && m.vision);
      const reasoningCount = Array.isArray(current.reasoningEfforts) ? current.reasoningEfforts.length : 0;
      const showReturnBtn = Boolean(isActiveInChat && canReturnToChat && typeof onReturnToChat === "function");
      const showSelectBtn = Boolean(!isActiveInChat && canUseInChat && typeof onRequestUse === "function");
      const hasUseAction = showReturnBtn || showSelectBtn;

      const saveValue = async (value) => {
        if (value !== null && (!Number.isFinite(value) || value < 1000)) {
          toastStore.push("上下文窗口需至少填写 1k（1000 tokens）", "error");
          return;
        }
        try {
          await onSaveContext(model.id, value);
          toastStore.push(value === null ? "已恢复自动解析上下文容量" : "上下文容量已保存");
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        }
        setEditing(false);
        setDraft("");
      };

      const submit = () => saveValue(draft.trim() === "" ? null : Number(draft) * 1000);
      const resetAuto = () => { setDraft(""); return saveValue(null); };
      const cancel = () => { setEditing(false); setDraft(""); };

      return h("div", {
        className: "s2a-model-row",
        "data-checked": checked ? "true" : "false",
        "data-active-chat": isActiveInChat ? "true" : undefined,
        "data-pending-use": isPendingUse ? "true" : undefined,
      },
        h("label", {
          className: "s2a-check-wrap",
          onClick: (e) => e.stopPropagation(),
        },
          h("input", {
            type: "checkbox",
            className: "s2a-check-native",
            checked,
            onChange: () => onToggle(model.id),
            "aria-label": `${model.id} 在对话选择器中显示`,
          }),
          h("span", { className: "s2a-check-box" }, checked ? h(IconCheck, { size: 10 }) : null),
        ),
        h("div", { className: "s2a-model-main" },
          h("span", {
            className: "s2a-model-id",
            title: model.name && model.name !== model.id ? `${model.id} (${model.name})` : model.id,
          }, model.id),
          isActiveInChat
            ? h("span", {
                className: "s2a-tag s2a-tag-current",
                title: "当前对话正在使用的模型",
              }, "当前对话")
            : null,
          isDefault
            ? h("span", {
                className: "s2a-tag s2a-tag-ok",
                title: "当前 DSH 新会话默认模型",
              }, "新会话默认")
            : null,
          reasoningCount > 0
            ? h("span", { className: "s2a-tag s2a-tag-accent", title: `支持 ${reasoningCount} 档思考强度` }, `思考 ${reasoningCount} 档`)
            : null,
          hasVision
            ? h("span", { className: "s2a-tag", title: "支持图片输入" }, "图片")
            : null,
        ),
        editing
          ? h("div", { className: "s2a-ctx-edit", onClick: (e) => e.stopPropagation() },
              h("input", {
                type: "number",
                min: 1,
                step: 1,
                autoFocus: true,
                className: "s2a-ctx-input",
                placeholder: editDefaultK === null ? "128" : String(editDefaultK),
                value: draft,
                "aria-label": `${model.id} 上下文容量（单位 k）`,
                onChange: (e) => setDraft(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === "Enter") { e.stopPropagation(); submit(); }
                  if (e.key === "Escape") { e.stopPropagation(); cancel(); }
                },
              }),
              h("span", { style: { fontSize: 12, color: "var(--s2a-ink-2)" } }, "k"),
              h(Button, { size: "xs", variant: "primary", onClick: submit }, "保存"),
              h(Button, { size: "xs", variant: "default", onClick: resetAuto, title: "清空手填并恢复自动解析" }, "自动"),
              h(Button, { size: "xs", variant: "ghost", onClick: cancel }, "取消"),
            )
          : h("div", { className: "s2a-model-end", "data-has-use": hasUseAction ? "true" : undefined },
              h("button", {
                type: "button",
                className: "s2a-ctx-btn",
                onClick: (e) => {
                  e.stopPropagation();
                  setEditing(true);
                  setDraft(editDefaultK === null ? "" : String(editDefaultK));
                },
                title: rawWindow !== null
                  ? `${rawWindow.toLocaleString("en-US")} tokens · ${contextHint(source)}点击修改上下文窗口（留空保存恢复自动）`
                  : "点击设置上下文窗口",
              },
                formattedWindow !== null
                  ? h("span", { className: "s2a-ctx-num" }, formattedWindow)
                  : h("span", { className: "s2a-ctx-src" }, "设置"),
                formattedWindow !== null && srcLabel
                  ? h("span", { className: "s2a-ctx-src", "data-source": source || undefined }, srcLabel)
                  : null,
              ),
              showReturnBtn
                ? h("button", {
                    type: "button",
                    className: "s2a-use-btn",
                    "data-state": "active",
                    disabled: useDisabled,
                    "aria-label": `${model.id} 已用于当前对话，回到对话`,
                    onClick: (e) => {
                      e.stopPropagation();
                      onReturnToChat(model.id);
                    },
                  }, "回到对话")
                : showSelectBtn
                  ? h("button", {
                      type: "button",
                      className: "s2a-use-btn",
                      "data-state": isPendingUse ? "pending" : "idle",
                      disabled: useDisabled,
                      "aria-expanded": isPendingUse,
                      "aria-label": isPendingUse ? `取消选用 ${model.id}` : `在当前对话选用 ${model.id}`,
                      onClick: (e) => {
                        e.stopPropagation();
                        onRequestUse(model.id, e.currentTarget);
                      },
                    }, isPendingUse ? "待确认" : "选用")
                  : null,
            ),
      );
    }

    function ModelsTab({
      state,
      policy,
      canRecharge,
      pending,
      onCloseSettings,
      onRefresh,
      onStaleContext,
      onRefreshModels,
      onSaveVisible,
      onSaveContext,
      onSetDefaultModel,
      onGoRecharge,
      onGoAccount,
      onGoDiagnose,
    }) {
      const scope = accountScopeKey(state);
      const stateViewId = readViewId(state);
      const hasVerifiableView = stateViewId !== "";
      const viewKey = memoryViewKey(state);

      const scopeRef = useRef(scope);
      scopeRef.current = scope;
      const viewIdRef = useRef(stateViewId);
      viewIdRef.current = stateViewId;
      const viewKeyRef = useRef(viewKey);
      viewKeyRef.current = viewKey;
      const stateRef = useRef(state);
      stateRef.current = state;
      const closeRef = useRef(typeof onCloseSettings === "function" ? onCloseSettings : null);
      closeRef.current = typeof onCloseSettings === "function" ? onCloseSettings : null;
      const mountedFromStoreRef = useRef(statusStore.state !== null && statusStore.state === state);
      if (statusStore.state !== null && statusStore.state === state) {
        mountedFromStoreRef.current = true;
      }
      const aliveRef = useRef(true);

      const models = state.models || { models: [], all: [], allowed: [], fetchedAt: 0, stale: false, error: null };
      const shown = Array.isArray(models.models) ? models.models : [];
      const everything = Array.isArray(models.all) ? models.all : [];
      const realAll = useMemo(
        () => everything.filter((m) => m && m.builtin !== true && typeof m.id === "string" && m.id !== ""),
        [everything],
      );
      const visibleRealModels = useMemo(
        () => shown.filter((m) => m && m.builtin !== true && typeof m.id === "string" && m.id !== ""),
        [shown],
      );
      const visibleRealIdSet = useMemo(() => new Set(visibleRealModels.map((m) => m.id)), [visibleRealModels]);
      const realAllIds = useMemo(() => realAll.map((m) => m.id), [realAll]);
      const realAllIdSet = useMemo(() => new Set(realAllIds), [realAllIds]);

      const allowed = Array.isArray(models.allowed) ? models.allowed : [];
      const showingAll = allowed.length === 0;
      const missingKey = state.hasKey === false;
      const expired = state.sessionExpired === true;

      const balance = parseFiniteNumber(state.profile?.balance);
      const isKnownNegative = balance !== null && balance < 0;
      const isKnownZero = balance !== null && balance === 0;
      const isKnownNonPositive = balance !== null && balance <= 0;

      const modelChoice = state.modelChoice && typeof state.modelChoice === "object" ? state.modelChoice : null;
      const defaultSupported = modelChoice?.supported === true;
      const currentDefault = typeof modelChoice?.current === "string" && modelChoice.current.trim() !== ""
        ? modelChoice.current.trim()
        : null;
      const defaultMissing = modelChoice?.missing === true;

      // Never allow setting default when logged out, expired, missing key, explicitly zero/negative balance,
      // no real visible models, or host unsupported. Unknown balance (null) is NOT treated as zero.
      const canSetDefault = state.loggedIn === true
        && !expired
        && state.hasKey === true
        && !isKnownNonPositive
        && visibleRealModels.length > 0
        && defaultSupported
        && typeof onSetDefaultModel === "function";

      const accountReadyForChat = state.loggedIn === true
        && !expired
        && state.hasKey === true
        && realAll.length > 0;
      const canChatControl = accountReadyForChat && hasVerifiableView;
      const { conv: hostConv, dir: hostDir, modelIds: hostModelIds } = useHostChatModelControl(canChatControl);

      const canClose = typeof onCloseSettings === "function";
      const activeChatModel = canChatControl
        && hostConv.ready
        && hostDir.currentProvider === PROVIDER_ID
        && hostDir.currentModel !== ""
        ? hostDir.currentModel
        : "";
      const activeChatIsVisible = activeChatModel !== "" && visibleRealIdSet.has(activeChatModel);

      const selectableRealCount = useMemo(() => {
        if (!canChatControl || !hostConv.ready || !hostDir.ready) return 0;
        let count = 0;
        for (const m of visibleRealModels) {
          if (hostModelIds.has(m.id)) count += 1;
        }
        return count;
      }, [canChatControl, hostConv.ready, hostDir.ready, visibleRealModels, hostModelIds]);

      const canUseChatAny = canChatControl && hostConv.ready && hostDir.ready && selectableRealCount > 0;

      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [query, setQuery] = useState("");
      const searchRef = useRef(null);
      function clearSearch(event) {
        setQuery("");
        // The activated control disappears. Restore keyboard focus without opening a touch keyboard.
        if (event?.detail === 0) searchRef.current?.focus();
      }
      const [onlyChecked, setOnlyChecked] = useState(false);

      // In-place default model choice state (always starts empty; never auto-filled or pre-consented).
      const [pickerOpen, setPickerOpen] = useState(false);
      const [selectedDefaultId, setSelectedDefaultId] = useState("");
      const [defaultConfirmed, setDefaultConfirmed] = useState(false);
      const [settingDefault, setSettingDefault] = useState(false);
      const settingDefaultRef = useRef(false);
      const defaultGenRef = useRef(0);
      const [defaultError, setDefaultError] = useState("");
      const [justSetDefaultId, setJustSetDefaultId] = useState("");

      // Current-conversation switch state (always requires active click + explicit confirmation).
      const [pendingSwitch, setPendingSwitch] = useState(null);
      const [switchingCurrent, setSwitchingCurrent] = useState(false);
      const switchingRef = useRef(false);
      const cancelProjection = useRef(null);
      const switchGenRef = useRef(0);
      const [switchError, setSwitchError] = useState("");
      const [switchStale, setSwitchStale] = useState(false);
      const [switchUnconfirmed, setSwitchUnconfirmed] = useState("");
      const [topNotice, setTopNotice] = useState(null);
      const switchConfirmRef = useRef(null);
      const switchActionsRef = useRef(null);
      const defaultPickerRef = useRef(null);
      const defaultConfirmRef = useRef(null);
      const defaultActionsRef = useRef(null);
      const triggerBtnRef = useRef(null);

      useEffect(() => {
        aliveRef.current = true;
        return () => {
          aliveRef.current = false;
          cancelProjection.current?.();
          switchGenRef.current += 1;
          defaultGenRef.current += 1;
          switchingRef.current = false;
          settingDefaultRef.current = false;
        };
      }, []);

      // Switching account, gateway, or viewId clears all local ephemeral draft, switch, and default-model state.
      useEffect(() => {
        cancelProjection.current?.();
        switchGenRef.current += 1;
        defaultGenRef.current += 1;
        switchingRef.current = false;
        settingDefaultRef.current = false;
        setSwitchingCurrent(false);
        setSettingDefault(false);
        setDraft(null);
        setQuery("");
        setOnlyChecked(false);
        setPickerOpen(false);
        setSelectedDefaultId("");
        setDefaultConfirmed(false);
        setDefaultError("");
        setJustSetDefaultId("");
        setPendingSwitch(null);
        setSwitchError("");
        setSwitchStale(false);
        setSwitchUnconfirmed("");
        setTopNotice(null);
        triggerBtnRef.current = null;
      }, [viewKey]);

      useEffect(() => {
        if (!canChatControl && pendingSwitch !== null && !switchingRef.current) {
          setPendingSwitch(null);
          setSwitchError("");
          setSwitchStale(false);
          setSwitchUnconfirmed("");
        }
      }, [canChatControl, pendingSwitch]);

      useEffect(() => {
        if (selectedDefaultId !== "" && !visibleRealModels.some((m) => m.id === selectedDefaultId)) {
          setSelectedDefaultId("");
          setDefaultConfirmed(false);
        }
      }, [selectedDefaultId, visibleRealModels]);

      useEffect(() => {
        if (!canSetDefault && pickerOpen) {
          setPickerOpen(false);
          setSelectedDefaultId("");
          setDefaultConfirmed(false);
          setDefaultError("");
        }
      }, [canSetDefault, pickerOpen]);

      // Center and focus the current-chat confirmation container cleanly without scrolling outer host chrome.
      useEffect(() => {
        if (!pendingSwitch) return undefined;
        let rafId = null;
        const runReveal = () => {
          revealElementInView(switchConfirmRef.current, switchActionsRef.current, true);
        };
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(runReveal);
        } else {
          runReveal();
        }
        return () => {
          if (rafId !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
          }
        };
      }, [pendingSwitch?.modelId, pendingSwitch?.openedAt]);

      // Keep confirm actions visible if an error or unconfirmed alert expands the confirm container.
      useEffect(() => {
        if (!pendingSwitch || (switchError === "" && switchUnconfirmed === "")) return undefined;
        let rafId = null;
        const runReveal = () => {
          revealElementInView(switchConfirmRef.current, switchActionsRef.current, false);
        };
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(runReveal);
        } else {
          runReveal();
        }
        return () => {
          if (rafId !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
          }
        };
      }, [pendingSwitch, switchError, switchUnconfirmed]);

      // Center the top default-model confirmation box when opened/chosen without stealing focus from <select>.
      useEffect(() => {
        if (!pickerOpen) return undefined;
        const targetEl = selectedDefaultId !== "" ? defaultConfirmRef.current : defaultPickerRef.current;
        if (!targetEl) return undefined;
        let rafId = null;
        const runReveal = () => {
          revealElementInView(targetEl, selectedDefaultId !== "" ? defaultActionsRef.current : null, false);
        };
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(runReveal);
        } else {
          runReveal();
        }
        return () => {
          if (rafId !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
          }
        };
      }, [pickerOpen, selectedDefaultId, defaultError]);

      const savedChecked = useMemo(
        () => (showingAll ? realAllIds : allowed.filter((id) => realAllIdSet.has(id))),
        [showingAll, realAllIds, allowed, realAllIdSet],
      );
      const checked = useMemo(
        () => (draft !== null ? draft.filter((id) => realAllIdSet.has(id)) : savedChecked),
        [draft, realAllIdSet, savedChecked],
      );
      const checkedSet = useMemo(() => new Set(checked), [checked]);
      const isOn = (id) => checkedSet.has(id);
      const dirty = draft !== null;
      const isFiltered = query.trim() !== "" || onlyChecked;

      const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        return realAll.filter((m) => {
          if (onlyChecked && !checkedSet.has(m.id)) return false;
          if (q === "") return true;
          if (m.id.toLowerCase().includes(q)) return true;
          if (String(m.name ?? m.displayName ?? "").toLowerCase().includes(q)) return true;
          if (Array.isArray(m.aliases) && m.aliases.some((alias) => String(alias).toLowerCase().includes(q))) {
            return true;
          }
          return false;
        });
      }, [realAll, query, onlyChecked, checkedSet]);

      // Toggle preserves every model outside the current search/filter view.
      const toggle = (id) => {
        setDraft(isOn(id) ? checked.filter((x) => x !== id) : [...checked, id]);
      };

      const selectMatching = () => {
        if (!isFiltered) {
          setDraft([...realAllIds]);
          return;
        }
        const next = new Set(checked);
        for (const m of filtered) next.add(m.id);
        setDraft(realAllIds.filter((id) => next.has(id)));
      };

      const deselectMatching = () => {
        if (!isFiltered) {
          setDraft([]);
          return;
        }
        const toRemove = new Set(filtered.map((m) => m.id));
        setDraft(checked.filter((id) => !toRemove.has(id)));
      };

      const defaultBusy = settingDefault || pending?.defaultModel === true;
      const accountBusy = pending?.auth === true || pending?.logout === true || pending?.key === true;
      const anyOtherBusyForSwitch = defaultBusy || saving || pending?.models === true || accountBusy;
      const anyBusyForDefault = switchingCurrent || saving || pending?.models === true || accountBusy;
      const otherBusyRef = useRef(anyOtherBusyForSwitch);
      otherBusyRef.current = anyOtherBusyForSwitch;

      const triggerPanelRefresh = () => {
        if (typeof onRefresh === "function") {
          void onRefresh();
        } else {
          void statusStore.refresh();
        }
      };

      const checkAccountContext = (expected) => {
        const propState = stateRef.current;
        const storeState = expected.fromStatusStore ? statusStore.state : null;
        const liveState = expected.fromStatusStore ? storeState : propState;
        if (
          !aliveRef.current
          || !propState
          || !liveState
          || !expected.viewId
          || scopeRef.current !== expected.scope
          || viewIdRef.current !== expected.viewId
          || viewKeyRef.current !== expected.viewKey
          || accountScopeKey(propState) !== expected.scope
          || accountScopeKey(liveState) !== expected.scope
          || readViewId(propState) !== expected.viewId
          || readViewId(liveState) !== expected.viewId
          || String(propState.apiBase ?? "") !== expected.apiBase
          || String(liveState.apiBase ?? "") !== expected.apiBase
          || userIdentity(propState) !== expected.userId
          || userIdentity(liveState) !== expected.userId
        ) {
          return { ok: false, stale: true, message: "账号或站点已切换，请刷新面板后重试" };
        }
        if (
          propState.loggedIn !== true
          || propState.sessionExpired === true
          || propState.hasKey !== true
          || liveState.loggedIn !== true
          || liveState.sessionExpired === true
          || liveState.hasKey !== true
        ) {
          return { ok: false, stale: false, message: "登录状态或密钥异常，本次未切换" };
        }
        return { ok: true, propState, liveState };
      };

      const checkHostContext = (expected, mode) => {
        const freshConv = readHostConversationState();
        if (!freshConv.ready || !freshConv.sessionId) {
          let message = "当前对话状态已变化，本次未切换，请重新确认";
          if (freshConv.reason === "running") {
            message = "当前对话正在生成回复，本次未切换，请等待空闲后重试";
          } else if (freshConv.reason === "subagent") {
            message = "当前主窗口为子代理会话，本次未切换";
          } else if (freshConv.reason === "migration_required") {
            message = "当前对话需先完成迁移，本次未切换";
          }
          return { ok: false, reason: freshConv.reason, message };
        }
        if (expected.sessionId && freshConv.sessionId !== expected.sessionId) {
          return {
            ok: false,
            reason: "session_changed",
            message: "当前对话已切换为其他会话，本次未切换，请取消后重新点选",
          };
        }

        const freshDirObj = readHostDirectoryForSession(freshConv.sessionId);
        const freshDir = readHostDirectoryState(freshDirObj);
        if (freshDir.hasPending) {
          return { ok: false, reason: "pending", message: "当前对话正在切换模型，本次未切换，请稍候" };
        }

        if (mode === "verifyTarget") {
          if (
            freshDir.status !== "ready"
            || freshDir.currentProvider !== PROVIDER_ID
            || freshDir.currentModel !== expected.modelId
          ) {
            return {
              ok: false,
              reason: "model_mismatch",
              message: "当前对话的模型选择已变化，请先核对再操作",
              conv: freshConv,
              dirObj: freshDirObj,
              dir: freshDir,
            };
          }
          return { ok: true, conv: freshConv, dirObj: freshDirObj, dir: freshDir };
        }

        const freshDirIds = new Set(freshDir.modelIdsKey ? freshDir.modelIdsKey.split("\u0000") : []);
        if (!freshDir.ready || !freshDirIds.has(expected.modelId)) {
          return { ok: false, reason: "dir_not_ready", message: "对话模型目录状态已变化，本次未切换，请稍候重试" };
        }
        if (freshDir.currentProvider === PROVIDER_ID && freshDir.currentModel === expected.modelId) {
          return { ok: true, alreadySelected: true, conv: freshConv, dirObj: freshDirObj, dir: freshDir };
        }
        if (
          freshDir.currentProvider !== expected.origProvider
          || freshDir.currentModel !== expected.origModel
          || freshDir.currentReasoningEffort !== expected.origReasoningEffort
        ) {
          return {
            ok: false,
            reason: "origin_changed",
            message: "当前对话的原模型选择已变化，本次未切换，请取消后重新点选",
          };
        }
        return { ok: true, alreadySelected: false, conv: freshConv, dirObj: freshDirObj, dir: freshDir };
      };

      const checkFullPreSelect = (draftCtx) => {
        if (settingDefaultRef.current || otherBusyRef.current) {
          return { ok: false, stale: false, message: "当前有其他设置操作正在进行，本次未切换，请稍候重试" };
        }
        if (closeRef.current !== draftCtx.closeFn) {
          return { ok: false, stale: false, panelChanged: true, message: "设置面板状态已变化，本次未切换" };
        }
        const acc = checkAccountContext(draftCtx);
        if (!acc.ok) return acc;
        if (
          !hasVisibleRealModel(acc.propState.models?.models, draftCtx.modelId)
          || !hasVisibleRealModel(acc.liveState.models?.models, draftCtx.modelId)
        ) {
          return { ok: false, stale: false, message: "所选模型已不在当前可见目录中，本次未切换" };
        }
        return checkHostContext(draftCtx, "preSelect");
      };

      /**
       * Closes settings and dismisses the mobile drawer via host layout.selectPanel(null)
       * only after synchronously re-verifying the exact conversation, model, account, and panel.
       */
      const closeToChatSafely = (expected) => {
        if (!aliveRef.current || settingDefaultRef.current || otherBusyRef.current) return false;
        const closeNow = closeRef.current;
        if (typeof closeNow !== "function") return false;
        if (expected.closeFn && closeNow !== expected.closeFn) return false;

        const acc = checkAccountContext(expected);
        if (!acc.ok) return false;
        if (
          !hasVisibleRealModel(acc.propState.models?.models, expected.modelId)
          || !hasVisibleRealModel(acc.liveState.models?.models, expected.modelId)
        ) {
          return false;
        }
        const host = checkHostContext(expected, "verifyTarget");
        if (!host.ok) return false;

        const layoutSvc = getHostService("layout");
        try {
          const maybePromise = layoutSvc?.selectPanel?.(null);
          if (maybePromise && typeof maybePromise.catch === "function") {
            maybePromise.catch(() => {});
          }
        } catch {
          // Preserve original close() behavior when selectPanel is absent or throws.
        }
        try {
          collapseLegacyNarrowSidebar(layoutSvc);
        } catch {
          // Preserve original close() behavior when legacy sidebar detection throws.
        }
        closeNow();
        return true;
      };

      const save = async () => {
        if (switchingRef.current || switchingCurrent) return;
        const nextChecked = checked.filter((id) => realAllIdSet.has(id));
        if (nextChecked.length === 0) {
          toastStore.push("至少保留一个显示模型，想全部显示请点「全选」或「还原」", "error");
          return;
        }
        setSaving(true);
        try {
          const allSelected = realAllIds.length > 0 && realAllIds.every((id) => nextChecked.includes(id));
          const ids = allSelected ? [] : nextChecked;
          await onSaveVisible(ids);
          setDraft(null);
          toastStore.push(ids.length === 0 ? "已在选择器中展示全部站点模型" : `对话选择器中将展示 ${ids.length} 个模型`);
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setSaving(false);
        }
      };

      const triggerRefresh = async () => {
        if (switchingRef.current || switchingCurrent) return;
        try {
          await onRefreshModels();
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        }
      };

      const closeSwitchConfirm = (restoreFocus) => {
        if (switchingRef.current || switchingCurrent) return;
        switchGenRef.current += 1;
        setPendingSwitch(null);
        setSwitchError("");
        setSwitchStale(false);
        setSwitchUnconfirmed("");
        if (restoreFocus && triggerBtnRef.current) {
          const btn = triggerBtnRef.current;
          triggerBtnRef.current = null;
          try {
            if (btn.isConnected && !btn.disabled) btn.focus?.();
          } catch { /* ignore */ }
        } else {
          triggerBtnRef.current = null;
        }
      };

      const openDefaultPicker = () => {
        if (!canSetDefault || defaultBusy || anyBusyForDefault || switchingRef.current) return;
        if (pendingSwitch !== null) {
          setPendingSwitch(null);
          setSwitchError("");
          setSwitchStale(false);
          setSwitchUnconfirmed("");
          triggerBtnRef.current = null;
        }
        setPickerOpen(true);
        setSelectedDefaultId("");
        setDefaultConfirmed(false);
        setDefaultError("");
      };

      const closeDefaultPicker = () => {
        if (defaultBusy) return;
        setPickerOpen(false);
        setSelectedDefaultId("");
        setDefaultConfirmed(false);
        setDefaultError("");
      };

      const confirmSetDefault = async () => {
        if (
          settingDefaultRef.current
          || settingDefault
          || switchingRef.current
          || switchingCurrent
          || pending?.defaultModel
          || anyBusyForDefault
          || !canSetDefault
          || selectedDefaultId === ""
          || !defaultConfirmed
        ) {
          return;
        }
        const chosenId = selectedDefaultId;
        if (!visibleRealModels.some((m) => m.id === chosenId)) {
          setDefaultError("所选模型已不在当前可见目录中，请重新选择");
          setSelectedDefaultId("");
          setDefaultConfirmed(false);
          return;
        }
        const reqViewKey = viewKeyRef.current;
        const reqGen = ++defaultGenRef.current;
        settingDefaultRef.current = true;
        setSettingDefault(true);
        setDefaultError("");
        try {
          const data = await onSetDefaultModel(chosenId);
          if (!aliveRef.current || reqViewKey !== viewKeyRef.current || reqGen !== defaultGenRef.current) return;
          const appliedId = data?.modelChoice?.current || chosenId;
          setPickerOpen(false);
          setSelectedDefaultId("");
          setDefaultConfirmed(false);
          setJustSetDefaultId(appliedId);
          toastStore.clear();
        } catch (e) {
          if (!aliveRef.current || reqViewKey !== viewKeyRef.current || reqGen !== defaultGenRef.current) return;
          setDefaultError(sanitizeAlertMessage(e, "未能保存新会话默认模型，请稍后重试"));
          toastStore.clear();
        } finally {
          if (reqGen === defaultGenRef.current) {
            settingDefaultRef.current = false;
            if (aliveRef.current) setSettingDefault(false);
          }
        }
      };

      const handleReturnToChat = (expectedModelId, expectedSessionId) => {
        if (switchingRef.current || switchingCurrent || otherBusyRef.current || settingDefaultRef.current) return;
        const closeFn = closeRef.current;
        if (typeof closeFn !== "function") return;

        const curState = stateRef.current;
        const curViewId = viewIdRef.current;
        const expected = {
          modelId: expectedModelId,
          sessionId: expectedSessionId || null,
          scope: scopeRef.current,
          viewId: curViewId,
          viewKey: viewKeyRef.current,
          apiBase: String(curState?.apiBase ?? ""),
          userId: userIdentity(curState),
          fromStatusStore: mountedFromStoreRef.current,
          closeFn,
        };

        const acc = checkAccountContext(expected);
        if (!acc.ok) {
          setTopNotice({ tone: "warn", text: acc.message });
          if (acc.stale && typeof onStaleContext === "function") onStaleContext(acc.message);
          return;
        }
        if (
          !hasVisibleRealModel(acc.propState.models?.models, expectedModelId)
          || !hasVisibleRealModel(acc.liveState.models?.models, expectedModelId)
        ) {
          setTopNotice({ tone: "warn", text: "所选模型已不在当前可见目录，请先核对面板状态" });
          return;
        }
        const host = checkHostContext(expected, "verifyTarget");
        if (!host.ok) {
          setTopNotice({
            tone: "warn",
            text: host.reason === "model_mismatch"
              ? "当前对话的模型选择已变化，请先核对再操作"
              : "当前未处于可返回的单个空闲对话，请手动关闭设置",
          });
          return;
        }

        setPendingSwitch(null);
        setSwitchError("");
        setSwitchStale(false);
        setSwitchUnconfirmed("");
        setTopNotice(null);
        closeToChatSafely(expected);
      };

      const requestUseModel = (modelId, triggerEl) => {
        if (switchingRef.current || switchingCurrent || otherBusyRef.current || !canChatControl) return;
        if (pendingSwitch && pendingSwitch.modelId === modelId) {
          closeSwitchConfirm(false);
          return;
        }
        if (!visibleRealIdSet.has(modelId)) return;

        const freshConv = readHostConversationState();
        if (!freshConv.ready || !freshConv.sessionId) {
          setTopNotice({ tone: "warn", text: "当前对话状态已变化，请稍后重试或在输入框手动选择" });
          return;
        }
        const freshDirObj = readHostDirectoryForSession(freshConv.sessionId);
        const freshDir = readHostDirectoryState(freshDirObj);
        const freshIds = new Set(freshDir.modelIdsKey ? freshDir.modelIdsKey.split("\u0000") : []);
        if (!freshDir.ready || !freshIds.has(modelId)) {
          setTopNotice({ tone: "warn", text: "对话模型目录暂未就绪，请稍候片刻重试" });
          return;
        }
        if (freshDir.currentProvider === PROVIDER_ID && freshDir.currentModel === modelId) {
          if (typeof closeRef.current === "function") {
            handleReturnToChat(modelId, freshConv.sessionId);
          } else {
            setTopNotice({ tone: "ok", text: `当前对话已使用 ${modelId}，无需重复保存` });
          }
          return;
        }

        if (pickerOpen && !defaultBusy) {
          setPickerOpen(false);
          setSelectedDefaultId("");
          setDefaultConfirmed(false);
          setDefaultError("");
        }

        const curState = stateRef.current;
        const curViewId = readViewId(curState);
        if (curViewId === "") return;
        const curScope = scopeRef.current;
        triggerBtnRef.current = triggerEl || null;
        setSwitchError("");
        setSwitchStale(false);
        setSwitchUnconfirmed("");
        setTopNotice(null);
        setPendingSwitch({
          modelId,
          scope: curScope,
          viewId: curViewId,
          groupRevision: curState?.groupRevision,
          viewKey: `${curScope}|${curViewId}`,
          apiBase: String(curState?.apiBase ?? ""),
          userId: userIdentity(curState),
          fromStatusStore: statusStore.state === curState,
          closeFn: closeRef.current,
          sessionId: freshConv.sessionId,
          origProvider: freshDir.currentProvider,
          origModel: freshDir.currentModel,
          origReasoningEffort: freshDir.currentReasoningEffort,
          openedAt: Date.now(),
        });
      };

      const confirmSwitchCurrentChat = async () => {
        const draftCtx = pendingSwitch;
        if (
          !draftCtx
          || switchingRef.current
          || switchingCurrent
          || settingDefaultRef.current
          || otherBusyRef.current
        ) {
          return;
        }

        const initialCheck = checkFullPreSelect(draftCtx);
        if (!initialCheck.ok) {
          if (initialCheck.panelChanged) return;
          if (initialCheck.stale) {
            setSwitchStale(true);
            setSwitchError(initialCheck.message);
            if (typeof onStaleContext === "function") onStaleContext(initialCheck.message);
          } else {
            setSwitchError(initialCheck.message);
          }
          return;
        }

        const reqGen = ++switchGenRef.current;
        switchingRef.current = true;
        setSwitchingCurrent(true);
        setSwitchError("");
        setSwitchStale(false);
        setSwitchUnconfirmed("");

        try {
          // Verify account view and visible local catalog right on final confirm (DSH local read, no upstream call).
          let verifiedCatalog;
          try {
            verifiedCatalog = await call("/models", {
              viewId: draftCtx.viewId,
              timeoutMs: 5000,
            });
          } catch (err) {
            if (!aliveRef.current || reqGen !== switchGenRef.current || viewKeyRef.current !== draftCtx.viewKey) {
              return;
            }
            if (isStaleContextError(err)) {
              const msg = safeStaleMessage(err);
              setSwitchStale(true);
              setSwitchError(msg);
              if (typeof onStaleContext === "function") onStaleContext(msg);
              return;
            }
            setSwitchError(
              err instanceof ApiError && err.code === "client_timeout"
                ? "验证超时，本次未切换，可重试或取消"
                : "验证当前账号与模型目录失败，本次未切换，可重试或取消",
            );
            return;
          }

          if (!aliveRef.current || reqGen !== switchGenRef.current || viewKeyRef.current !== draftCtx.viewKey) {
            return;
          }

          if (draftCtx.groupRevision != null && verifiedCatalog?.groupRevision !== draftCtx.groupRevision) {
            setSwitchError("密钥分组已变更，本次未切换。请刷新后重新核对模型和倍率");
            return;
          }
          if (!hasVisibleRealModel(verifiedCatalog?.models, draftCtx.modelId)) {
            setSwitchError("所选模型已不在当前可见目录中，本次未切换，请刷新面板或取消");
            return;
          }

          // Synchronously re-read every original context condition before calling dir.select().
          const preSelect = checkFullPreSelect(draftCtx);
          if (!preSelect.ok) {
            if (preSelect.panelChanged) return;
            if (preSelect.stale) {
              setSwitchStale(true);
              setSwitchError(preSelect.message);
              if (typeof onStaleContext === "function") onStaleContext(preSelect.message);
            } else {
              setSwitchError(preSelect.message);
            }
            return;
          }

          if (preSelect.alreadySelected) {
            setPendingSwitch(null);
            setSwitchError("");
            setSwitchStale(false);
            setSwitchUnconfirmed("");
            triggerBtnRef.current = null;
            toastStore.clear();
            if (!closeToChatSafely(draftCtx)) {
              setTopNotice({ tone: "ok", text: `当前对话已使用 ${draftCtx.modelId}，无需重复保存` });
            }
            return;
          }

          const result = await preSelect.dirObj.select({
            provider: PROVIDER_ID,
            model: draftCtx.modelId,
          });

          if (result && result.ok === true) {
            const storeStillSame = !draftCtx.fromStatusStore
              || (statusStore.state &&
                accountScopeKey(statusStore.state) === draftCtx.scope
                && readViewId(statusStore.state) === draftCtx.viewId
              );
            if (
              reqGen === switchGenRef.current
              && scopeRef.current === draftCtx.scope
              && viewIdRef.current === draftCtx.viewId
              && storeStillSame
            ) {
              viewSync?.confirm(draftCtx.modelId);
            }
            if (!aliveRef.current || reqGen !== switchGenRef.current || viewKeyRef.current !== draftCtx.viewKey) {
              return;
            }

            const checkPostSelect = (requireSameDir) => {
              if (
                !aliveRef.current
                || reqGen !== switchGenRef.current
                || viewKeyRef.current !== draftCtx.viewKey
                || closeRef.current !== draftCtx.closeFn
              ) {
                return "abort";
              }
              if (settingDefaultRef.current || otherBusyRef.current) return "stop";

              const postAcc = checkAccountContext(draftCtx);
              const visibleOk = postAcc.ok
                && hasVisibleRealModel(postAcc.propState.models?.models, draftCtx.modelId)
                && hasVisibleRealModel(postAcc.liveState.models?.models, draftCtx.modelId);
              if (!postAcc.ok || !visibleOk) return "stop";

              const postHost = checkHostContext(draftCtx, "verifyTarget");
              if (postHost.ok) {
                if (requireSameDir && postHost.dirObj !== preSelect.dirObj) return "stop";
                return "confirmed";
              }
              if (
                postHost.reason !== "model_mismatch"
                || postHost.dirObj !== preSelect.dirObj
                || !postHost.dir
                || postHost.dir.hasPending
                || !postHost.dir.hasSelect
              ) {
                return "stop";
              }

              const dirSnap = postHost.dir;
              const isOrig = dirSnap.currentProvider === draftCtx.origProvider
                && dirSnap.currentModel === draftCtx.origModel
                && dirSnap.currentReasoningEffort === draftCtx.origReasoningEffort;
              const isTarget = dirSnap.currentProvider === PROVIDER_ID
                && dirSnap.currentModel === draftCtx.modelId;
              if (
                (dirSnap.status === "ready" && isOrig)
                || (dirSnap.status === "loading" && (isOrig || isTarget))
              ) {
                return "wait";
              }
              return "stop";
            };

            let verdict = checkPostSelect(false);
            if (verdict === "wait") {
              verdict = await waitForProjection(preSelect.dirObj.store,
                () => checkPostSelect(true), 3500, cancelProjection);
              if (verdict !== "abort") verdict = checkPostSelect(true);
            }

            if (verdict === "abort") return;

            if (verdict === "confirmed") {
              setPendingSwitch(null);
              setSwitchError("");
              setSwitchStale(false);
              setSwitchUnconfirmed("");
              triggerBtnRef.current = null;
              toastStore.clear();

              if (!closeToChatSafely(draftCtx)) {
                setTopNotice({ tone: "ok", text: `当前对话已切换为 ${draftCtx.modelId}，关闭设置即可回到对话` });
              }
              return;
            }

            // Never close or pretend nothing happened when dir.store.getSnapshot().current cannot be confirmed.
            setSwitchUnconfirmed(
              `已向当前对话提交切换 ${draftCtx.modelId}，但暂未确认生效结果，请手动关闭设置并到对话核对当前模型`,
            );
            return;
          }

          if (!aliveRef.current || reqGen !== switchGenRef.current || viewKeyRef.current !== draftCtx.viewKey) return;
          setSwitchError(safeHostSwitchErrorMessage(result));
        } catch (err) {
          if (!aliveRef.current || reqGen !== switchGenRef.current || viewKeyRef.current !== draftCtx.viewKey) return;
          setSwitchError(safeHostSwitchErrorMessage(err));
        } finally {
          if (reqGen === switchGenRef.current) {
            switchingRef.current = false;
            if (aliveRef.current) setSwitchingCurrent(false);
          }
        }
      };

      const errorObj = models.error || null;
      const errorMessage = errorObj?.message ? String(errorObj.message) : "";
      const errorIsBalance = models.needsRecharge === true || isBalanceBlockedError(errorObj);
      const errorIsEmpty = errorObj?.code === "empty_catalog";
      const hasNetworkOrSiteError = Boolean(!missingKey && errorObj && !errorIsBalance && !errorIsEmpty);

      // Empty real catalog: NEVER display built-in placeholder as a checked table row or empty table header.
      if (realAll.length === 0) {
        let emptyIcon = h(Sub2ApiIcon, { size: 17 });
        let emptyTitle = "站点暂未返回模型目录";
        let emptyDesc = "";
        let emptyActions = null;
        let emptyExtra = null;

        if (missingKey) {
          emptyIcon = h(IconKey, { size: 17 });
          emptyTitle = "尚未创建 API 密钥";
          emptyDesc = "需先为当前账号创建专用密钥，再同步站点模型目录。";
          emptyActions = onGoAccount
            ? h(Button, { size: "sm", variant: "primary", onClick: onGoAccount }, "前往账户创建密钥")
            : null;
        } else if (hasNetworkOrSiteError) {
          emptyIcon = h(IconAlert, { size: 17 });
          emptyTitle = "暂时无法读取模型目录";
          emptyDesc = errorMessage || "请检查站点连接和密钥权限，再尝试同步。";
          emptyActions = [
            h(Button, {
              key: "retry",
              size: "sm",
              variant: "primary",
              onClick: triggerRefresh,
              disabled: pending.models,
            },
              h(IconRefresh, { size: 13, spinning: pending.models }),
              pending.models ? "同步中…" : "重新同步"),
            isKnownZero
              ? h(Button, { key: "recharge", size: "sm", variant: "default", onClick: onGoRecharge },
                  canRecharge ? "充值或兑换" : "使用兑换码")
              : onGoDiagnose
                ? h(Button, { key: "diag", size: "sm", variant: "default", onClick: onGoDiagnose }, "运行诊断")
                : null,
          ];
        } else if (isKnownNegative) {
          emptyTitle = "当前余额为负，暂未返回模型目录";
          emptyDesc = "当前账号显示为负余额，请先核对站点账单、订阅与近期用量，确认后再决定是否补充额度或手动同步。";
          emptyActions = [
            onGoDiagnose
              ? h(Button, { key: "diag", size: "sm", variant: "primary", onClick: onGoDiagnose }, "运行诊断")
              : null,
            h(Button, {
              key: "sync",
              size: "sm",
              variant: onGoDiagnose ? "default" : "primary",
              onClick: triggerRefresh,
              disabled: pending.models,
            },
              h(IconRefresh, { size: 13, spinning: pending.models }),
              pending.models ? "同步中…" : "手动同步"),
            h(Button, {
              key: "fund",
              size: "sm",
              variant: "default",
              onClick: onGoRecharge,
            }, canRecharge ? "充值或兑换" : "使用兑换码"),
          ];
          emptyExtra = h(CatalogPreviewNote, { state, policy });
        } else if (balance === null && errorIsBalance) {
          emptyTitle = "站点提示额度不足，当前余额未知";
          emptyDesc = "站点未返回具体余额，拉取目录时提示余额不足；部分站点需有预存额度或有效订阅才返回目录。请先刷新核对余额、订阅与分组，确认后再按需补充额度。";
          emptyActions = [
            h(Button, {
              key: "sync",
              size: "sm",
              variant: "primary",
              onClick: triggerRefresh,
              disabled: pending.models,
            },
              h(IconRefresh, { size: 13, spinning: pending.models }),
              pending.models ? "同步中…" : "手动同步"),
            onGoDiagnose
              ? h(Button, { key: "diag", size: "sm", variant: "default", onClick: onGoDiagnose }, "运行诊断")
              : null,
            h(Button, {
              key: "fund",
              size: "sm",
              variant: "ghost",
              onClick: onGoRecharge,
            }, canRecharge ? "充值或兑换" : "使用兑换码"),
          ];
          emptyExtra = h(CatalogPreviewNote, { state, policy });
        } else if (balance !== null && balance > 0 && errorIsBalance) {
          emptyTitle = "站点提示额度不足，暂未返回模型目录";
          emptyDesc = `当前显示余额 ${formatQuota(balance)} 额度，但站点拉取目录时提示余额不足。请先核对分组、订阅或站点门槛，再决定是否补充额度。`;
          emptyActions = [
            h(Button, {
              key: "sync",
              size: "sm",
              variant: "primary",
              onClick: triggerRefresh,
              disabled: pending.models,
            },
              h(IconRefresh, { size: 13, spinning: pending.models }),
              pending.models ? "同步中…" : "手动同步"),
            onGoDiagnose
              ? h(Button, { key: "diag", size: "sm", variant: "default", onClick: onGoDiagnose }, "运行诊断")
              : null,
            h(Button, {
              key: "fund",
              size: "sm",
              variant: "ghost",
              onClick: onGoRecharge,
            }, canRecharge ? "充值或兑换" : "使用兑换码"),
          ];
          emptyExtra = h(CatalogPreviewNote, { state, policy });
        } else if (isKnownZero) {
          emptyTitle = "补充额度后同步可用模型";
          emptyDesc = canRecharge
            ? "若无有效订阅，站点通常需先有预存额度才会返回模型目录。充值或兑换到账后自动同步，每笔用量可核对，同步不调用模型。"
            : "若无有效订阅，站点通常需先有预存额度才会返回模型目录。使用兑换码或联系管理员补充额度后自动同步，同步不调用模型。";
          emptyActions = [
            h(Button, {
              key: "fund",
              size: "sm",
              variant: "primary",
              onClick: onGoRecharge,
            }, canRecharge ? "充值或兑换" : "使用兑换码"),
            h(Button, {
              key: "sync",
              size: "sm",
              variant: "default",
              onClick: triggerRefresh,
              disabled: pending.models,
            },
              h(IconRefresh, { size: 13, spinning: pending.models }),
              pending.models ? "同步中…" : "手动同步"),
          ];
          emptyExtra = h(CatalogPreviewNote, { state, policy });
        } else {
          emptyTitle = "站点暂未返回模型目录";
          emptyDesc = balance === null
            ? "当前余额未知，站点暂未返回模型目录。可先刷新核对余额与分组，或手动重新同步。"
            : models.fetchedAt > 0 || errorIsEmpty
              ? "当前站点返回 0 个模型。可手动重新同步，或检查账号分组与额度状态。"
              : "尚未拉取当前站点的模型清单，可点击下方按钮手动同步。";
          emptyActions = [
            h(Button, {
              key: "sync",
              size: "sm",
              variant: "primary",
              onClick: triggerRefresh,
              disabled: pending.models,
            },
              h(IconRefresh, { size: 13, spinning: pending.models }),
              pending.models ? "同步中…" : "手动同步"),
            onGoDiagnose
              ? h(Button, { key: "diag", size: "sm", variant: "default", onClick: onGoDiagnose }, "运行诊断")
              : null,
          ];
          if (balance === null) emptyExtra = h(CatalogPreviewNote, { state, policy });
        }

        return h("div", { className: "s2a-pane" },
          h("div", { className: "s2a-list-frame" },
            h(EmptyState, {
              icon: emptyIcon,
              title: emptyTitle,
              description: emptyDesc,
              action: emptyActions,
              extra: emptyExtra,
            }),
          ),
        );
      }

      const selectedIsCurrent = selectedDefaultId !== "" && selectedDefaultId === currentDefault && !defaultMissing;

      let liveSwitchDrift = null;
      if (pendingSwitch && !switchingCurrent && switchUnconfirmed === "") {
        if (pendingSwitch.viewId !== stateViewId || pendingSwitch.scope !== scope) {
          liveSwitchDrift = "账号或站点已切换，请刷新面板后重试";
        } else if (!canChatControl) {
          liveSwitchDrift = "登录状态或密钥已变化，本次未切换";
        } else if (!visibleRealIdSet.has(pendingSwitch.modelId)) {
          liveSwitchDrift = "所选模型已不在当前可见目录中，本次未切换";
        } else if (hostConv.reason === "running") {
          liveSwitchDrift = "当前对话正在生成回复，本次未切换，请等待空闲后重试";
        } else if (hostConv.reason === "subagent") {
          liveSwitchDrift = "当前主窗口为子代理会话，本次未切换";
        } else if (hostConv.reason === "migration_required") {
          liveSwitchDrift = "当前对话需先完成迁移，本次未切换";
        } else if (!hostConv.ready || hostConv.sessionId !== pendingSwitch.sessionId) {
          liveSwitchDrift = "当前对话已变化，本次未切换，请取消后重新点选";
        } else if (hostDir.hasPending) {
          liveSwitchDrift = "当前对话正在切换模型，请稍候";
        } else if (!hostDir.ready || !hostModelIds.has(pendingSwitch.modelId)) {
          liveSwitchDrift = "对话模型目录状态已变化，本次未切换，请稍候重试";
        } else if (hostDir.currentProvider === PROVIDER_ID && hostDir.currentModel === pendingSwitch.modelId) {
          liveSwitchDrift = "__already_selected__";
        } else if (
          hostDir.currentProvider !== pendingSwitch.origProvider
          || hostDir.currentModel !== pendingSwitch.origModel
          || hostDir.currentReasoningEffort !== pendingSwitch.origReasoningEffort
        ) {
          liveSwitchDrift = "当前对话的原模型选择已变化，请取消后重新点选";
        }
      }

      let chatStatusTag = null;
      let chatStatusTone = null;
      let chatDesc = "";
      if (!accountReadyForChat) {
        chatDesc = `登录与密钥就绪后，可在输入框的 ${PROVIDER_ID} 分组选用`;
      } else if (!hasVerifiableView) {
        chatDesc = `可在输入框的 ${PROVIDER_ID} 分组选用`;
      } else if (canUseChatAny) {
        if (activeChatModel) {
          const usingAlias = visibleRealModels.some(m => Array.isArray(m.aliases) && m.aliases.includes(activeChatModel));
          chatStatusTag = activeChatIsVisible ? "已选定" : usingAlias ? "正在使用别名" : "未在可见目录";
          chatStatusTone = activeChatIsVisible ? "ok" : "warn";
          chatDesc = usingAlias
            ? "当前对话仍按上方完整型号请求。切换到列表中的名称后，价格可能变化"
            : activeChatIsVisible
              ? "点下方「选用」可切换当前对话模型"
              : "请先核对当前密钥分组与可见模型。切换前请确认新型号的价格";
        } else {
          chatStatusTag = `未选用 ${PROVIDER_ID}`;
          chatDesc = "点下方「选用」即可切换当前对话模型";
        }
      } else if (hostConv.ready) {
        if (hostDir.hasPending) {
          chatStatusTag = "切换中";
          chatDesc = "当前对话正在切换模型，稍候片刻即可操作";
        } else {
          chatStatusTag = "目录同步中";
          chatDesc = `对话目录同步中，稍候可在此切换，也可在输入框的 ${PROVIDER_ID} 分组选择`;
        }
      } else if (hostConv.reason === "running") {
        chatStatusTag = "回复生成中";
        chatStatusTone = "warn";
        chatDesc = "当前对话正在生成回复，结束后可切换";
      } else if (hostConv.reason === "subagent") {
        chatStatusTag = "子代理会话";
        chatDesc = `子代理会话不支持在此切换，请在普通对话输入框的 ${PROVIDER_ID} 分组选用`;
      } else if (hostConv.reason === "migration_required") {
        chatStatusTag = "待迁移";
        chatStatusTone = "warn";
        chatDesc = "当前对话需先完成迁移，暂不支持在此直接切换模型";
      } else if (hostConv.reason === "sessions_not_ready") {
        chatStatusTag = "同步中";
        chatDesc = `会话状态同步中，稍候可切换，也可在输入框的 ${PROVIDER_ID} 分组选择`;
      } else if (hostConv.supported) {
        chatStatusTag = "未定位对话";
        chatDesc = `打开单个对话后可在此切换，或在输入框的 ${PROVIDER_ID} 分组选用`;
      } else {
        chatDesc = `可在输入框的 ${PROVIDER_ID} 分组选用`;
      }

      const barTone = defaultMissing
        ? "warn"
        : (canUseChatAny && !activeChatModel)
          ? "accent"
          : undefined;

      const defaultBar = h("section", {
        className: "s2a-default-bar",
        "data-tone": barTone,
        "aria-label": "当前对话与新会话默认模型",
      },
        h("div", { className: "s2a-bar-section" },
          h("div", { className: "s2a-default-head" },
            h("div", { className: "s2a-default-info" },
              h("span", { className: "s2a-default-title" }, "当前对话"),
              activeChatModel
                ? h("code", { className: "s2a-default-code" }, activeChatModel)
                : null,
              chatStatusTag
                ? h("span", {
                    className: chatStatusTone === "ok"
                      ? "s2a-tag s2a-tag-ok"
                      : chatStatusTone === "warn"
                        ? "s2a-tag s2a-tag-warn"
                        : "s2a-tag",
                  }, chatStatusTag)
                : null,
            ),
            canChatControl && hostConv.ready && hostDir.ready && activeChatIsVisible && canClose
              ? h(Button, {
                  size: "xs",
                  variant: "primary",
                  disabled: switchingCurrent || anyOtherBusyForSwitch,
                  onClick: () => handleReturnToChat(activeChatModel, hostConv.sessionId),
                }, "回到对话")
              : null,
          ),
          h("p", { className: "s2a-default-desc" }, chatDesc),
          topNotice
            ? h(Alert, {
                tone: topNotice.tone || "warn",
                onDismiss: () => setTopNotice(null),
              }, topNotice.text)
            : null,
        ),

        canSetDefault
          ? [
              h("div", { key: "div", className: "s2a-bar-divider" }),
              h("div", { key: "def", ref: defaultPickerRef, className: "s2a-bar-section" },
                h("div", { className: "s2a-default-head" },
                  h("div", { className: "s2a-default-info" },
                    h("span", { className: "s2a-default-title" }, "新会话默认模型"),
                    defaultMissing
                      ? [
                          currentDefault ? h("code", { key: "id", className: "s2a-default-code" }, currentDefault) : null,
                          h("span", { key: "tag", className: "s2a-tag s2a-tag-warn" }, "已不在目录，请重选"),
                        ]
                      : currentDefault
                        ? h("code", { className: "s2a-default-code" }, currentDefault)
                        : h("span", { className: "s2a-tag" }, "沿用 DSH 当前设置"),
                  ),
                  pickerOpen
                    ? h(Button, {
                        size: "xs",
                        variant: "ghost",
                        disabled: defaultBusy,
                        onClick: closeDefaultPicker,
                      }, "收起")
                    : h(Button, {
                        size: "xs",
                        variant: defaultMissing ? "primary" : "default",
                        disabled: defaultBusy || anyBusyForDefault,
                        onClick: openDefaultPicker,
                      }, defaultMissing ? "重新选择" : currentDefault ? "更换默认" : "设为新会话默认"),
                ),

                !pickerOpen
                  ? h("p", {
                      className: "s2a-default-desc",
                      style: justSetDefaultId && justSetDefaultId === currentDefault && !defaultMissing
                        ? { color: "var(--s2a-ok-ink)" }
                        : undefined,
                    },
                      defaultMissing
                        ? `原默认模型已不在目录，重选仅影响后续新会话。下方共 ${realAll.length} 个模型，勾选仅控制可见性。`
                        : justSetDefaultId && justSetDefaultId === currentDefault
                          ? `已保存，仅影响后续新会话，不切换当前对话。下方共 ${realAll.length} 个模型，勾选仅控制可见性。`
                          : `仅影响后续新会话，不切换当前对话。下方共 ${realAll.length} 个模型，勾选仅控制可见性。`)
                  : [
                      selectedDefaultId === ""
                        ? h("p", { key: "hint", className: "s2a-default-desc" },
                            `仅保存新会话默认，不切换当前对话，也不改变下方列表勾选（共 ${realAll.length} 个）。`)
                        : null,
                      h("div", { key: "sel", className: "s2a-select-wrap" },
                        h("select", {
                          className: "s2a-select",
                          "aria-label": "选择要设为新会话默认的模型",
                          value: selectedDefaultId,
                          disabled: defaultBusy || anyBusyForDefault,
                          onChange: (e) => {
                            setSelectedDefaultId(e.target.value);
                            setDefaultConfirmed(false);
                            setDefaultError("");
                          },
                        },
                          h("option", { value: "" }, "请选择一个真实可见模型…"),
                          visibleRealModels.map((m) =>
                            h("option", { key: m.id, value: m.id },
                              m.id === currentDefault && !defaultMissing ? `${m.id}（当前默认）` : m.id)),
                        ),
                        h("span", { className: "s2a-select-caret", "aria-hidden": "true" }, h(IconChevronDown, { size: 14 })),
                      ),
                      selectedDefaultId !== ""
                        ? h("div", { key: "confirm", ref: defaultConfirmRef, className: "s2a-confirm-box" },
                            selectedIsCurrent
                              ? h("div", null, `${selectedDefaultId} 已是当前新会话默认模型，无需重复设置。`)
                              : [
                                  h("div", { key: "t", style: { fontWeight: 600, color: "var(--s2a-ink)" } },
                                    `确认将新会话默认模型设为 ${selectedDefaultId}`),
                                  h("ul", { key: "ul", className: "s2a-confirm-list" },
                                    h("li", null, "将替换 DSH 当前的新会话默认模型，已打开对话可在输入框手动切换"),
                                    h("li", null, "仅保存配置，不会向模型发送请求"),
                                    h("li", null, state.billableSessionTitles === true
                                      ? "后续实际对话、模型生成标题与上下文压缩等可能按站点规则计费"
                                      : state.billableSessionTitles === false
                                        ? "后续实际对话与上下文压缩等可能按站点规则计费（未启用模型标题时本地生成）"
                                        : "后续实际对话、上下文压缩及已启用的模型标题等可能按站点规则计费"),
                                  ),
                                  h("label", { key: "agree", className: "s2a-consent-row" },
                                    h("span", { className: "s2a-check-wrap", "data-disabled": (defaultBusy || anyBusyForDefault) ? "true" : undefined },
                                      h("input", {
                                        type: "checkbox",
                                        className: "s2a-check-native",
                                        checked: defaultConfirmed,
                                        disabled: defaultBusy || anyBusyForDefault,
                                        onChange: (e) => setDefaultConfirmed(e.target.checked),
                                      }),
                                      h("span", { className: "s2a-check-box" }, defaultConfirmed ? h(IconCheck, { size: 10 }) : null),
                                    ),
                                    h("span", null, "已知晓将替换新会话默认，且实际调用可能按量扣费"),
                                  ),
                                  h("div", { key: "acts", ref: defaultActionsRef, className: "s2a-inline-row" },
                                    h(Button, {
                                      size: "xs",
                                      variant: "primary",
                                      disabled: !defaultConfirmed || defaultBusy || anyBusyForDefault,
                                      onClick: confirmSetDefault,
                                    }, defaultBusy ? "正在保存…" : "确认设为新会话默认"),
                                    h(Button, {
                                      size: "xs",
                                      variant: "ghost",
                                      disabled: defaultBusy,
                                      onClick: closeDefaultPicker,
                                    }, "取消"),
                                  ),
                                ],
                          )
                        : null,
                      defaultError !== ""
                        ? h(Alert, { key: "err", tone: "error" }, defaultError)
                        : null,
                    ],
              ),
            ]
          : defaultMissing && currentDefault
            ? [
                h("div", { key: "div", className: "s2a-bar-divider" }),
                h("p", { key: "miss", className: "s2a-default-desc" },
                  `原新会话默认 ${currentDefault} 已不在当前目录中。下方共 ${realAll.length} 个模型，勾选仅控制可见性。`),
              ]
            : null,
      );

      const syncErrorAlert = hasNetworkOrSiteError
        ? h(Alert, {
            tone: "error",
            title: "同步目录失败（下方仍展示已缓存清单）",
            action: h(Button, { size: "xs", variant: "default", onClick: triggerRefresh, disabled: pending.models || switchingCurrent }, "重试"),
          }, errorMessage || "请求站点失败，请稍后重试")
        : null;

      const switchConfirmPanel = pendingSwitch
        ? h("div", {
            ref: switchConfirmRef,
            className: "s2a-switch-confirm",
            tabIndex: -1,
            role: "region",
            "aria-labelledby": "s2a-switch-confirm-title",
            onKeyDown: (e) => {
              if (e.key === "Escape" && !switchingCurrent) {
                e.preventDefault();
                e.stopPropagation();
                closeSwitchConfirm(true);
              }
            },
          },
            h("div", { id: "s2a-switch-confirm-title", className: "s2a-switch-head" },
              h("span", null, "在当前对话使用"),
              h("code", { className: "s2a-default-code" }, pendingSwitch.modelId),
            ),
            switchUnconfirmed !== ""
              ? [
                  h(Alert, { key: "unconf", tone: "warn", title: "请到对话核对当前模型" }, switchUnconfirmed),
                  h("div", { key: "acts", ref: switchActionsRef, className: "s2a-switch-actions" },
                    h(Button, {
                      size: "xs",
                      variant: "default",
                      onClick: () => closeSwitchConfirm(true),
                    }, "关闭"),
                  ),
                ]
              : liveSwitchDrift === "__already_selected__"
                ? [
                    h("div", { key: "done" }, "当前对话已使用此模型，无需重复保存。"),
                    h("div", { key: "acts", ref: switchActionsRef, className: "s2a-switch-actions" },
                      canClose
                        ? h(Button, {
                            size: "xs",
                            variant: "primary",
                            disabled: anyOtherBusyForSwitch,
                            onClick: () => handleReturnToChat(pendingSwitch.modelId, pendingSwitch.sessionId),
                          }, "回到对话")
                        : null,
                      h(Button, {
                        size: "xs",
                        variant: "ghost",
                        onClick: () => closeSwitchConfirm(true),
                      }, "关闭"),
                    ),
                  ]
                : [
                    h("ul", { key: "ul", className: "s2a-confirm-list" },
                      h("li", null, "切换当前对话，DSH 也会记作新会话默认"),
                      h("li", null, visibleRealModels.some(m => m.id === pendingSwitch.modelId && m.aliases?.length)
                        ? "选定不发送消息。发送后按上方完整型号计费，别名价格可能不同"
                        : "选定不发送消息，发消息后按站点规则计费"),
                    ),
                    liveSwitchDrift
                      ? h(Alert, { key: "drift", tone: "warn" }, liveSwitchDrift)
                      : switchError !== ""
                        ? h(Alert, {
                            key: "err",
                            tone: switchStale ? "warn" : "error",
                            title: switchStale ? "账号或站点已切换" : undefined,
                            action: switchStale
                              ? h(Button, {
                                  size: "xs",
                                  variant: "primary",
                                  onClick: triggerPanelRefresh,
                                }, "刷新面板")
                              : undefined,
                          }, switchError)
                        : null,
                    h("div", { key: "acts", ref: switchActionsRef, className: "s2a-switch-actions" },
                      h(Button, {
                        size: "xs",
                        variant: "primary",
                        disabled: switchingCurrent || Boolean(liveSwitchDrift) || switchStale || anyOtherBusyForSwitch,
                        onClick: confirmSwitchCurrentChat,
                      }, switchingCurrent ? "切换中…" : (canClose ? "确认并回到对话" : "确认切换当前对话")),
                      h(Button, {
                        size: "xs",
                        variant: "ghost",
                        disabled: switchingCurrent,
                        onClick: () => closeSwitchConfirm(true),
                      }, "取消"),
                    ),
                  ],
          )
        : null;

      return h("div", { className: "s2a-pane" },
        syncErrorAlert,
        defaultBar,

        h("div", { className: "s2a-toolbar" },
          realAll.length >= 4
            ? h("div", { className: "s2a-toolbar-grow" },
                h(TextField, {
                  size: "sm",
                  "aria-label": "搜索模型",
                  placeholder: "搜索模型",
                  inputRef: searchRef,
                  value: query,
                  onChange: (e) => setQuery(e.target.value),
                  leading: h(IconSearch, { size: 14 }),
                  trailing: query !== ""
                    ? h("button", {
                        type: "button",
                        className: "s2a-icon-btn",
                        onClick: clearSearch,
                        "aria-label": "清空搜索",
                      }, h(IconX, { size: 13 }))
                    : null,
                }))
            : h("div", { className: "s2a-toolbar-grow", style: { fontSize: 13, color: "var(--s2a-ink-2)" } },
                "点右侧数值可调整上下文容量。"),
          realAll.length > 6 || checked.length < realAll.length
            ? h("button", {
                type: "button",
                className: "s2a-filter-toggle",
                "aria-pressed": onlyChecked,
                onClick: () => setOnlyChecked((v) => !v),
              }, `仅看已选 (${checked.length})`)
            : null,
          h(Button, {
            size: "sm",
            onClick: triggerRefresh,
            disabled: pending.models || missingKey || switchingCurrent,
            title: "重新拉取站点只读模型目录",
          },
            h(IconRefresh, { size: 13, spinning: pending.models }),
            pending.models ? "同步中…" : "同步目录"),
        ),

        h("div", { className: "s2a-list-frame" },
          h("div", { className: "s2a-list-head" },
            h("span", null, "对话可见"),
            h("span", null, "上下文"),
          ),
          h("div", { className: "s2a-list-scroll" },
            filtered.length === 0
              ? h(EmptyState, {
                  icon: h(IconSearch, { size: 15 }),
                  title: query.trim() !== "" ? `没有匹配「${query.trim()}」的模型` : "当前筛选下没有已选模型",
                  description: query.trim() !== ""
                    ? "重置筛选并同步目录。仍找不到时，请在「诊断」核对密钥分组。充值不会切换分组。"
                    : "搜索与筛选不会改变隐藏模型的勾选状态。",
                  action: h(Button, {
                    size: "xs",
                    onClick: (event) => { clearSearch(event); setOnlyChecked(false); },
                  }, "重置筛选"),
                })
              : filtered.map((model) => {
                  const isVisibleSaved = visibleRealIdSet.has(model.id);
                  const rowCanUse = canUseChatAny && isVisibleSaved && hostModelIds.has(model.id);
                  const rowIsActive = canChatControl && hostConv.ready && hostDir.ready && activeChatModel === model.id && isVisibleSaved;
                  return h(ModelRow, {
                    key: model.id,
                    model,
                    shown,
                    checked: isOn(model.id),
                    isDefault: defaultSupported && !defaultMissing && currentDefault === model.id,
                    isActiveInChat: rowIsActive,
                    canUseInChat: rowCanUse,
                    isPendingUse: pendingSwitch?.modelId === model.id,
                    useDisabled: switchingCurrent || anyOtherBusyForSwitch,
                    canReturnToChat: canClose,
                    onToggle: toggle,
                    onSaveContext,
                    onRequestUse: requestUseModel,
                    onReturnToChat: (id) => handleReturnToChat(id, hostConv.sessionId),
                  });
                }),
          ),
          switchConfirmPanel,
          h("div", { className: "s2a-list-footer" },
            h("div", { className: "s2a-footer-left" },
              h("span", null,
                showingAll && !dirty
                  ? `全部 ${realAll.length} 个显示`
                  : `已勾选 ${checked.length} / ${realAll.length}`),
              isFiltered
                ? h("span", { style: { color: "var(--s2a-ink-3)" } }, `（当前匹配 ${filtered.length}）`)
                : null,
              realAll.length > 1 && filtered.length > 0
                ? [
                    h("span", { key: "sep", className: "s2a-meta-sep" }, "·"),
                    h("button", {
                      key: "all",
                      type: "button",
                      className: "s2a-link-action",
                      onClick: selectMatching,
                    }, isFiltered ? "勾选匹配" : "全选"),
                    h("button", {
                      key: "none",
                      type: "button",
                      className: "s2a-link-action",
                      onClick: deselectMatching,
                    }, isFiltered ? "取消匹配" : "全不选"),
                  ]
                : null,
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
                  disabled: saving || switchingCurrent,
                }, saving ? "保存中…" : "保存显示")
              : h("span", { className: "s2a-sync-state" },
                  h(IconCheck, { size: 12 }),
                  h("span", null, `已同步 ${realAll.length} 个`)),
          ),
        ),
      );
    }

    // ----------------------------------------------------------- recharge

    const UNCERTAIN_CREATE_ORDER_CODES = new Set([
      "client_timeout", "not_json", "pay_unreachable", "pay_bad_order", "pay_no_order",
      "pay_pending_order", "pay_in_progress", "pay_order_conflict",
    ]);

    function isUncertainCreateOrderError(error) {
      if (!(error instanceof ApiError)) {
        return error instanceof TypeError && /fetch|network/i.test(String(error.message ?? ""));
      }
      if (isStaleContextError(error) || ["pay_quote_changed", "pay_rejected", "no_pay_center", "host_missing"].includes(error.code)) {
        return false;
      }
      if (UNCERTAIN_CREATE_ORDER_CODES.has(error.code)) return true;
      if (error.status === 408 || error.status >= 500) return true;
      return !error.code && (!error.status || error.status < 400);
    }

    function readOrderNumber(order) {
      const raw = order?.orderNo;
      const number = Number.isSafeInteger(raw) && raw > 0 ? String(raw) : raw;
      if (typeof number !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(number)) return "";
      // Match the server's signed checkout path before letting a receipt open
      // or recover a cashier. Origin checks still run on each navigation.
      const url = order.checkoutUrl || order.url;
      if (url) {
        try {
          const path = new URL(url, "https://checkout.invalid").pathname;
          if (path !== "/checkout/" + number && path !== "/checkout/" + number + "/") return "";
        } catch {
          return "";
        }
      }
      return number;
    }

    function RechargeTab({ state, canRecharge, onRecharge, onRechargeLink, onPoll, onRefresh, onRedeem, onGoModels }) {
      const scope = accountScopeKey(state);
      const viewKey = memoryViewKey(state);
      const blockCheckout = useCallback((error) => {
        statusStore.blockCheckout(viewKey, error.code === "site_changed");
      }, [viewKey]);
      useEffect(() => {
        statusStore.checkoutView = viewKey;
        return () => {
          if (statusStore.checkoutView === viewKey) statusStore.checkoutView = "";
        };
      }, [viewKey]);
      const scopeRef = useRef(scope);
      scopeRef.current = scope;
      const stateRef = useRef(state);
      stateRef.current = state;
      const aliveRef = useRef(true);
      const apiBase = typeof state.apiBase === "string" ? state.apiBase.trim() : "";
      const apiBaseRef = useRef(apiBase);
      apiBaseRef.current = apiBase;
      const payBase = typeof state.payBase === "string" ? state.payBase.trim() : "";
      const payBaseRef = useRef(payBase);
      payBaseRef.current = payBase;

      const [amount, setAmount] = useState(DEFAULT_PRESETS[0]);
      const amountRef = useRef(amount);
      amountRef.current = amount;
      const amountChosen = useRef(false);
      const [custom, setCustom] = useState("");
      const customRef = useRef(custom);
      customRef.current = custom;
      const [order, setOrderState] = useState(() => (rechargeOrderStore.scope === scope ? rechargeOrderStore.order : null));
      const [status, setStatusState] = useState(() => (rechargeOrderStore.scope === scope ? rechargeOrderStore.status : null));
      const [code, setCode] = useState("");

      const startingBalance = parseFiniteNumber(state.profile?.balance);
      const broke = startingBalance !== null && startingBalance < 1;
      const [showRedeem, setShowRedeem] = useState(!canRecharge || broke);
      const [redeeming, setRedeeming] = useState(false);
      const [redeemError, setRedeemError] = useState("");
      const [redeemSuccess, setRedeemSuccess] = useState(null);
      const redeemCycleRef = useRef(0);
      const [settledRefreshingOrder, setSettledRefreshingOrder] = useState("");
      const [opening, setOpening] = useState(false);
      const openingRef = useRef(false);
      const createReqSeqRef = useRef(0);
      const [openingSitePage, setOpeningSitePage] = useState(false);
      const [siteLinkFallback, setSiteLinkFallback] = useState(null);
      const [quoteChanged, setQuoteChanged] = useState(false);
      const [pricingLoading, setPricingLoading] = useState(false);
      const pricingReqSeqRef = useRef(0);
      const [uncertainCreation, setUncertainCreation] = useState(() => rechargeOrderStore.review);
      const [pollError, setPollError] = useState("");
      const [orderGone, setOrderGone] = useState(false);
      const [pollingNow, setPollingNow] = useState(false);
      const currentPoll = useRef(null);
      const linkAction = useRef(null);
      const [now, setNow] = useState(() => Date.now());
      const [live, setLive] = useState(null);
      const timer = useRef(null);
      const expiryVerifiedFor = useRef("");
      const tileRefs = useRef([]);
      const customInputRef = useRef(null);

      useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
      }, []);

      // Enforce user/gateway scope isolation on mount and whenever account or gateway changes.
      useEffect(() => {
        rechargeOrderStore.setScope(scope);
        setOrderState(rechargeOrderStore.order);
        setStatusState(rechargeOrderStore.status);
        setLive(null);
        const review = rechargeOrderStore.review;
        amountChosen.current = Boolean(review);
        setAmount(DEFAULT_PRESETS[0]);
        setCustom(review ? formatYuanCompact(review.amountYuan) : "");
        setCode("");
        setRedeemError("");
        redeemCycleRef.current += 1;
        setRedeemSuccess(null);
        setSettledRefreshingOrder("");
        setPollError("");
        setOrderGone(false);
        setSiteLinkFallback(null);
        setQuoteChanged(false);
        expiryVerifiedFor.current = "";
        currentPoll.current = null;
        linkAction.current = null;
        setPollingNow(false);
        createReqSeqRef.current += 1;
        openingRef.current = false;
        setOpening(false);
        pricingReqSeqRef.current += 1;
        setPricingLoading(false);
        setUncertainCreation(review);
        return rechargeOrderStore.subscribe(() => {
          if (!aliveRef.current || rechargeOrderStore.scope !== scopeRef.current) return;
          setUncertainCreation(rechargeOrderStore.review);
          setOrderState(rechargeOrderStore.order);
          setStatusState(rechargeOrderStore.status);
        });
      }, [scope]);

      const setOrder = useCallback((next, reqScope, reqGen) => {
        const targetScope = reqScope ?? scopeRef.current;
        const tagged = next ? { ...next, _scope: targetScope } : null;
        const applied = rechargeOrderStore.setOrder(tagged, targetScope, reqGen);
        if (applied && aliveRef.current) {
          setOrderState(tagged);
        }
        return applied;
      }, []);

      const setStatus = useCallback((next, reqScope, reqGen, confirmedUnpaid) => {
        const applied = rechargeOrderStore.setStatus(next, reqScope ?? scopeRef.current, reqGen, confirmedUnpaid);
        if (applied && aliveRef.current) {
          setStatusState(next);
        }
        return applied;
      }, []);

      const pollOnce = useCallback(async (orderNo, manual, forLink = false) => {
        if (!orderNo || typeof onPoll !== "function") return null;
        const reqScope = scopeRef.current;
        const reqGen = rechargeOrderStore.generation;
        // A user action must read again, even if a background response is
        // still in transit. Do not let an older reply replace the new result.
        const current = currentPoll.current;
        if (current?.orderNo === orderNo && current.gen === reqGen && (!manual || current.manual)) return null;
        const request = { orderNo, gen: reqGen, manual };
        const valid = () => aliveRef.current && reqScope === scopeRef.current
          && reqGen === rechargeOrderStore.generation && currentPoll.current === request
          && rechargeOrderStore.order?.orderNo === orderNo;
        currentPoll.current = request;
        if (manual) setPollingNow(true);
        try {
          const result = await onPoll(orderNo, forLink);
          if (!valid()) return null;
          if (!["progress", "done", "error"].includes(result?.tone) && !isConfirmedWaiting(result)) {
            throw new ApiError("暂时无法核实支付状态", "invalid_order_status");
          }
          setPollError("");
          setOrderGone(false);
          const orderSettled = isOrderSettled(result);
          const paidDeliveryErr = isOrderPaidDeliveryError(result);
          const serverExpired = isOrderServerExpired(result);
          const cancelled = isOrderCancelled(result);
          const unpaidErr = isOrderFailed(result) && !paidDeliveryErr;
          if (orderSettled) {
            setSettledRefreshingOrder(orderNo);
          }
          setStatus(result, reqScope, reqGen, false);
          if (orderSettled || paidDeliveryErr || unpaidErr || serverExpired || cancelled) {
            if (timer.current) {
              clearInterval(timer.current);
              timer.current = null;
            }
            if (orderSettled) {
              toastStore.clear();
              try {
                await onRefresh?.();
              } finally {
                if (aliveRef.current && reqScope === scopeRef.current) {
                  setSettledRefreshingOrder("");
                }
              }
            }
          }
          return result;
        } catch (e) {
          if (!valid()) return null;
          if (isConfirmedWaiting(rechargeOrderStore.status)) setStatus(null, reqScope, reqGen, false);
          if (isStaleContextError(e)) {
            blockCheckout(e);
            if (timer.current) {
              clearInterval(timer.current);
              timer.current = null;
            }
            return null;
          }
          if (e instanceof ApiError && e.code === "order_gone") {
            setOrderGone(true);
            setPollError("当前 DSH 已无该订单追踪记录（可能因重启或超时）。若已完成支付，请先核对余额或在站点查看，请勿重复付款。");
          } else {
            const detail = e instanceof ApiError && e.code === "client_timeout"
              ? "连接超时"
              : e instanceof ApiError && e.code && !["not_json", "pay_unreachable"].includes(e.code)
                ? sanitizeAlertMessage(e, "暂时查不到订单状态")
                : "连接中断，请稍后再查";
            setPollError(`查询出错（${detail}）。请先核对余额或站点订单，已付款请勿重复支付。`);
          }
          if (timer.current) {
            clearInterval(timer.current);
            timer.current = null;
          }
          return null;
        } finally {
          if (currentPoll.current === request) {
            currentPoll.current = null;
            if (manual && aliveRef.current) setPollingNow(false);
          }
        }
      }, [onPoll, onRefresh, setStatus, blockCheckout]);

      const applyPendingOrder = useCallback((pending, reqScope, reqGen, liveSource) => {
        const orderNo = readOrderNumber(pending);
        if (!pending || orderNo === "") return false;
        const existing = rechargeOrderStore.order;
        const sameOrder = existing && existing.orderNo === orderNo;
        const rawUrl = typeof pending.checkoutUrl === "string" ? pending.checkoutUrl : "";
        const safeUrl = rawUrl !== ""
          ? (validatePayUrl(rawUrl, payBaseRef.current, { requireSameOrigin: true, carriesAccessToken: false }) || "")
          : (sameOrder ? existing.checkoutUrl : "");
        const payable = parseFiniteNumber(pending.payableYuan);
        const recoveredOrder = {
          orderNo,
          checkoutUrl: safeUrl,
          expires: parseFiniteNumber(pending.expires) ?? (sameOrder ? existing.expires : null),
          amountYuan: parseFiniteNumber(pending.amountYuan) ?? (sameOrder ? existing.amountYuan : null),
          payableYuan: payable !== null && payable > 0 ? payable : (sameOrder ? existing.payableYuan ?? null : null),
          estimatedCredit: parseFiniteNumber(pending.estimatedCredit) ?? (sameOrder ? existing.estimatedCredit : null),
          pricingLive: typeof pending.pricingLive === "boolean"
            ? pending.pricingLive
            : (sameOrder ? existing.pricingLive : liveSource === "live"),
          createdAt: sameOrder ? existing.createdAt : undefined,
          opened: sameOrder ? existing.opened : undefined,
          recovered: !sameOrder || existing.recovered === true,
        };
        setNow(Date.now());
        setOrder(recoveredOrder, reqScope, reqGen);
        if (!sameOrder) {
          setStatus(null, reqScope, reqGen, false);
          setPollError("");
          setOrderGone(false);
          const expMs = getOrderExpiresAtMs(recoveredOrder);
          if (expMs !== null && Date.now() >= expMs) {
            expiryVerifiedFor.current = recoveredOrder.orderNo;
          }
          void pollOnce(recoveredOrder.orderNo, false);
        } else if (
          !isOrderPaid(rechargeOrderStore.status)
          && !isOrderFailed(rechargeOrderStore.status)
          && !isOrderServerExpired(rechargeOrderStore.status)
          && !isOrderCancelled(rechargeOrderStore.status)
        ) {
          void pollOnce(recoveredOrder.orderNo, false);
        }
        return true;
      }, [pollOnce, setOrder, setStatus]);

      const loadPricing = useCallback(async () => {
        if (!canRecharge) return null;
        const reqScope = scopeRef.current;
        const reqGen = rechargeOrderStore.generation;
        const reqSeq = pricingReqSeqRef.current + 1;
        pricingReqSeqRef.current = reqSeq;
        setPricingLoading(true);
        try {
          const result = await call("/recharge/pricing", {
            method: "POST",
            body: { ...checkoutFence(stateRef.current), theme: currentTheme() },
          });
          if (
            !aliveRef.current
            || !result
            || reqScope !== scopeRef.current
            || reqGen !== rechargeOrderStore.generation
            || reqSeq !== pricingReqSeqRef.current
          ) {
            return null;
          }
          // An inconsistent receipt is not evidence that no payment exists.
          if (result.pendingOrder && !readOrderNumber(result.pendingOrder)) {
            const blocked = { ...result, pendingUnavailable: true };
            setLive(blocked);
            return blocked;
          }
          setLive(result);

          const liveMin = parseFiniteNumber(result.minYuan);
          const liveMax = parseFiniteNumber(result.maxYuan);
          const effectiveMin = liveMin !== null && liveMin > 0 ? liveMin : null;
          const effectiveMax = liveMax !== null && liveMax > 0 ? liveMax : null;
          const nextPresets = buildPresets(result, effectiveMin, effectiveMax);

          if (nextPresets.length > 0 && !(amountChosen.current === true)) {
            setAmount(nextPresets[0]);
          } else if (amountChosen.current === true && customRef.current.trim() === "") {
            // Preserve user's previously chosen preset even if it disappeared from the updated preset list.
            const prevAmount = amountRef.current;
            const stillPreset = nextPresets.some((p) => Math.abs(p - prevAmount) < 1e-9);
            if (!stillPreset && parseFiniteNumber(prevAmount) !== null) {
              setCustom(formatYuanCompact(prevAmount));
            }
          }

          // Recover any server-reported pendingOrder without auto-opening or borrowing current input amount.
          const pending = result.pendingOrder;
          if (readOrderNumber(pending)) {
            applyPendingOrder(pending, reqScope, reqGen, result.source);
          } else if (
            result.source === "live"
            && result.pendingUnavailable !== true
            && "pendingOrder" in result
            && !result.pendingOrder
            && rechargeOrderStore.order?.orderNo
            && !isOrderPaid(rechargeOrderStore.status)
            && !isOrderInProgress(rechargeOrderStore.status)
            && !isOrderFailed(rechargeOrderStore.status)
          ) {
            void pollOnce(rechargeOrderStore.order.orderNo, false);
          }
          return result;
        } catch (e) {
          if (
            (aliveRef.current || rechargeOrderStore.review)
            && reqScope === scopeRef.current
            && reqGen === rechargeOrderStore.generation
            && reqSeq === pricingReqSeqRef.current
            && isStaleContextError(e)
          ) {
            blockCheckout(e);
          }
          // Fall back to plugin config with explicit estimation label.
          return null;
        } finally {
          if (aliveRef.current && reqSeq === pricingReqSeqRef.current) setPricingLoading(false);
        }
      }, [canRecharge, applyPendingOrder, pollOnce, blockCheckout]);

      const verifyUncertainCreation = useCallback(async (target) => {
        if (!target || (target.checking && !target.submitting) || target.scope !== scopeRef.current
          || target.gen !== rechargeOrderStore.generation || !aliveRef.current) return;
        // Publish the lock synchronously so a second click before render is harmless.
        const attempt = { ...target, submitting: false, checking: true };
        if (!rechargeOrderStore.setReview(attempt, target)) return;
        const result = await loadPricing();
        if (rechargeOrderStore.review !== attempt) return;
        if (!aliveRef.current || target.scope !== scopeRef.current) {
          rechargeOrderStore.setReview({ ...attempt, checking: false, outcome: "interrupted" }, attempt);
          return;
        }
        const number = readOrderNumber(result?.pendingOrder);
        if (number && rechargeOrderStore.order?.orderNo === number) {
          rechargeOrderStore.setReview(null, attempt);
          toastStore.push("已找回原订单，请核对金额");
          return;
        }
        if (result?.pendingUnavailable) {
          rechargeOrderStore.setReview(null, attempt);
          return;
        }
        if (result?.source === "live") {
          const rate = parseFiniteNumber(result.multiplier) ?? parseFiniteNumber(stateRef.current?.rechargeMultiplier);
          const tiers = Array.isArray(result.tiers) ? result.tiers : stateRef.current?.rechargeTiers ?? [];
          if (Math.abs(creditAt(target.amountYuan, tiers, rate > 0 ? rate : 2) - target.quotedCredit) > 1e-6) {
            setQuoteChanged(true);
          }
        }
        rechargeOrderStore.setReview({
          ...attempt,
          checking: false,
          outcome: !result ? "read_failed" : result.source === "live" ? "no_order" : "fallback",
        }, attempt);
      }, [loadPricing]);

      useEffect(() => {
        if (!canRecharge || rechargeOrderStore.review) return undefined;
        void loadPricing();
        return undefined;
      }, [canRecharge, scope, loadPricing]);

      useEffect(() => {
        if (!canRecharge) setShowRedeem(true);
      }, [canRecharge]);

      // Pricing rules: trust live.tiers even when it is an empty array (no discounts).
      const liveMinRaw = parseFiniteNumber(live?.minYuan);
      const liveMaxRaw = parseFiniteNumber(live?.maxYuan);
      const minYuan = liveMinRaw !== null && liveMinRaw > 0 ? liveMinRaw : null;
      const maxYuan = liveMaxRaw !== null && liveMaxRaw > 0 ? liveMaxRaw : null;

      const multCandidate = parseFiniteNumber(live?.multiplier) ?? parseFiniteNumber(state.rechargeMultiplier);
      const baseMultiplier = multCandidate !== null && multCandidate > 0 ? multCandidate : 2;
      const tiers = live !== null && Array.isArray(live.tiers)
        ? live.tiers
        : Array.isArray(state.rechargeTiers) ? state.rechargeTiers : [];
      const PRESETS = buildPresets(live, minYuan, maxYuan);
      const isLivePricing = live?.source === "live";
      const pendingUnavailable = live?.pendingUnavailable === true;

      // Validate selected / typed amount against decimals and site limits.
      const trimmedCustom = custom.trim();
      const value = trimmedCustom !== "" ? parseFiniteNumber(trimmedCustom) : amount;
      let amountError = "";
      if (trimmedCustom !== "") {
        if (/^\d*\.\d{3,}$/.test(trimmedCustom)) {
          amountError = "金额最多保留两位小数，请修改后再试";
        } else if (
          !/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(trimmedCustom)
          || value === null
          || value <= 0
        ) {
          amountError = "请输入大于 0 的人民币金额（最多两位小数）";
        }
      }
      if (amountError === "" && value !== null) {
        if (minYuan !== null && value < minYuan) {
          amountError = `单笔充值最低 ¥${formatYuanCompact(minYuan)}，请调高金额`;
        } else if (maxYuan !== null && value > maxYuan) {
          amountError = `单笔充值最高 ¥${formatYuanCompact(maxYuan)}，请调低金额`;
        } else if (maxYuan === null && value > 100000) {
          amountError = "单笔充值金额不能超过 ¥100000";
        }
      }
      const validAmount = amountError === "" && value !== null && value > 0;
      const credit = validAmount ? creditAt(value, tiers, baseMultiplier) : 0;

      const reachableTiers = tiers
        .map((t) => ({ minYuan: parseFiniteNumber(t?.minYuan), rate: parseFiniteNumber(t?.rate) }))
        .filter((t) => t.minYuan !== null && t.minYuan > 0 && t.rate !== null && t.rate > 0
          && (maxYuan === null || t.minYuan <= maxYuan))
        .sort((a, b) => a.minYuan - b.minYuan);
      const nextTier = validAmount
        ? reachableTiers.find((t) => t.minYuan > value)
        : undefined;
      const firstTier = reachableTiers[0];
      const rateMult = formatMultiplier(state?.rateMultiplier);

      // Guard rendered order/status by current account/gateway scope synchronously so
      // even a single render frame during an account switch never flashes another user's order.
      const activeOrder = order && (order._scope === undefined || order._scope === scope) ? order : null;
      const activeStatus = activeOrder ? status : null;
      const activePollError = activeOrder ? pollError : "";
      const activeUncertain = uncertainCreation
        && !(opening && uncertainCreation.submitting)
        && uncertainCreation.scope === scope
        && uncertainCreation.gen === rechargeOrderStore.generation
        ? uncertainCreation
        : null;
      const safeCheckoutUrl = activeOrder?.checkoutUrl
        ? validatePayUrl(activeOrder.checkoutUrl, payBase, { requireSameOrigin: true, carriesAccessToken: false })
        : null;
      const siteHost = hostLabel(apiBase);
      const canOpenSitePage = typeof onRechargeLink === "function" && Boolean(safeSiteUrl(apiBase));

      // Order lifecycle state.
      useEffect(() => {
        if (!activeOrder) return undefined;
        const tick = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(tick);
      }, [activeOrder]);

      const expiresAtMs = getOrderExpiresAtMs(activeOrder);
      const leftMs = expiresAtMs === null ? null : expiresAtMs - now;
      const timeExpired = leftMs !== null && leftMs <= 0;
      const settled = isOrderSettled(activeStatus);
      const paid = isOrderPaid(activeStatus);
      const paidDeliveryError = isOrderPaidDeliveryError(activeStatus);
      const paidProcessing = paid && !settled && !paidDeliveryError;
      const unconfirmedProgress = isOrderInProgress(activeStatus) && !paid;
      const serverExpired = isOrderServerExpired(activeStatus);
      const cancelled = isOrderCancelled(activeStatus);
      const unpaidFailed = isOrderFailed(activeStatus) && !paidDeliveryError;
      const expiredNeedsCheck = !paid && !settled && !unconfirmedProgress && !unpaidFailed && !cancelled && !serverExpired && timeExpired;
      const activePendingOrder = Boolean(
        activeOrder && activeOrder.orderNo && !settled && !paid && !unconfirmedProgress && !unpaidFailed && !cancelled && !serverExpired && !timeExpired,
      );
      // Block creating a new order while an order is pending, in progress (notified/unknown), paid-processing, paid-delivery-error, or expired-unverified.
      const hasBlockingOrder = Boolean(
        activeOrder && activeOrder.orderNo && (
          paidDeliveryError
          || paidProcessing
          || unconfirmedProgress
          || activePendingOrder
          || expiredNeedsCheck
        ),
      );
      const shouldBackgroundPoll = Boolean(
        (activePendingOrder || paidProcessing || unconfirmedProgress)
        && activePollError === ""
        && activeOrder?.orderNo,
      );

      // When local clock crosses expiry without server confirmation, check status once before unlocking.
      useEffect(() => {
        if (!activeOrder || !activeOrder.orderNo || !expiredNeedsCheck) return;
        if (expiryVerifiedFor.current === activeOrder.orderNo) return;
        expiryVerifiedFor.current = activeOrder.orderNo;
        void pollOnce(activeOrder.orderNo, false);
      }, [activeOrder, expiredNeedsCheck, pollOnce]);

      // Background polling while waiting for payment, confirmation, or settlement.
      useEffect(() => {
        if (!shouldBackgroundPoll || !activeOrder?.orderNo) return undefined;
        timer.current = setInterval(() => {
          void pollOnce(activeOrder.orderNo, false);
        }, 5000);
        return () => { if (timer.current) clearInterval(timer.current); };
      }, [shouldBackgroundPoll, activeOrder, pollOnce]);

      // Never render a signed URL as a live anchor. A different tab may
      // have paid, switched accounts or signed out since the last poll.
      const checkAndUseOrderLink = async (kind, target, prepared) => {
        const initial = kind === "initial";
        const copy = kind === "copy";
        const gen = rechargeOrderStore.generation;
        const current = () => aliveRef.current && scope === scopeRef.current
          && gen === rechargeOrderStore.generation && target === rechargeOrderStore.order
          && viewKey === memoryViewKey(statusStore.state) && !statusStore.changeNotice;
        if (!target || !current() || linkAction.current || currentPoll.current?.manual
          || (!initial && !isConfirmedWaiting(rechargeOrderStore.status))) {
          closeTabQuietly(prepared);
          return;
        }
        const action = {};
        linkAction.current = action;
        const tab = initial ? prepared : (copy ? null : prepareExternalTab());
        let opened = false;
        try {
          const verified = await pollOnce(target.orderNo, true, true);
          if (!current() || linkAction.current !== action || !isConfirmedWaiting(verified)
            || rechargeOrderStore.status !== verified) return;
          const deadline = getOrderExpiresAtMs(target);
          if (deadline !== null && Date.now() >= deadline) {
            setNow(Date.now());
            return;
          }
          const url = payBaseRef.current && readOrderNumber(target)
            && validatePayUrl(target.checkoutUrl, payBaseRef.current, { requireSameOrigin: true });
          if (!url) {
            toastStore.push("无法核实支付链接，请在站点核对原订单，勿重复付款。", "error");
            return;
          }
          if (copy) {
            const ok = await copyPlainText(url);
            if (current()) toastStore.push(ok ? "支付链接已复制，请仅本人使用，勿转发" : "复制失败，请直接点击「打开原支付页」", ok ? "ok" : "error");
          } else {
            opened = navigatePreparedTab(tab, url);
            setOrder({ ...target, opened }, scope, gen);
          }
        } finally {
          if (!opened) closeTabQuietly(tab);
          if (linkAction.current === action) linkAction.current = null;
        }
      };

      const createOrder = async () => {
        if (openingRef.current || opening || !validAmount || hasBlockingOrder || pendingUnavailable || rechargeOrderStore.review) return;
        const reqScope = scopeRef.current;
        const reqGen = rechargeOrderStore.generation;
        const quotedCredit = creditAt(value, tiers, baseMultiplier);
        const submission = { scope: reqScope, gen: reqGen, amountYuan: value, quotedCredit, submitting: true, checking: true };
        if (!rechargeOrderStore.setReview(submission)) return;
        // A previous decline must not appear to be the outcome of this attempt.
        toastStore.clear();
        const reqSeq = createReqSeqRef.current + 1;
        createReqSeqRef.current = reqSeq;
        openingRef.current = true;
        setOpening(true);
        setQuoteChanged(false);
        setSiteLinkFallback(null);
        setPollError("");
        setOrderGone(false);
        const expectedCredit = isLivePricing ? quotedCredit : undefined;
        const estimatedCredit = isLivePricing ? undefined : quotedCredit;
        const tab = prepareExternalTab();
        try {
          const data = await onRecharge(value, expectedCredit, estimatedCredit);
          if (!aliveRef.current || reqScope !== scopeRef.current || reqGen !== rechargeOrderStore.generation) {
            closeTabQuietly(tab);
            return;
          }
          const rawTarget = data.checkoutUrl || data.url || "";
          const safeTarget = rawTarget !== ""
            ? validatePayUrl(rawTarget, payBaseRef.current, { requireSameOrigin: true, carriesAccessToken: false })
            : null;
          if (!data.orderNo) {
            throw new ApiError("未能核实订单号", "pay_bad_order");
          }
          const isReused = data.reused === true || data.existing === true;
          const realAmount = parseFiniteNumber(data.amountYuan) ?? (isReused ? null : value);
          const realPayable = parseFiniteNumber(data.payableYuan);
          const realCredit = parseFiniteNumber(data.estimatedCredit)
            ?? (!isReused && parseFiniteNumber(data.amountYuan) === null ? credit : null);
          setNow(Date.now());
          setStatus(null, reqScope, reqGen, false);
          setOrder({
            orderNo: String(data.orderNo),
            checkoutUrl: safeTarget || "",
            expires: parseFiniteNumber(data.expires),
            amountYuan: realAmount,
            payableYuan: realPayable !== null && realPayable > 0 ? realPayable : null,
            estimatedCredit: realCredit,
            pricingLive: typeof data.pricingLive === "boolean" ? data.pricingLive : isLivePricing,
            createdAt: isReused ? undefined : Date.now(),
            recovered: isReused,
          }, reqScope, reqGen);
          rechargeOrderStore.setReview(null, submission);
          await checkAndUseOrderLink("initial", rechargeOrderStore.order, tab);
        } catch (e) {
          closeTabQuietly(tab);
          if (!aliveRef.current || reqScope !== scopeRef.current || reqGen !== rechargeOrderStore.generation) {
            return;
          }
          if (e instanceof ApiError && e.code === "pay_quote_changed") {
            // Re-read latest pricing, preserve user's selected amount, NEVER auto-retry or alter amount.
            amountChosen.current = true;
            setQuoteChanged(true);
            toastStore.push("报价已变化，请重新确认", "warn");
            void loadPricing();
          } else if (isStaleContextError(e)) {
            blockCheckout(e);
          } else if (e instanceof ApiError && e.code === "no_pay_center") {
            toastStore.push(e.message || "当前站点未配置在线支付站，请使用兑换码", "error");
            setShowRedeem(true);
          } else if (isUncertainCreateOrderError(e)) {
            // Preserve selected amount and perform one read-only pricing/order check; never auto-resubmit or leak raw errors.
            amountChosen.current = true;
            await verifyUncertainCreation(submission);
          } else {
            toastStore.push(e instanceof Error ? e.message : String(e), "error");
          }
        } finally {
          // The original tab might have closed before its reply arrived. Do not
          // reopen a popup or enable another submission in the remounted tab.
          if (rechargeOrderStore.review === submission) {
            rechargeOrderStore.setReview(aliveRef.current ? null : {
              ...submission, submitting: false, checking: false, outcome: "interrupted",
            }, submission);
          }
          if (createReqSeqRef.current === reqSeq) {
            openingRef.current = false;
            if (aliveRef.current) setOpening(false);
          }
        }
      };

      const recheckUncertainOrder = () => {
        const cur = rechargeOrderStore.review;
        if (!cur || cur.checking || pricingLoading) return;
        void verifyUncertainCreation(cur);
      };

      const dismissUncertainCreation = () => {
        if (!uncertainCreation || uncertainCreation.checking || pricingLoading) return;
        if (!rechargeOrderStore.setReview(null, uncertainCreation)) return;
        if (!live) void loadPricing();
        setSiteLinkFallback(null);
      };

      // Normal site web link (validated same-origin with state.apiBase, no credentials, NOT passwordless).
      const openSitePage = async () => {
        if (openingSitePage || !canOpenSitePage) return;
        const reqScope = scopeRef.current;
        const reqGen = rechargeOrderStore.generation;
        const tab = prepareExternalTab();
        setOpeningSitePage(true);
        setSiteLinkFallback(null);
        try {
          const data = await onRechargeLink();
          if (!aliveRef.current || reqScope !== scopeRef.current || reqGen !== rechargeOrderStore.generation) {
            closeTabQuietly(tab);
            return;
          }
          const rawUrl = typeof data?.url === "string" ? data.url : "";
          const destination = data?.destination === "recharge" ? "recharge" : "account";
          const safeUrl = validateSiteLinkUrl(rawUrl, apiBaseRef.current);
          if (safeUrl === null) {
            closeTabQuietly(tab);
            toastStore.push("站点链接校验未通过（域名与当前站点不一致或包含凭据），已阻止打开", "error");
            return;
          }
          const opened = navigatePreparedTab(tab, safeUrl);
          if (!opened) {
            closeTabQuietly(tab);
            setSiteLinkFallback({ url: safeUrl, destination });
            toastStore.push("浏览器拦截了新标签页，请点击下方链接前往并在站点登录同一账号核对", "warn");
          } else {
            toastStore.push("已打开站点页面，请在站点登录同一账号核对");
          }
        } catch (e) {
          closeTabQuietly(tab);
          if (aliveRef.current) {
            if (isStaleContextError(e)) {
              blockCheckout(e);
            } else {
              toastStore.push(e instanceof Error ? e.message : String(e), "error");
            }
          }
        } finally {
          if (aliveRef.current) setOpeningSitePage(false);
        }
      };

      const goModels = () => {
        if (typeof onGoModels === "function") onGoModels();
      };

      const dismissRedeemSuccess = () => {
        redeemCycleRef.current += 1;
        setRedeemSuccess(null);
        setRedeemError("");
        setShowRedeem(!canRecharge);
      };

      const dismissTerminalOrder = () => {
        if (hasBlockingOrder && !orderGone) return;
        if (paidDeliveryError) return;
        rechargeOrderStore.clear();
        setOrderState(null);
        setStatusState(null);
        setSettledRefreshingOrder("");
        setPollError("");
        setOrderGone(false);
        setSiteLinkFallback(null);
      };

      const redeem = async () => {
        const trimmed = code.trim();
        if (!trimmed || redeeming || typeof onRedeem !== "function") return;
        const reqScope = scopeRef.current;
        const reqGen = rechargeOrderStore.generation;
        const cycle = redeemCycleRef.current + 1;
        redeemCycleRef.current = cycle;
        setRedeeming(true);
        setRedeemError("");
        try {
          const result = await onRedeem(trimmed);
          if (!aliveRef.current || reqScope !== scopeRef.current || reqGen !== rechargeOrderStore.generation) {
            return;
          }
          setCode("");
          setRedeemError("");
          toastStore.clear();
          if (canRecharge) setShowRedeem(false);
          const reportedBal = parseFiniteNumber(result?.profile?.balance)
            ?? parseFiniteNumber(result?.result?.new_balance)
            ?? parseFiniteNumber(result?.result?.balance);
          const resType = result?.result?.type;
          const addedRaw = (resType === undefined || resType === "balance")
            ? (parseFiniteNumber(result?.result?.value) ?? parseFiniteNumber(result?.result?.amount))
            : null;
          const added = addedRaw !== null && addedRaw > 0 ? addedRaw : null;
          setRedeemSuccess({
            scope: reqScope,
            balance: reportedBal,
            added,
            refreshed: false,
          });
          await onRefresh?.();
          if (
            !aliveRef.current
            || reqScope !== scopeRef.current
            || reqGen !== rechargeOrderStore.generation
            || cycle !== redeemCycleRef.current
          ) {
            return;
          }
          const refreshedBal = statusStore.state && accountScopeKey(statusStore.state) === reqScope
            ? parseFiniteNumber(statusStore.state?.profile?.balance)
            : null;
          setRedeemSuccess({
            scope: reqScope,
            balance: refreshedBal ?? reportedBal,
            added,
            refreshed: true,
          });
        } catch (e) {
          if (!aliveRef.current || reqScope !== scopeRef.current) return;
          const said = e instanceof Error ? e.message : String(e);
          if (isStaleContextError(e)) {
            blockCheckout(e);
          } else {
            setRedeemError(said);
            toastStore.clear();
          }
        } finally {
          if (aliveRef.current) setRedeeming(false);
        }
      };

      const siteFallbackBar = siteLinkFallback
        ? h("div", { className: "s2a-order-manage" },
            h("span", null, "浏览器拦截了新标签页，可点下方链接前往，并在站点登录同一账号核对"),
            h("div", { className: "s2a-inline-row" },
              h("a", {
                className: "s2a-btn s2a-btn-xs s2a-btn-primary",
                href: siteLinkFallback.url,
                target: "_blank",
                rel: "noopener noreferrer",
                referrerPolicy: "no-referrer",
              },
                h(IconExternal, { size: 12 }),
                siteLinkFallback.destination === "recharge" ? `前往 ${siteHost || "站点"} 充值页` : `前往 ${siteHost || "站点"} 账户页`),
              h(Button, { size: "xs", variant: "ghost", onClick: () => setSiteLinkFallback(null) }, "收起"),
            ),
          )
        : null;

      const redeemBlock = h("div", { className: canRecharge ? "s2a-redeem-box" : "s2a-block" },
        canRecharge
          ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" } },
              h("button", {
                type: "button",
                className: "s2a-link-action",
                style: { display: "inline-flex", alignItems: "center", gap: 6, paddingLeft: 2 },
                "aria-expanded": showRedeem,
                onClick: () => setShowRedeem(!showRedeem),
              },
                h(IconGift, { size: 14 }),
                h("span", null, showRedeem ? "收起兑换码" : "使用兑换码")),
              !showRedeem
                ? h("span", { className: "s2a-rate-note" }, "已有兑换码可直接兑换")
                : null,
            )
          : h("div", { className: "s2a-block-head" },
              h("h4", { className: "s2a-block-title" },
                h(IconGift, { size: 15 }),
                h("span", null, "兑换码充值")),
            ),
        !canRecharge
          ? h("p", { className: "s2a-note" },
              "当前站点未配置在线支付站，可输入兑换码补充额度，或联系站点管理员处理。")
          : null,
        showRedeem
          ? h("div", { className: "s2a-redeem-row" },
              h("div", { style: { flex: 1, minWidth: 0 } },
                h(TextField, {
                  size: "sm",
                  "aria-label": "兑换码",
                  placeholder: "输入兑换码",
                  value: code,
                  onChange: (e) => { setCode(e.target.value); if (redeemError) setRedeemError(""); },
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

      const activeRedeemSuccess = redeemSuccess && redeemSuccess.scope === scope ? redeemSuccess : null;
      const redeemDisplayBalance = activeRedeemSuccess
        ? (activeRedeemSuccess.refreshed
            ? (parseFiniteNumber(state.profile?.balance) ?? activeRedeemSuccess.balance)
            : activeRedeemSuccess.balance)
        : null;

      const redeemSuccessCard = activeRedeemSuccess
        ? h("div", { className: "s2a-order-card", "data-tone": "ok", role: "status" },
            h("div", { className: "s2a-order-head" },
              h("span", { className: "s2a-order-title" },
                h(IconCheckCircle, { size: 15 }),
                h("span", null, "兑换已到账"),
              ),
            ),
            (activeRedeemSuccess.added !== null || redeemDisplayBalance !== null)
              ? h("div", { className: "s2a-order-facts" },
                  activeRedeemSuccess.added !== null
                    ? h("span", { className: "s2a-order-fact" },
                        h("span", null, "本次兑换"),
                        h("span", { className: "s2a-order-fact-val" }, `+${formatQuota(activeRedeemSuccess.added)} 额度`))
                    : null,
                  redeemDisplayBalance !== null
                    ? h("span", { className: "s2a-order-fact" },
                        h("span", null, "当前余额"),
                        h("span", { className: "s2a-order-fact-val s2a-credited-val" }, `${formatQuota(redeemDisplayBalance)} 额度`))
                    : null,
                )
              : null,
            h("div", { className: "s2a-order-guidance" },
              redeemDisplayBalance !== null
                ? `可点下方去选模型切换到当前对话，或在输入框的 ${PROVIDER_ID} 分组选择，选择后 DSH 也会记作新会话默认。`
                : activeRedeemSuccess.refreshed
                  ? `最新余额可在上方刷新确认，可点下方去选模型切换到当前对话，选择后 DSH 也会记作新会话默认。`
                  : `正在同步最新余额，可点下方去选模型查看目录并切换，选择后 DSH 也会记作新会话默认。`),
            h("div", { className: "s2a-order-actions s2a-credited-actions" },
              h(Button, { size: "sm", variant: "primary", onClick: goModels }, "去选模型"),
              h(Button, { size: "sm", variant: "default", onClick: dismissRedeemSuccess }, "继续充值"),
            ),
          )
        : null;

      if (!canRecharge) {
        return h("div", { className: "s2a-pane" }, activeRedeemSuccess ? redeemSuccessCard : redeemBlock);
      }

      const totalTiles = PRESETS.length + 1;
      const customSpanFull = totalTiles === 7;
      const gridCols = totalTiles <= 5
        ? totalTiles
        : (totalTiles === 6 || totalTiles === 7 || totalTiles === 9)
          ? 3
          : totalTiles === 8 ? 4 : null;
      const narrowGrid = totalTiles === 5
        ? "even-custom-span"
        : (totalTiles === 2 || totalTiles === 4 || totalTiles === 8)
          ? "even"
          : totalTiles === 1
            ? "single"
            : "three";

      const checkoutLabelText = isLivePricing
        ? "预估到账额度"
        : "预估到账额度（按插件配置估算）";

      const limitDesc = minYuan !== null && maxYuan !== null
        ? `自定义金额（¥${formatYuanCompact(minYuan)}–${formatYuanCompact(maxYuan)}）`
        : minYuan !== null
          ? `自定义金额（最低 ¥${formatYuanCompact(minYuan)}）`
          : maxYuan !== null
            ? `自定义金额（最高 ¥${formatYuanCompact(maxYuan)}）`
            : "输入自定义金额";

      const orderTone = settled
        ? "ok"
        : (paidDeliveryError || unpaidFailed)
          ? "error"
          : (cancelled || serverExpired || expiredNeedsCheck || activePollError !== "" || activeOrder?.opened === false)
            ? "warn"
            : "info";

      const orderAmountNum = parseFiniteNumber(activeOrder?.amountYuan);
      const orderPayableNum = parseFiniteNumber(activeOrder?.payableYuan);
      const orderCreditNum = parseFiniteNumber(activeOrder?.estimatedCredit);
      const statusBalance = parseFiniteNumber(activeStatus?.profile?.balance);
      const liveBalance = parseFiniteNumber(state.profile?.balance);
      const settledBalance = settled
        ? (settledRefreshingOrder === activeOrder?.orderNo
            ? statusBalance
            : (liveBalance ?? statusBalance))
        : null;

      const isNotifiedProgress = unconfirmedProgress && (
        activeStatus?.notified === true || /支付通知|提交确认/.test(String(activeStatus?.text ?? ""))
      );
      const isUnknownProgress = unconfirmedProgress && !isNotifiedProgress;

      const orderHeading = settled
        ? "充值已到账"
        : paidDeliveryError
          ? "已收款，入账失败"
          : paidProcessing
            ? "已确认收款，正在入账"
            : isNotifiedProgress
              ? "已提交支付通知，待确认到账"
              : isUnknownProgress
                ? "订单状态待确认"
                : unpaidFailed
                  ? (activeStatus?.text || "订单状态异常")
                  : cancelled
                    ? "订单已取消"
                    : serverExpired
                      ? "订单已过期"
                      : expiredNeedsCheck
                        ? "有效期已到，待核对"
                        : activePollError !== ""
                          ? (orderGone ? "订单追踪记录已失效" : "暂无法查询订单状态")
                          : activeOrder?.opened === false
                            ? "支付页弹窗被拦截"
                            : isConfirmedWaiting(activeStatus) ? "待支付" : "正在核对订单";

      const orderMeta = activePendingOrder && activePollError === "" && leftMs !== null
        ? `剩余 ${mmss(leftMs)}`
        : "";

      const orderGuidance = (() => {
        if (settled) return settledBalance !== null
          ? `可点下方去选模型切换到当前对话，或在输入框的 ${PROVIDER_ID} 分组选择，选择后 DSH 也会记作新会话默认。`
          : `余额正在同步，可点下方去选模型查看目录并切换，选择后 DSH 也会记作新会话默认。`;
        if (paidDeliveryError) return "请保留上方订单号，点击「复查状态」或在站点登录同一账号联系客服核对，请勿重复付款。";
        if (activePollError) {
          return (paidProcessing || unconfirmedProgress) && !orderGone
            ? "自动查询已暂停。请稍后手动查询，或回原站核对余额和原单，勿重复支付。"
            : activePollError;
        }
        if (paidProcessing) return "系统正在入账，稍后自动更新余额，请勿重复付款。";
        if (isNotifiedProgress) return "尚未确认到账，系统会继续查单，请勿重复付款。";
        if (isUnknownProgress) return "站点暂未返回明确结果，系统会继续查单，请核对余额或前往站点确认，请勿重复付款。";
        if (unpaidFailed || cancelled || serverExpired) {
          return "若已完成支付，请先刷新余额或在站点登录同一账号核对，请勿重复付款。";
        }
        if (expiredNeedsCheck) return "尚未确认支付结果。若已完成支付，请先查询状态或在站点核对，请勿重复付款。";
        if (!isConfirmedWaiting(activeStatus)) return "请先核对原单状态。已付款请勿重复支付。";
        if (!safeCheckoutUrl) return "无法核实支付链接，请在站点核对原订单，勿重复付款。";
        if (activeOrder?.opened === false) return "请点下方「打开原支付页」或复制链接继续付款。";
        if (activeOrder?.recovered) return "请核对原单号及收银台应付金额。已付款请勿重复支付。";
        return "请在支付页完成付款，到账后会自动更新余额。";
      })();

      // Show original checkout entry ONLY while waiting for initial payment (never after notified/progress/paid/error/expired).
      const showPayEntry = Boolean(activePendingOrder && safeCheckoutUrl && !activePollError
        && !orderGone && isConfirmedWaiting(activeStatus));
      const showOrderCheckBtn = Boolean(hasBlockingOrder && !orderGone);
      const showSiteFootnote = Boolean(
        canOpenSitePage
        && !siteLinkFallback
        && !settled
        && !orderGuidance.includes("登录同一账号"),
      );

      const orderCard = activeOrder
        ? h("div", { className: "s2a-order-card", "data-tone": orderTone, role: "status" },
            h("div", { className: "s2a-order-head" },
              h("span", { className: "s2a-order-title" },
                settled
                  ? h(IconCheckCircle, { size: 15 })
                  : (paidDeliveryError || unpaidFailed || cancelled || serverExpired || expiredNeedsCheck || activePollError || activeOrder?.opened === false)
                    ? h(IconAlert, { size: 15 })
                    : h(IconClock, { size: 15 }),
                h("span", null, orderHeading),
              ),
              orderMeta ? h("span", { className: "s2a-order-meta" }, orderMeta) : null,
            ),

            h("div", { className: "s2a-order-facts" },
              h("span", { className: "s2a-order-fact" },
                h("span", null, "订单号"),
                h("code", { className: "s2a-order-no" }, activeOrder.orderNo)),
              orderAmountNum !== null
                ? h("span", { className: "s2a-order-fact" },
                    h("span", null, "充值金额"),
                    h("span", { className: "s2a-order-fact-val" }, moneyYuan(orderAmountNum)))
                : null,
              orderPayableNum !== null && orderPayableNum > 0
                ? h("span", { className: "s2a-order-fact" },
                    h("span", null, "收银台应付"),
                    h("span", { className: "s2a-order-fact-val" }, moneyYuan(orderPayableNum)))
                : null,
              settled && settledBalance !== null
                ? h("span", { className: "s2a-order-fact" },
                    h("span", null, "当前余额"),
                    h("span", { className: "s2a-order-fact-val s2a-credited-val" }, `${formatQuota(settledBalance)} 额度`))
                : null,
              !settled && orderCreditNum !== null
                ? h("span", { className: "s2a-order-fact" },
                    h("span", null, activeOrder.pricingLive === false ? "预估到账（估算）" : "预估到账"),
                    h("span", { className: "s2a-order-fact-val" }, `${formatQuota(orderCreditNum)} 额度`))
                : null,
              !settled && orderAmountNum === null && (orderPayableNum === null || orderPayableNum <= 0) && orderCreditNum === null
                ? h("span", null, "实付金额与到账额度以收银台为准")
                : null,
            ),

            h("div", { className: "s2a-order-guidance" }, orderGuidance),

            h("div", { className: settled ? "s2a-order-actions s2a-credited-actions" : "s2a-order-actions" },
              settled
                ? [
                    h(Button, { key: "models", size: "sm", variant: "primary", onClick: goModels }, "去选模型"),
                    h(Button, { key: "more", size: "sm", variant: "default", onClick: dismissTerminalOrder }, "继续充值"),
                  ]
                : null,
              showPayEntry
                ? h(Button, { size: "xs", variant: "primary", disabled: pollingNow,
                    onClick: () => checkAndUseOrderLink("open", activeOrder) },
                  h(IconExternal, { size: 12 }), "打开原支付页")
                : null,
              showPayEntry
                ? h(Button, { size: "xs", variant: "default", disabled: pollingNow,
                    onClick: () => checkAndUseOrderLink("copy", activeOrder) },
                    h(IconCopy, { size: 12 }), "复制支付链接")
                : null,
              showOrderCheckBtn
                ? h(Button, {
                    size: "xs",
                    variant: !showPayEntry ? "primary" : "default",
                    disabled: pollingNow,
                    onClick: () => pollOnce(activeOrder.orderNo, true),
                  },
                    h(IconRefresh, { size: 12, spinning: pollingNow }),
                    pollingNow ? "查询中…" : (paidDeliveryError ? "复查状态" : paidProcessing ? "查询入账状态" : "查询状态"))
                : null,
              !showOrderCheckBtn && !settled
                ? h(Button, {
                    size: "xs",
                    variant: "default",
                    onClick: async () => {
                      try {
                        await onRefresh?.();
                        toastStore.push("余额已刷新", "ok");
                      } catch (e) {
                        toastStore.push(e instanceof Error ? e.message : String(e), "error");
                      }
                    },
                  }, "刷新余额")
                : null,
              canOpenSitePage && !settled
                ? h(Button, {
                    size: "xs",
                    variant: showPayEntry ? "ghost" : "default",
                    disabled: openingSitePage,
                    onClick: openSitePage,
                    title: "打开站点网页，需在站点登录同一账号核对订单或联系客服",
                  },
                    h(IconExternal, { size: 12 }),
                    openingSitePage ? "正在打开…" : (paidDeliveryError ? "联系客服 / 站点核对" : "在站点核对"))
                : null,
              orderGone && hasBlockingOrder && !paidDeliveryError
                ? h(Button, { size: "xs", variant: "ghost", onClick: dismissTerminalOrder }, "我已核对，收起记录")
                : null,
              !hasBlockingOrder && !settled
                ? h(Button, { size: "xs", variant: "ghost", onClick: dismissTerminalOrder }, "关闭")
                : null,
            ),

            showSiteFootnote
              ? h("div", { className: "s2a-footnote" }, "请在站点登录原账号。")
              : null,

            siteFallbackBar,
          )
        : null;

      // When an active/pending/progress/paid-delivery-error order exists, show ONLY that original order's status and entry
      // so no new amount can be mixed in. Redeem success never overwrites an unresolved order.
      if (hasBlockingOrder) {
        return h("div", { className: "s2a-pane" },
          orderCard,
          activeRedeemSuccess ? redeemSuccessCard : redeemBlock,
        );
      }

      // Server detected a pending order that cannot be safely recovered: forbid creating new orders.
      if (pendingUnavailable) {
        return h("div", { className: "s2a-pane" },
          orderCard,
          h("div", { className: "s2a-order-card", "data-tone": "warn", role: "status" },
            h("div", { className: "s2a-order-head" },
              h("span", { className: "s2a-order-title" },
                h(IconAlert, { size: 15 }),
                h("span", null, "存在未完成原单，已暂停下新单")),
            ),
            h("div", { className: "s2a-order-guidance" },
              "站点存在待处理原单，当前无法安全恢复链接。请前往站点登录同一账号核对，处理完成后点下方刷新。"),
            h("div", { className: "s2a-order-actions" },
              canOpenSitePage
                ? h(Button, {
                    size: "xs",
                    variant: "primary",
                    disabled: openingSitePage,
                    onClick: openSitePage,
                  }, h(IconExternal, { size: 12 }), openingSitePage ? "正在打开…" : "前往站点核对")
                : null,
              h(Button, {
                size: "xs",
                variant: canOpenSitePage ? "default" : "primary",
                disabled: pricingLoading,
                onClick: () => { void loadPricing(); },
              }, h(IconRefresh, { size: 12, spinning: pricingLoading }), pricingLoading ? "刷新中…" : "刷新原单状态"),
            ),
            siteFallbackBar,
          ),
          activeRedeemSuccess ? redeemSuccessCard : redeemBlock,
        );
      }

      // Order creation result is not yet confirmed: keep the form hidden until the user checks or explicitly returns.
      if (activeUncertain) {
        const uncertainBusy = Boolean(activeUncertain.checking || pricingLoading);
        const uncertainAmountNum = parseFiniteNumber(activeUncertain.amountYuan);
        const uncertainTitle = uncertainBusy ? "正在核对订单" : "订单还没确认";
        const uncertainGuidance = uncertainBusy
          ? "正在查找原订单，请勿重复支付。"
          : activeUncertain.outcome === "no_order"
            ? "暂未查到待支付订单。请先核对站点记录，已付款请勿重复支付。"
            : activeUncertain.outcome === "fallback"
              ? "站点未提供实时订单。请到站点核对，已付款请勿重复支付。"
              : activeUncertain.outcome === "interrupted"
                ? "请先重新核对原订单，已付款请勿重复支付。"
                : "连接中断，请稍后重新核对。已付款请勿重复支付。";
        const showUncertainFootnote = Boolean(canOpenSitePage && !siteLinkFallback);
        return h("div", { className: "s2a-pane" },
          h("div", { className: "s2a-order-card", "data-tone": "warn", role: "status" },
            h("div", { className: "s2a-order-head" },
              h("span", { className: "s2a-order-title" },
                h(IconAlert, { size: 15 }),
                h("span", null, uncertainTitle)),
            ),
            uncertainAmountNum !== null && uncertainAmountNum > 0
              ? h("div", { className: "s2a-order-facts" },
                  h("span", { className: "s2a-order-fact" },
                    h("span", null, "本次提交金额"),
                    h("span", { className: "s2a-order-fact-val" }, moneyYuan(uncertainAmountNum))),
                )
              : null,
            h("div", { className: "s2a-order-guidance" }, uncertainGuidance),
            h("div", { className: "s2a-order-actions" },
              h(Button, {
                size: "xs",
                variant: "primary",
                disabled: uncertainBusy,
                onClick: recheckUncertainOrder,
              },
                h(IconRefresh, { size: 12, spinning: uncertainBusy }),
                uncertainBusy ? "核对中…" : "重新核对订单"),
              canOpenSitePage
                ? h(Button, {
                    size: "xs",
                    variant: "default",
                    disabled: openingSitePage || uncertainBusy,
                    onClick: openSitePage,
                    title: "打开站点网页，需在站点登录同一账号核对订单",
                  },
                    h(IconExternal, { size: 12 }),
                    openingSitePage ? "正在打开…" : "在站点核对")
                : null,
            ),
            showUncertainFootnote
              ? h("div", { className: "s2a-footnote" }, "请在站点登录原账号。")
              : null,
            siteFallbackBar,
            !uncertainBusy
              ? h("div", { className: "s2a-order-manage" },
                  h("div", { className: "s2a-inline-row" },
                    h(Button, {
                      size: "xs",
                      variant: "ghost",
                      onClick: dismissUncertainCreation,
                    }, "确认未支付，返回充值")),
                )
              : null,
          ),
          activeRedeemSuccess ? redeemSuccessCard : redeemBlock,
        );
      }

      // Collapse the new payment form after a confirmed settled order or redeem success
      // so the credited receipt and "去选模型" take primary focus until the user chooses "继续充值".
      if (activeOrder && settled) {
        return h("div", { className: "s2a-pane" },
          orderCard,
        );
      }

      if (activeRedeemSuccess) {
        return h("div", { className: "s2a-pane" },
          orderCard,
          redeemSuccessCard,
        );
      }

      const selectPresetAt = (index, moveFocus) => {
        const clamped = (index + PRESETS.length) % PRESETS.length;
        const preset = PRESETS[clamped];
        amountChosen.current = true;
        setAmount(preset);
        setCustom("");
        setQuoteChanged(false);
        if (moveFocus) tileRefs.current[clamped]?.focus?.();
      };

      const anyPresetSelected = trimmedCustom === "" && PRESETS.some((p) => Math.abs(amount - p) < 1e-9);

      return h("div", { className: "s2a-pane" },
        orderCard,

        quoteChanged
          ? h(Alert, {
              tone: "warn",
              title: "报价已变化，请重新确认",
              onDismiss: () => setQuoteChanged(false),
            }, "支付站实时价格或阶梯已更新，已保留所选金额，请核对最新预估额度后再点「前往支付」。")
          : null,

        h("div", { className: "s2a-rate-bar" },
          h("span", null,
            `充值到账 1 元 = ${formatQuota(baseMultiplier, 2)} 额度`
            + (!isLivePricing ? "（按插件配置估算）" : "")
            + (firstTier
              ? ` · 单笔满 ¥${formatYuanCompact(firstTier.minYuan)} 起按阶梯汇率`
              : "")),
          !isLivePricing
            ? h("span", { className: "s2a-rate-note" }, "未读到实时价格，以收银台为准")
            : null,
        ),

        rateMult
          ? h("div", { className: "s2a-group-rate-tip", role: "note" },
              h(IconInfo, { size: 14 }),
              h("span", null,
                h("strong", { className: "s2a-group-rate-val" }, `消费组倍率 ${rateMult}`),
                "，影响用量扣费，不改变充值到账额度。"),
            )
          : null,

        h("div", {
          className: "s2a-amount-grid",
          role: "radiogroup",
          "aria-label": "充值金额（人民币）",
          "data-layout": gridCols === null ? "wrap" : "row",
          "data-narrow": narrowGrid,
          "data-custom-span": customSpanFull ? "full" : undefined,
          style: gridCols !== null ? { "--s2a-cols": String(gridCols) } : undefined,
        },
          PRESETS.map((preset, idx) => {
            const selected = trimmedCustom === "" && Math.abs(amount - preset) < 1e-9;
            const tabIdx = selected || (!anyPresetSelected && idx === 0) ? 0 : -1;
            return h("button", {
              key: preset,
              ref: (el) => { tileRefs.current[idx] = el; },
              type: "button",
              role: "radio",
              "aria-checked": selected,
              "data-selected": selected ? "true" : "false",
              tabIndex: tabIdx,
              className: "s2a-amount-tile",
              onClick: () => selectPresetAt(idx, false),
              onKeyDown: (e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                  e.preventDefault();
                  selectPresetAt(idx + 1, true);
                } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                  e.preventDefault();
                  selectPresetAt(idx - 1, true);
                }
              },
            },
              h("span", { className: "s2a-amount-main" }, "¥" + formatYuanCompact(preset)),
              h("span", { className: "s2a-amount-sub" }, `约 ${formatQuota(creditAt(preset, tiers, baseMultiplier))} 额度`),
            );
          }),
          h("button", {
            key: "__custom__",
            type: "button",
            "aria-label": "输入自定义充值金额",
            "data-selected": trimmedCustom !== "" ? "true" : "false",
            className: "s2a-amount-tile s2a-amount-custom-tile",
            onClick: () => { customInputRef.current?.focus?.(); },
          },
            h("span", { className: "s2a-amount-main" }, "自定义"),
            h("span", { className: "s2a-amount-sub" },
              trimmedCustom !== ""
                ? (validAmount ? `约 ${formatQuota(credit)} 额度` : "请检查输入")
                : (minYuan !== null && maxYuan !== null
                    ? `¥${formatYuanCompact(minYuan)}–${formatYuanCompact(maxYuan)}`
                    : "自填金额")),
          ),
        ),

        h(TextField, {
          size: "sm",
          inputRef: customInputRef,
          "aria-label": "自定义充值金额（人民币元）",
          placeholder: limitDesc,
          inputMode: "decimal",
          value: custom,
          leading: h("span", { style: { fontWeight: 500 } }, "¥"),
          trailing: h("span", { style: { fontSize: 12, color: "var(--s2a-ink-3)", paddingRight: 4 } }, "CNY"),
          "aria-invalid": amountError !== "",
          hint: amountError !== "" ? amountError : undefined,
          onChange: (e) => {
            amountChosen.current = true;
            setCustom(e.target.value);
            if (quoteChanged) setQuoteChanged(false);
          },
        }),

        h("div", { className: "s2a-checkout-bar" },
          h("div", { className: "s2a-checkout-info" },
            h("div", { className: "s2a-checkout-metrics" },
              h("div", { className: "s2a-checkout-metric" },
                h("span", { className: "s2a-checkout-pay-label" }, "充值金额"),
                h("span", { className: "s2a-checkout-pay-val" }, validAmount ? moneyYuan(value) : "—"),
              ),
              h("div", { className: "s2a-checkout-metric" },
                h("div", { className: "s2a-checkout-label" }, checkoutLabelText),
                h("div", { className: "s2a-checkout-credit" }, validAmount ? `${formatQuota(credit)} 额度` : "—"),
              ),
            ),
            h("div", { className: "s2a-checkout-hint" },
              nextTier !== undefined
                ? `满 ¥${formatYuanCompact(Number(nextTier.minYuan))} 预估约 ${formatQuota(creditAt(Number(nextTier.minYuan), tiers, baseMultiplier))} 额度，实付与到账以收银台为准。`
                : "实付金额（含可能尾差）与到账额度以收银台为准。"),
          ),
          h(Button, {
            variant: "primary",
            onClick: createOrder,
            disabled: !state.loggedIn || !validAmount || opening,
          },
            opening ? "正在创建订单…" : "前往支付",
            !opening ? h(IconExternal, { size: 13 }) : null),
        ),

        redeemBlock,
      );
    }

    // --------------------------------------------------- account & key

    function ProvisionReport({ steps, ready }) {
      if (!Array.isArray(steps)) return null;
      const notable = steps.filter((s) => !s.ok && s.tone !== "warn");
      if (notable.length === 0) return null;
      return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { style: { fontSize: 13, fontWeight: 600, color: "var(--s2a-warn-ink)" } },
          ready === false ? "初始化未完成" : "部分初始化步骤未完成"),
        notable.map((s) =>
          h(Alert, { key: s.id, tone: "error", title: s.label }, asText(s.error) || "失败")),
      );
    }

    function AccountKeyTab({ state, policy, steps, ready, pending, onCreateKey, onReveal, onLogout, onLoadUsage, onRefresh }) {
      const scope = accountScopeKey(state);
      const viewId = readViewId(state);
      const viewKey = memoryViewKey(state);
      const keyIdentity = `${viewKey}|${state?.groupRevision ?? 0}|${state?.hasKey ? "1" : "0"}|${String(state?.keyMasked ?? "")}|${String(state?.keyName ?? "")}`;
      const [binding, setBinding] = useState(null);
      const readGroup = state?.loggedIn === true && state?.hasKey === true && !!viewId;
      const group = readGroup && binding?.identity === keyIdentity ? binding.group : null;
      const groupLabel = group
        ? `${group.id} 组${group.name ? ` · ${group.name}` : ""}${group.mismatch ? " · 与登录配置不同" : ""}`
        : !state?.hasKey ? "未绑定密钥"
          : readGroup && binding?.identity !== keyIdentity ? "核对中…" : "分组未核实，请到站点查看";

      useEffect(() => {
        // Read on tab entry, a key change or a confirmed group change.
        // Ordinary balance polls never enumerate the account's keys.
        if (!readGroup) return;
        let active = true;
        call("/key/group", { viewId, timeoutMs: 5500 }).then((data) => {
          assertMatchedViewId(data, viewId);
          if (data?.catalogChanged === true) statusStore.refreshGroup(viewId);
          if (!active) return;
          const value = data?.group;
          const name = isOfficialPublicBase(state.apiBase)
            && (value?.name === "用户-旧" || value?.name === "-用户-") ? value.name : "";
          setBinding({
            identity: keyIdentity,
            group: Number.isSafeInteger(value?.id) && value.id > 0
              ? { id: value.id, name, mismatch: value.mismatch === true }
              : null,
          });
        }).catch(() => {
          if (active) setBinding({ identity: keyIdentity, group: null });
        });
        return () => { active = false; };
      }, [keyIdentity, readGroup, state?.apiBase, viewId]);

      const scopeRef = useRef(scope);
      scopeRef.current = scope;
      const viewIdRef = useRef(viewId);
      viewIdRef.current = viewId;
      const viewKeyRef = useRef(viewKey);
      viewKeyRef.current = viewKey;
      const identityRef = useRef(keyIdentity);
      identityRef.current = keyIdentity;
      const prevIdentityRef = useRef(keyIdentity);
      const onRevealRef = useRef(onReveal);
      onRevealRef.current = onReveal;
      const aliveRef = useRef(true);
      const scopeGenRef = useRef(0);
      const revealGenRef = useRef(0);
      const usageGenRef = useRef(0);
      const revealInFlightRef = useRef(false);
      const copyInFlightRef = useRef(false);
      const usageHelpBtnRef = useRef(null);

      const [revealedState, setRevealedState] = useState({ key: "", identity: "" });
      const revealed = revealedState.identity === keyIdentity ? revealedState.key : "";
      const [revealing, setRevealing] = useState(false);
      const [copying, setCopying] = useState(false);
      const [copied, setCopied] = useState(false);
      const [confirmingKey, setConfirmingKey] = useState(false);
      const [confirmingLogout, setConfirmingLogout] = useState(false);
      const [usageOpen, setUsageOpen] = useState(false);
      const [usageHelpOpen, setUsageHelpOpen] = useState(false);
      const [burstOnly, setBurstOnly] = useState(false);
      const [usageData, setUsageData] = useState(null);
      const [usageLoading, setUsageLoading] = useState(false);
      const [usageError, setUsageError] = useState("");
      const [usageStale, setUsageStale] = useState(false);
      const hideTimer = useRef(null);
      const copyTimer = useRef(null);

      const hideRevealedOnly = useCallback(() => {
        revealGenRef.current += 1;
        revealInFlightRef.current = false;
        if (hideTimer.current) {
          clearTimeout(hideTimer.current);
          hideTimer.current = null;
        }
        if (aliveRef.current) {
          setRevealedState({ key: "", identity: "" });
          setRevealing(false);
        }
      }, []);

      const clearAllKeyState = useCallback(() => {
        scopeGenRef.current += 1;
        revealGenRef.current += 1;
        revealInFlightRef.current = false;
        copyInFlightRef.current = false;
        if (hideTimer.current) {
          clearTimeout(hideTimer.current);
          hideTimer.current = null;
        }
        if (copyTimer.current) {
          clearTimeout(copyTimer.current);
          copyTimer.current = null;
        }
        if (aliveRef.current) {
          setRevealedState({ key: "", identity: "" });
          setRevealing(false);
          setCopying(false);
          setCopied(false);
        }
      }, []);

      useEffect(() => {
        aliveRef.current = true;
        const onBlur = () => {
          hideRevealedOnly();
        };
        const onPageHide = () => {
          clearAllKeyState();
        };
        const onVisibilityChange = () => {
          if (typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden")) {
            clearAllKeyState();
          }
        };
        const hasWin = typeof window !== "undefined" && typeof window.addEventListener === "function";
        const hasDoc = typeof document !== "undefined" && typeof document.addEventListener === "function";
        if (hasWin) {
          window.addEventListener("blur", onBlur);
          window.addEventListener("pagehide", onPageHide);
        }
        if (hasDoc) {
          document.addEventListener("visibilitychange", onVisibilityChange);
        }
        return () => {
          aliveRef.current = false;
          scopeGenRef.current += 1;
          revealGenRef.current += 1;
          usageGenRef.current += 1;
          revealInFlightRef.current = false;
          copyInFlightRef.current = false;
          if (hideTimer.current) {
            clearTimeout(hideTimer.current);
            hideTimer.current = null;
          }
          if (copyTimer.current) {
            clearTimeout(copyTimer.current);
            copyTimer.current = null;
          }
          if (hasWin) {
            window.removeEventListener("blur", onBlur);
            window.removeEventListener("pagehide", onPageHide);
          }
          if (hasDoc) {
            document.removeEventListener("visibilitychange", onVisibilityChange);
          }
        };
      }, [clearAllKeyState, hideRevealedOnly]);

      // Invalidate any revealed plaintext or in-flight key request whenever account, site, or key metadata changes.
      useEffect(() => {
        if (prevIdentityRef.current === keyIdentity) return;
        prevIdentityRef.current = keyIdentity;
        clearAllKeyState();
      }, [keyIdentity, clearAllKeyState]);

      // Clear confirmation state and account-wide usage history immediately on account, site, or viewId switch.
      useEffect(() => {
        usageGenRef.current += 1;
        setConfirmingKey(false);
        setConfirmingLogout(false);
        setUsageOpen(false);
        setUsageHelpOpen(false);
        setBurstOnly(false);
        setUsageData(null);
        setUsageLoading(false);
        setUsageError("");
        setUsageStale(false);
      }, [viewKey]);

      const fetchUsageHistory = useCallback(async () => {
        const reqScope = scopeRef.current;
        const reqViewId = viewIdRef.current;
        const reqViewKey = viewKeyRef.current;
        const reqGen = ++usageGenRef.current;
        setUsageLoading(true);
        setUsageError("");
        setUsageStale(false);
        setBurstOnly(false);
        setUsageData((prev) => (prev ? { ...prev, recentBurst: null, localRequests: [] } : null));
        try {
          const loader = typeof onLoadUsage === "function"
            ? () => onLoadUsage(reqViewId)
            : () => call("/usage", reqViewId ? { viewId: reqViewId } : undefined);
          const data = await loader();
          if (
            !aliveRef.current
            || reqScope !== scopeRef.current
            || reqViewKey !== viewKeyRef.current
            || reqGen !== usageGenRef.current
          ) {
            return;
          }
          assertMatchedViewId(data, reqViewId);
          const rawItems = Array.isArray(data?.items) ? data.items : [];
          const items = rawItems
            .filter((row) => row && typeof row === "object" && !Array.isArray(row))
            .slice(0, 100);
          const rawTotal = parseFiniteNumber(data?.total);
          const total = rawTotal !== null ? Math.max(0, rawTotal, items.length) : items.length;
          const recentBurst = parseRecentBurst(data?.recentBurst, items);
          const rawLocal = Array.isArray(data?.localRequests) ? data.localRequests : [];
          const localRequests = rawLocal
            .filter((row) => row && typeof row === "object" && !Array.isArray(row))
            .slice(-8);
          setBurstOnly(false);
          setUsageData({ items, total, recentBurst, localRequests, fetchId: reqGen });
        } catch (e) {
          if (
            !aliveRef.current
            || reqScope !== scopeRef.current
            || reqViewKey !== viewKeyRef.current
            || reqGen !== usageGenRef.current
          ) {
            return;
          }
          setBurstOnly(false);
          setUsageData(null);
          const stale = isStaleContextError(e);
          setUsageStale(stale);
          setUsageError(stale ? safeStaleMessage(e) : sanitizeAlertMessage(e, "读取近期用量失败，请稍后重试"));
        } finally {
          if (
            aliveRef.current
            && reqScope === scopeRef.current
            && reqViewKey === viewKeyRef.current
            && reqGen === usageGenRef.current
          ) {
            setUsageLoading(false);
          }
        }
      }, [onLoadUsage]);

      const toggleUsageHistory = () => {
        if (usageOpen) {
          usageGenRef.current += 1;
          setUsageOpen(false);
          setUsageHelpOpen(false);
          setBurstOnly(false);
          setUsageData(null);
          setUsageLoading(false);
          setUsageError("");
          setUsageStale(false);
          return;
        }
        setUsageOpen(true);
        void fetchUsageHistory();
      };

      const toggleReveal = async () => {
        if (revealed) {
          hideRevealedOnly();
          return;
        }
        if (!state.hasKey || pending?.key || revealInFlightRef.current) return;
        const fn = onRevealRef.current;
        if (typeof fn !== "function") return;
        const reqScopeGen = scopeGenRef.current;
        const reqRevealGen = revealGenRef.current;
        const reqIdentity = identityRef.current;
        revealInFlightRef.current = true;
        setRevealing(true);
        try {
          const res = await fn();
          if (
            !aliveRef.current
            || reqScopeGen !== scopeGenRef.current
            || reqRevealGen !== revealGenRef.current
            || reqIdentity !== identityRef.current
            || (typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden"))
          ) {
            return;
          }
          const secret = typeof res?.key === "string" ? res.key : "";
          if (!secret) {
            toastStore.push("未能读取 API 密钥，请稍后重试", "error");
            return;
          }
          setRevealedState({ key: secret, identity: reqIdentity });
          if (hideTimer.current) clearTimeout(hideTimer.current);
          hideTimer.current = setTimeout(() => {
            hideTimer.current = null;
            if (aliveRef.current && revealGenRef.current === reqRevealGen) {
              setRevealedState({ key: "", identity: "" });
            }
          }, 8000);
        } catch (e) {
          if (
            !aliveRef.current
            || reqScopeGen !== scopeGenRef.current
            || reqRevealGen !== revealGenRef.current
            || reqIdentity !== identityRef.current
          ) {
            return;
          }
          toastStore.push(safeRevealErrorMessage(e), "error");
        } finally {
          if (reqScopeGen === scopeGenRef.current && reqRevealGen === revealGenRef.current) {
            revealInFlightRef.current = false;
            if (aliveRef.current) setRevealing(false);
          }
        }
      };

      const copyKey = async () => {
        if (!state.hasKey || pending?.key || copyInFlightRef.current) return;
        const fn = onRevealRef.current;
        if (typeof fn !== "function") return;
        // Direct copy always keeps the screen masked (never exposes plaintext on screen).
        hideRevealedOnly();
        const reqScopeGen = scopeGenRef.current;
        const reqIdentity = identityRef.current;
        copyInFlightRef.current = true;
        setCopying(true);
        try {
          const res = await fn();
          if (
            !aliveRef.current
            || reqScopeGen !== scopeGenRef.current
            || reqIdentity !== identityRef.current
            || (typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden"))
          ) {
            return;
          }
          const secret = typeof res?.key === "string" ? res.key : "";
          if (!secret) {
            toastStore.push("未能读取 API 密钥，请稍后重试", "error");
            return;
          }
          const ok = await copyPlainText(secret);
          if (
            !aliveRef.current
            || reqScopeGen !== scopeGenRef.current
            || reqIdentity !== identityRef.current
          ) {
            return;
          }
          if (copyTimer.current) {
            clearTimeout(copyTimer.current);
            copyTimer.current = null;
          }
          if (ok) {
            setCopied(true);
            copyTimer.current = setTimeout(() => {
              copyTimer.current = null;
              if (aliveRef.current && scopeGenRef.current === reqScopeGen) {
                setCopied(false);
              }
            }, 2000);
            toastStore.push("API 密钥已复制");
          } else {
            setCopied(false);
            toastStore.push("复制失败，请点击眼睛图标手动查看并复制", "error");
          }
        } catch (e) {
          if (
            !aliveRef.current
            || reqScopeGen !== scopeGenRef.current
            || reqIdentity !== identityRef.current
          ) {
            return;
          }
          toastStore.push(safeRevealErrorMessage(e), "error");
        } finally {
          if (reqScopeGen === scopeGenRef.current) {
            copyInFlightRef.current = false;
            if (aliveRef.current) setCopying(false);
          }
        }
      };

      const confirmRebuild = async () => {
        setConfirmingKey(false);
        clearAllKeyState();
        try {
          await onCreateKey();
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        }
      };

      const confirmSignOut = async () => {
        setConfirmingLogout(false);
        clearAllKeyState();
        try {
          await onLogout();
        } catch (e) {
          toastStore.push(e instanceof Error ? e.message : String(e), "error");
        }
      };

      const canRecharge = state.canRecharge !== false;
      const usage = state.usage || {};
      const subs = Array.isArray(state.subscriptions?.subscriptions) ? state.subscriptions.subscriptions : [];
      const todayPick = pickUsageCost(usage, "today");
      const totalPick = pickUsageCost(usage, "total");
      const todayVal = todayPick !== null ? `${formatQuota(todayPick.amount)} 额度` : null;
      const totalVal = totalPick !== null ? `${formatQuota(totalPick.amount)} 额度` : null;
      const reqNum = parseFiniteNumber(usage.total_requests ?? usage.request_count);
      const requests = reqNum !== null ? `${Math.round(reqNum)} 次` : null;
      const hasUsage = Boolean(todayVal || totalVal || requests);
      const rateMult = formatMultiplier(state.rateMultiplier);
      const verText = safeVersionText(state?.version);
      const versionLabel = verText === "未知" ? "" : "v" + verText;
      const activeBurst = !usageLoading && !usageError && usageData?.items?.length > 0
        ? usageData.recentBurst
        : null;
      const localReqs = useMemo(() => (
        !usageLoading && !usageError && Array.isArray(usageData?.localRequests) && usageData.localRequests.length > 0
          ? [...usageData.localRequests].reverse()
          : []
      ), [usageLoading, usageError, usageData]);
      const showingBurstOnly = Boolean(activeBurst && burstOnly);
      const visibleUsageItems = useMemo(() => {
        if (!usageData?.items?.length) return [];
        if (!showingBurstOnly || !activeBurst) return usageData.items;
        return usageData.items.filter((row) => isUsageBurstRow(row, activeBurst.minuteStart));
      }, [usageData, showingBurstOnly, activeBurst]);

      const burstTime = activeBurst ? formatUsageTime(activeBurst.minuteStart) : "";
      const usagePanelId = "sub2api-usage-panel";
      const usageHelpId = "sub2api-usage-help";
      const apiBase = typeof state.apiBase === "string" ? state.apiBase.trim() : "";
      const safeAffiliateUrl = policy?.affiliateEnabled === true && apiBase
        ? safeSiteUrl(`${apiBase.replace(/\/+$/, "")}/affiliate`)
        : null;

      return h("div", { className: "s2a-pane" },
        h("section", { className: "s2a-block", "aria-label": "API 密钥" },
          h("div", { className: "s2a-block-head" },
            h("h4", { className: "s2a-block-title" },
              h(IconKey, { size: 15 }),
              h("span", null, "API 密钥")),
            h("span", { className: "s2a-tag", title: state.keyName || "dsh" }, state.keyName || "dsh"),
          ),
          h("div", {
            className: "s2a-key-row",
            onKeyDown: (e) => {
              if (e.key === "Escape" && revealed) {
                e.preventDefault();
                hideRevealedOnly();
              }
            },
          },
            h("code", {
              className: "s2a-key-code",
              "data-empty": !state.hasKey ? "true" : undefined,
              "data-revealed": revealed ? "true" : undefined,
            }, revealed || state.keyMasked || "尚未创建密钥"),
            h("div", { className: "s2a-key-actions" },
              h(Button, {
                size: "sm",
                className: "s2a-key-eye-btn",
                onClick: toggleReveal,
                disabled: !state.hasKey || pending?.key || revealing,
                "aria-label": revealed ? "隐藏 API 密钥" : "显示 API 密钥",
                "aria-pressed": Boolean(revealed),
                title: revealed ? "隐藏 API 密钥" : "显示 API 密钥",
              }, h(IconEye, { size: 15, open: Boolean(revealed) })),
              h(Button, {
                size: "sm",
                className: "s2a-key-copy-btn",
                onClick: copyKey,
                disabled: !state.hasKey || pending?.key || copying,
                "aria-label": "复制 API 密钥",
              },
                copied ? h(IconCheck, { size: 13 }) : h(IconCopy, { size: 13 }),
                copied ? "已复制" : (copying ? "复制中…" : "复制")),
              state.hasKey
                ? h(Button, {
                    size: "sm",
                    className: "s2a-key-manage-btn",
                    variant: confirmingKey ? "danger" : "default",
                    onClick: () => setConfirmingKey((v) => !v),
                    disabled: pending?.key,
                  }, pending?.key ? "处理中…" : "重建")
                : h(Button, {
                    size: "sm",
                    className: "s2a-key-manage-btn",
                    variant: "primary",
                    onClick: async () => {
                      clearAllKeyState();
                      try { await onCreateKey(); } catch (e) { toastStore.push(e instanceof Error ? e.message : String(e), "error"); }
                    },
                    disabled: pending?.key,
                  }, pending?.key ? "创建中…" : "创建密钥"),
            ),
          ),
          confirmingKey
            ? h(Alert, {
                tone: "warn",
                title: "确认轮换 API 密钥？",
              },
                h("div", null, "同组重建会尝试作废本插件管理的旧密钥，其他设备可能断开。跨组会保留原组密钥，模型和价格可能变化。只想找模型时，请取消并先核对分组。"),
                h("div", { className: "s2a-alert-actions" },
                  h(Button, { size: "xs", variant: "danger", onClick: confirmRebuild, disabled: pending?.key }, "确认重建"),
                  h(Button, { size: "xs", variant: "ghost", onClick: () => setConfirmingKey(false) }, "取消"),
                ),
              )
            : h("p", { className: "s2a-note" },
                revealed
                  ? "明文已临时显示，8 秒后或切换窗口时自动隐藏。"
                  : state.hasKey
                    ? "凭据保存在 DSH 凭据库，默认仅显示掩码，点击复制不会在屏幕展开明文。"
                    : "当前缺少可用密钥，点击「创建密钥」将在网关生成专用密钥并保存到 DSH 凭据库。"),
        ),

        h("section", { className: "s2a-block", "aria-label": "用量与订阅" },
          h("div", { className: "s2a-block-head" },
            h("h4", { className: "s2a-block-title" }, "用量与订阅"),
          ),
          hasUsage
            ? h("div", { className: "s2a-stats-grid" },
                h("div", { className: "s2a-stat-cell" },
                  h("span", { className: "s2a-stat-label" }, todayPick?.isBase ? "今日基础用量" : "今日实扣"),
                  h("span", {
                    className: "s2a-stat-val",
                    title: todayVal === null ? "站点未返回今日用量" : todayVal,
                  }, todayVal ?? "—"),
                ),
                h("div", { className: "s2a-stat-cell" },
                  h("span", { className: "s2a-stat-label" }, totalPick?.isBase ? "累计基础用量" : "累计实扣"),
                  h("span", { className: "s2a-stat-val", title: totalVal ?? undefined }, totalVal ?? "—"),
                ),
                h("div", { className: "s2a-stat-cell" },
                  h("span", { className: "s2a-stat-label" }, "请求次数"),
                  h("span", { className: "s2a-stat-val" }, requests ?? "—"),
                ),
              )
            : null,
          h("p", { className: "s2a-note" },
            rateMult
              ? `消费组倍率 ${rateMult}，影响对话扣费（与充值汇率不同）。余额与消耗均为站点额度（非现金），以站点结算为准。`
              : "余额与消耗均为站点额度（非现金），实际扣费以站点结算为准。"),
          subs.length > 0
            ? h("div", { className: "s2a-sub-list" },
                subs.map((entry, idx) =>
                  h("div", { key: idx, className: "s2a-sub-item" },
                    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "4px 8px" } },
                      h("span", { style: { fontSize: 13.5, fontWeight: 500, minWidth: 0, overflowWrap: "anywhere" } }, entry.group_name || "订阅套餐"),
                      entry.days_remaining !== null && entry.days_remaining !== undefined
                        ? h("span", { className: "s2a-tag" }, `剩余 ${entry.days_remaining} 天`)
                        : null,
                    ),
                    h(Bar, { label: "日额度", value: entry.daily_progress }),
                    h(Bar, { label: "周额度", value: entry.weekly_progress }),
                    h(Bar, { label: "月额度", value: entry.monthly_progress }),
                  )))
            : null,

          h("div", { className: "s2a-usage-bar" },
            h("button", {
              type: "button",
              className: "s2a-usage-toggle",
              "aria-expanded": usageOpen,
              "aria-controls": usagePanelId,
              onClick: toggleUsageHistory,
            },
              h("span", { className: "s2a-usage-toggle-left" },
                usageOpen ? h(IconChevronDown, { size: 14 }) : h(IconChevronRight, { size: 14 }),
                h("span", null, "近期用量"),
                usageData
                  ? h("span", { className: "s2a-usage-count" },
                      showingBurstOnly
                        ? `已筛 ${visibleUsageItems.length} 条 · 本页 ${usageData.items.length} / ${Math.round(usageData.total)} 条`
                        : `近 ${usageData.items.length} / ${Math.round(usageData.total)} 条`)
                  : null),
            ),
            h("div", { className: "s2a-usage-bar-actions" },
              usageOpen
                ? h("button", {
                    type: "button",
                    className: "s2a-link-action",
                    disabled: usageLoading,
                    onClick: () => { void fetchUsageHistory(); },
                  }, usageLoading ? "读取中…" : "刷新")
                : h("span", { className: "s2a-usage-toggle-meta" }, "展开明细"),
            ),
          ),

          usageOpen
            ? h("div", { id: usagePanelId, className: "s2a-usage-panel" },
                usageError
                  ? h(Alert, {
                      tone: usageStale ? "warn" : "error",
                      title: usageStale ? "账号或站点已切换" : "读取近期用量失败",
                      action: usageStale
                        ? h(Button, {
                            size: "xs",
                            variant: "primary",
                            onClick: () => {
                              if (typeof onRefresh === "function") void onRefresh();
                              else void statusStore.refresh();
                            },
                          }, "刷新面板")
                        : h(Button, { size: "xs", variant: "default", disabled: usageLoading, onClick: () => { void fetchUsageHistory(); } }, "重试"),
                    }, usageError)
                  : null,
                h("div", {
                  className: "s2a-usage-guide",
                  "data-burst": activeBurst ? "true" : undefined,
                  onKeyDown: (e) => {
                    if (e.key === "Escape" && usageHelpOpen) {
                      e.preventDefault();
                      setUsageHelpOpen(false);
                      if (usageHelpBtnRef.current) usageHelpBtnRef.current.focus();
                    }
                  },
                },
                  activeBurst
                    ? h("div", { className: "s2a-usage-burst", role: "note", "aria-label": "本页同分钟非流式记录提醒" },
                        h("div", { className: "s2a-usage-burst-body" },
                          h(IconInfo, { size: 14 }),
                          h("span", null,
                            h("strong", { className: "s2a-usage-burst-num" }, burstTime),
                            " 这一分钟内有 ",
                            h("strong", { className: "s2a-usage-burst-num" }, `${activeBurst.modelCount} 个模型`),
                            "、",
                            h("strong", { className: "s2a-usage-burst-num" }, `${activeBurst.recordCount} 条`),
                            "非流式记录（仅限本页，不含流式），无法确定调用来源。"),
                        ),
                        h("div", { className: "s2a-usage-burst-actions" },
                          h("button", {
                            type: "button",
                            className: "s2a-usage-filter-btn",
                            "aria-pressed": showingBurstOnly,
                            title: showingBurstOnly ? "恢复显示本页全部记录" : "只看本页该分钟内的非流式记录",
                            onClick: () => setBurstOnly((v) => !v),
                          }, showingBurstOnly ? "显示全部" : "只看这一分钟"),
                          h("button", {
                            ref: usageHelpBtnRef,
                            type: "button",
                            className: "s2a-usage-guide-btn",
                            "aria-expanded": usageHelpOpen,
                            "aria-controls": usageHelpId,
                            "aria-label": usageHelpOpen ? "收起核对扣费说明" : "展开核对扣费与排查说明",
                            onClick: () => setUsageHelpOpen((v) => !v),
                          },
                            h("span", null, usageHelpOpen ? "收起说明" : "核对扣费"),
                            usageHelpOpen ? h(IconChevronDown, { size: 12 }) : h(IconChevronRight, { size: 12 })),
                        ),
                      )
                    : h("div", { className: "s2a-usage-guide-row" },
                        h("span", { className: "s2a-usage-scope" }, "含当前账号各客户端记录"),
                        h("button", {
                          ref: usageHelpBtnRef,
                          type: "button",
                          className: "s2a-usage-guide-btn",
                          "aria-expanded": usageHelpOpen,
                          "aria-controls": usageHelpId,
                          "aria-label": usageHelpOpen ? "收起核对扣费说明" : "展开核对扣费与排查说明",
                          onClick: () => setUsageHelpOpen((v) => !v),
                        },
                          h(IconInfo, { size: 13 }),
                          h("span", null, usageHelpOpen ? "收起说明" : "核对扣费"),
                          usageHelpOpen ? h(IconChevronDown, { size: 12 }) : h(IconChevronRight, { size: 12 })),
                      ),
                  usageHelpOpen
                    ? h("div", {
                        id: usageHelpId,
                        className: "s2a-usage-help",
                        role: "region",
                        "aria-label": "核对扣费说明",
                      },
                        h("ul", { className: "s2a-usage-help-list" },
                          h("li", null,
                            h("strong", null, "先核对明细与版本"),
                            ` 先比对本页明细与其他客户端记录，无需再发测试请求。${SECTION_LABEL} 从 0.16.90 起已移除可能计费的模型自动测试，本机当前版本为 ${versionLabel || "未知版本"}。如其他设备仍在运行旧版后台 DSH，请先关闭并升级重启后再核对。`),
                          h("li", null,
                            h("strong", null, "费用怎么算"),
                            " 明细优先显示站点实扣，未返回实扣时标为基础价或 —。未确定或部分缺失的数据不会按 0 计，0.00 仅表示正常零值，最终以站点结算为准。"),
                          h("li", null,
                            h("strong", null, "非流式与多笔记录"),
                            " 同步目录与诊断都不调用模型。「非流式」只是返回方式，不代表自动测试。调用工具本身不直接计费，但工具返回后模型继续回答、上下文压缩或手动启用模型生成标题，都可能产生多笔记录。"),
                          h("li", null,
                            h("strong", null, "核对时注意隐私"),
                            " 如需找支持核对，请提供本地时间与时区、模型、金额和当前插件版本，切勿发送令牌、密钥、密码或对话原文。"),
                        ),
                      )
                    : null,
                ),
                localReqs.length > 0
                  ? h("details", { key: `${viewKey}:${usageData.fetchId}`, className: "s2a-local-reqs" },
                      h("summary", { className: "s2a-local-reqs-summary" },
                        h("span", { className: "s2a-local-reqs-title" }, `本机请求（${localReqs.length}）`),
                      ),
                      h("div", { className: "s2a-local-reqs-body" },
                        h("p", { className: "s2a-local-reqs-note" },
                          "仅记录本次 DSH 运行内当前账号最近最多 8 次已结束的尝试，可按时间与模型对照站点明细。尝试次数不等同扣费笔数，重启或切换账号后会清空。"),
                        h("ul", { className: "s2a-local-reqs-list", "aria-label": "本机近期请求尝试" },
                          localReqs.map((row, idx) => {
                            const purposeKey = typeof row.purpose === "string" ? row.purpose : "";
                            const outcomeKey = typeof row.outcome === "string" ? row.outcome : "";
                            const purposeLabel = Object.prototype.hasOwnProperty.call(LOCAL_REQ_PURPOSE, purposeKey)
                              ? LOCAL_REQ_PURPOSE[purposeKey]
                              : "其他";
                            const outcomeLabel = Object.prototype.hasOwnProperty.call(LOCAL_REQ_OUTCOME, outcomeKey)
                              ? LOCAL_REQ_OUTCOME[outcomeKey]
                              : "其他";
                            const retryNum = parseFiniteNumber(row.retries);
                            const retryLabel = retryNum !== null && retryNum > 0 ? `第 ${Math.round(retryNum)} 次重试` : "";
                            return h("li", {
                              key: `${row.startedAt ?? ""}-${row.model ?? ""}-${idx}`,
                              className: "s2a-usage-row",
                            },
                              h("div", { className: "s2a-usage-top" },
                                h("span", { className: "s2a-usage-model", title: row.model || undefined }, row.model || "未知模型"),
                                h("span", { className: "s2a-usage-meta-text" }, outcomeLabel),
                              ),
                              h("div", { className: "s2a-usage-bot" },
                                h("span", null, formatLocalReqTime(row.startedAt)),
                                h("span", { className: "s2a-usage-tags" },
                                  h("span", { className: "s2a-usage-meta-text" }, purposeLabel),
                                  retryLabel ? h("span", { className: "s2a-usage-meta-text" }, retryLabel) : null,
                                ),
                              ),
                            );
                          })),
                      ),
                    )
                  : null,
                usageLoading && usageData === null
                  ? h("p", { className: "s2a-note", role: "status" }, "正在读取近期用量…")
                  : null,
                usageData !== null && usageData.items.length === 0
                  ? h("p", { className: "s2a-note" }, "暂无近期用量记录。")
                  : null,
                usageData !== null && usageData.items.length > 0
                  // Remount the scroller so an unfinished PageDown on the previous list cannot move the new one.
                  ? h("div", { key: showingBurstOnly ? "minute" : "page", className: "s2a-usage-list", role: "list", tabIndex: 0, "aria-label": "近期用量明细" },
                      visibleUsageItems.map((item, idx) => {
                        const actual = parseFiniteNumber(item?.actualCost);
                        const base = parseFiniteNumber(item?.baseCost);
                        const costText = actual !== null
                          ? `${formatQuota(actual)} 额度`
                          : base !== null
                            ? `${formatQuota(base)} 额度（基础）`
                            : "—";
                        const rowMult = formatMultiplier(item?.multiplier);
                        return h("div", { key: `${item?.createdAt ?? ""}-${item?.model ?? ""}-${idx}`, className: "s2a-usage-row", role: "listitem" },
                          h("div", { className: "s2a-usage-top" },
                            h("span", { className: "s2a-usage-model", title: item?.model || undefined }, item?.model || "未知模型"),
                            h("span", { className: "s2a-usage-cost" }, costText),
                          ),
                          h("div", { className: "s2a-usage-bot" },
                            h("span", null, formatUsageTime(item?.createdAt)),
                            h("span", null, `输入 ${formatTokens(item?.inputTokens)} · 输出 ${formatTokens(item?.outputTokens)}`),
                            h("span", { className: "s2a-usage-tags" },
                              rowMult ? h("span", { className: "s2a-usage-meta-text" }, rowMult) : null,
                              typeof item?.stream === "boolean"
                                ? h("span", { className: "s2a-usage-meta-text" }, item.stream ? "流式" : "非流式")
                                : null,
                            ),
                          ),
                        );
                      }))
                  : null,
              )
            : null,
        ),

        h(ProvisionReport, { steps, ready }),

        h("section", { className: "s2a-block", "aria-label": "账户连接" },
          h("div", { className: "s2a-kv-list" },
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "当前账号"),
              h("span", { className: "s2a-kv-v", title: state.email || undefined }, state.email || "已登录"),
            ),
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "中转网关"),
              h("code", { className: "s2a-kv-v", style: { fontFamily: "var(--s2a-code)", fontSize: 12.5 }, title: state.apiBase || undefined },
                state.apiBase || "—"),
            ),
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "密钥分组"),
              h("code", { className: "s2a-kv-v", style: { fontFamily: "var(--s2a-code)", fontSize: 12.5 } }, groupLabel),
            ),
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "会话标题"),
              h("span", { className: "s2a-kv-v" },
                state.billableSessionTitles === true
                  ? "使用模型生成（按站点规则计费）"
                  : state.billableSessionTitles === false
                    ? "本地生成（未启用模型标题）"
                    : "以当前配置为准"),
            ),
            h("div", { className: "s2a-kv" },
              h("span", { className: "s2a-kv-k" }, "额度补充方式"),
              h("span", { className: "s2a-kv-v" }, canRecharge ? "在线支付 / 兑换码" : "仅兑换码（未配置在线支付站）"),
            ),
            safeAffiliateUrl
              ? h("div", { className: "s2a-kv" },
                  h("span", { className: "s2a-kv-k" }, "邀请管理"),
                  h("a", {
                    className: "s2a-link-action",
                    href: safeAffiliateUrl,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    referrerPolicy: "no-referrer",
                  }, "前往站点管理邀请"),
                )
              : null,
          ),

          confirmingLogout
            ? h(Alert, { tone: "warn", title: "确认退出并切换账号？" },
                h("div", null, "退出将清空本 DSH profile 的会话与密钥缓存，不会删除站点密钥，也不影响余额与其他设备。"),
                h("div", { className: "s2a-alert-actions" },
                  h(Button, { size: "xs", variant: "danger", onClick: confirmSignOut, disabled: pending?.logout },
                    pending?.logout ? "正在退出…" : "确认退出"),
                  h(Button, { size: "xs", variant: "ghost", onClick: () => setConfirmingLogout(false) }, "取消"),
                ),
              )
            : h("div", { className: "s2a-block-foot" },
                h("span", { className: "s2a-note" }, "如需换号登录或切换凭据，可先退出当前账号。"),
                h(Button, {
                  size: "sm",
                  variant: "danger-ghost",
                  onClick: () => setConfirmingLogout(true),
                  disabled: pending?.logout,
                },
                  h(IconLogOut, { size: 14 }),
                  pending?.logout ? "正在退出…" : "退出 / 切换账号"),
              ),
        ),
      );
    }

    // ---------------------------------------------------------- diagnose

    const DEFAULT_DIAG_ITEMS = [
      { id: "login", label: "登录状态", detail: "检查当前 DSH 会话记录" },
      { id: "token", label: "访问令牌", detail: "校验网关访问令牌是否有效" },
      { id: "key", label: "API 密钥", detail: "检查 DSH 凭据库中的专用密钥" },
      { id: "profile", label: "账号资料", detail: "读取上游账号信息" },
      { id: "balance", label: "余额", detail: "确认账户余额状态" },
      { id: "group", label: "密钥分组", detail: "核对当前密钥所属分组和登录配置" },
      { id: "catalog", label: "模型目录", detail: "仅读取上游 /v1/models 模型目录" },
    ];

    function DiagnoseTab({ state, canRecharge, onDiagnose, onGoTab, onLogout, onRefresh }) {
      const viewId = readViewId(state);
      const viewKey = memoryViewKey(state);
      const viewIdRef = useRef(viewId);
      viewIdRef.current = viewId;
      const viewKeyRef = useRef(viewKey);
      viewKeyRef.current = viewKey;
      const aliveRef = useRef(true);
      const diagGenRef = useRef(0);
      const copyGenRef = useRef(0);
      const copyTimerRef = useRef(null);

      const [resultState, setResultState] = useState({ key: "", data: null });
      const result = resultState.key === viewKey ? resultState.data : null;
      const [diagError, setDiagError] = useState("");
      const [diagStale, setDiagStale] = useState(false);
      const [busy, setBusy] = useState(false);
      const [copiedKey, setCopiedKey] = useState("");
      const copied = copiedKey === viewKey;
      const [fallbackKey, setFallbackKey] = useState("");
      const showFallback = fallbackKey === viewKey;

      useEffect(() => {
        aliveRef.current = true;
        return () => {
          aliveRef.current = false;
          diagGenRef.current += 1;
          copyGenRef.current += 1;
          if (copyTimerRef.current) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
          }
        };
      }, []);

      useEffect(() => {
        diagGenRef.current += 1;
        copyGenRef.current += 1;
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
        setResultState({ key: "", data: null });
        setDiagError("");
        setDiagStale(false);
        setBusy(false);
        setCopiedKey("");
        setFallbackKey("");
      }, [viewKey]);

      const run = async () => {
        const reqViewId = viewIdRef.current;
        const reqViewKey = viewKeyRef.current;
        const reqGen = ++diagGenRef.current;
        copyGenRef.current += 1;
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
        setBusy(true);
        setDiagError("");
        setDiagStale(false);
        setCopiedKey("");
        setFallbackKey("");
        try {
          const data = await onDiagnose(reqViewId);
          if (!aliveRef.current || reqViewKey !== viewKeyRef.current || reqGen !== diagGenRef.current) return;
          assertMatchedViewId(data, reqViewId);
          setResultState({ key: reqViewKey, data });
        } catch (e) {
          if (!aliveRef.current || reqViewKey !== viewKeyRef.current || reqGen !== diagGenRef.current) return;
          setResultState({ key: "", data: null });
          const stale = isStaleContextError(e);
          setDiagStale(stale);
          const msg = stale ? safeStaleMessage(e) : sanitizeAlertMessage(e, "诊断未能完成，请稍后重试");
          setDiagError(msg);
          toastStore.push(msg, "error");
        } finally {
          if (aliveRef.current && reqViewKey === viewKeyRef.current && reqGen === diagGenRef.current) {
            setBusy(false);
          }
        }
      };

      const buildSummaryText = () => {
        if (!result || !Array.isArray(result.checks)) return "";
        return [
          `${SECTION_LABEL} 诊断摘要（不含密钥）`,
          ...buildSafeSummaryLines(state, result),
        ].join("\n");
      };

      const copyReport = async () => {
        const payload = buildSummaryText();
        if (payload === "") return;
        const reqViewKey = viewKeyRef.current;
        const reqCopyGen = ++copyGenRef.current;
        const ok = await copyPlainText(payload);
        if (!aliveRef.current || reqViewKey !== viewKeyRef.current || reqCopyGen !== copyGenRef.current) return;
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
        if (ok) {
          setFallbackKey("");
          setCopiedKey(reqViewKey);
          copyTimerRef.current = setTimeout(() => {
            copyTimerRef.current = null;
            if (aliveRef.current && copyGenRef.current === reqCopyGen) setCopiedKey("");
          }, 2000);
          toastStore.push("已复制诊断摘要（不含密钥）");
        } else {
          setCopiedKey("");
          setFallbackKey(reqViewKey);
          toastStore.push("自动复制失败，可手动选中下方摘要复制", "error");
        }
      };

      const fixActionFor = (check) => {
        if (check.ok) return null;
        if (check.id === "balance") {
          if (isUnknownBalanceCheck(check)) {
            return h(Button, { size: "xs", variant: "default", disabled: busy, onClick: run }, "重新诊断");
          }
          const balMatch = /-?\d+(?:\.\d+)?/.exec(String(check.detail ?? ""));
          const detailBalance = balMatch ? parseFiniteNumber(balMatch[0]) : null;
          const stateBalance = parseFiniteNumber(state?.profile?.balance);
          const isNegative = detailBalance !== null ? detailBalance < 0 : (stateBalance !== null && stateBalance < 0);
          if (typeof onGoTab !== "function") return null;
          if (isNegative) {
            return h(Button, { size: "xs", variant: "default", onClick: () => onGoTab("account") }, "核对用量");
          }
          return h(Button, { size: "xs", variant: "default", onClick: () => onGoTab("recharge") },
            canRecharge ? "充值或兑换码" : "使用兑换码");
        }
        if (typeof onGoTab !== "function") return null;
        if (check.id === "key" || check.id === "group") {
          return h(Button, { size: "xs", variant: "default", onClick: () => onGoTab("account") },
            check.id === "group" ? "核对分组" : "管理密钥");
        }
        if (check.id === "catalog") {
          return h(Button, { size: "xs", variant: "default", onClick: () => onGoTab("models") }, "查看目录");
        }
        if ((check.id === "token" || check.id === "login") && typeof onLogout === "function") {
          return h(Button, { size: "xs", variant: "default", onClick: onLogout }, "重新登录");
        }
        return null;
      };

      const rows = result && Array.isArray(result.checks) ? result.checks : null;

      return h("div", { className: "s2a-pane" },
        h("div", { className: "s2a-toolbar", style: { justifyContent: "space-between" } },
          h("span", { style: { fontSize: 13, color: "var(--s2a-ink-2)", flex: "1 1 200px" } },
            state.billableSessionTitles === true
              ? "同步目录与诊断均不调用模型，实际对话、模型生成标题及上下文压缩按站点计费。"
              : state.billableSessionTitles === false
                ? "同步目录与诊断均不调用模型，未启用模型标题时本地生成，实际对话与上下文压缩按站点计费。"
                : "同步目录与诊断均不调用模型，实际对话、上下文压缩及已启用的模型标题按站点计费。"),
          h("div", { className: "s2a-inline-row" },
            rows
              ? h(Button, {
                  size: "sm",
                  variant: "ghost",
                  onClick: copyReport,
                  title: "仅复制精简诊断摘要，不含账号、密钥、余额与明细",
                },
                  copied ? h(IconCheck, { size: 13 }) : h(IconCopy, { size: 13 }),
                  copied ? "已复制" : "复制报告")
              : null,
            h(Button, {
              size: "sm",
              variant: result ? "default" : "primary",
              onClick: run,
              disabled: busy || !state.loggedIn,
            },
              h(IconRefresh, { size: 13, spinning: busy }),
              busy ? "诊断中…" : result ? "重新诊断" : "运行诊断"),
          ),
        ),

        diagError
          ? h(Alert, {
              tone: diagStale ? "warn" : "error",
              title: diagStale ? "账号或站点已切换" : "诊断未能完成",
              action: diagStale
                ? h(Button, {
                    size: "xs",
                    variant: "primary",
                    onClick: () => {
                      if (typeof onRefresh === "function") void onRefresh();
                      else void statusStore.refresh();
                    },
                  }, "刷新面板")
                : h(Button, { size: "xs", variant: "default", onClick: run, disabled: busy }, "重试"),
            }, diagError)
          : null,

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
                  }, check.detail ?? (check.ok ? "正常" : "需处理")),
                  fixActionFor(check),
                ))
            : [
                h("div", { key: "__idle_head__", className: "s2a-diag-idle-head" },
                  busy ? "正在逐项检查（不发推理）…" : "尚未运行 · 点击「运行诊断」开始检查"),
                ...DEFAULT_DIAG_ITEMS.map((item) =>
                  h("div", { key: item.id, className: "s2a-diag-row" },
                    h("span", { className: "s2a-diag-icon" },
                      h("span", { className: "s2a-dot", style: { background: "var(--s2a-border-4)", width: 6, height: 6 } })),
                    h("span", { className: "s2a-diag-label" }, item.label),
                    h("span", { className: "s2a-diag-detail", style: { color: "var(--s2a-ink-2)" } }, item.detail),
                  )),
              ],
        ),

        rows
          ? h("p", { className: "s2a-footnote" },
              "「复制报告」仅复制精简摘要，不含密钥、账号、余额与明细。分享前请自查其他内容，勿贴密钥、支付链接或对话原文。")
          : null,

        showFallback && rows
          ? h("div", { className: "s2a-fallback-text" },
              h("div", { className: "s2a-footnote" }, "自动复制失败，请手动选中下方诊断摘要复制："),
              h("pre", { className: "s2a-fallback-pre", tabIndex: 0 }, buildSummaryText()))
          : null,
      );
    }

    // --------------------------------------------------------- skeleton

    function Skeleton() {
      const [elapsed, setElapsed] = useState(0);
      useEffect(() => {
        const timer = setInterval(() => setElapsed((n) => n + 1), 1000);
        return () => clearInterval(timer);
      }, []);
      return h("div", { className: "s2a-shell", "aria-busy": "true", "aria-label": "加载中" },
        h("p", { className: "s2a-skel-note", role: "status" },
          elapsed < 3
            ? "正在读取站点状态…"
            : `正在读取站点状态…已 ${elapsed} 秒。站点响应较慢时属正常情况，长时间无响应可刷新重试。`),
        h("div", { className: "s2a-topbar" },
          h("div", { className: "s2a-skel", style: { width: 136, height: 22 } }),
          h("div", { className: "s2a-skel", style: { width: 72, height: 30 } }),
        ),
        h("div", { className: "s2a-hero" },
          h("div", { style: { display: "flex", flexDirection: "column", gap: 8, flex: 1 } },
            h("div", { className: "s2a-skel", style: { width: "48%", height: 18 } }),
            h("div", { className: "s2a-skel", style: { width: "36%", height: 14 } }),
          ),
          h("div", { className: "s2a-skel", style: { width: 96, height: 34 } }),
        ),
        h("div", { className: "s2a-skel", style: { width: "100%", height: 40, borderRadius: 10 } }),
        h("div", { className: "s2a-list-frame", style: { padding: 13, display: "flex", flexDirection: "column", gap: 11 } },
          h("div", { className: "s2a-skel", style: { width: "86%", height: 18 } }),
          h("div", { className: "s2a-skel", style: { width: "74%", height: 18 } }),
          h("div", { className: "s2a-skel", style: { width: "80%", height: 18 } }),
        ),
      );
    }

    // ------------------------------------------------------------- root

    function SectionInner({ close }) {
      const { state, error, changeNotice } = useStatus(true);
      const stateRef = useRef(state);
      stateRef.current = state;
      const toasts = useToasts();
      const [pending, setPending] = useState({});
      const [loginReport, setLoginReport] = useState(null);
      const report = reportForView(state, loginReport);
      const [announcement, setAnnouncement] = useState(null);
      const [sitePolicy, setSitePolicy] = useState(null);
      const [staleAlert, setStaleAlert] = useState("");
      const [annExpanded, setAnnExpanded] = useState(false);
      const [tab, setTab] = useState(() => tabIntent.consume() || readActiveTab());

      const scope = accountScopeKey(state);
      const viewKey = memoryViewKey(state);
      const apiBase = typeof state?.apiBase === "string" ? state.apiBase : "";
      const [hasPendingOrder, setHasPendingOrder] = useState(() => hasActiveOrderSnapshot(scope));

      // Keep order store strictly isolated to the current logged-in gateway + account.
      useEffect(() => {
        rechargeOrderStore.setScope(scope);
        setHasPendingOrder(hasActiveOrderSnapshot(scope));
        setStaleAlert("");
        return rechargeOrderStore.subscribe(() => {
          setHasPendingOrder(hasActiveOrderSnapshot(scope));
        });
      }, [scope]);

      useEffect(() => {
        setStaleAlert("");
        setLoginReport(current => reportForView(statusStore.state, current));
      }, [viewKey]);

      useEffect(() => {
        let cancelled = false;
        setSitePolicy(null);
        if (!state || !state.loggedIn || !apiBase) return () => { cancelled = true; };
        call("/password/policy")
          .then((result) => {
            if (!cancelled && result && typeof result === "object") setSitePolicy(result);
          })
          .catch(() => {});
        return () => { cancelled = true; };
      }, [apiBase, state?.loggedIn]);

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
          // Ignore storage errors.
        }
      }, []);

      const guardStale = useCallback(async (fn) => {
        const view = memoryViewKey(stateRef.current);
        try {
          return await fn();
        } catch (e) {
          if (isStaleContextError(e) && view === memoryViewKey(statusStore.state)) {
            if (statusStore.checkoutView === view || rechargeOrderStore.review) {
              statusStore.blockCheckout(view, e.code === "site_changed");
            } else setStaleAlert(safeStaleMessage(e));
          }
          throw e;
        }
      }, []);

      const run = useCallback(async (key, fn) => {
        setPending((prev) => ({ ...prev, [key]: true }));
        try {
          return await guardStale(fn);
        } finally {
          setPending((prev) => ({ ...prev, [key]: false }));
        }
      }, [guardStale]);

      useEffect(() => {
        let cancelled = false;
        setAnnouncement(null);
        setAnnExpanded(false);
        if (!state || !state.loggedIn) return () => { cancelled = true; };
        call("/announcements", { viewId: readViewId(state) })
          .then((data) => cancelled ? null : readAnnouncement(state, data?.items))
          .then((notice) => { if (!cancelled) setAnnouncement(notice); })
          .catch(() => {});
        return () => { cancelled = true; };
      }, [viewKey]);

      const onAuth = useCallback((input) => run("auth", async () => {
        rechargeOrderStore.clear();
        const data = await call("/auth", {
          method: "POST",
          body: { ...expectedFence(stateRef.current), ...input },
          timeoutMs: 120000,
        });
        setStaleAlert("");
        rechargeOrderStore.setScope(accountScopeKey(data?.state));
        statusStore.accept(data.state);
        setLoginReport(reportForView(statusStore.state, {
          viewId: readViewId(data.state), steps: data.steps, ready: data.ready,
        }));

        const verb = data.mode === "register" ? "注册成功" : "登录成功";
        const hasKey = data?.state?.hasKey === true;
        const isReady = data?.ready !== false;
        const bal = parseFiniteNumber(data?.state?.profile?.balance);
        const hasSubs = Array.isArray(data?.state?.subscriptions?.subscriptions) && data.state.subscriptions.subscriptions.length > 0;
        if (!hasKey) {
          toastStore.push(`${verb}，尚未创建 API 密钥`, "warn");
        } else if (!isReady) {
          toastStore.push(`${verb}，密钥已配置，部分初始化未完成`, "warn");
        } else if (bal !== null && bal < 0) {
          toastStore.push(`${verb}，密钥已就绪，当前余额 ${formatQuota(bal)} 额度，请核对账户额度`);
        } else if (bal === 0 && !hasSubs) {
          toastStore.push(`${verb}，密钥已就绪，当前余额为 0，无订阅时可按需补充额度`);
        } else {
          toastStore.push(`${verb}，密钥已就绪`);
        }
        return data;
      }), [run]);

      const onLogout = useCallback(() => run("logout", async () => {
        rechargeOrderStore.clear();
        const data = await call("/logout", {
          method: "POST",
          body: { ...expectedFence(stateRef.current) },
        });
        setStaleAlert("");
        rechargeOrderStore.setScope("");
        statusStore.accept(data.state);
        setLoginReport(null);
        setAnnouncement(null);
        if (data?.remoteLogout === "unconfirmed") {
          toastStore.push("已退出当前 DSH，站点未确认。可到站点核对登录会话", "warn");
        } else {
          toastStore.push("已退出当前 DSH");
        }
      }), [run]);

      const onCreateKey = useCallback(() => run("key", async () => {
        const force = !!stateRef.current?.hasKey;
        const body = { ...expectedFence(stateRef.current), ...(force ? { force: true } : {}) };
        const data = await call("/key", { method: "POST", body });
        statusStore.accept(data.state);
        if (data?.state?.hasKey === true) {
          toastStore.push(force ? "密钥已重建" : (data?.reused ? "已启用现有密钥" : "密钥已创建"));
        } else {
          toastStore.push("密钥未写入 DSH 凭据库，请重试", "error");
        }
      }), [run]);

      const onReveal = useCallback(
        () => guardStale(() => call("/key/reveal", { method: "POST", body: expectedFence(stateRef.current) })),
        [guardStale],
      );

      const onRefreshModels = useCallback(() => run("models", async () => {
        const result = await call("/models/refresh", {
          method: "POST",
          body: { ...expectedFence(stateRef.current) },
          timeoutMs: 120000,
        });
        await statusStore.refresh();
        if (result.error) {
          toastStore.push(result.error.message || "同步失败", "error");
        } else {
          const count = parseFiniteNumber(result.count) ?? 0;
          toastStore.push(count > 0 ? `已同步 ${count} 个站点模型` : "站点未返回可用模型");
        }
        return result;
      }), [run]);

      const onSetDefaultModel = useCallback((id) => run("defaultModel", async () => {
        const data = await call("/models/default", {
          method: "POST",
          body: { ...modelFence(stateRef.current), id, confirm: true },
        });
        if (data?.modelChoice && statusStore.state) {
          statusStore.accept({ ...statusStore.state, modelChoice: data.modelChoice });
        }
        return data;
      }), [run]);

      const onSaveVisible = useCallback(async (ids) => {
        await guardStale(() => call("/models/visible", {
          method: "POST",
          body: { ...modelFence(stateRef.current), ids },
        }));
        await statusStore.refresh();
      }, [guardStale]);

      const onSaveContext = useCallback(async (id, contextWindow) => {
        await guardStale(() => call("/models/context", {
          method: "POST",
          body: { ...modelFence(stateRef.current), id, contextWindow },
        }));
        await statusStore.refresh();
      }, [guardStale]);

      const onDiagnose = useCallback(
        (viewId) => {
          const vid = typeof viewId === "string" && viewId.trim() !== ""
            ? viewId.trim()
            : readViewId(stateRef.current);
          return guardStale(async () => {
            const result = await call("/diagnose", vid ? { viewId: vid } : undefined);
            if (result?.catalogChanged === true && result.viewId === vid) statusStore.refreshGroup(vid);
            return result;
          });
        },
        [guardStale],
      );
      const onLoadUsage = useCallback(
        (viewId) => {
          const vid = typeof viewId === "string" && viewId.trim() !== ""
            ? viewId.trim()
            : readViewId(stateRef.current);
          return guardStale(() => call("/usage", vid ? { viewId: vid } : undefined));
        },
        [guardStale],
      );

      const onRecharge = useCallback(
        (amountYuan, expectedCredit, estimatedCredit) => guardStale(() => {
          const body = {
            ...checkoutFence(stateRef.current),
            amountYuan,
            theme: currentTheme(),
          };
          if (typeof expectedCredit === "number" && Number.isFinite(expectedCredit)) {
            body.expectedCredit = expectedCredit;
          } else if (typeof estimatedCredit === "number" && Number.isFinite(estimatedCredit)) {
            body.estimatedCredit = estimatedCredit;
          }
          return call("/recharge", { method: "POST", body }).then((order) => {
            if (!readOrderNumber(order)) throw new ApiError("未能核实订单号", "pay_bad_order");
            return order;
          });
        }),
        [guardStale],
      );

      const onRechargeLink = useCallback(
        () => guardStale(() => call("/recharge/link", {
          method: "POST",
          body: { ...checkoutFence(stateRef.current), theme: currentTheme() },
        })),
        [guardStale],
      );

      const onPoll = useCallback(
        (orderNo, forLink) => guardStale(async () => {
          const selected = stateRef.current;
          const body = { ...checkoutFence(selected), orderNo };
          const result = await call("/recharge/status", { method: "POST", body });
          if (forLink && isConfirmedWaiting(result)) {
            const check = await call("/recharge/check-link", {
              method: "POST",
              body,
              timeoutMs: 8000,
            });
            if (check?.current !== true) throw new ApiError("原单状态已变化，请重新查询。", "pay_order_changed");
          }
          return result;
        }),
        [guardStale],
      );

      const onRedeem = useCallback(
        (code) => guardStale(() => call("/redeem", {
          method: "POST",
          body: { ...expectedFence(stateRef.current), code },
        })),
        [guardStale],
      );

      const onRefresh = useCallback(async () => {
        setStaleAlert("");
        return statusStore.refresh();
      }, []);

      if (changeNotice) {
        return h("div", { className: "s2a-shell" },
          h("div", { className: "s2a-topbar" },
            h("h2", { className: "s2a-page-title" }, SECTION_LABEL)),
          h(Alert, {
            tone: "warn",
            title: changeNotice,
            action: h(Button, {
              size: "xs",
              variant: "primary",
              disabled: pending.status === true,
              onClick: () => {
                selectTab("models");
                void run("status", () => statusStore.refresh(true));
              },
            }, "刷新面板"),
          }, pending.status ? "正在核对当前账号…" : error
            ? "未能读取当前账号。请检查连接后再试。"
            : "已隐藏原充值信息。刷新后请先核对账号和订单，避免重复付款。"),
        );
      }

      if (state === null) {
        if (error) {
          return h("div", { className: "s2a-shell" },
            h("div", { className: "s2a-topbar" },
              h("h2", { className: "s2a-page-title" }, SECTION_LABEL),
            ),
            h(Alert, { tone: "error", title: "面板无法连接插件后端" }, error),
            h("div", { className: "s2a-block" },
              h("div", { style: { fontSize: 14, fontWeight: 600 } }, "常见排查步骤"),
              h("div", { style: { fontSize: 13.5, lineHeight: "20px", color: "var(--s2a-ink-2)" } },
                "1. 在终端运行 ",
                h("code", { style: { fontFamily: "var(--s2a-code)", fontSize: 12.5 } }, "dsh plugin list"),
                " 确认插件已安装并启用。"),
              h("div", { style: { fontSize: 13.5, lineHeight: "20px", color: "var(--s2a-ink-2)" } },
                "2. 重启 DSH 服务后重新打开本设置页。"),
              h("div", { style: { marginTop: 2 } },
                h(Button, { size: "sm", variant: "primary", onClick: () => statusStore.refresh() },
                  h(IconRefresh, { size: 13 }),
                  "重新检测")),
            ),
          );
        }
        return h(Skeleton, null);
      }

      if (!state.loggedIn) {
        return h("div", { className: "s2a-shell" },
          h(Toasts, { items: toasts }),
          h(LoginView, { state, busy: pending.auth === true, onAuth, onRefresh }),
        );
      }

      const canRecharge = state.canRecharge !== false;
      const host = hostLabel(state.apiBase);
      const balance = parseFiniteNumber(state.profile?.balance);
      const isKnownZero = balance !== null && balance === 0;
      const missingKey = state.hasKey === false;

      const allModels = state.models?.all || [];
      const realAll = allModels.filter((m) => m.builtin !== true);
      const realShownCount = (state.models?.models || []).filter((m) => m.builtin !== true).length;
      const modelsTabHasUnpaidGuide = !missingKey && isKnownZero && realAll.length === 0;

      const topAnn = announcement?.view === viewKey ? announcement : null;
      const topAnnText = topAnn?.text ?? "";
      const topAnnLong = topAnnText.length > 120;
      const showAnn = Boolean(topAnn);

      const dismissAnnouncement = () => {
        if (!topAnn || topAnn.view !== memoryViewKey(stateRef.current)) return;
        setAnnouncement(null);
        if (!topAnn.preference) return;
        try {
          window.localStorage.setItem(DISMISSED_ANN_KEY, topAnn.preference);
        } catch {
          // Ignore storage failure.
        }
      };

      const tabs = [
        { id: "models", label: "模型", count: realAll.length > 0 ? realShownCount : null },
        {
          id: "recharge",
          label: canRecharge ? "充值" : "兑换码",
          dotTone: hasPendingOrder ? "accent" : null,
        },
        { id: "account", label: "密钥与账户", dotTone: missingKey ? "warn" : null },
        { id: "feedback", label: "反馈" },
        { id: "diagnose", label: "诊断" },
      ];

      const onTabKeyDown = (event, index) => {
        let next;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        const id = tabs[next].id;
        selectTab(id);
        event.currentTarget?.parentElement?.querySelector?.("#sub2api-tab-" + id)?.focus?.();
      };

      return h("div", { className: "s2a-shell" },
        h("header", { className: "s2a-topbar" },
          h("div", { className: "s2a-topbar-left" },
            h("h2", { className: "s2a-page-title" }, SECTION_LABEL),
            host ? h("span", { className: "s2a-host-chip", title: state.apiBase }, host) : null,
          ),
          h("div", { className: "s2a-topbar-right" },
            state.version ? h("span", { className: "s2a-ver" }, "v" + state.version) : null,
          ),
        ),

        showAnn
          ? h("div", { className: "s2a-ann" },
              h("span", { style: { display: "inline-flex", color: "var(--s2a-accent-ink)", marginTop: 2, flexShrink: 0 } },
                h(IconInfo, { size: 14 })),
              h("div", { style: { flex: 1, minWidth: 0, overflowWrap: "anywhere" } },
                topAnn.title ? h("span", { className: "s2a-ann-title" }, topAnn.title) : null,
                h("span", null, !topAnnLong || annExpanded ? topAnnText : topAnnText.slice(0, 120) + "…"),
                topAnnLong
                  ? h("button", {
                      type: "button",
                      className: "s2a-link-action",
                      style: { color: "var(--s2a-accent-ink)", marginLeft: 4, padding: "0 4px" },
                      onClick: () => setAnnExpanded((v) => !v),
                    }, annExpanded ? "收起" : "展开")
                  : null,
              ),
              h("button", {
                type: "button",
                className: "s2a-icon-btn",
                onClick: dismissAnnouncement,
                "aria-label": "关闭公告",
              }, h(IconX, { size: 13 })),
            )
          : null,

        h(HeroSummary, {
          state,
          canRecharge,
          busy: pending.status === true,
          statusError: error,
          hasPendingOrder,
          activeTab: tab,
          // Avoid duplicate recharge CTAs when Models tab already shows the single primary zero-balance guide.
          hideRechargeAction: tab === "models" && modelsTabHasUnpaidGuide,
          onRefresh: () => run("status", () => statusStore.refresh()),
          onOpenRecharge: () => selectTab("recharge"),
          onOpenAccount: () => selectTab("account"),
        }),

        staleAlert
          ? h(Alert, {
              tone: "warn",
              title: "站点或账号已切换",
              action: h(Button, {
                size: "xs",
                variant: "primary",
                onClick: () => { void onRefresh(); },
              }, "刷新面板"),
              onDismiss: () => setStaleAlert(""),
            }, staleAlert)
          : null,

        state.sessionExpired === true
          ? h(Alert, {
              tone: "warn",
              title: "登录状态已过期",
              action: h(Button, {
                size: "sm",
                variant: "primary",
                disabled: pending.logout === true,
                onClick: () => onLogout(),
              }, pending.logout === true ? "正在退出…" : "退出并重新登录"),
            },
              "站点拒绝了当前访问令牌（可能因长时间未用或令牌轮换）。请先核对站点。重新登录可能按当前配置换组，原分组的密钥会保留。")
          : null,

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
              item.dotTone
                ? h("span", { className: "s2a-tab-dot", "data-tone": item.dotTone, "aria-hidden": "true" })
                : null,
            )),
        ),

        h(Toasts, { items: toasts }),

        h("div", { role: "tabpanel", id: "sub2api-panel-" + tab, "aria-labelledby": "sub2api-tab-" + tab },
          tab === "models"
            ? h(ModelsTab, {
                key: state?.groupRevision ?? 0,
                state,
                policy: sitePolicy,
                canRecharge,
                pending: {
                  models: pending.models === true,
                  defaultModel: pending.defaultModel === true,
                  auth: pending.auth === true,
                  logout: pending.logout === true,
                  key: pending.key === true,
                },
                onCloseSettings: close,
                onRefresh,
                onStaleContext: setStaleAlert,
                onRefreshModels,
                onSaveVisible,
                onSaveContext,
                onSetDefaultModel,
                onGoRecharge: () => selectTab("recharge"),
                onGoAccount: () => selectTab("account"),
                onGoDiagnose: () => selectTab("diagnose"),
              })
            : null,
          tab === "recharge"
            ? h(RechargeTab, {
                key: viewKey,
                state,
                canRecharge,
                onRecharge,
                onRechargeLink,
                onPoll,
                onRefresh,
                onRedeem,
                onGoModels: () => selectTab("models"),
              })
            : null,
          tab === "account"
            ? h(AccountKeyTab, {
                key: scope,
                state,
                policy: sitePolicy,
                steps: report?.steps,
                ready: report?.ready,
                pending,
                onCreateKey,
                onReveal,
                onLogout,
                onLoadUsage,
                onRefresh,
              })
            : null,
          tab === "feedback"
            ? h(FeedbackTab, { state, onDiagnose, onRefresh })
            : null,
          tab === "diagnose"
            ? h(DiagnoseTab, {
                state,
                canRecharge,
                onDiagnose,
                onGoTab: selectTab,
                onLogout,
                onRefresh,
              })
            : null,
        ),

        error
          ? h(Alert, {
              tone: "error",
              title: "状态同步遇到网络或服务异常",
              action: h(Button, { size: "xs", variant: "default", onClick: () => statusStore.refresh() }, "重试"),
            }, error)
          : null,
      );
    }

    // ----------------------------------------------------------- feedback

    function FeedbackTab({ state, onDiagnose, onRefresh }) {
      const viewId = readViewId(state);
      const baseKey = String(state?.apiBase ?? "").trim().toLowerCase().replace(/\/+$/, "");
      const accountKey = state?.loggedIn
        ? (state.user?.id !== undefined && state.user?.id !== null
            ? `u:${state.user.id}`
            : `e:${String(state.email ?? "").trim().toLowerCase()}`)
        : "out";
      const feedbackKey = `${baseKey}|${accountKey}|${viewId}`;
      const viewIdRef = useRef(viewId);
      viewIdRef.current = viewId;
      const feedbackKeyRef = useRef(feedbackKey);
      feedbackKeyRef.current = feedbackKey;
      const prevKeyRef = useRef(feedbackKey);
      const aliveRef = useRef(true);
      const diagGenRef = useRef(0);
      const copyGenRef = useRef(0);
      const copyTimerRef = useRef(null);

      const [draftState, setDraftState] = useState({ key: feedbackKey, text: "", contact: "" });
      const text = draftState.key === feedbackKey ? draftState.text : "";
      const contact = draftState.key === feedbackKey ? draftState.contact : "";
      const [copiedKey, setCopiedKey] = useState("");
      const copied = copiedKey === feedbackKey;
      const [showTextKey, setShowTextKey] = useState("");
      const showText = showTextKey === feedbackKey;
      const [diagState, setDiagState] = useState({ key: "", data: null });
      const diag = diagState.key === feedbackKey ? diagState.data : null;
      const [diagStaleState, setDiagStaleState] = useState({ key: "", msg: "" });
      const diagStaleMsg = diagStaleState.key === feedbackKey ? diagStaleState.msg : "";
      const [busy, setBusy] = useState(false);
      const to = typeof state?.feedbackEmail === "string" && state.feedbackEmail.trim() !== ""
        ? state.feedbackEmail.trim()
        : "pscly@outlook.com";

      useEffect(() => {
        aliveRef.current = true;
        return () => {
          aliveRef.current = false;
          diagGenRef.current += 1;
          copyGenRef.current += 1;
          if (copyTimerRef.current) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
          }
        };
      }, []);

      useEffect(() => {
        if (prevKeyRef.current === feedbackKey) return;
        prevKeyRef.current = feedbackKey;
        diagGenRef.current += 1;
        copyGenRef.current += 1;
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
        setDraftState({ key: feedbackKey, text: "", contact: "" });
        setCopiedKey("");
        setShowTextKey("");
        setDiagState({ key: "", data: null });
        setDiagStaleState({ key: "", msg: "" });
        setBusy(false);
      }, [feedbackKey]);

      const attachDiagnose = async () => {
        if (typeof onDiagnose !== "function" || busy) return;
        const reqViewId = viewIdRef.current;
        const reqKey = feedbackKeyRef.current;
        const reqGen = ++diagGenRef.current;
        setBusy(true);
        setDiagStaleState({ key: "", msg: "" });
        try {
          const data = await onDiagnose(reqViewId);
          if (!aliveRef.current || reqKey !== feedbackKeyRef.current || reqGen !== diagGenRef.current) return;
          assertMatchedViewId(data, reqViewId);
          setDiagState({ key: reqKey, data: data ?? null });
          toastStore.push("已附带最新自检摘要（不含密钥）");
        } catch (e) {
          if (!aliveRef.current || reqKey !== feedbackKeyRef.current || reqGen !== diagGenRef.current) return;
          setDiagState({ key: "", data: null });
          if (isStaleContextError(e)) {
            const msg = safeStaleMessage(e);
            setDiagStaleState({ key: reqKey, msg });
            toastStore.push(msg, "error");
          } else {
            toastStore.push(sanitizeAlertMessage(e, "采集自检信息失败，请稍后重试"), "error");
          }
        } finally {
          if (aliveRef.current && reqKey === feedbackKeyRef.current && reqGen === diagGenRef.current) {
            setBusy(false);
          }
        }
      };

      const contactCheck = validateFeedbackContact(contact);
      const contactInvalid = contactCheck.filled && !contactCheck.valid;

      const compose = () => {
        const parts = [
          text.trim() === "" ? "（请在这里写你的反馈）" : text.trim(),
        ];
        if (contactCheck.filled && contactCheck.valid) {
          parts.push("", `联系方式：${contactCheck.value}`);
        }
        parts.push(
          "",
          "—— 以下自动摘要不含密钥 ——",
          ...buildSafeSummaryLines(state, diag),
        );
        return parts.join("\n");
      };

      const mailto = () => {
        const ver = safeVersionText(state?.version);
        const subject = ver === "未知"
          ? `[${SECTION_LABEL} 反馈]`
          : `[${SECTION_LABEL} 反馈] v${ver}`;
        return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(compose())}`;
      };

      const copy = async () => {
        const reqKey = feedbackKeyRef.current;
        const reqCopyGen = ++copyGenRef.current;
        const payload = `收件人：${to}\n\n${compose()}`;
        const done = await copyPlainText(payload);
        if (!aliveRef.current || reqKey !== feedbackKeyRef.current || reqCopyGen !== copyGenRef.current) return;
        if (copyTimerRef.current) {
          clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
        if (done) {
          setShowTextKey("");
          setCopiedKey(reqKey);
          copyTimerRef.current = setTimeout(() => {
            copyTimerRef.current = null;
            if (aliveRef.current && copyGenRef.current === reqCopyGen) setCopiedKey("");
          }, 3000);
          toastStore.push("反馈内容已复制（自动摘要不含密钥）");
          return;
        }
        setCopiedKey("");
        setShowTextKey(reqKey);
        toastStore.push("自动复制失败，请手动选中下方内容复制", "error");
      };

      return h("div", { className: "s2a-pane" },
        h("section", { className: "s2a-block", "aria-label": "反馈" },
          h("div", { className: "s2a-block-head" },
            h("h4", { className: "s2a-block-title" }, "问题反馈与建议"),
            h("span", { className: "s2a-tag" }, "有效反馈赠 20 元额度红包"),
          ),
          h("p", { className: "s2a-note" },
            "遇到报错、模型列表异常、计费疑问或功能建议，欢迎提交。合理且清晰的反馈可获赠 20 元额度红包。"),
          h("div", { className: "s2a-field" },
            h("span", { className: "s2a-label" }, "反馈内容"),
            h("textarea", {
              className: "s2a-textarea",
              "aria-label": "反馈内容",
              rows: 4,
              placeholder: "描述现象、触发步骤与出现时间，越具体越容易定位",
              value: text,
              onChange: (event) => setDraftState((prev) => ({
                key: feedbackKey,
                text: event.target.value,
                contact: prev.key === feedbackKey ? prev.contact : "",
              })),
            }),
          ),
          h(TextField, {
            size: "sm",
            label: "联系方式（选填）",
            placeholder: "邮箱 / QQ / 微信（不自动附带登录邮箱）",
            value: contact,
            "aria-invalid": contactInvalid || undefined,
            hint: contactInvalid ? "联系方式格式无效，本次未写入，留空也可提交" : undefined,
            onChange: (event) => setDraftState((prev) => ({
              key: feedbackKey,
              text: prev.key === feedbackKey ? prev.text : "",
              contact: event.target.value,
            })),
          }),
          h("div", { className: "s2a-inline-row" },
            h("a", {
              className: "s2a-btn s2a-btn-sm s2a-btn-primary",
              href: mailto(),
            }, h(IconExternal, { size: 13 }), "打开邮件发送"),
            h(Button, { size: "sm", onClick: copy },
              copied ? h(IconCheck, { size: 13 }) : h(IconCopy, { size: 13 }),
              copied ? "已复制" : "复制内容"),
            typeof onDiagnose === "function"
              ? h(Button, { size: "sm", variant: "ghost", onClick: attachDiagnose, disabled: busy },
                  h(IconRefresh, { size: 12, spinning: busy }),
                  busy ? "采集中…" : diag ? "已附自检（更新）" : "附带自检结论")
              : null,
          ),
          diagStaleMsg !== ""
            ? h(Alert, {
                tone: "warn",
                title: "账号或站点已切换",
                action: h(Button, {
                  size: "xs",
                  variant: "primary",
                  onClick: () => {
                    if (typeof onRefresh === "function") void onRefresh();
                    else void statusStore.refresh();
                  },
                }, "刷新面板"),
              }, diagStaleMsg)
            : null,
          h("p", { className: "s2a-footnote" },
            `收件地址：${to}，打开邮件或复制后需由你手动发出。自动摘要仅含版本、站点类别、模型数、标题设置及可选自检状态，不含密钥、账号、余额或报错原文。发送前请检查手填内容，勿贴密钥、支付链接或对话原文。`),
          showText
            ? h("div", { className: "s2a-fallback-text" },
                h("div", { className: "s2a-footnote" }, "自动复制失败，请手动选中下方内容复制："),
                h("pre", { className: "s2a-fallback-pre", tabIndex: 0 }, `收件人：${to}\n\n${compose()}`))
            : null,
        ),
      );
    }

    function Section(props) {
      useEffect(() => {
        installStyles(typeof document === "undefined" ? undefined : document);
      }, []);
      const close = typeof props?.close === "function" ? props.close : null;
      return h("div", { "data-sub2api": "", "data-sub2api-section": "" }, h(Boundary, null, h(SectionInner, { close })));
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

      if (state.loggedIn === true && state.sessionExpired === true) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          className: "s2a-nudge",
          "data-tone": "warn",
          onClick: () => {
            if (!openPluginSettings("models")) setFallbackHint(true);
          },
        },
          h(Sub2ApiIcon, { size: 14 }),
          h("span", null,
            fallbackHint ? `请打开 设置 → ${SECTION_LABEL} 重新登录` : `${PROVIDER_ID} 登录已过期`),
          !fallbackHint
            ? h("span", { className: "s2a-nudge-cta" }, "重新登录", h(IconChevronRight, { size: 12 }))
            : null,
        );
      }

      if (state.loggedIn === true && state.hasKey !== true) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          className: "s2a-nudge",
          "data-tone": "warn",
          onClick: () => {
            if (!openPluginSettings("account")) setFallbackHint(true);
          },
        },
          h(Sub2ApiIcon, { size: 14 }),
          h("span", null,
            fallbackHint
              ? `请打开 设置 → ${SECTION_LABEL} →「密钥与账户」点「创建密钥」`
              : `${PROVIDER_ID} 缺少 API 密钥`),
          !fallbackHint
            ? h("span", { className: "s2a-nudge-cta" }, "去创建", h(IconChevronRight, { size: 12 }))
            : null,
        );
      }

      if (state.loggedIn === true) {
        const balance = parseFiniteNumber(state.profile?.balance);
        const hasSubs = Array.isArray(state.subscriptions?.subscriptions) && state.subscriptions.subscriptions.length > 0;
        if (balance !== null && (balance < 0 || (balance === 0 && !hasSubs))) {
          const isNegative = balance < 0;
          const balMsg = isNegative
            ? `${PROVIDER_ID} 余额为 ${formatQuota(balance)} 额度，请核对账户额度`
            : canRecharge
              ? `${PROVIDER_ID} 当前余额为 0，无订阅时可补充额度`
              : `${PROVIDER_ID} 当前余额为 0，无订阅时可使用兑换码或联系管理员`;
          return h("button", {
            type: "button",
            "data-sub2api": "",
            className: "s2a-nudge",
            "data-tone": "warn",
            onClick: () => {
              if (!openPluginSettings(isNegative ? "account" : "recharge")) setFallbackHint(true);
            },
          },
            h(Sub2ApiIcon, { size: 14 }),
            h("span", null,
              fallbackHint
                ? `请打开 设置 → ${SECTION_LABEL} ${isNegative ? "核对额度" : "补充额度"}`
                : balMsg),
            !fallbackHint
              ? h("span", { className: "s2a-nudge-cta" },
                  isNegative ? "核对额度" : (canRecharge ? "充值 / 兑换码" : "使用兑换码"),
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
        h(Sub2ApiIcon, { size: 14 }),
        h("span", null,
          fallbackHint
            ? `请打开 设置 → ${SECTION_LABEL} 登录或注册`
            : `尚未连接 ${PROVIDER_ID} 账号`),
        !fallbackHint
          ? h("span", { className: "s2a-nudge-cta" },
              "登录 / 注册",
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

      if (!state) return null;

      if (!state.loggedIn) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          "data-tone": "accent",
          className: "s2a-badge",
          title: `点击打开 ${SECTION_LABEL} 登录或注册`,
          "aria-label": `${PROVIDER_ID} 未登录，点击打开设置登录或注册`,
          onClick: () => { openPluginSettings("models"); },
        },
          h(Sub2ApiIcon, { size: 13 }),
          h("span", null, `登录 ${PROVIDER_ID}`),
        );
      }

      if (state.sessionExpired === true) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          "data-tone": "warn",
          className: "s2a-badge",
          title: "登录状态已过期，点击打开设置重新登录",
          "aria-label": `${PROVIDER_ID} 登录已过期，点击重新登录`,
          onClick: () => { openPluginSettings("models"); },
        },
          h("span", { className: "s2a-dot", style: { width: 6, height: 6, background: "var(--s2a-warn)" } }),
          h("span", null, "登录过期"),
        );
      }

      if (state.hasKey === false) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          "data-tone": "warn",
          className: "s2a-badge",
          title: "当前账号缺少 API 密钥，点击前往创建",
          "aria-label": `${PROVIDER_ID} 缺少密钥，点击前往创建`,
          onClick: () => { openPluginSettings("account"); },
        },
          h("span", { className: "s2a-dot", style: { width: 6, height: 6, background: "var(--s2a-warn)" } }),
          h("span", null, "缺少密钥"),
        );
      }

      const canRecharge = state.canRecharge !== false;
      const balance = parseFiniteNumber(state.profile?.balance);
      const known = balance !== null;
      const negative = known && balance < 0;
      const exactZero = known && balance === 0;
      const thin = known && balance > 0 && balance < 5;
      const dot = !known ? "var(--s2a-ink-3)" : (negative || exactZero || thin) ? "var(--s2a-warn)" : "var(--s2a-ok)";
      const tone = (negative || exactZero || thin) ? "warn" : "ok";

      const realModels = (state.models?.models || []).filter((m) => m.builtin !== true).length;
      const pendingRecharge = state.models?.needsRecharge === true;
      const actionHint = negative
        ? "点击核对账户额度与用量"
        : exactZero
          ? (canRecharge ? "点击打开充值与兑换码页" : "点击打开兑换码页")
          : "点击刷新余额";

      const rateMult = formatMultiplier(state.rateMultiplier);
      const detail = [
        known ? `余额 ${formatQuota(balance)} 额度（站点额度，非现金）` : "额度不明（站点未返回余额）",
        rateMult ? `账号组倍率 ${rateMult}（仅供参考）` : null,
        state.email ? `账号 ${state.email}` : null,
        realModels > 0
          ? `站点列出 ${realModels} 个模型`
          : pendingRecharge
            ? (exactZero ? "无订阅时补充额度后自动同步目录" : "目录提示余额不足，请先核对额度与订阅")
            : "尚未同步站点目录",
        actionHint,
      ].filter(Boolean).join("\n");

      const onClick = async () => {
        if (busy) return;
        if (negative) {
          openPluginSettings("account");
          return;
        }
        if (exactZero) {
          // Always open the settings panel where recharge and redeem sit side by side.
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
        "aria-label": `${PROVIDER_ID} ${known ? "余额 " + formatQuota(balance) + " 额度" : "额度不明"}，${actionHint}`,
        onClick,
      },
        h("span", { className: "s2a-dot", style: { width: 6, height: 6, background: dot } }),
        h("span", null, known ? `${formatQuota(balance)} 额度` : "额度不明"),
        negative
          ? h("span", null, "请核对")
          : exactZero
            ? h("span", null, canRecharge ? "补充额度" : "兑换码")
            : null,
      );
    }

    function BalanceBadge(props) {
      const isSub2Api = useIsSub2ApiSession(props);
      if (!isSub2Api) return null;
      return h(BalanceBadgeInner, null);
    }

    // ---------------------------------------------------------- sidebar

    function SidebarCard() {
      const { state } = useStatus();
      const startupPending = useHostSessionsStartupPending();

      useEffect(() => {
        installStyles(typeof document === "undefined" ? undefined : document);
      }, []);

      if (!state || state.showSidebarQuota !== true) return null;

      // Avoid opening settings before host sessions finish cold-start (prevents onboarding flash-close).
      if (startupPending) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          className: "s2a-sidebar",
          disabled: true,
          "aria-busy": "true",
          "aria-label": `${SECTION_LABEL}，启动准备中`,
          title: "启动准备中，请稍候",
        },
          state.loggedIn
            ? h("span", { className: "s2a-dot", style: { width: 7, height: 7, background: "var(--s2a-ink-3)" } })
            : h(Sub2ApiIcon, { size: 14 }),
          h("span", { className: "s2a-sidebar-name" }, PROVIDER_ID),
          h("span", { className: "s2a-sidebar-val" }, "准备中"),
        );
      }

      if (!state.loggedIn) {
        return h("button", {
          type: "button",
          "data-sub2api": "",
          "data-tone": "accent",
          className: "s2a-sidebar",
          onClick: () => openPluginSettings("models"),
          title: `打开 ${SECTION_LABEL} 登录或注册`,
        },
          h(Sub2ApiIcon, { size: 14 }),
          h("span", { className: "s2a-sidebar-name" }, PROVIDER_ID),
          h("span", { className: "s2a-sidebar-val", style: { color: "var(--s2a-accent-ink)" } },
            "登录 / 注册",
            h(IconChevronRight, { size: 12 })),
        );
      }

      const expired = state.sessionExpired === true;
      const missingKey = state.hasKey === false;
      const balance = parseFiniteNumber(state.profile?.balance);
      const known = balance !== null;
      const negative = !expired && known && balance < 0;
      const exactZero = !expired && known && balance === 0;
      const thin = !expired && known && balance > 0 && balance < 5;
      const dot = (expired || missingKey || negative || thin)
        ? "var(--s2a-warn)"
        : (!known || exactZero)
          ? "var(--s2a-ink-3)"
          : "var(--s2a-ok)";
      const tone = (expired || missingKey) ? "warn" : undefined;

      const targetTab = expired
        ? "models"
        : missingKey
          ? "account"
          : negative
            ? "account"
            : exactZero
              ? "recharge"
              : "models";
      const rightLabel = expired
        ? "登录过期"
        : missingKey
          ? "缺密钥"
          : known
            ? (exactZero ? "余额 0" : `${formatQuota(balance)} 额度`)
            : "额度不明";

      return h("button", {
        type: "button",
        "data-sub2api": "",
        "data-tone": tone,
        className: "s2a-sidebar",
        onClick: () => openPluginSettings(targetTab),
        title: `打开 ${SECTION_LABEL} 设置`,
      },
        h("span", { className: "s2a-dot", style: { width: 7, height: 7, background: dot } }),
        h("span", { className: "s2a-sidebar-name" }, PROVIDER_ID),
        h("span", {
          className: "s2a-sidebar-val",
          style: { color: (expired || missingKey || thin) ? "var(--s2a-warn-ink)" : "var(--s2a-ink-2)" },
        }, rightLabel, h(IconChevronRight, { size: 12 })),
      );
    }

    // ----------------------------------------------------------- plugin

    const inject = ["slots"];

    function apply(ctx) {
      hostCtx = ctx ?? null;
      hostSlots = ctx?.slots ?? null;
      ctx?.effect?.(() => {
        const stop = watchView(ctx);
        return () => {
          stop();
          statusStore.stopPolling();
          toastStore.clear();
          rechargeOrderStore.clear();
          hostCtx = null;
          hostSlots = null;
        };
      }, "sub2api: local view events");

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
    exports.AccountKeyTab = AccountKeyTab;
    exports.ModelsTab = ModelsTab;
    exports.FeedbackTab = FeedbackTab;
    exports.HeroSummary = HeroSummary;
    exports.statusStore = statusStore;
    exports.BalanceBadgeInner = BalanceBadgeInner;
    exports.BalanceBadge = BalanceBadge;
    exports.LoginNudge = LoginNudge;
    exports.SidebarCard = SidebarCard;
    exports.Sub2ApiIcon = Sub2ApiIcon;
    exports.LoginView = LoginView;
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
