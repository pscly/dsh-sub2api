/**
 * The plugin's configuration schema.
 *
 * Exporting this is not cosmetic: the Models page only lists provider cards
 * whose settings namespace is schema-declared, and the settings page only
 * projects fields that a schema marks. A plugin without it registers a route
 * that no surface can configure.
 *
 * Every field is volatile, so a settings-page write updates the running plugin
 * in place — `resolveConfig` re-reads each field on use, which is what makes a
 * new `apiBase` apply to the next request without a restart.
 * @module dsh-sub2api/schema
 */

import z from "@deepseek-ai/schemastery";
import { API_KEY_REF, KEY_NAME } from "./constants.js";

const text = (fallback, description) =>
  z.string().default(fallback).description(description).volatile();

const count = (description) => z.natural().description(description).volatile();

export const Config = z.object({
  apiBase: text("https://sub.svpai.net", "中转站地址；末尾的 /v1 会被自动去掉"),
  payBase: text("https://pay.svpai.net", "充值中转站地址（独立服务）"),
  apiKeyEnv: text(API_KEY_REF, "存放 API Key 的凭据引用名"),
  keyName: text(KEY_NAME, "自动创建/复用的密钥名称"),
  groupId: count("强制指定密钥所属分组；留空则跟随账号的默认分组"),
  keyGroup: text("", "把密钥放进这个分组（填分组名或 id）；留空不切换。切换时会新建一把密钥，旧密钥保留"),
  resetPasswordUrl: text("", "忘记密码的跳转地址；留空使用按站点选择的默认地址"),
  feedbackEmail: text("pscly@outlook.com", "面板「反馈」按钮的收件地址；自建网关可以改成自己的邮箱"),
  requestTimeoutMs: count("模型请求超时上限（毫秒）").default(300000),
  controlTimeoutMs: count("账号、用量与模型目录单次查询超时（毫秒），默认 12000").default(12000),
  streamIdleTimeoutMs: count("流式请求空闲超时（毫秒）").default(300000),
  modelsCachePath: text("", "模型目录缓存路径；留空使用 $DSH_HOME/sub2api-models-<profile>.json"),
  visibleModels: z.array(z.string()).description("只在这些模型 id 中显示；留空显示全部").volatile(),
  contextWindow: count("强制覆盖所有模型的上下文窗口；留空则逐模型解析"),
  defaultContextWindow: count("上游没有声明上下文窗口时使用的兜底值（默认 128000）"),
  rechargeMultiplier: z.natural().min(1).max(100).description("基础档每 1 元到账多少额度，用于面板预估").volatile(),
  rechargeTiers: z.array(z.object({
    minYuan: z.natural().min(1),
    rate: z.number().min(0.01).max(1),
  })).description("阶梯折扣：单笔达到 minYuan 时按 金额/rate 到账，与支付站后端同口径").volatile(),
  billableSessionTitles: z.boolean().default(false)
    .description("允许 DSH 调用本站模型生成会话标题，可能另行扣费。默认使用本机标题").volatile(),
  retries: count("收到首字前的额外重试次数（0-5），默认不重试。重试可能导致重复计费").default(0),
  reasoningModels: z.array(z.string()).description("额外声明支持思考等级的模型 id 片段").volatile(),
  defaultReasoningEffort: text("", "默认思考等级（minimal/low/medium/high）；模型不支持这一档时自动忽略"),
  builtinModel: z.boolean().default(true)
    .description("上游目录为空时，在模型列表里放一个 deepseek-flash 兜底；上游一旦返回真实目录就撤掉")
    .volatile(),
  showSidebarQuota: z.boolean().default(false).description("在侧边栏显示余额卡片").volatile(),
  autoProvision: z.boolean().default(true).description("登录后自动创建并保存密钥").volatile(),
  announceToAgent: z.boolean().default(true).description("向 agent 注入插件说明").volatile(),
  strictHost: z.boolean().default(false)
    .description("只接受 Host 为本机地址或绑定地址的请求；防 DNS rebinding，但用域名访问 DSH 时必须关掉")
    .volatile(),
});
