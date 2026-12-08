# dsh-sub2api

[English](README.en.md) | 中文

在 DeepSeek Harness 里接入 [sub2api](https://github.com/Wei-Shaw/sub2api) 网关。装完填一次邮箱和密码就能用。

**两种用法，同一个插件：**

- **用 Psapi 公共网关** —— 默认就是 `sub.svpai.net`，装上直接登录，不用配任何东西。
- **用你自己部署的 sub2api** —— 在设置里把「中转站地址」改成你的域名即可，其余功能完全一样（登录注册、自动建密钥、模型同步、余额、充值、兑换码）。

> sub2api 本身是开源网关，很多人在自建。这个插件不绑定任何一家：登录、密钥、模型目录、余额和充值全部通过网关自己的接口完成，所以只要对方跑的是 sub2api，就能用。

自建时如果没部署配套的支付站，把「充值地址」留空即可 —— 余额、模型、密钥这些照常工作，只是不显示充值入口。

装完只需在 **设置 → dsh-sub2api** 填入一次邮箱和密码，其余全部自动完成：

- 已有账号直接登录，没有账号自动注册，无需跳转浏览器
- 自动在账号下创建专用密钥 `dsh`，并写入本机凭据库
- 自动同步上游模型目录到模型选择器，不必手填接口地址、API Key 或模型名
- 余额、用量、订阅、兑换码、充值与运行诊断集中在同一个面板

首次对话不需要任何手动配置；若某一步没有生效，面板内的「运行诊断」会直接指出问题出在哪一项。

```
npm:  dsh-sub2api          https://www.npmjs.com/package/dsh-sub2api
repo: pscly/dsh-sub2api    https://github.com/pscly/dsh-sub2api
安装: dsh plugin add dsh-sub2api      需要 DSH ≥ 0.2.2-rc.1 且 < 0.3.0（含 0.2.3 alpha 线），装完重启 DSH
```

![模型与余额面板](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/models.png)

上面是「模型」页：勾选进对话选择器的模型、每个模型的实测上下文容量、以及右上角的余额与一键刷新。

![完整设置页](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/panel.png)

## 三步上手

1. 安装插件并重启 DSH：`dsh plugin add dsh-sub2api`
2. 打开 **设置 → dsh-sub2api**，填入邮箱和密码
3. 在模型选择器里选中 Psapi 的模型，直接开始对话

不需要准备 API Key、接口地址或模型清单——账号、密钥与模型目录都会自动就绪。详细安装方式见下一节。

---

## 它解决什么

手动接一个中转站要四步：拿账号 → 去后台建 Key → 把 Key 粘进设置 → 记住模型名。任何一步错，用户就卡住了。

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
dsh plugin --profile web add dsh-sub2api
```

也可以直接在 **插件 → 添加插件** 里搜 `dsh-sub2api`。

重启后打开 **设置 → dsh-sub2api**。

### 从 GitHub 装

```sh
dsh plugin --profile web add github:pscly/dsh-sub2api#v0.2.0
```

### DSH Desktop

Desktop 用的就是官方 Harness 插件体系，本插件只依赖官方契约（`llm` / `webServer` / `tools` / `commands` / `slots`），在桌面端原样可用。

托盘菜单打开的终端里，裸命令默认作用于当前激活的 profile：

```sh
dsh plugin add dsh-sub2api
```

装完**必须重启 DSH Desktop**，新的 bundle 才会进入 Loader 组合。

| Desktop 通道 | 内置 DSH | 本插件 |
|---|---|---|
| stable | 0.2.1-rc.3 | ✅ |
| beta | 0.2.2-rc.3 | ✅ |
| next | 0.2.2-rc.3 | ✅ |

插件声明 `>=0.2.1-rc.2 <0.2.3`，并固定 `@dsh-ai-providers/openai-compatible@0.7.0`——这个版本同时接受 0.2.1 与 0.2.2 两个通道。

插件市场的一键安装要求：单一 npm 包名、官方 registry 的 `latest` 是稳定版本、包内声明 `dsh.bundle.patch`。三条都满足。

---

## 内置模型与默认模型

安装后有两件事自动发生：

**1. DSH 的默认模型被改成 `sub2api/deepseek-flash`**

写进 profile 配置（`agent-default-model`），重启后依然生效。**只做一次** ——
你之后手动换成别的 provider，插件不会再抢回来。

**2. 永远自带一个 `deepseek-flash`**

零余额账号请求 `/v1/models` 会拿到 `403 INSUFFICIENT_BALANCE`，以前结果是模型选择器**完全空白**，装完像坏了一样。现在无论有没有余额、有没有同步成功，列表里至少有一个 `deepseek-flash`（上下文 1,048,576，实测值）；上游真的返回后，真实目录会覆盖它。

面板里它带一个「内置」标签，避免被误认为是上游列出来的。

## 聊天输入框右下角的余额徽章

插件在对话输入框的右下角（`conversation.input.right`）常驻一个小徽章：

![余额徽章](https://raw.githubusercontent.com/pscly/dsh-sub2api/main/assets/screenshots/badge.png)

```
● ¥12.34            正常
● ¥3.00             偏低（< 5 元，琥珀色）
● ¥0.00  去充值      余额为零（红色，点击直达支付页）
```

- 鼠标悬停显示详情：账号、可用模型数、是否待充值
- 余额正常时点击 = 刷新；余额为零时点击 = 打开支付页（未配置支付站时直达设置页）
- **仅在当前会话选中 `sub2api` 模型时显示**，切换到其他提供方或未登录时不渲染、不占位、不轮询
- 与设置页共用**同一份**状态和轮询（45 秒一次），不会重复请求

## 面板

设置左侧栏带有专属网关图标；打开后顶部是**账户与余额主卡**（连接状态、邮箱、今日用量、可用模型数、当前余额及快捷充值入口），下方通过四个分段标签页一屏直达：

| 标签页 | 里面有什么 |
|---|---|
| 模型 | 搜索、同步目录、勾选可见模型、行内修改逐模型上下文容量、异常路由提示与重新检查 |
| 充值（无支付站时显示「兑换码」） | 4 档金额卡片 + 自定义金额、预计到账、去支付与订单倒计时、兑换码 |
| 密钥与账户 | API 密钥掩码/复制/安全轮换、今日与累计用量、订阅进度条、网关信息与退出登录 |
| 诊断 | 一键核验登录态、访问令牌、密钥、账号资料、余额、密钥分组与模型目录 |

操作有回执：复制、刷新、保存选择、兑换、重建密钥都会在右上角弹一条提示；每个按钮只管自己的忙碌状态，不会因为别处刷新就整页变灰。

### 账户

邮箱、余额、今日/累计用量，以及订阅进度条（日/周/月）。并发数不展示（站点侧也已对用户隐藏）。未登录时是登录表单：一个邮箱 + 一个密码 + 一个「继续」按钮。

**一个表单两种结果**：先试登录，只有「凭据错误」才自动注册。所以

- 新邮箱 → 注册 → 直接进入
- 老邮箱密码对 → 登录
- 老邮箱密码错 → 提示「这个邮箱已注册，密码不正确」，**不会重复建号**

### API 密钥

显示掩码，点「复制」才临时取回明文（8 秒后自动隐藏）。密钥名固定为 `dsh`；「重建」需二次确认，且新建成功后才删除旧密钥，不是堆一堆。

### 余额与充值

个人站按单笔**充值本金**选档，支付尾差不计入本金。低于 ¥100 按五折，满 ¥100（含）按四五折。预计到账为 `本金 ÷ 折扣系数`，最终四舍五入到分：¥99.99 → ¥199.98，¥100 → ¥222.22，¥200 → ¥444.44。预设按钮与自定义金额使用同一算法。面板优先读取支付页价格表（缓存一小时），读取失败时使用插件配置。点「前往支付」在新标签页打开支付页（自动跟随当前浅色/深色主题），付款后自动轮询状态并刷新余额。下方是兑换码入口；自建站留空 `payBase` 时隐藏在线支付、仍保留兑换码入口。

### 模型

- 列出**全部**上游模型，勾选决定对话里显示哪些（全部勾选 = 不做限制）
- 容量数字可点，行内直接改这个模型的上下文窗口
- 超过 4 个模型时出现搜索框，支持按模型 ID 或名称筛选
- 显示容量来源：无标记=上游声明，`实测`=内置实测表，`参考`=公开模型表，`默认`=兜底值，`手填`=你自己改的

### 诊断

一键跑七项检查：登录状态、访问令牌、API 密钥、账号资料、余额、密钥分组、模型目录。失败的那一项直接标出原因，不用在几个区块之间猜。

---

## 思考等级

模型的思考档位由适配器**声明**，宿主只认声明过的 id——没声明就完全没有这个控件。插件对下列家族声明四档 `reasoning_effort`（极低 / 低 / 中 / 高）：

`deepseek-v4*`、`deepseek-flash`、`deepseek-reasoner`、`deepseek-r1`、`gpt-5*`、`o3*`、`o4*`

其它模型默认不给档位，因为无法确认上游认不认这个字段（认不出会忽略、也可能直接 400）。要让某个模型也出现档位，在配置里加：

```yaml
llm-sub2api:
  reasoningModels: ["glm-5", "kimi-k3"]   # 按 id 片段匹配
  defaultReasoningEffort: medium            # 可选，留空则用上游默认
```

选中的档位会以 `{"reasoning_effort": "<id>"}` 合并进请求体，和采样参数走同一条路径。面板的模型列表里，支持档位的模型会标注「思考 4 档」。

## 命令与工具

```
/sub2api           账号、密钥、余额、模型数量
/sub2api models    列出对话里可选的模型
/sub2api balance   余额与订阅
/sub2api recharge  充值入口
/sub2api help      用法
```

Agent 工具（只读）：`sub2api_status`、`sub2api_models`。模型可以回答「我还有多少额度」，但不会替你花钱。

---

## 安全与隐私

插件会用到你的邮箱密码，所以这一节把边界写清楚：**[docs/security.md](docs/security.md)**。

要点：

- **密码不落盘**，只在登录/注册那一次请求里用，之后丢弃
- **密钥存在 DSH 自己的凭据库**（`$DSH_HOME/.credentials.yaml`，权限 `0600`），按 profile 隔离，卸载即清
- **展示一律掩码**，日志、状态接口、面板里都不会出现完整密钥
- **密码永不明文出门**：地址不是 HTTPS 且不是本机时，登录直接拒绝发送
- **默认连的是公共网关** `https://sub.svpai.net`（作者运营）。不想把对话交给它，就把地址改成你自己的 sub2api，其余功能不变
- **没有遥测**，只在你要用的那条链路上发数据：网关 +（可选）支付站

面板的 `/api/sub2api/*` 路由只接受回环或同源请求、写操作要求 JSON；但它们**没有 DSH 自身的权限校验**
（宿主没提供这个能力），所以别把 DSH 端口直接暴露到公网。

## 把用户的密钥放进指定分组

如果站点有一个聚合分组（比如 `-用户-`），可以在配置里写：

```yaml
keyGroup: "-用户-"     # 或填数字 id
```

之后每个用户登录时，插件会检查自己的密钥是否在该分组；不在就**新建一把、切过去、立刻生效**，用户不需要做任何事，旧密钥也不会被删除。

用名字还是 id 都行——站点上看到的是名字，API 要的是 id，让运营自己换算只会多一个出错机会。

> **上线前请先测这个分组**：`/v1/models` 会列出分组声称支持的模型，但能不能真正调用是另一回事。
> 2026-12-07 实测本站 `-用户-`：列了 134 个模型，逐个探测 **0 个可用**
> （Claude 系 503 `No available accounts`，qwen/hy 系 400 `not supported by composite groups`），
> 同一时刻分组 `用户` 的 claude-opus-5 / glm-5.3 / deepseek-flash / gpt-6.2-sol 全部 200。
> 所以这个开关默认留空；分组修好后改一行即可，不需要升级插件。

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
| `panelPath` | `$DSH_HOME/sub2api-panel.json` | 面板状态（可见模型 + 手填容量） |
| `visibleModels` | 全部 | 运营方统一指定可见模型（优先于面板选择） |
| `contextWindow` | 逐模型解析 | 强制覆盖**所有**模型的上下文窗口 |
| `defaultContextWindow` | 128000 | 上游未声明时的兜底值 |
| `rechargeMultiplier` | 2 | 基础档每 1 元到账多少额度，用作支付页价格表不可用时的预估 |
| `rechargeTiers` | `[{minYuan: 100, rate: 0.4166667}]` | 兜底阶梯（优先读支付页实时值）。`minYuan` 是含起点的本金门槛，`rate` 是成本系数，到账 = 本金 / rate；0.4166667 即 2.4 倍 |
| `showSidebarQuota` | false | 侧边栏余额卡片 |
| `autoProvision` | true | 登录后自动建 Key |
| `announceToAgent` | true | 向 agent 注入插件说明 |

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

插件把它当作**待充值状态**而不是错误：面板显示「余额不足，暂时拿不到模型列表」+「去充值」。

**充值到账后不需要手动刷新**：面板每 45 秒静默读一次状态，宿主机发现余额从 0 变成正数且目录仍为空时，会自己重新拉一次模型并通知选择器。失败后有两分钟退避，避免空分组被反复重试。

> 运营建议：给新用户送一点初始余额，否则注册完第一屏必然是空的。

### 3. 上下文窗口

DSH 切换模型前要算容量，拿不到就拒绝：

```
Cannot switch to sub2api/...: no context capacity; configure contextWindow on that adapter model
```

`/v1/models` 是上游响应透传，多数上游不带 `context_length`，所以插件逐级回退：

1. 配置 `contextWindow`（全局）
2. 面板里手填的单模型值
3. 上游声明
4. 内置实测表（`deepseek-flash` / `deepseek-v4.1-flash` = 1,048,576，来自本站实测）
5. `defaultContextWindow`（默认 128000）

**填大了上游会 400，填小了会提前压缩**——拿不准就用面板里的手填值和诊断确认。

---

## 数据与安全

| 数据 | 位置 | 权限 |
|---|---|---|
| 登录会话（token） | DSH 凭据库 record `llm-sub2api/session` | 0600 |
| API Key | 凭据引用 `SUB2API_API_KEY` | 0600 |
| 模型目录缓存 | `$DSH_HOME/sub2api-models.json` | 0600 |
| 面板状态 | `$DSH_HOME/sub2api-panel.json` | 0600 |
| 密码 | **不保存** | — |

- 所有 `/api/sub2api/*` 路由只接受本机回环请求，非本机一律 403。
- 日志与错误信息不含 token、密钥或密码；错误体里的对象会被解包成可读文案，不会出现 `[object Object]`。
- 支付链接里的 `token` 只在用户点「去支付」时生成，不落盘、不写日志。

---

## 上下文窗口从哪来

> 实测数据与测量方法整理成了独立页面：[24 个模型的上下文上限实测](docs/context-windows.md)
>（也可以直接看[网页版](docs/context-windows.html)）


网关的 `/v1/models` **只返回模型 id，一个容量字段都没有**（46 个模型全是这样）。所以插件必须自己知道这些数字，
否则每个模型都只能按默认值显示——这也是「有些模型居然只有 128k」的原因。

容量按这个顺序解析：

| 优先级 | 来源 | 面板标注 |
|---|---|---|
| 1 | 配置里强制指定 | — |
| 2 | 面板里手动填 | 手填 |
| 3 | 上游在 `/v1/models` 里声明 | — |
| 4 | **实测表** `lib/model-context.js` | 实测 |
| 5 | 默认值（默认 128000） | 默认 |

实测表是**测出来的，不是抄的**：发一个超过模型容量的 prompt，服务端会在生成前拒绝并报出上限；
不报数字的模型（比如 gpt 系列只说 "Your input exceeds the context window"）就用二分法在「能过」和「过不了」之间逼近。
脚本在 `scripts/build-model-registry.mjs`，被拒的请求不计费。

已知实测值（2026-11-20）：

| 模型 | 上下文 |
|---|---|
| `deepseek-flash` / `deepseek-pro` / `deepseek-v4-pro` / `deepseek-v4.1-flash`（含 `deepseek/` 前缀别名） | 1,048,576 |
| `gpt-5.6-*` / `gpt-6-*` / `gpt-6.1-*` / `gpt-reserve` / `codex-auto-review` | 950,272 |
| `gpt-6.2-astra` | 524,288 |
| `qwen3.8-max` | 1,015,808 |
| `muse-image` | 2,097,152 |
| `muse-video` | 262,144 |

面板里标「默认」的模型就是**没测到**的（上游当时不可用），会有一行提示列出来，点右侧数字可以手填。

### 面板里点一下就补

模型卡片会列出「不知道真实容量」的模型，旁边有个 **自动测量容量** 按钮：插件用你当前的密钥向网关发超长请求，
把测得的值存进面板，立刻生效。**被拒绝的请求不计费；通过的那几次按实际输入计费**（一个 1M 模型通常几次、合计几十万输入 token）。账号不可用的模型会被跳过并报出来。

账号完全不可用时，也可以在仓库里跑命令批量补：

```sh
# 1) 重新测一遍（--only 可选，只测指定模型）
node scripts/measure-context.mjs --key sk-... --out /tmp/ctx.json

# 2) 生成插件用的表（第一个参数是开源注册表，第二个是实测结果）
node scripts/build-model-registry.mjs /tmp/lm_resume.json /tmp/ctx.json
npm test && npm publish
```

## 不可用的模型不会出现在选择器里

网关的目录不等于承诺：分组里列着一些**账号池已经服务不了**的模型，只有按发送时才会报错。
现在「刷新模型」会顺带给每个模型发一个单 token 请求，路由不到的（404 / 502）从对话的选择器里隐藏，
但仍在面板里列出来并说明原因——列表变短是可以解释的，不是凭空少东西。

- 一次扫描成本是几十个 token，面板上可以手动「重新检查」
- **超时不算不可用**：图像/视频模型本来就不响应聊天请求，隐藏一个能用的比留着更糟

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
- **另一台机器**（Docker、家里服务器、隧道、反代）：浏览器与 DSH 不同机也正常。插件的写接口只接受**同源**请求（`Origin` 与 `Host` 一致），跨站页面一律拒绝——这样既不会被别的网页偷偷调用，也不会因为「不是本机」把你自己挡在外面。

Docker 里跑 DSH 时记得让宿主的 DSH 绑到容器网卡，否则端口映射转发不到：

```sh
dsh web --host <容器IP> --port 3080 --trusted-host <宿主地址:端口>
```

## 最近的版本都改了什么

工程记录在 [CHANGELOG.md](CHANGELOG.md)。这一节只写**你会感觉到的东西**，每条都能对上
一次真实的复现。

### 修好了会让你丢数据的问题

| 版本 | 以前会怎样 | 现在 |
|---|---|---|
| 0.16.30 | 站点上有个叫 `dsh` 的密钥但不属于插件时，登录会**删掉它**再重建 | 只删自己创建的；别人的原样保留 |
| 0.16.31 | 写入状态文件中途崩溃 → 半个 JSON → 白名单和手填容量**全部丢失** | 原子写入，要么旧的要么新的 |
| 0.16.33 | 同时点两次登录 → 账号上多出**几个同名密钥** | 只建一个 |

### 修好了会让你看不懂的问题

| 版本 | 以前会看到 | 现在 |
|---|---|---|
| 0.16.35 | `terminated`、`This operation was aborted` | 连接中断了 + 该调哪个超时参数 |
| 0.16.36 | `Insufficient balance`（英文） | 余额不足 + 点哪里充值 |
| 0.16.29 | `redeem code not found` | 兑换码不正确 / 已过期 / 已用过 |
| 0.16.15 | `Invalid request: Key: 'RegisterRequest.Password'` | 密码不符合站点要求 |
| 0.16.16 | `{"code":"INVALID_API_KEY"}` | 密钥已失效 + 点「重建密钥」 |

### 修好了会卡住你的问题

| 版本 | 以前会怎样 | 现在 |
|---|---|---|
| 0.16.28 | 点「测量容量」对长上下文模型**直接失败** | 给出保守下界 |
| 0.16.21 | 登录后最多 5 分钟才筛掉点了就报错的模型 | 登录即筛 |
| 0.16.19 | `/sub2api models` 把估计值当实测值报 | 标注（实测 / 参考 / 设置 / 默认） |

### 装不上的问题

| 版本 | 以前会怎样 | 现在 |
|---|---|---|
| 0.16.10 | 在 DSH 0.2.3 上判为不兼容 | 支持 `>=0.2.2-rc.1 <0.3.0` |
| 0.16.14 | 代码能跑，商店却显示装不了（两处版本声明不一致） | 两处一致，且有测试盯着 |
| 0.16.11 / 0.16.12 | 从别的机器打开面板 → `forbidden: loopback-only` / `415` | 同源即可访问 |

### 用多个 profile 的人

| 版本 | 以前会怎样 | 现在 |
|---|---|---|
| 0.16.22 | 两个 profile 共用一份凭据 → **串账号**，一边登出另一边也掉线 | 按 profile 隔离 |

## 自己部署一个网关？

那你可以决定新用户注册后有没有额度。插件不产生额度，但**优惠码和注册直送两条路都走得通**，
怎么做、花费上限怎么控、先后顺序，写在
[docs/signup-credit.md](docs/signup-credit.md)。

## 改这个插件之前

宿主有几条不成文的硬约束，违反了不是降级而是直接炸——凭据键的语法、凭据服务真实存在的方法、
兼容性只认 `engines.dsh`、Docker 里必须绑具体地址等等。每一条都是在真实运行里撞出来的，
连同当时的报错一起记在 [docs/host-constraints.md](docs/host-constraints.md)。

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

重试规则：**只在吐出第一个字之前重试**（断连、5xx、429、空响应各重试，默认 2 次），
业务错误（401、余额不足、上下文超限）立即返回，因为再问一次答案也不会变。
已经显示出来的回复绝不会重发，避免拼成两遍。

### `没有可用模型`

账号能登录、但模型目录是空的。通常是**余额为 0**：网关对 `/v1/models` 直接返回
`INSUFFICIENT_BALANCE`。充值到账后插件会自动重新同步，不需要重装或重启。
插件也自带一个 `deepseek-flash` 兜底，所以即使目录为空，选择器也不是空的。

### 设置页只有一行「HTTP 404：响应不是 JSON」

这是**插件后端没有挂载**：浏览器那一半加载了（所以设置页能渲染），但 `/api/sub2api/*`
一条都不存在。从 0.2.8 起，面板会直接说明并给出排查步骤。常见原因：

| 原因 | 怎么确认 |
|---|---|
| 装上了但没重启 | 重启 DSH 后再打开 |
| 插件被禁用 | 插件页确认已启用 |
| 宿主那一半加载失败 | 看 `~/.dsh/logs/startup-*.log` 里 `sub2api` 的报错 |
| 同一 profile 装了两份 | `dsh plugin list` 里出现两条 |

宿主启动日志里有一行 `[sub2api] 面板路由已注册：N 条（vX.Y.Z）`——**有这行就说明后端活着**。

### `fetch failed` / 连接中断

**传输层**失败，不是业务错误：TCP/TLS 没建立起来，或建立后被对端断开。

1. **偶发就是被重试吃掉了**，用户看不到。
2. **超长上下文**首字要几十秒，超过 Node 内建 fetch 的 300 秒响应头超时就会以
   `fetch failed` 出现——把 `streamIdleTimeoutMs` 调大。
3. **网关侧没记录这条请求**，说明问题在链路上（DNS/CDN/代理），不在网关。

### 模型显示 128k 但应该更大

网关没报容量，模型也不在实测表里。面板里手填，或跑仓库里的测量脚本（见
[上下文窗口从哪来](#上下文窗口从哪来)）。

## 开发

```sh
npm install --ignore-scripts --legacy-peer-deps
node scripts/link-host.mjs     # 链接宿主的 @deepseek-ai/* 包
npm test                       # 51 项检查，全部离线
```

宿主包是 **peer dependency**：插件必须和宿主共用同一份 `LlmAdapter`，否则注册表的 `instanceof` 会失败。npm 不会安装同时声明为 peer 的包，所以要靠 `scripts/link-host.mjs` 从已安装的 DSH 里链接过来（CI 也是这么做的）。

测试用假 sub2api、假支付站、假宿主跑**真实插件入口**，覆盖：注册开通、重复登录复用密钥、错误密码、零余额状态、充值解禁、流式对话、模型可见性、单模型容量覆盖、诊断、命令、登出清理、无头环境、缺服务降级、错误体解包、选组规则、客户端模块契约。

CI（GitHub Actions）在 Node 22 与 24 上跑同一套测试并校验打包内容。

## 许可证

GPL-3.0-only。协议层复用 `@dsh-ai-providers/openai-compatible`（GPL-3.0-only）。
