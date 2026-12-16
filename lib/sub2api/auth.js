/**
 * Login and explicitly confirmed registration are separate actions. A new
 * registration must not consume a failed login attempt or sign into an existing account.
 * @module dsh-sub2api/sub2api/auth
 */

import { Sub2ApiError } from "../util.js";

/**
 * @param {object} deps
 * @param {import("./api.js").Sub2ApiApi} deps.api
 * @param {string} deps.email
 * @param {string} deps.password
 * @param {string} [deps.promoCode]
 * @param {boolean} [deps.allowRegister] true only for the registration form
 * @param {() => void} [deps.checkSite] invalidate a pending username fallback after switching site
 * @returns {Promise<{mode: "login" | "register", auth: any}>}
 */
export async function loginOrRegister(deps) {
  const { api, email, password, promoCode, allowRegister = false } = deps;

  if (allowRegister !== true) {
    try {
      const auth = await api.login(email, password);
      return { mode: "login", auth };
    } catch (error) {
      const validation = translateFieldValidation(error);
      if (validation !== undefined) throw validation;
      if (!isCredentialRejection(error)) throw translateLogin(error);
      throw new Sub2ApiError("邮箱或密码不正确", { code: "wrong_password" });
    }
  }

  try {
    const auth = await registerWithFallbacks(api, email, password, promoCode, deps.checkSite);
    if (typeof auth?.access_token !== "string" || auth.access_token === "") {
      throw new Sub2ApiError("账号可能已创建，请前往邮箱完成确认后再返回登录。", { code: "email_verification_required" });
    }
    return { mode: "register", auth };
  } catch (error) {
    if (isEmailTaken(error)) {
      if (/username|用户名/i.test(error.message)) {
        throw new Sub2ApiError("自动生成的用户名已被占用，请前往站点网页完成注册。", { code: "username_taken", status: 409 });
      }
      throw new Sub2ApiError("该邮箱已注册，请直接登录或找回密码。", { code: "email_taken", status: 409 });
    }
    throw translateFieldValidation(error) ?? error;
  }
}

/** Only a definitive validation rejection can justify an amended registration.
 * A timeout, 5xx or account conflict must never trigger another write. */
async function registerWithFallbacks(api, email, password, promoCode, checkSite) {
  try {
    return await api.register({ email, password, promoCode });
  } catch (error) {
    if (!(error instanceof Sub2ApiError) || ![400, 422].includes(error.status) ||
        !/username|用户名/i.test(error.message) || isEmailTaken(error) ||
        !/required|missing|必填|不能为空|缺少/i.test(error.message)) throw error;
    checkSite?.();
    return api.register({ email, password, promoCode, username: usernameFromEmail(email) });
  }
}

/** A stable, readable username derived from the address local part. */
export function usernameFromEmail(email) {
  const local = String(email).split("@")[0] ?? "";
  const cleaned = local.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 24);
  return cleaned === "" ? `dsh${Date.now().toString(36)}` : cleaned;
}

/**
 * Turn the gateway's struct-validation dump into a sentence.
 *
 * When our own checks pass but the deployment's are stricter, the upstream answers
 * `Invalid request: Key: 'RegisterRequest.Password' Error:Field validation for
 * 'Password' failed on the 'min' tag` — accurate, and useless to a person reading a
 * settings panel. Seen live with a short password and with a malformed address.
 * @param {unknown} error
 * @returns {Sub2ApiError | undefined}
 */
function translateFieldValidation(error) {
  if (!(error instanceof Sub2ApiError)) return undefined;
  const message = String(error.message ?? "");
  if (!/Field validation|Invalid request/i.test(message)) return undefined;
  if (/Password/i.test(message)) {
    return new Sub2ApiError("密码不符合站点要求：至少 6 位，且不能与邮箱相同", { code: "invalid_password" });
  }
  if (/Email/i.test(message)) {
    return new Sub2ApiError("邮箱地址不符合站点要求，换一个常用邮箱再试", { code: "invalid_email" });
  }
  return new Sub2ApiError("站点拒绝了这个邮箱或密码，请检查后重试", { code: "invalid_request" });
}

/** Whether an error means "these credentials are wrong", as opposed to an outage. */
export function isCredentialRejection(error) {
  if (!(error instanceof Sub2ApiError)) return false;
  if (error.status === 401) return true;
  if (error.status !== 400 && error.status !== 403 && error.status !== 422) return false;
  return /invalid|incorrect|wrong|credential|password|email or password|密码|凭据|账号或密码/i.test(
    error.message,
  );
}

/** Whether an error means the address already has an account. */
export function isEmailTaken(error) {
  if (!(error instanceof Sub2ApiError) || ![400, 409, 422].includes(error.status)) return false;
  return /already (?:exists?|in use|taken|registered)|(?:email|user(?:name)?|account).{0,30}(?:taken|already|exists)|duplicate|已注册|已存在|已被占用|重复/i.test(error.message);
}

/** Re-word a transport failure so the panel can say something actionable. */
function translateLogin(error) {
  if (error instanceof Sub2ApiError && error.code === "network") {
    return new Sub2ApiError("连不上 dsh-sub2api，请检查网络或服务地址", { code: "network" });
  }
  return error;
}
