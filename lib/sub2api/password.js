/**
 * Password recovery.
 *
 * The gateway owns the whole flow: `POST /api/v1/auth/forgot-password` mails a link carrying a
 * one-time token, and `POST /api/v1/auth/reset-password` consumes `{email, token, new_password}`.
 * What the plugin can do is remove the two reasons people give up here — not knowing whether the
 * site even offers recovery, and having to find the reset page — so it asks the public settings,
 * mails the link from inside the panel, and takes the token back in the same card.
 *
 * What it deliberately does not do: invent a token, guess an address, or say whether an address
 * has an account. The gateway answers "if this address exists, a mail is on its way" and so does
 * this module — anything else turns the reset form into an account-enumeration oracle.
 * @module dsh-sub2api/sub2api/password
 */

import { Sub2ApiError } from "../util.js";

/** Minimum the gateway itself enforces; checked here so the panel can say it before a round trip. */
export const MIN_PASSWORD_LENGTH = 6;

/**
 * Read the site's public switches, tolerating a gateway too old to answer.
 *
 * `/api/v1/settings/public` is unauthenticated on every build that has it. A 404 means the
 * deployment predates the endpoint, and the honest answer there is "we cannot tell", which is
 * different from "disabled": the caller still offers the flow and lets the gateway refuse.
 * @param {import("./api.js").Sub2ApiApi} api
 * @param {AbortSignal} [signal]
 * @returns {Promise<{known: boolean, passwordReset: boolean, registration: boolean, emailVerify: boolean, modelPlazaEnabled?: boolean, requiresWebRegistration?: boolean, promoEnabled?: boolean, affiliateEnabled?: boolean}>}
 */
export async function readPublicPolicy(api, signal) {
  let settings;
  try {
    settings = await api.publicSettings(signal);
  } catch (error) {
    const status = Number(error?.status ?? 0);
    // 404 is "this build has no such endpoint"; anything else (a proxy error page, a 5xx) is a
    // real failure worth surfacing rather than silently downgrading.
    if (status === 404) {
      return { known: false, passwordReset: true, registration: true, emailVerify: false };
    }
    throw error;
  }
  const value = settings ?? {};
  return {
    known: true,
    // Absent means "the build has no such switch"; treat that as offered, because refusing a
    // working flow is worse than letting the gateway answer 4xx.
    passwordReset: value.password_reset_enabled !== false,
    registration: value.registration_enabled !== false,
    emailVerify: value.email_verify_enabled === true,
    requiresWebRegistration: ["email_verify_enabled", "turnstile_enabled", "tencent_captcha_enabled",
      "aliyun_captcha_enabled", "invitation_code_enabled", "login_agreement_enabled"].some((key) => value[key] === true),
    promoEnabled: value.promo_code_enabled !== false,
    affiliateEnabled: value.affiliate_enabled === true,
    modelPlazaEnabled: value.model_plaza_enabled === true,
  };
}

/**
 * Ask the gateway to mail a reset link.
 * @param {object} deps
 * @param {import("./api.js").Sub2ApiApi} deps.api
 * @param {string} deps.email
 * @param {AbortSignal} [deps.signal]
 * @returns {Promise<{message: string}>}
 */
export async function requestPasswordReset(deps) {
  const email = String(deps.email ?? "").trim();
  if (email === "") throw new Sub2ApiError("先填账号：重置链接会发到它绑定的邮箱", { code: "invalid_email" });
  const result = await deps.api.forgotPassword(email, deps.signal);
  return {
    message: typeof result?.message === "string" && result.message.trim() !== ""
      ? result.message.trim()
      : "如果这个账号存在，重置链接已经发出去了。",
  };
}

/**
 * Consume the token from that mail and set a new password.
 * @param {object} deps
 * @param {import("./api.js").Sub2ApiApi} deps.api
 * @param {string} deps.email
 * @param {string} deps.token
 * @param {string} deps.newPassword
 * @param {AbortSignal} [deps.signal]
 * @returns {Promise<{message: string}>}
 */
