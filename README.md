# dsh-sub2api

[English](README.en.md) | 中文

[![npm](https://img.shields.io/npm/v/dsh-sub2api)](https://www.npmjs.com/package/dsh-sub2api)
[![下载量](https://img.shields.io/npm/dm/dsh-sub2api)](https://www.npmjs.com/package/dsh-sub2api)
[![DSH](https://img.shields.io/badge/DSH-0.2.2–0.3-4f46e5)](#安装)
[![License](https://img.shields.io/npm/l/dsh-sub2api)](LICENSE)

把 [sub2api](https://github.com/Wei-Shaw/sub2api) 网关接进 DeepSeek Harness。在设置页填一次邮箱和密码，密钥、模型目录、余额和充值都会自动配好，不用去后台建 Key，也不用自己填 baseUrl 和模型名。

插件默认连接作者运营的公共网关 `https://sub.svpai.net`，装上就能登录。如果在设置里把「中转站地址」改成你自己部署的 sub2api，登录注册、自动建密钥、模型同步、余额、充值和兑换码的流程完全一样；自建时没配支付站，把「充值地址」留空就行，其余照常工作，只隐藏充值入口。

```sh
dsh plugin --profile web add dsh-sub2api    # 或：插件 → 添加插件 里搜 dsh-sub2api
```

| 要求 | 值 |
|---|---|
| DSH | `>=0.2.1-rc.2 <0.3.0`（即 `package.json` 的 `engines.dsh`；实际推荐 0.2.2-rc.1 起，原因见[安装](#安装)） |
| Node | `>=24.9` |
| 重启 | 装完必须重启 DSH，新的 bundle 才会进入 Loader 组合 |

![面板：账户与余额、模型目录、充值档位](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel.png)

## 三步上手

1. 安装并重启：`dsh plugin --profile web add dsh-sub2api`
2. 打开 **设置 → dsh-sub2api**，填邮箱和密码（已有账号登录，没有就自动注册）
3. 回到对话，在模型选择器里选 `sub2api` 分组下的模型，直接发消息

> **默认公共站的新账号余额是 0**，这时 `/v1/models` 会返回 `403 INSUFFICIENT_BALANCE`，
> 对话也会被拒。插件为此保留了一个内置的 `deepseek-flash`，所以选择器不会是空的；
> 充值或兑换码到账后，完整目录会自动同步过来。自建网关同样可以先用兑换码开张。

详细安装方式（GitHub / Desktop / Docker）见下一节，出问题看[常见报错](#常见报错)或面板里的「诊断」。

<details>
<summary><b>目录</b></summary>

- [它解决什么](#它解决什么) · [安装](#安装) · [内置模型与默认模型](#内置模型与默认模型) · [余额徽章](#聊天输入框右下角的余额徽章) · [面板](#面板)
- [思考等级](#思考等级) · [命令与工具](#命令与工具) · [安全与隐私](#安全与隐私) · [密钥分组](#把用户的密钥放进指定分组) · [配置](#配置)
- [三个必须知道的机制](#三个必须知道的机制) · [上下文窗口从哪来](#上下文窗口从哪来) · [自动重试](#自动重试) · [部署](#部署在服务器--docker-上)
- [常见报错](#常见报错) · [反馈](#反馈与客服) · [开发](#开发) · [许可证](#许可证) · [CHANGELOG](CHANGELOG.md)

</details>

---

## 它解决什么

手动接一个中转站，这几步里任何一步出错都会卡住：

| 手动接入 | 本插件 |
|---|---|
| 注册账号（可能要跳浏览器） | 面板里填邮箱密码 |
| 去后台创建 API Key 并复制 | 自动创建名为 `dsh` 的密钥 |
| 把 Key 粘贴到设置页 | 自动写入凭据库 |
| 手填 baseUrl 和模型列表 | 自动同步 `/v1/models` |
| 出问题自己猜 | 「运行诊断」直接指出坏在哪一项 |

## 安装

### npm（推荐）

```sh
dsh plugin --profile web add dsh-sub2api     # --profile 换成你要装的那个 profile
```

也可以直接在 DSH 的 **插件 → 添加插件** 里搜 `dsh-sub2api`。装完重启 DSH，打开 **设置 → dsh-sub2api**。

### 从 GitHub 装

指定 tag 就装那一版（每次发版都打 tag，最新那个见 [Releases](https://github.com/pscly/dsh-sub2api/releases)）：

```sh
dsh plugin --profile web add github:pscly/dsh-sub2api#vX.Y.Z   # 把 vX.Y.Z 换成 Releases 里的 tag
```

不带 tag 就装仓库当前默认分支的源码。本包没有任何 `install` / `prepare` 生命周期脚本，所以从源码装不会触发构建审批，也不需要额外放行。

### DSH Desktop

Desktop 用的就是官方 Harness 插件体系，本插件只依赖官方契约（`llm` / `webServer` / `tools` / `commands` / `slots`），桌面端原样可用。托盘菜单打开的终端会把 `--profile` 指向当前激活的 profile；如果你是从普通终端装，自己带上 `--profile`：

```sh
dsh plugin --profile <你的 profile> add dsh-sub2api
```

装完**必须重启 DSH Desktop**，新的 bundle 才会进入 Loader 组合。

宿主判断兼容性只看 `package.json` 里的 `engines.dsh`（`>=0.2.1-rc.2 <0.3.0`）。不过实际建议从 0.2.2-rc.1 起使用：`peerDependencies` 里的 `@deepseek-ai/dsh-*` 写的就是这个下限。0.2.1 虽然可能装得进去，但缺少 `registerConfigurableProviders` 之类的新 API，会出现面板正常、provider 没注册上的情况，日志里会报 `provider 注册失败`。

插件市场一键安装要求单一 npm 包名、官方 registry 的 `latest` 指向稳定版本、包内声明 `dsh.bundle.patch`，这三条本包都满足。

---

## 内置模型与默认模型

安装后有两件事自动发生：

**1. DSH 的默认模型指向本插件**

插件会把 profile 配置里的 `agent-default-model` 设成自己，重启后依然生效。这一步只做一次，之后手动换成别的 provider，插件不会再抢回来。默认首选 `sub2api/deepseek-flash`；如果当前网关或分组根本不提供它，就退而选目录里第一个 deepseek 模型，再退而选第一个可用模型，并把结果记进日志（`[sub2api] 已把 DSH 默认模型设为 …`），不会硬指一个用不了的模型。

**2. 永远自带一个 `deepseek-flash`**

零余额账号请求 `/v1/models` 会拿到 `403 INSUFFICIENT_BALANCE`，以前模型选择器会完全空白，装完像坏了一样。现在**登录之后**无论有没有余额，列表里至少有一个 `deepseek-flash`（上下文 1,048,576，实测值）；等上游返回目录后再由真实列表覆盖。面板里它会带一个「内置」标签，避免被当成上游列出来的模型。

**没登录的 profile 不再显示它**：一个摆在选择器里、点发送才报「还没有登录」的模型，比空列表更让人困惑。

## 聊天输入框右下角的余额徽章

插件在对话输入框的右下角（`conversation.input.right`）常驻一个小徽章：

![余额徽章](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/badge.png)

```
● ¥12.34            正常
● ¥3.00             偏低（< 5 元，琥珀色）
● ¥0.00  去充值      余额为零（红色）
```

- 鼠标悬停可查看账号、可用模型数、是否待充值，以及点击后的动作。
- 余额正常时点击会刷新余额；余额为零时点击会打开面板里的充值页，不会直接跳支付页。零余额既可以付款也可以用兑换码，替你选付费那条不合适，所以落到两者并排的页面（未配置支付站时只剩兑换码入口）。
- 只有当前会话选中 `sub2api` 模型时才显示；切到其他提供方或未登录时不渲染、不占位、不轮询。
- 与设置页共用同一份状态和 45 秒一次的轮询，不会重复发请求。

## 面板

设置左侧栏带有专属网关图标。打开后顶部是账户与余额主卡（显示连接状态、邮箱、今日用量、可用模型数、当前余额与计费倍率、快捷充值入口），下方是五个分段标签页，可用方向键切换：

| 标签页 | 里面有什么 |
|---|---|
| 模型 | 搜索、同步目录（只读清单）、勾选可见模型、行内修改逐模型上下文容量 |
| 充值（无支付站时显示「兑换码」） | 支付页给出的预设金额（默认 `10 / 20 / 50 / 100 / 200`，可填自定义金额）+ 预计到账、去支付与订单倒计时、兑换码 |
| 密钥与账户 | API 密钥掩码/复制/安全轮换、今日与累计用量、订阅进度条、网关信息与退出登录 |
| 反馈 | 把版本、网关、账号、模型数、自检结果一起拼成邮件，发给插件维护者（不含密钥） |
| 诊断 | 一键跑七项账号与连接核验，并显示最近 8 次流式请求的结束方式 |

复制、刷新、保存选择、兑换、重建密钥都会在右上角弹一条提示；每个按钮只管自己的忙碌状态，不会因为别处刷新就整页变灰。

暗色主题是同一套层级，只换令牌——不是另做一套配色：

![暗色主题下的同一个面板](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel-dark.png)

### 账户

这里展示邮箱、余额、今日/累计用量和日/周/月订阅进度条；并发数不展示（站点侧本身也已对用户隐藏）。未登录时会显示登录表单，填邮箱和密码点「继续」即可。

登录和注册共用同一个表单：提交后先试登录，只有返回「凭据错误」才自动注册。这只在站点本身开着开放注册时有意义——sub2api 默认如此；关掉开放注册的站点会直接返回「注册已关闭」，插件原样告诉你，不会绕过去。（同一作者的 [dsh-api](https://github.com/pscly/dsh-api) 不自动注册，因为 New API 通常要邀请码或邮箱验证。）

- 新邮箱 → 注册 → 直接进入
- 老邮箱密码对 → 登录
- 老邮箱密码错 → 提示「这个邮箱已注册，密码不正确」，不会重复建号

#### 忘记密码

登录卡片下方有「忘记密码？」，点开就在**面板里**走完两步，不用切浏览器去站点的重置页：

1. 点「发送重置链接」——发给上面填的账号所绑定的邮箱（这一步不区分地址是否存在，站点不告诉插件，插件也不告诉你，所以那句话对两种情况都一样）；
2. 把邮件里的链接粘进「重置码」——整条链接粘进来就行，插件会自己取出 `token=`；然后输两遍新密码。

成功后回到登录表单，用新密码登录，**原来那把 `dsh` 密钥照旧可用**（改密码不会让密钥失效）。

两种例外会直接说明，而不是让你空等邮件：

- 站点关掉了密码重置（`/api/v1/settings/public` 里的 `password_reset_enabled: false`）→ 提示「这个站点没有开启密码重置」，让你找管理员；
- 站点是旧版本、没有这个公开设置接口 → 面板照常给出发送按钮，让站点自己回 4xx。

旁边还留一个「去站点重置」，因为运营方可能只在站点侧开了这个开关；它的地址默认是 `<中转站地址>/reset`，部署路径不同就用配置 `resetPasswordUrl` 覆盖。

### API 密钥

密钥默认显示掩码，点「复制」才临时取回明文，8 秒后自动隐藏。密钥名固定为 `dsh`；「重建」需二次确认，等新密钥建好才删旧的，不会在账号里堆一堆。

### 余额与充值

按单笔**充值本金**选档，支付尾差不计入本金。默认档位是「满 ¥100 起 2.4 倍、其下 2 倍」，到账 = `本金 ÷ 成本系数`，最终四舍五入到分：

| 本金 | 到账 | 备注 |
|---|---|---|
| ¥99.99 | ¥199.98 | 低于门槛，按 2 倍（`rate 0.5`） |
| ¥100 | ¥240.00 | 满门槛，按 2.4 倍（`rate 0.4166667`） |
| ¥200 | ¥480.00 | 同上 |

预设按钮和自定义金额走同一套算法。档位和倍率优先读支付页自己的价格表（面板每次打开读一次，缓存一小时），读不到才用配置里的 `rechargeTiers` 兜底，这时预计到账旁会标「按插件配置估算」，不会把估算说成实时值。

点「前往支付」会在新标签页打开支付页（自动跟随当前浅色/深色主题），付款后自动轮询状态并刷新余额，右下角对账区间会显示订单号与剩余有效期。下方是兑换码入口；自建站把 `payBase` 留空时会隐藏在线支付，仍保留兑换码入口。

### 模型

- 列出全部上游模型，勾选决定对话里显示哪些（全部勾选 = 不做限制）
- 容量数字可点，行内直接改这个模型的上下文窗口
- 超过 4 个模型时出现搜索框，支持按模型 ID 或名称筛选
- 显示容量来源：无标记 = 上游声明，`实测` = 内置实测表，`参考` = 公开模型表，`默认` = 兜底值，`手填` = 你自己改的
- **DeepSeek 系列始终排在最前**，其余按字母序。网关挂 50 个模型时，你真正要用的那几个不该埋在中间
- **同一个模型不会出现两次**：这个网关把同一个 DeepSeek 模型写出好几种名字——
  `deepseek-v4.1-flash`、`deepseek/v4.1-flash`、`deepseek/deepseek-v4.1-flash` 指的是一个东西。
  插件按「家族 + 去掉重复家族前缀后的名字」判等，只留最朴素的那个写法；被并掉的名字记在 `aliases` 上，
  老会话里选的正是它时照旧可用，容量不会丢。`gpt-6-astra` 与 `gpt-6.1-astra`、`glm-5` 与 `glm-5.3`
  这种真的是两个模型的，不会被误并

### 诊断

一键跑七项检查：登录状态、访问令牌、API 密钥、账号资料、余额、密钥分组、模型目录。哪一项失败就直接标出原因，不用在几个区块之间猜。

失败信息会分清是谁的责任，这一条比「标红」重要：

| 看到什么 | 说明 |
|---|---|
| `站点自己出错了（HTTP 503），不是密钥的问题` | 站点在维护或挂了，别去重建密钥，等下再看 |
| `登录失效了，点「重新登录」` | 令牌过期或被撤销，本地会话要换新 |
| `网关拒绝了该密钥（可能未绑分组或已失效）` | 真是密钥的问题，去「密钥与账户」重建 |
| `余额为 0，充值后自动同步` | 不是故障，充值即恢复 |

站点 5xx 期间面板不会把上游英文原话（`gateway is down for maintenance`）直接印出来；恢复后 20 秒内自动重新同步目录，不用刷新页面。

---

## 思考等级

模型的思考档位由适配器**声明**，宿主只认声明过的 id——没声明就完全没有这个控件。插件对下列家族声明 `reasoning_effort`：

| 家族 | 档位 |
|---|---|
| `deepseek-v4*`、`deepseek-flash`、`deepseek-reasoner`、`deepseek-r1`、`gpt-5*`、`o3*`、`o4*` | 四档：极低 / 低 / 中 / 高 |
| `gpt-6.1-*`、`gpt-6.2-*` | 五档：低 / 中 / 高 / 很高 / 最高（这两个家族**拒绝** `minimal`，发了会直接不回话，所以不提供） |
| 其它 `gpt-6*` | 四档，同第一行 |

其它模型默认不给档位，因为无法确认上游认不认这个字段（认不出会忽略、也可能直接 400）。要让某个模型也出现档位，在 profile 的 `cordis.patch.yml` 里加：

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    reasoningModels: ["glm-5", "kimi-k3"]   # 按 id 片段匹配，额外声明支持档位
    defaultReasoningEffort: medium           # 可选；模型不支持这一档时自动忽略，不会把模型弄坏
```

选中的档位会以 `{"reasoning_effort": "<id>"}` 合并进请求体，和采样参数走同一条路径。面板的模型列表里，支持档位的模型会标注「思考 N 档」。

## 命令与工具

```
/sub2api status    余额 · 模型数 · 密钥 · 账号（一行）
/sub2api models    对话里可选的模型（`models all` 列全部）
/sub2api balance   余额与订阅
/sub2api recharge  充值入口
/sub2api help      用法
```

**要带一个动词。** 只输 `/sub2api` 时宿主只是把参数提示填进输入框（`/sub2api [status|models|balance|recharge]`），
不会执行——这是宿主的命令交互方式，不是插件的问题。加个 `status` 就出结果。

每条命令的答案都是**一行**：宿主把命令结果显示成一条紧凑行，并把里面的换行吃掉，多行文本会连成
一句话再被截断（早先的版本就是这样，`余额 ¥0.00 · 1 个模型可选 · 密钥 sk-fak…Oodp 账号 cmd@example.com 余额 ¥0.00 密…`）。
所以这里把「最重要的三个数」放最前：余额、可选模型数、密钥尾号。

Agent 工具（只读）：`sub2api_status`、`sub2api_models`。模型可以回答「我还有多少额度」，但不会替你花钱。

![命令输出的样子](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/commands.png)

---

## 安全与隐私

插件会用到你的邮箱密码，所以这一节把边界写清楚。完整版：[docs/security.md](docs/security.md)；
漏洞怎么私下报：[SECURITY.md](SECURITY.md)。

**存了什么、存在哪**

| 数据 | 位置 | 权限 |
|---|---|---|
| 登录会话（token） | DSH 凭据库 record `llm-sub2api-<profile>/session` | 0600 |
| API Key | 凭据引用 `SUB2API_API_KEY_<PROFILE>` | 0600 |
| 模型目录缓存 | `$DSH_HOME/sub2api-models.json`（跨 profile 共用） | 0600 |
| 面板状态（白名单 + 逐模型容量） | `$DSH_HOME/sub2api-panel-<profile>.json` | 0600 |
| 密码 | **不保存**，只在登录那一次请求里出现 | — |

会话与密钥都按 profile 隔离：同一个 `$DSH_HOME` 下开第二个 profile，不会穿上第一个的账号。
（升级前那种全局记录只会被**一个** profile 继承，其余保持未登录。）

**几条硬规则**

- 地址既不是 HTTPS 也不是本机时，登录和注册会直接报 `insecure_transport`、不发请求，密码不会明文出门。
- 日志、状态接口和面板里都不会出现完整密钥；错误体会被解包成可读文案，不会出现 `[object Object]`。
- 默认连的是作者运营的公共网关 `https://sub.svpai.net`，不想把对话交给它就把地址改成自建的 sub2api，其余功能不变。
- 没有遥测，只在你要用的链路上发数据：网关和（可选的）支付站。
- 支付链接里的 `token` 只在点「去支付」时生成，不落盘、不写日志。

**面板路由的暴露面**

`/api/sub2api/*` 只接受回环或同源请求，浏览器声明 `Sec-Fetch-Site: cross-site` 的一律返回 403；写操作还要求 `Content-Type: application/json`（同源页里的表单式请求先过同源，再被 415 拒绝）。因为宿主本身没提供权限校验能力，这些路由没有 DSH 自身的鉴权，别把 DSH 端口直接暴露到公网。

如果要挡住浏览器通过 DNS rebinding 访问这些接口，可以开 `strictHost`（默认关，见[配置](#配置)）：开启后每个请求的 `Host` 必须是回环地址或 DSH 的绑定地址，否则返回 403。代价是用域名访问 DSH 时会被自己挡住，所以它适合「已经放在公网边上、前面还有一层鉴权」的部署。

## 把用户的密钥放进指定分组

安装时随包下发的 bundle 配置已经把 `keyGroup` 设成公共站的聚合分组 `-用户-`，用默认网关不需要额外改动。登录时插件会检查账号下这把密钥在不在该分组；不在就新建一把切过去、立刻生效，旧密钥保留（不会删别人可能还在用的密钥）。

自建网关如果没有 `-用户-` 这个分组，插件也不会卡住。找不到同名分组时，会回落到按平台挑组（优先 OpenAI 兼容的那个，其次是非独占分组），照常可用。要指定自己的分组，覆盖这一行即可：

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    keyGroup: "你的分组名"     # 名字或数字 id 都行
```

填名字或 id 都行：站点上看到的是名字，API 要的是 id，让运营自己换算只会多一个出错机会。

> 分组里列出某个模型，不代表一定调得通。2026-12-07 本站 `-用户-` 曾经列了 134 个模型却一个都调不通（当时它的 `model_allowlist` 还没启用，列的是过期清单）；运营方修好之后现在列 31 个，其中 20 个能正常返回，剩下的是配置问题（复合分组里的映射歧义、超出套餐、已下线模型）和 5 个本来就不走 chat 接口的图片模型。
>
> 插件只读 `/v1/models` 这份清单，不会主动向模型发请求（探测与测量都会花 token，已移除）。分组里的模型能不能真正调通，要你发消息时才知道。

## 配置

插件行写在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`：

```yaml
- id: llm-sub2api
  name: "dsh-sub2api"
  config:
    apiBase: "https://sub.svpai.net"
    payBase: "https://pay.svpai.net"
    apiKeyEnv: SUB2API_API_KEY
```

| 字段 | 默认值 | 说明 |
|---|---|---|
| `apiBase` | `https://sub.svpai.net` | 中转站地址，末尾 `/v1` 会被去掉 |
| `payBase` | `https://pay.svpai.net` | 充值中转站地址 |
| `apiKeyEnv` | `SUB2API_API_KEY` | 存 API Key 的凭据引用名 |
| `keyName` | `dsh` | 自动创建/复用的密钥名 |
| `groupId` | 自动选择 | 强制指定密钥所属分组（数字 id） |
| `keyGroup` | 留空（不切换） | 把密钥放进这个分组，可填**分组名**或 id；配置后若当前密钥不在该分组，会**新建一把并自动切过去**，旧密钥保留 |
| `requestTimeoutMs` | 300000 | 普通请求超时 |
| `streamIdleTimeoutMs` | 300000 | 流式请求空闲超时 |
| `modelsCachePath` | `$DSH_HOME/sub2api-models.json` | 模型目录缓存 |
| `panelPath` | `$DSH_HOME/sub2api-panel-<profile>.json` | 面板状态（可见模型 + 手填/实测容量），按 profile 隔离 |
| `visibleModels` | 全部 | 运营方统一指定可见模型（优先于面板选择） |
| `contextWindow` | 逐模型解析 | 强制覆盖**所有**模型的上下文窗口 |
| `defaultContextWindow` | 128000 | 上游未声明时的兜底值 |
| `rechargeMultiplier` | 2 | 基础档每 1 元到账多少额度，用作支付页价格表不可用时的预估 |
| `rechargeTiers` | `[{minYuan: 100, rate: 0.4166667}]` | 兜底阶梯（优先读支付页实时值）。`minYuan` 是含起点的本金门槛，`rate` 是成本系数，到账 = 本金 / rate；0.4166667 即 2.4 倍 |
| `showSidebarQuota` | false | 侧边栏余额卡片 |
| `autoProvision` | true | 登录后自动建 Key |
| `announceToAgent` | true | 向 agent 注入插件说明 |
| `strictHost` | false | 只接受 `Host` 为回环或绑定地址的请求（防 DNS rebinding）。用域名访问 DSH 时必须留空 |

---

## 三个必须知道的机制

### 1. 密钥分组

网关会拒绝**没有分组的密钥**（`API key is not assigned to a group`），所以自动选择必须有确定结果：

1. 配置里的 `groupId`
2. 账号 `allowed_groups` 里能匹配到的组
3. 只有一个组时就用它
4. 多个组时优先 `platform` 为 `openai` 的组（中间层走 `chat/completions`，别的平台服务不了）
5. 否则取第一个非独占组

### 2. 余额为 0 拿不到模型，到账后自动同步

网关对 `/v1/models` 有余额门槛，零余额直接 `403 INSUFFICIENT_BALANCE`：

```
[200] POST /api/v1/keys         → 正常返回明文 key
[403] GET  /v1/models           → {"code":"INSUFFICIENT_BALANCE"}
[200] GET  /v1/sub2api/billing  → 正常（Key 绑分组后）
[404] GET  /api/v1/models       → 控制面没有模型接口
```

遇到这个 403，插件会把它当成待充值状态处理，在面板里显示「余额不足，暂时拿不到模型列表」和「去充值」，不按故障报错。

充值到账后不用手动刷新。面板每 45 秒静默读一次状态，宿主机发现余额从 0 变成正数且目录仍为空时，会自己重新拉一次模型并通知选择器；失败后有两分钟退避，避免空分组被反复重试。

> 运营建议：给新用户送一点初始余额，否则注册完第一屏必然是空的。

### 3. 上下文窗口

DSH 切换模型前要算容量，拿不到就拒绝：

```
Cannot switch to sub2api/...: no context capacity; configure contextWindow on that adapter model
```

多数上游的 `/v1/models` 根本不带 `context_length`，插件只能逐级回退到实测表或兜底值（完整优先级、每一级的可信度和面板标注见[上下文窗口从哪来](#上下文窗口从哪来)）。手填容量时注意：填大了上游会报 400，填小了会提前压缩；拿不准就让面板去测。

---

## 上下文窗口从哪来

> 24 个模型的实测值和测量方法整理成了独立页面：[docs/context-windows.md](docs/context-windows.md)。
> 仓库里还有一份 `docs/context-windows.html` 静态页，可从 GitHub 下载后本地打开（GitHub 直接点开只会显示源码）。

2026-11-20 那轮探测里，网关 `/v1/models` 返回的 46 个模型全部只有模型 id，没有任何容量字段。插件如果不自己维护这些数字，所有模型就只能按默认值显示，这也是「有些模型居然只有 128k」的原因。另一方面，高估比低估危险：宿主会以为还有空间、压缩得太晚，请求直接在上游回 400。

容量按这个顺序解析，面板会给每一行标出来源：

| 优先级 | 来源 | 面板标注 | 说明 |
|---|---|---|---|
| 1 | 配置 `contextWindow` | 设置 | 全局强制，所有模型一个值 |
| 2 | 面板里手填 | 手填 | 你在这个模型那一行改的数字 |
| 3 | 上游在 `/v1/models` 里声明 | 上游 | 有就信它 |
| 4 | **实测表** `lib/model-registry.js` | 实测 | 在本网关测出来的，见下 |
| 4 | 公开模型表（LiteLLM registry） | 参考 | 只是提示：本站实测过它既高估也低估 |
| 5 | `defaultContextWindow`（默认 128000） | 默认 | 什么都没提到时的兜底 |

实测表里的数字全部由脚本（`scripts/build-model-registry.mjs`）实地测得，没有抄公开资料。做法是发一个超过模型容量的 prompt，服务端会在生成前拒绝并报出上限；不报具体数字的模型（比如 gpt 系列只说 "Your input exceeds the context window"）就用二分法在「能过」和「过不了」之间逼近，取被拒绝的最小值，确保不会高估。被拒的请求不计费。

几个常被问到的值（完整 24 条见 [docs/context-windows.md](docs/context-windows.md)）：

| 模型 | 上下文 |
|---|---|
| `deepseek-flash` / `deepseek-pro` / `deepseek-v4-pro` / `deepseek-v4.1-flash`（含 `deepseek/` 前缀别名） | 1,048,576 |
| `gpt-5.6-*` / `gpt-6-*` / `gpt-6.1-*` / `gpt-reserve` / `codex-auto-review` | 950,272 |
| `gpt-6.2-astra` | 524,288 |
| `glm-5.3` | 1,048,576 |
| `grok-4.7` | 131,072 |
| `qwen3.8-max` | 1,015,808 |
| `muse-image` / `muse-spark` | 2,097,152 |
| `muse-video` | 262,144 |

这些数字是在本站测的。把插件指向另一个 sub2api 时，同样的模型 id 背后可能挂着上下文更小的上游，面板因此会把它们降级标成「参考」：宁可少报一点，也别让长会话在压缩前撞 400。要改就在面板里手填一个数字。

面板里标「默认」的模型说明它的容量不在任何已知表里，点右侧数字可以直接手填。

## 自动重试

回答还没吐出第一个字之前，插件会自动重试这几类失败：

| 类型 | 典型表现 | 默认重试 |
|---|---|---|
| 连接中断 | `fetch failed`、`could not be reached`、socket reset | ✅ |
| 网关 5xx | openresty 返回 `502 Bad Gateway`（后端重启/上游账号异常） | ✅ |
| 限流 | HTTP 429 | ✅ |
| 空响应 | 200 但没有任何内容 | ✅ |
| 业务错误 | 401/403、余额不足、超长上下文 | ❌ 立即返回 |

已经吐出内容之后**绝不重试**——否则会把半截回答拼成两遍。

```yaml
llm-sub2api:
  retries: 2   # 0 关闭，最大 5
```

> 取舍：极少数情况下，网关其实已经受理并计费，只是响应在返回途中丢了，这时重试会多算一次。窗口很小，但如果你更在意账目精确，把 `retries` 设为 0。

## 部署在服务器 / Docker 上

插件面板走的是 DSH 自己的 Web 服务，所以只要 DSH 页面能打开，面板就能用。两种访问方式都支持：

- **本机**：`127.0.0.1` 直接访问。
- **另一台机器**（Docker、家里服务器、隧道、反代）：浏览器与 DSH 不同机也正常。插件的写接口只接受同源请求（`Origin` 与 `Host` 一致），跨站页面一律返回 403，既防别的网页偷偷调用，也不会因为不是本机就把你自己挡在外面。

Docker 里跑 DSH 时记得让宿主的 DSH 绑到容器网卡，否则端口映射转发不到：

```sh
dsh web --host <容器IP> --port 3080 --trusted-host <宿主地址:端口>
```

准备暴露到公网时，请在前面加一层自己的鉴权反代，因为这些路由没有 DSH 宿主级鉴权。同时建议打开 `strictHost`（见[配置](#配置)）来挡 DNS rebinding：开启后，`Host` 既不是回环也不是 DSH 绑定地址的请求都会被拒；代价是用域名访问时，要么把该域名设为绑定地址，要么走回环访问，否则会被自己挡住。

## 最近的版本都改了什么

完整记录在 [CHANGELOG.md](CHANGELOG.md) 与 [Releases](https://github.com/pscly/dsh-sub2api/releases)。
这里只留几条**你会直接感觉到**的，都在同一个网关与宿主上复现过：

| 版本 | 以前会怎样 | 现在 |
|---|---|---|
| 0.16.67 | 带 `contextSource` 的 agent 工具结果被宿主判成失败调用；重建密钥只增不减；第二个 profile 会穿上第一个的账号 | 工具可用、密钥替换、会话按 profile 认领 |
| 0.16.36 | 余额不足只显示英文 `Insufficient balance` | 中文说明 + 点哪里充值 |
| 0.16.35 | 断流只留 `terminated` / `This operation was aborted` | 说清是连接断了，以及该调哪个超时参数 |
| 0.16.33 | 同时点两次登录 → 账号上多出几个同名密钥 | 串行化，只建一个 |
| 0.16.31 | 写状态文件时崩溃 → 白名单和手填容量全丢 | 原子写入，要么旧的要么新的 |
| 0.16.30 | 站点上有同名 `dsh` 密钥（不是插件建的）也会被删 | 只删自己创建的 |
| 0.16.29 | 兑换码错误只说 `redeem code not found` | 分开说「不正确 / 已过期 / 已用过」 |
| 0.16.22 | 两个 profile 共用凭据 → 串账号 | 按 profile 隔离 |
| 0.16.21 | 登录后最多 5 分钟才筛掉点了就报错的模型 | 登录即筛 |
| 0.16.19 | `/sub2api models` 把估计值当实测值报 | 标注（实测 / 参考 / 设置 / 默认） |
| 0.16.14 | 代码能跑、商店说装不了（两处版本声明不一致） | 两处一致，有测试盯着 |
| 0.16.10 | DSH 0.2.3 上判为不兼容 | `engines.dsh` 上界放宽到 `<0.3.0` |

## 自己部署一个网关？

那你可以决定新用户注册后有没有额度。插件不产生额度，但**优惠码和注册直送两条路都走得通**，
怎么做、花费上限怎么控、先后顺序，写在
[docs/signup-credit.md](docs/signup-credit.md)。

## 改这个插件之前

宿主有几条不成文的硬约束，踩中了不会降级，会直接炸：凭据键的语法、凭据服务真实存在的方法、兼容性只认 `engines.dsh`、Docker 里必须绑具体地址等等。每一条都是在真实运行里撞出来的，连同当时的报错一起记在 [docs/host-constraints.md](docs/host-constraints.md)。

## 常见报错

插件把网关返回的错误**翻译成能照着做的一句话**。下表是当前代码实际处理的全部类型，
左边是你以前会看到的原文，右边是现在看到的。

| 网关原文 | 现在显示 | 你该做什么 |
|---|---|---|
| `API key is required in Authorization header` | **还没有登录 dsh-sub2api** | 去 设置 → dsh-sub2api 登录（请求根本不会发出） |
| `INSUFFICIENT_BALANCE`（余额为 0） | **账户余额不足，无法调用模型** | 面板里点「去充值」，到账自动恢复 |
| `INSUFFICIENT_BALANCE`（还有余额） | **额度不够这次请求** | 网关为进行中的请求先预扣了一笔：等几十秒，或换单次消耗更低的模型 |
| `GROUP_DELETED` / `分组已删除` | **密钥所属的分组已被站点删除** | 面板里点「重建」换新密钥 |
| `The input is longer than the model's context length` | **这条会话已经超过模型能接受的上下文长度** | 开新会话，或换上下文更大的模型 |
| `Model "x" is not available for this group` | **模型 x 当前分组已经不再提供** | 换模型，或点「刷新」重同步目录 |
| `INVALID_API_KEY` / `Invalid API key` | **这个密钥在站点上已失效** | 面板里点「重建密钥」 |
| `Invalid request: Key: 'RegisterRequest.Password'` | **密码不符合站点要求** | 换 6 位以上、且不与邮箱相同的密码 |
| `Invalid request: Key: 'RegisterRequest.Email'` | **邮箱地址不符合站点要求** | 换一个常用邮箱 |
| `Upstream service temporarily unavailable`（502） | **中转站的上游暂时不可用** | 等一会儿或换模型；重试变不出账号 |
| `acp-proxy failure: connect-timeout`（502） | **上游代理连不上它的目标** | 内网/VPN 链路问题，不在插件侧 |
| `<html>...502 Bad Gateway...openresty</html>` | **网关返回 502，后端当时不可用** | 看 `docker logs sub2api` |

上面的业务错误（401、余额不足、上下文超限）都会立即返回，再问一次答案也不会变；断连、5xx、429 和空响应只在吐出第一个字之前重试（默认 2 次），详见[自动重试](#自动重试)。

### `没有可用模型`

账号能登录、但模型目录是空的。通常是**余额为 0**：网关对 `/v1/models` 直接返回
`INSUFFICIENT_BALANCE`。充值到账后插件会自动重新同步，不需要重装或重启。
插件也自带一个 `deepseek-flash` 兜底，所以即使目录为空，选择器也不是空的。

### 设置页只有一行「HTTP 404：响应不是 JSON」

这是**插件后端没有挂载**：浏览器那一半加载了（所以设置页能渲染），但 `/api/sub2api/*`
一条都不存在。从插件 0.2.8 起，面板会直接说明并给出排查步骤。常见原因：

| 原因 | 怎么确认 |
|---|---|
| 装上了但没重启 | 重启 DSH 后再打开 |
| 插件被禁用 | 插件页确认已启用 |
| 宿主那一半加载失败 | 看 `~/.dsh/logs/startup-*.log` 里 `sub2api` 的报错 |
| 同一 profile 装了两份 | `dsh plugin list` 里出现两条 |

宿主启动日志里有一行 `[sub2api] 面板路由已注册：N 条（vX.Y.Z）`，有这行就说明后端活着。

### `fetch failed` / 连接中断

这类报错出在传输层（TCP/TLS 没建立起来，或建立后被对端断开），不属于业务错误：

1. 偶发断连会被重试吃掉，用户看不到。
2. 超长上下文首字往往要几十秒，超过 Node 内建 fetch 的 300 秒响应头超时就会报 `fetch failed`，把 `streamIdleTimeoutMs` 调大就行。
3. 如果网关侧没记录这条请求，问题出在链路上（DNS/CDN/代理），不在网关。

### 模型显示 128k 但应该更大

网关没报容量，模型也不在实测表里。在面板里点右侧数字手填一个容量。

## 回复"说着说着就停了"

这四种情况从外面看是一样的，谁都分不出来：模型自己认为任务结束、上游中途返回 5xx、
插件等到流空闲超时、客户端把连接断了。

插件会把**最近 8 次流式请求**记在内存里（设置 → dsh-sub2api → 诊断 → 「最近流式请求」）：

```
14:22:31 glm-5.3 · 12.3s · 42 片 · 正常结束
14:23:02 gpt-6.2-sol · 30.1s · 118 片 · 中途中断 · HTTP 503 · SERVER
```

- **正常结束** → 模型自己收尾了，不是故障；换更明确的指令或换模型
- **中途中断** → 上游断了，带上那行的状态码与错误码
- **被取消** → 你那边的连接断了（代理/网络），或你主动停止
- 记录**只在内存**，重启即清空，不包含任何对话内容

> 顺带提醒：图片模型（`gpt-image-*`、`muse-image` 之类）走对话接口时会立刻报错，表现也是"刚说一句就没了"。它们不该出现在对话的模型选择里。

## 反馈与客服

设置 → dsh-sub2api → **反馈** 标签页，填完点「打开邮件发送」即可。

- **合理反馈送 20 元额度红包**：报错、模型不可用、计费看不懂、想加功能，都算
- 一键会把上下文一起带上：插件版本、中转站地址、账号、可选模型数、自检结论
- **不包含 API 密钥，也不包含你的对话内容**
- 没有邮件客户端的话，用旁边的「复制内容」，发给 `pscly@outlook.com` 一样有效

收件地址是配置项 `feedbackEmail`（默认 `pscly@outlook.com`）。自建 sub2api 的人可以改成自己的邮箱，
改完这个页面就发给运营者本人。

## 开发

```sh
npm install --ignore-scripts --legacy-peer-deps   # 需要 Node >= 24.9
node scripts/link-host.mjs     # 链接宿主的 @deepseek-ai/* 包
npm test                       # 全部离线单元/边界/客户端测试（当前 119 项）
npm run check:all              # 发版前：未用导入、死导出、打包完整性、外链
```

测试项数由 `test/all.mjs` 与 [DEVELOPMENT.md](DEVELOPMENT.md) 的表格互相校验，数字对不上会直接失败，正文里因此不另写死容易过期的数。

宿主包是 **peer dependency**：插件必须和宿主共用同一份 `LlmAdapter`，否则注册表的 `instanceof` 会失败。npm 不会安装同时声明为 peer 的包，所以要靠 `scripts/link-host.mjs` 从已安装的 DSH 里链接过来（CI 也是这么做的）。

测试用假 sub2api、假支付站、假宿主跑**真实插件入口**，覆盖：注册开通、重复登录复用密钥、错误密码、零余额状态、充值解禁、流式对话、模型可见性、单模型容量覆盖、诊断、命令、登出清理、无头环境、缺服务降级、错误体解包、选组规则、客户端模块契约。

CI（GitHub Actions）在 Node 24（`engines.node` 声明的最低大版本）上跑同一套测试并校验打包内容。

## 许可证

GPL-3.0-only。协议层复用 `@dsh-ai-providers/openai-compatible`（GPL-3.0-only）。