export async function confirmPasswordReset(deps) {
  const email = String(deps.email ?? "").trim();
  // People paste the whole link at least as often as the token itself; take the value out of it
  // rather than answering "重置码无效" to a string that plainly contains a valid one.
  const pasted = String(deps.token ?? "").trim();
  const extracted = /[?&]token=([^&\s]+)/.exec(pasted)?.[1];
  const token = extracted === undefined ? pasted : decodeURIComponent(extracted);
  const newPassword = String(deps.newPassword ?? "");

  if (email === "") throw new Sub2ApiError("缺少账号", { code: "invalid_email" });
  if (token === "") throw new Sub2ApiError("把邮件里的重置码（或链接里的 token）粘进来", { code: "missing_token" });
  // The same floor the sign-in form enforces, said here so a typo costs nothing.
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Sub2ApiError(`新密码至少 ${MIN_PASSWORD_LENGTH} 位`, { code: "invalid_password" });
  }

  const result = await deps.api.resetPassword({ email, token, newPassword }, deps.signal);
  return {
    message: typeof result?.message === "string" && result.message.trim() !== ""
      ? result.message.trim()
      : "密码已重置，用新密码登录即可。",
  };
}

/**
 * Turn a reset failure into something the user can act on.
 *
 * The gateway's own sentences are already English and often say "token"; they are not wrong, just
 * not actionable, so the three shapes that matter get a Chinese sentence and everything else is
 * passed through rather than flattened into "重置失败".
 * @param {unknown} error
 * @returns {Sub2ApiError}
 */
/**
 * The status this plugin should answer with.
 *
 * A failure from the gateway is about this request, so it is a 4xx here — but the gateway's own
 * status is not always trustworthy: an unconfigured deployment answers `success:false` with a 500
 * of its own, and passing that through made the plugin look broken in logs for something only the
 * site's admin can change. Keep a 4xx the site chose; otherwise answer 400.
 * @param {unknown} status
 * @returns {number}
 */
function clientStatus(status) {
  const value = Number(status);
  return Number.isFinite(value) && value >= 400 && value < 500 ? value : 400;
}

export function translateResetFailure(error) {
  if (!(error instanceof Sub2ApiError)) {
    const message = error instanceof Error ? error.message : String(error);
    // Same reasoning as below: an unmapped failure here came from the site, so it is a 400 for this
    // request, not a 500 for the plugin.
    return new Sub2ApiError(message, { code: "reset_failed", status: 400, cause: error });
  }
  const said = String(error.message ?? "");
  // Ordered before the generic "password" test on purpose: the gateway's sentence for an
  // unconfigured deployment is "Password reset is not configured", which contains the word
  // "password" and used to be reported as "站点不接受这个新密码" — about a password nobody had set.
  if (/not configured|disabled|not enabled|未开启|未配置|已关闭/i.test(said)) {
    // 400, not 500: the plugin answered correctly, the *site* is not configured for this. A 500
    // reads as "server broken" in logs and monitoring for something only an admin can change.
    return new Sub2ApiError("这个站点没有开启密码重置。让管理员在站点后台打开「允许用户重置密码」，或用管理员账号帮你改。", { code: "reset_disabled", status: clientStatus(error.status) });
  }
  if (/invalid or expired|expired|无效|已过期/i.test(said)) {
    return new Sub2ApiError("重置码无效或已过期。重新点一次「发送重置链接」，用最新那封邮件里的码。", { code: "reset_token_invalid", status: clientStatus(error.status) });
  }
  if (/rate|too many|频繁/i.test(said)) {
    return new Sub2ApiError("发送太频繁，站点暂时不发了。等几分钟再试。", { code: "reset_rate_limited", status: 429 });
  }
  if (/too weak|weak|password|密码/i.test(said)) {
    return new Sub2ApiError(`站点不接受这个新密码：${said.slice(0, 120)}`, { code: "invalid_password", status: clientStatus(error.status) });
  }
  return error;
}
