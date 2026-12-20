# Changelog

## 0.16.102

- 初始化记录仅在本次登录显示，切换账号或重新登录后不再显示之前的密钥错误。
- 密钥列表中出现重复编号、页码错误或总数矛盾时，停止自动选取和创建，请先到站点核对。
- 换号、换密钥或切站导致回复停止时，DSH 会保留 `account_changed` 分类和中文说明，便于核对用量，避免误判为未知故障。
- 修复 Firefox 有时将余额的小数部分单独显示在下一行的问题，保留原有显示精度。
- 确认选模后，面板跟随 DSH 实际会话和默认模型变化。无需等待固定时长，也不重复设置默认值。选模与同步目录均不会调用推理接口。
- 重新登录同一账号或切换账号时，旧页面在检测到变化后收起原表单。旧提交和晚到的响应不能覆盖新登录。升级后请重新加载所有标签页。
- 断线恢复后，面板只重新读取状态。不会自动重交操作。已发出的请求可能计费，请先核对原账号的记录。
- 账号、站点或密钥切换后停止沿用旧回复流。在可识别同一轮请求的 DSH 版本中，阻止工具续答改用新凭据。
- 断网时不再预开空白收银台。恢复连接后请先核对原订单。旧页面留下的金额、支付入口和兑换码不会转交给新登录。
- 当密钥的分组字段相互矛盾时，优先复用分组明确的可用密钥。无法确认目标分组时停止自动补建，并提示核对。
- 离线版本检查新增 `view` 提示。此检查只读取磁盘版本，不能确认旧进程是否已停止。
- 目录为空或格式错误时给出实际诊断结果。反馈和错误提示减少敏感信息，保留本地诊断，不新增遥测上传。
- 仅随包分发可复现的[对话协议组件](docs/TRANSPORT.md)。由宿主提供 DSH 模块，避免旧协议包对 DSH 0.3 候选版的依赖冲突。

## 0.16.101

- 站点在后台保留密钥改组时，重新打开账户页或自检即可核对分组。确认变化后，清除旧目录及倍率。若新目录暂不可用，旧型号不会重新出现。
- 公共站沿用已有的倍率读取来识别两种公开分组名称的变化。普通轮询不枚举密钥，其他站点沿用原接口。手动刷新目录后会重新核对倍率。
- 切换密钥时拦截迟到的诊断和费率结果。分组变化后，旧页面上未确认的模型选择和设置需要重新核对。保留登录、待核对订单和旧密钥，不发起模型测试。
- 读取目录遇到权限或余额限制时，引导核对分组、权限和余额，避免把读取目录说成模型调用。

## 0.16.100

- 公共站直接接入与安装包采用相同的默认分组偏好。已有凭据和明确留空的配置保持原样。
- 跨组重建保留原组有效密钥。同组重建仍只替换本插件管理的密钥。恢复缺失凭据时核对指定组名，避免同名密钥顺序或延迟返回覆盖手动选择。
- 换密钥后清理旧目录。拒绝旧标签页的重建和明文读取请求。站点返回的分组与请求不符时保留原有凭据。
- 提醒带前缀的型号和列表中的名称可能价格不同。保留已有会话的发送型号。修复翻页滚动中筛选用量时首条记录被跳过的问题。

- 上下文容量按来源标为内置、历史、参考、上游、设置、手填或默认。模型面板、命令和工具都区分内置记录与旧版本机记录。查看容量不调用模型。
- `deepseek-flash-poxian` 等带后缀的型号只沿用同系列参考值。修复只因名字中含有某个型号就继承其容量的问题。保留全部 54 条内置记录及手动和上游设置的优先级。

## 0.16.99

- 「密钥与账户」显示当前密钥的实际分组。诊断会说明该组与登录配置的差异、目录中合并的别名数量，以及重新登录前需要核对的事项。
- 仅在查看分组或手动诊断时读取密钥列表。遇到同名密钥、脱敏值或数据不完整时不猜测分组。读取期间切换账号会丢弃旧结果。不会为分组检查调用模型、轮换密钥或改变默认模型。
- 修正自建站的分组配置说明。离线版本检查器可识别尚未包含分组提示或到账后报价修正的版本。

## 0.16.98

- 首次打开、再次打开或复制支付链接前，先核对当前账号、支付站和原订单。只在明确等待付款时放行。再向 DSH 核对一次本地状态，不重复请求收银台，不重新下单。
- 查单失败或已经提交付款通知时，暂时收起支付入口。待付回执迟到、信息冲突或换号时，避免按错误结果继续付款。已经打开或复制到别处的链接无法由插件撤回。
- 收银台跳转不发送 DSH 页面来源。离线检查将 0.16.96 和 0.16.97 都归入 `checkout`，建议升级并重启。

## 0.16.97

- 同一页面内切走再返回充值时保留待核对状态。离线版本检查脚本会标出仍需更新充值交互的版本。
- 充值期间检测到换号或换站后隐藏旧金额和操作，等刷新成功再显示当前账号。刷新失败时继续保护原订单。重新核对身份后先回到模型页，避免自动查询新账号的订单。
- 合并重复的断网提示，区分暂未查到待付单、站点未提供实时订单和连接中断。建单回执缺少有效订单号或与收银台路径不符时先只读核对，已付款请勿重复支付。

## 0.16.96

- 提交充值后如连接中断，先只读查找原订单。找到时显示原单及收银台公布的金额，不自动打开支付页。结果仍不明确时，先在同一账号核对，已付款请勿重复支付。
- 离线版本检查脚本增加 `timeout` 标记，区分需要更新面板请求处理的版本。
- 面板读取响应时，超时限制现在覆盖从发出请求到读完 JSON 的全过程。代理只发响应头或传到一半停住时，面板会停止等待。保持原有超时时长，不自动重发。
- 请求超时不能证明服务端没有完成操作。兑换码提交后遇到断网或超时，请先核对账户余额和站点记录。

## 0.16.95

- 修复首次启动 DSH 时过早点选可选的插件侧栏入口，设置面板被新手引导关闭的问题。等待首次会话列表就绪，最多约 4 秒，不自动重开面板。
- 插件默认不自动重发模型请求。即使手动开启重试，识别到取消、超时或 408、504、524 时也停止重发。流式请求的诊断历史和重试日志保留归类和状态，省去上游报错正文和自定义代码。
- 从模型列表选择当前对话使用的型号，确认后返回对话。没有空闲主对话时仍可通过输入框手动选择。选择时不发送测试消息。DSH 也会记住新会话默认值，另有单独设置默认的操作。
- 未知余额不再被诊断为零，负余额按站点数值展示。只读取兑换回执里的明确数值，避免把缺失金额显示成 0。
- 修复续期与重新登录重叠时，旧请求可能覆盖新登录状态的问题。切换站点时会停止沿用原站点的登录凭据。确认登录失效后，立即移除本机旧密钥引用和模型目录，提示用原账号重新登录。
- 修复同一 DSH 配置在另一个标签页更换账号后，旧页面可能读到新账号用量的问题。当前页面与后端不一致时请刷新后核对。
- 在密钥与账户 → 近期用量中可以查看核账方法。只根据本页最近 100 条以内的记录，提示一分钟内多个型号的非流式用量。不会据此认定请求来源、发起额外模型调用或上传记录。
- 多配置离线检查脚本增加 `account` 标记，单独列出需要更新账号视图保护的两个版本。
- 用量页可展开本次运行的最近 8 次本机请求，分别识别对话、工具返回后的续答、上下文压缩和其他辅助请求。用户主动停止和接收中断也会留下记录。按时间与站点记录对照，不推断收费结果。
- 诊断摘要和反馈草稿只附带有限的状态信息，不自动附上邮箱、密钥、余额、站点地址或详细报错。浏览器禁止复制时可手动选中内容。
- 同一笔订单在两个标签页打开时，稍后核对的窗口也能看到已到账结果。合并同时发出的状态查询，到账后移除签名，换号或两分钟后清除确认标记。
- 在收银台暂不返回价目表时保留可读的金额上下限。下单前若查到的实时额度与页面估算不一致，先让用户重新确认。修正部分自建站阶梯折算的半分进位。

## 0.16.94

### 退出登录时保护当前会话

- 本地退出不再为了退出先续期。清除当前 DSH 的凭据后，仅向原站点提交本次登录的刷新凭据，请求结束当前会话。不会登出其他设备或删除站点 API 密钥。
- 站点未确认请求时单独提示。响应异常不影响本地清理，插件不自动重复退出请求。已签发的访问令牌可能在过期前仍有效。
- 补充并发续期、切站、网关 502 和退出后的续期测试。包含 0.16.93 的本地标题、充值状态和实扣核对改进。

## 0.16.93

### 升级与费用

运行 `dsh plugin --profile web add dsh-sub2api@latest`，换成你的 profile，重启所有相关 DSH 进程，在“设置 → dsh-sub2api”核对版本。0.16.90 已移除旧版模型探测和上下文测量。仍运行旧版的设备需要分别升级。

在已有的 profile 上运行 `dsh plugin --profile web list dsh-apis dsh-sub2api --depth 0`，可核对这两个包的本地版本。面板与命令显示的版本不一致时，请检查是否连到了另一台设备、另一个 profile，或仍在运行的旧进程。

- 插件默认在运行 DSH 的设备处理会话标题，不自动重发断开的对话，也不再改写安装用户的默认模型。实际对话、宿主压缩和后续推理仍可能计费。
- 区分人民币、到账额度、基础用量和分组实扣。按历史记录显示已扣金额，新增近期用量核对。站点异常或返回空缺字段时，不推算一笔不存在的零费用。
- 适配收银台阶梯报价、金额范围、待支付订单与确认中状态。已有订单时阻止另建订单。已收款但入账失败时提醒核对，防止重复付款。
- 网页入口由站点自行登录。插件不再通过浏览器入口或命令传递访问令牌。站点验证、注册、支付由用户主动操作。
- 支持公共收银台的请求头授权协商，兼容旧接口。后台遇到余额限制时减少目录重试，检测到入账后可立即同步。
- 修复退出、切换账号和并发操作时的凭据与目录隔离。面板路由要求 DSH 身份，保留来源检查。新增支付及费用相关回归测试。
- 需要注册时可直接进入注册页，减少无效的登录尝试。充值前明确消费组倍率和预计到账额度。确认到账或兑换成功后可直接进入模型页。
- 复制密钥保持掩码，手动查看 8 秒后隐藏。先保存新密钥，再尝试作废插件能确认归属的旧密钥。

## 0.16.92 (2026-12-15)

**隔离环境全流程走查修掉的两处小毛病**

- **同步数 / 诊断数按折叠后算**：上游同时给了 `deepseek-v4.1-flash` 和
  `deepseek/deepseek-v4.1-flash` 时，面板会把这一对折成一行（13 行），但「已同步 N 个模型」的
  toast、登录开通步骤和诊断的「模型目录」仍报原始条数（14）。现在统一返回折叠后的数，三处一致。
- **「余额不足」也认服务端原话**：自动同步的自退避只看 `error.code === INSUFFICIENT_BALANCE`；
  如果网关经另一层包装只剩一句 `Insufficient account balance`（没有 code 字段），充值/兑换码到账后
  目录会被那 2 分钟的失败退避挡住。现在和诊断一样，code 或 message 命中任一即可立即解除退避。

- **旧的可选清单不再把选择器藏光**：`allowed` 里保存的模型 id 若在新目录里一个都不存在（换账号、
  换分组、运营下架模型），原来会让 `visible()` 匹配到 0 个模型，选择器只显示「请选择模型」，
  必须回面板重按「全选+保存」。现在只保留目录里仍存在的 id，全空时按「没选=显示全部」处理。

新增 `[DE]`（别名折叠计数、余额不足的 code/message 两种写法）与 `[DF]`（旧选择裁剪）。
`test/edges.mjs` 104 → 106，总计 21 + 106 + 15 = 142。

## 0.16.91 (2026-12-15)

**提示词缓存命中率：真站点全流程实测，另修一处「最近一次」读数错位**

真站点（测试账号充值后）、dsh-sub2api 0.16.90，逐请求看网关 `usage_logs.cache_read_tokens`：

| 场景 | 每次请求的缓存命中 |
|---|---|
| `deepseek-flash` 连续对话 | 92% → 98% → 98% → 99% |
| 新会话第一句 | 92%（system + tools 前缀与别的会话共享，已经预热） |
| 带工具调用的一轮（2 步） | 98% → 99% |
| 中途把推理等级从 Default 调到「高」 | 98%（不受影响） |
| 换到 `deepseek-v4.1-flash` | 0%（该模型走到 OpenCode 桥接账号，桥后面是多个后端，前缀缓存不共享；10 次完全相同的直连请求只有 1 次命中） |
| 再切回 `deepseek-flash` | 92%–98%（原有缓存还在） |
| 会话标题生成（`minimal`） | 0%，但每次只有约 165 token |

结论：**走插件本身不降命中率**——请求和直连网关逐字节一致，前缀只增不改，粘性会话按
「模型 + tools + system + 首条用户消息」把请求固定在同一账号（3 天 DSH 流量：同账号 92.3%，
切了账号 32.3%）。命中率低的两种情况都发生在插件之外：换模型的第一句（必然）、以及网关把请求
路由到另一个上游账号（粘性会话过期 1 小时 / 故障转移 / 桥接账号自身池化）。

**修掉的一处错位**：诊断里「提示词缓存」原来只挑「有数字的那几次」里最新的一条，于是最近的
`deepseek-v4.1-flash` 请求全都没返回缓存字段时，页面还显示上一个模型的 92% 并写着「最近一次」。
现在按最新一次请求的真实结果来说话：

- 最新一次有数字 → `最近一次（deepseek-flash）命中 92%，有缓存数据的 1 次平均 92%；另有 3 次上游没返回缓存信息`
- 最新一次没数字 → `最近一次请求（deepseek-v4.1-flash）上游没返回缓存信息；有缓存数据的 N 次平均 X%`
- 最新一次是 0% → 标黄并列出常见原因
- 「最近流式请求」里没有缓存字段的那行也标 `上游未报缓存`

新增 `[DD]`（`describeCache` 纯函数：有数字 / 没数字 / 0% / 空），edges 104，总计
21 + 104 + 15 = 140。

## 0.16.90 (2026-12-13)

**去掉两样会花钱的东西：可用性探测与容量测量**

这两件事都是一模型一次（或几次）真实 chat 请求，花的是用户余额：

- `sweepHealth`：每个模型发一个单 token 请求，看能否路由。登录时跑一次、后台每 15 分钟一次、
  「同步目录」也顺带跑一次——58 个模型就是 58 次/回。
- `measureContext`：发超长 prompt 二分逼出上下文上限，一次几十万输入 token。

你的要求是「只检测有哪些模型、不要跑模型检测」，所以一起删掉了：

| 删掉的东西 | 现在 |
|---|---|
| `GET /api/sub2api/models/health` 与 `models/measure` 两条路由 | 不存在（404） |
| 后台 15 分钟可用性扫描、登录后的首次扫描、刷新目录时顺带扫描 | 只剩定时读 `/v1/models` 清单（不花钱） |
| `lib/sub2api/health.js`、`lib/sub2api/measure.js` | 整个文件删除 |
| 面板模型页的「不可用 N 个 / 重新检查」、「测量这 N 个模型的容量」 | 删掉 |
| `snapshot().unavailable`、health 表、72h/15min TTL、持久化的 `health` 字段 | 删掉（旧缓存里的 `health` 字段会被忽略） |

模型能不能真正调通，要发消息时才知道——插件不再替用户「试」。`lib/model-registry.js` 里那份历史实测
表仍在（静态数据，读取不花钱），面板照旧标「实测/参考」。

**真站点验证（充了钱的账号）**

| 动作 | 余额变化 |
|---|---|
| 登录（含新建密钥、拉目录 41 个模型） | ¥9.89073324 → 不变 |
| 连点两次「同步目录」 | 不变 |
| 运行诊断 | 不变 |
| 等 1 分钟（后台 tick） | 不变 |
| 发一句话（唯一一次真实模型调用） | −¥0.021 = ¥9.86956466 |

测试：`smoke` 里原来的「不可用自动隐藏」「自动测量容量」两条换成了「目录只读不探」——
断言刷新目录 0 次 chat 请求、两条路由 404、模型坏不坏都照样列在清单里。删除 `[AX]`/`[AR]`/`[AK]`
（测的是已删除的模块）与 `[DA]`/`[DB]`（探测缓存与不可用行标记）。总计 21 + 103 + 15 = 139。

## 0.16.89 (2026-12-13)

**「没有缓存数据」和「命中 0%」分开了**

真站点上实测看到的：新建会话第一轮，上游的 usage 里**根本没有缓存字段**（多数网关用
`omitempty`，0 会整个省略），而 DSH 输入框下面照样显示「缓存命中 0%」。于是面板和诊断都
只能干瞪眼——看不出是「真的一次都没命中」还是「上游根本没告诉我们」。

现在适配器把这两种情况区分开：

- usage 里有缓存字段（哪怕是 0）→ 算比例；显式 0 才是 0%；
- usage 里完全没有这个字段 → 记 `cacheUnknown`，诊断里说
  「最近 N 次请求上游都没返回缓存信息（新会话第一轮、或这个上游不统计）。对话变长后仍不出现，
  说明是上游不报」。

**真站点实测（这个账号充了 5 元之后跑的）**

| 场景 | 结果 |
|---|---|
| 全新会话第一轮 | 上游不返回缓存字段 → 诊断说「没返回缓存信息」，不再假装 0% |
| 同一会话接着聊 | `缓存 99%`（44 个模型、42 片的真实流），诊断「最近一次命中 99%」 |
| 点两次「同步目录」 | 探测时间戳不变——一次都没有重探（42 个模型的结论复用） |
| 各模型族的 usage 形状 | deepseek 系不带缓存字段、claude-haiku-5-5 带 `prompt_tokens_details.cached_tokens`（实测 1545/1931）、glm-5.3 什么都不带 |
| 整轮测试花掉 | ¥0.11（42 个模型探测 + 若干次聊天 + 一次 claude 探测） |

新增 `[DC]`：有字段算比例、无字段标 unknown、显式 0 才是 0%。总计 22 + 108 + 15 = 145。

## 0.16.88 (2026-12-13)

**探测结果留三天，不再每分钟花 token；手动「重新检查」照旧问一次**

可用性探测是一次真请求：一个模型一个 token，58 个模型就是 58 次。之前每 15 分钟重扫一遍、
每次「同步目录」也跟着扫，一天下来白花的额度不小，而结论几乎不变。

现在：

- 探测结论（连同时间戳）存在模型缓存文件里，**72 小时内直接复用**；重启也不重探；
- 只有两种情况会重新探：结论过期，或用户自己点「重新检查」；
- 「同步目录」只拉目录，不再连带探测；
- **坏结论只信 15 分钟**——「能用」值得长期相信，「不能用」会把模型从选择器里藏起来，
  而一次 502 和真挂掉长得一样，藏三天比多花一个 token 糟得多；
- 换了账号（重新登录）就清空，别人的结论不适用于新密钥。

界面上不提这件事，没有「缓存」字样，也不多任何按钮；需要立刻确认时，那个「重新检查」按钮本来就在
模型不可用的提示条上。

**顺带修一处自相矛盾**：模型不可用时，列表里那一行原来只有「已自动隐藏」的提示条，行本身没有任何
标记，页脚还写「全部 3 个已启用」——提示条说藏了一个，页脚说三个都启用了。现在那一行带「不可用」标签，
页脚写「2 个已启用 · 1 个不可用」。

**实测**（真宿主 + 会计数的假网关）：

| 动作 | 探测次数 |
|---|---|
| 登录后首次 | 3（三个模型各一次） |
| 连点两次「同步目录」 | 3（没变） |
| 重新打开面板 | 3（没变） |
| 点「重新检查」 | 3 → 7（三个模型 + 坏模型重试一次） |

新增 `[DA]` `[DB]`，`test/edges.mjs` 105 → 107，总计 22 + 107 + 15 = 144。

## 0.16.87 (2026-12-13)

**把「缓存到底命中没」变成面板里能看到的一行**

之前这个问题只能看对话输入框下面那行小字（`N tok·缓存命中 X%`），而那是宿主算的，插件自己不记；
出问题时无法判断是「链路没把 usage 带回来」还是「上游确实没命中」。

现在适配器在流里抓住 usage 块，把 `cacheReadTokens` 与 `inputTokens` 记进最近请求的环形缓冲，
诊断页多一项「提示词缓存」：

```
提示词缓存   最近一次命中 80%，近 4 次平均 80%
提示词缓存   最近 6 次都没命中。同一段对话里换模型、改早期消息或压缩上下文都会让前缀失效；
             一直为 0 也可能这个上游没有开缓存
```

「最近流式请求」那三行也各自带上命中率，能一眼看出是哪一轮掉下去的。

口径统一成一个：`cacheRead / (cacheRead + input)`。两种上游写法都认——
OpenAI 的 `prompt_tokens_details.cached_tokens`、DeepSeek 的 `prompt_cache_hit_tokens`。

## 0.16.86 (2026-12-13)

一次完整的隔离实测（容器 + 真 DSH + 一个会装死的假网关 + Playwright 真点），把
「装 → 登录/注册 → 五个标签 → 找密码 → 兑换 → 充值 → 流式聊天 → 诊断 → 登出 → 暗色/窄屏/键盘 →
各种错误态」走完，找出五处。

**上游用别的说法表达「余额不足」，英文原文直接进了聊天**

网关自己的错误码是 `INSUFFICIENT_BALANCE`，但它也会转发上游的措辞。真实会话里出现过：

```
本轮运行失败  the endpoint answered 403 Forbidden: Insufficient user quota
```

一个字都看不懂。现在 `Insufficient user quota`、`insufficient_quota`、`insufficient credit`、
「额度不足」「额度不够」都归到同一句中文，仍是「账户余额不足，无法调用模型…点「去充值」」。

**面板和选择器的顺序曾经不一致**

0.16.85 只给 `visible()` 排了序（对话里的选择器），而面板的模型页是从 `catalogue()` 画复选框的，
于是选择器把 DeepSeek 放最前、面板还是字母序。排序挪进 `catalogue()`，两处共用一套。

**同一模型的写法差异，只折叠了一种**

0.16.85 只把「带命名空间、且裸名也在目录里」的那种并掉。这个网关还会写 `deepseek/v4.1-flash`
（命名空间 + 短名），和 `deepseek-v4.1-flash` 是同一个模型，却没被折叠——用户看到的仍然是两条。
现在按「家族 + 去掉重复家族前缀后的名字」判等：`deepseek-v4.1-flash`、`deepseek/v4.1-flash`、
`deepseek/deepseek-v4.1-flash` 三者合成一条；`gpt-6-astra` 与 `gpt-6.1-astra`、`glm-5` 与 `glm-5.3`
仍然各是各的。

**反馈页的「复制内容」在 http 下什么都不做**

`navigator.clipboard` 只在安全上下文存在，而 DSH 多半开在 `http://192.168.x.x:3081`。原来那条
`catch { setCopied(false) }` 把失败吞了：没有复制、没有提示、没有兜底。现在三级降级——
clipboard → `execCommand('copy')` → 屏幕上给出一段可手动选中的完整内容，并提示为什么。

顺带：文本框空着时那个按钮是 `disabled` 的，等于「有环境信息但没有反馈正文」时不能复制。现在常亮。

**兑换失败只飘 2.8 秒**

输错兑换码后提示走的是 toast，两秒多就没了，输入框里那个错码还留着，没有任何标记。现在错误停在
输入框正下方（`role="alert"`），改对之前一直在，成功时清掉。

**测试**：新增 `[CT]` `[CU]` `[CV]` `[CW]` `[CX]` `[CY]` 六组，`test/edges.mjs` 98 → 104，
总计 22 + 104 + 15 = 141。

## 0.16.85 (2026-12-13)

**同一个模型在选择器里出现两次；DeepSeek 系列被埋在字母序中间**

这个网关会把部分 DeepSeek 模型**连名字一起列两遍**——`deepseek-v4.1-flash` 和
`deepseek/deepseek-v4.1-flash` 是同一个模型的两个写法（它列出的 54 个 id 里有两对这样的孪生）。
插件原样照搬，选择器里就是两条一模一样的行。

现在把「带命名空间、而裸名也在目录里」的那个并进裸名：

- 选择器与面板都只保留一行（裸名是规范名：默认值、文档、以前的会话都用它）；
- 被并掉的名字不丢，记在 `aliases` 上——**老会话里选的正是那个名字，容量照旧答得出来**
  （`resolveModel` 会按 aliases 找到它，不会退回 128k 兜底值）；
- 只有带命名空间的那一个时（别的网关可能这样），它就是它自己，不会被删掉。

**DeepSeek 系列始终置顶**

排序从「上游给的顺序」改成「DeepSeek 先，其余按字母」。这条顺序同时喂给 `listModels()`，
也就是对话里那个选择器——网关挂 50 个模型时，你真正要用的几个不该埋在第 27 行。
同一次目录不会每轮轮询都重排（排序键稳定）。

新增 `[CR]` `[CS]` 两组守门；`test/edges.mjs` 96 → 98，总计 22 + 98 + 15 = 135。

## 0.16.84 (2026-12-13)

**余额不足时，状态那一行不再被一整段「去充值」挤爆**

0.16.83 把 `/sub2api status` 压成一行之后，余额为 0 时会在末尾接上模型目录的完整报错：

```
余额 ¥0.00 · 1 个模型可选 · 密钥 sk-fak…Oodp · cmd@example.com · 模型目录：余额不足，站点不…
```

前面的三个数是对的，但最后那段话把行撑满、自己在中间被切掉，等于白写。现在余额类的失败只写两个字
「待充值」——余额本身就在这一行的开头；其它错误截到 22 字。

## 0.16.83 (2026-12-13)

**`/sub2api` 的输出在宿主里被压成一行，多行答案会连成一句话**

在真站点上跑命令才看出来：宿主把命令结果显示成**一条紧凑行**，并且把它内部的换行吃掉。原来的
`/sub2api` 返回五行，界面上变成了：

```
›_ sub2api · 余额 ¥0.00 · 1 个模型可选 · 密钥 sk-fak…Oodp 账号 cmd@example.com 余额 ¥0.00 密…
```

第一行还停在 `dsh-sub2api · http://…` 这种没用的前缀上。现在每条命令都只返回**一行**，并且把
最该看的三个数放在最前：

| 命令 | 现在长这样 |
|---|---|
| `/sub2api status` | `余额 ¥5.00 · 4 个模型可选 · 密钥 sk-fak…9rhn · you@example.com` |
| `/sub2api models` | `共 4 个模型：deepseek-v4.1-flash 1049k（参考）、glm-5.2 200k（上游）…` |
| `/sub2api balance` | `余额 ¥5.00 · 日 12% 周 40% 月 60%` |
| `/sub2api recharge` | `充值入口 https://…（链接含访问令牌，用完关掉…）` |
| `/sub2api help` | `用法 /sub2api [status|models|balance|recharge] · 界面版在 设置 → dsh-sub2api` |

顺带修掉两处：

- `models` 在短目录下会重复印一遍模型名（`共 1 个模型：deepseek-flash` 下面又列一次
  `- deepseek-flash`）；现在 ≤6 个就一行说完，不再重复。
- `models all` 之前被「只列前 6 个」的分支吃掉了，`all` 变成没有意义；现在 `all` 真的列全部。

**README** 补了两句：命令必须带动词（只输 `/sub2api` 时宿主只把参数提示填进输入框，不执行），
以及为什么输出是一行。

## 0.16.82 (2026-12-13)

**拿真站点 `sub.svpai.net` 走了一遍，补上首屏那段沉默**

真站点的 `/status` 要 4–6 秒（一个路由后面四次控制面读取），而面板那段时间只有一叠灰块——
没有字、没有秒数、没有任何「它在干活」的证据。看着就是卡死。现在骨架屏带一行：

```
正在读取站点…                                  （前 3 秒）
正在读取站点…已 4 秒。站点响应慢时会这样，稍等一会儿；一直不动点右上角「刷新」。
```

**真站点实测结果**（隔离容器 + 真网 + 真账号）：

| 场景 | 结果 |
|---|---|
| 注册一个新账号 | ✓ 面板显式确认后建号，自动建 `dsh` 密钥，目录拿到内置 `deepseek-flash` |
| 余额 0 | ✓ 横幅写「余额为 0，补充额度后同步完整目录」，不装成故障 |
| 充值页 | ✓ 真支付站的档位与汇率（¥10→¥20 … ¥500→¥1200，1 元 = 2.00 额度），「前往支付」拿到真 https 链接 |
| 诊断 | ✓ 五项通过，三项标黄且全是「余额为 0」这一件事，不是三个不同的故障 |
| 闲聊（0 余额） | ✓ 报「账户余额不足，无法调用模型…到账后会自动恢复」，不是 403 原文 |
| 密钥与账户 | ✓ 真实掩码 `sk-f77…8d54`，登录邮箱与站点地址都对 |
| 登出 → 再登录 | ✓ 回到登录卡；再登录复用原来那把密钥，没有多建 |

## 0.16.81 (2026-12-13)

隔离容器里把「注册 → 充值 → 兑换 → 同步 → 聊天 → 诊断 → 登出」整条路重走一遍，修掉四处。

**充值之后，默认模型指着一个已经不存在的模型**

`cordis.patch.yml` 里写的是 `sub2api/deepseek-flash`——那是零余额时的内置占位。真目录一到，它就没了，
而选择仍然指着它，于是输入框旁一直显示「请选择模型」，明明有 4 个模型可选。现在同步完目录会检查一次：
只有「选择是本插件的、但那个模型已经不在目录里」时才改指第一项，别人的选择一律不碰。

（第一次改完没生效：`optional(ctx, "agentDefaultModel")` 在插件作用域里是 undefined，服务只在
`inject` 回调里拿得到。现在从注入处记住句柄。）

**登录被拒时，两条提示自相矛盾**

上面写「邮箱或密码不正确」，下面又写「这个账号在站点上不存在 / 注册并继续」。站点对这两种情况回的是
同一句话，插件没有能力区分——两句话一起说只会让人点错。现在合成一条：说明站点不区分，给出「改密码再试」
和「确实是新邮箱就注册」两条路。

**站点挂了，诊断说成「密钥被拒」**

5xx 时「密钥分组」报「网关拒绝了该密钥（可能未绑分组或已失效）」——把人送去重建一把完全正常的密钥。
现在按状态码分流：5xx 说「站点自己出错了（HTTP 503），不是密钥的问题」，401/403 才说登录失效。
「模型目录」也不再直接印上游英文（`gateway is down for maintenance`）。

**维护结束后要等两分钟才自动恢复**

`refreshCatalogIfNeeded` 原来对所有失败都用 120 秒退避。5xx 是通常很快结束的维护窗口，现在用 20 秒；
「这一组确实没有模型」仍然 120 秒。

**测试**：新增 `[CM]` `[CN]` `[CO]` `[CP]` 四组，假网关加了维护窗口开关（`down(ms)`）。
`test/edges.mjs` 91 → 95，总计 22 + 95 + 15 = 132。

## 0.16.80 (2026-12-13)

**去掉「消耗 ×6.67」这个芯片**

余额旁边那个倍率芯片（先是「计费 ×」，0.16.71 改成「消耗 ×」）直接删掉，面板上不再显示任何倍率。

它是分组的一个配置细节：读者看了既不能改、也不能因为知道它而少花一分钱；挨着充值区的
「到账 2.40 倍」还容易被当成第二个价格（一个越大越费、一个越大越划算）。`/status` 仍然照旧
读 `rateMultiplier`，只是界面不再印出来。

测试里那条断言反过来写：谁把这条芯片加回来，`npm test` 会先拦住。

## 0.16.79 (2026-12-13)

隔离容器里当用户走了一遍，修掉三处只有真点才会发现的：

**找回密码的第一步没有账号可填**

0.16.75 用找回卡片替换了整个登录表单，于是账号输入框跟着消失了，而提示还写着「先在上面填账号」——
指的是一块已经不存在的界面。现在第一步自带「账号」输入框（回车即发送），第二步的提示里写明
「正在重置：xxx」，不用回想自己填的是哪个地址。

**两个密码框都叫「密码」**

第二步是「新密码 / 再输一次新密码」，两个字段的标签却都是「密码」，看第二眼才知道哪个是确认。
`PasswordInput` 现在接受 `label`，这两个框分别叫「新密码」「确认新密码」。

## 0.16.78 (2026-12-13)

**状态码再修一次：站点自己回 500 时也要答 400**

0.16.77 用 `error.status ?? 400` 保留站点的状态码，但那个部署回的就是 **500**——于是插件跟着回 500，
监控里还是「服务端错误」。现在的规则是：站点给 4xx 就沿用（限流固定 429），否则一律 400，
因为这是「这次请求不成立」，不是插件内部崩了。

## 0.16.77 (2026-12-13)

**站点没配重置时返回 500（已修）**

上一版把文案改对了，但状态码还是 500，日志和监控里看起来像插件自己崩了。这种事只有站点管理员
能改，属于「这次请求不成立」，现在统一 400；限流分支固定 429。

## 0.16.76 (2026-12-13)

**发给站的失败被归错了类（已修）**

实测某部署：发重置邮件的接口回 `Password reset is not configured`。这条字符串里有 "password"，
于是落进了「站点不接受这个新密码」那条分支——可用户根本没在设新密码。现在「未配置/未开启」
排在密码类判断之前，并给出下一步（找管理员，或让后台打开重置）。

## 0.16.75 (2026-12-13)

**忘记密码，现在真的能在面板里走完**（0.16.74 只给了去站点的链接，这版把流程搬进面板）

之前这件事只有半个：`status` 里带着 `resetPasswordUrl`，登录卡片上有一个链接，跳去站点的重置页——
而且那个链接在面板里根本没被渲染过（字段发了没人读）。用户要自己判断站点有没有开这个功能、自己找
页面、自己回来登录。

现在登录卡片下面是「忘记密码？」，两步都在卡片里：

1. 发重置链接 → `POST /api/v1/auth/forgot-password`，发到账号绑定的邮箱；
2. 粘贴邮件里的链接（整条都行，插件自己取 `token=`）→ `POST /api/v1/auth/reset-password`，设新密码。

几个刻意的地方：

- **不泄露账号是否存在**：站点对存在与不存在的地址回同一句话，插件也回同一句话。这条有断言守着。
- **先读站点的开关**（`/api/v1/settings/public` 的 `password_reset_enabled`）。关掉时直接说「这个站点
  没有开启密码重置，让管理员打开」，而不是让你发一封永远不来的邮件。开关缓存五分钟，运营改了之后
  面板不会一直说旧话。
- **旧版本站点照样能用**：公开设置接口 404 时不假装"已关闭"，而是照常给出按钮，让站点自己回 4xx。
- **改密码不影响密钥**：重置完回来登录，原来那把 `dsh` 密钥照旧可用（站点侧的行为，这里只是明说）。
- **短密码、两次不一致在本地就挡下**，不浪费一次往返把 token 用掉；`token` 一次性，所以任何本地
  能判断的错误都必须在发请求之前判断。
- 站点自己的重置页仍留成「去站点重置」，地址默认 `<中转站地址>/reset`，可用 `resetPasswordUrl` 覆盖。

新增 `lib/sub2api/password.js`（策略读取、发链接、消费 token、错误翻译）与三条路由
（`/password/policy`、`/password/forgot`、`/password/reset`）；假网关补了这两个端点和开关，
`[CJ]`/`[CK]`/`[CL]` 三条用例覆盖「全链路」「开关关闭」「整条链接粘贴」。测试 22+91+15=128。

## 0.16.74 (2026-12-13)

**找回密码的出口**

登录页只有「有优惠码？」一个次要操作，密码忘了没有任何去处。现在底部有：

- **「忘记密码？去站点重置」** —— 直达站点的重置页，改完用新密码回来登录，已建的密钥照旧可用；
- **「还没有账号？去注册」** —— 直达站点注册页（插件自身的注册仍要你在面板里明确确认）。

重置页路径可配：`resetPasswordUrl`，留空用 `<站点地址>/reset`（各家部署不同，没有 API 可问）。
插件不代改密码——重置要收邮箱验证码。

新增 [N3] 回归测试：默认地址、配置覆盖、apiBase 尾斜杠不拼出双斜杠。

## 0.16.73 (2026-12-13)

**地址里的重复斜杠（已修）**

`normalizeBaseUrl("https://a.com//v1//")` 得到的是 `https://a.com/`：先去掉尾部斜杠，`/v1` 测试
就永远不匹配，于是最终请求拼成 `https://a.com//v1/...`，在在意路径的网关上是 404。现在先折叠重复
斜杠（保留 `scheme://` 那一个）再去 `/v1` 和尾斜杠：

```
https://a.com//v1//      → https://a.com
https://a.com/api/v1     → https://a.com/api      （再拼 /v1 得到原来的路径）
http://127.0.0.1:3000/// → http://127.0.0.1:3000
```

**「重新登录」按钮其实在退出（已修）**

过期横幅写「重新登录」，点下去执行的是 `logout`，进行中还变「退出中…」——一次点击三种说法。
现在按钮叫「退出并重新登录」，说明里写清「退出后会回到登录页，密钥保留、不用重建」。

## 0.16.72 (2026-12-13)

同一轮实机审计里，属于「装/卸生命周」和「账号体系假设」的几条：它们不常发生，一旦发生就把人卡死。

**装完还没登录就改了你的默认模型（已修）**

首次启动会调 `agentDefaultModel.saveSelection()` 把 DSH 默认模型换成 `sub2api/deepseek-flash`——
在用户还没登录、没有密钥的时候。更麻烦的是它写进**profile**，比插件活得久。

**卸载后残留同一条（已修）**

卸载插件后 profile 里那条还在，于是每条消息都失败，报的是英文
`no adapter registered for provider "sub2api"`，聊天框只剩「请选择模型」。

两件事的根因是同一个：把「安装期默认」写进了用户的持久配置。现在默认模型放在**包内
`cordis.patch.yml`** 里，随 bundle 一起生效、一起消失；运行时那条写入只保留一个用途——
本机此前**完全没有**默认模型时补上空位。profile 自己的补丁层在 bundle 之后应用，所以用户
后来手动改过的选择仍然优先。

**邮箱打错会静默注册一个账号（已修）**

登录失败即注册，且面板每次都传 `allowRegister: true`。地址少一个字母，站点上就多一个空账号，
而用户以为登进去的是自己原来的号。现在注册是第二步：失败后先问「这个账号在站点上不存在，
地址写错了还是确实要注册」，只有明确点了「注册并继续」才会发 `allowRegister: true`。

**只接受邮箱，用户名账号进不去（已修）**

自建部署常发纯用户名（站点本身也接受），面板却用 `type="email"` 且有邮箱正则，老账号在
面板里永远进不去。现在字段改叫「账号」，接受邮箱或用户名，`type` 也从 `email` 改成 `text`。

**其余**

- 新增两组回归测试：未知账号不静默注册、用户名可登录（断言站点上不会凭空多出账号）。
- `test/edges.mjs` 增至 87 项，`DEVELOPMENT.md` 的计数表同步。

## 0.16.71 (2026-12-13)

一轮实机体验修复：把两个插件放进隔离容器 + 真实 DSH 0.2.2-rc.5 里跑，面板是真的用浏览器点的。
下面每条都能对上那次测试里的现象。

**未登录时不再把内置模型摆进选择器**

以前无论有没有登录，模型选择器里都有 `deepseek-flash`。它本来是为了「零余额账号拿不到目录」这种
情况——那是有账号的人。没登录的 profile 看到它，选了发消息才被告知「还没有登录」，等于一个看起来
能用、实际不能用的东西。现在目录按登录态三态处理：未知（还没问）保留、已登录保留、**登出为 false 时
清空**；`status` 是唯一知道答案的地方，它负责告诉目录。

**模型页底部那个「已同步」不再伪装成按钮**

`selected === all` 时底部原本渲染一个 disabled 的「已同步」按钮，点不动，看着像坏了。现在它只是
一行状态文字（✓ 已同步），只有真的改过选择才出现「保存选择」按钮。

**汇率与倍率说清来源和方向**

- 汇率栏在读到支付站价格表时标「（来自支付站）」，读不到时标「（按插件配置估算）」——以前只有预计
  到账那一行标，用户在汇率栏看不出数字哪来的；
- 顶部芯片从「计费 ×6.67」改成「消耗 ×6.67」，充值区从「可享 2.40 倍」改成「到账 2.40 倍」。
  这两个数字方向相反（消耗越大越费，到账越大越划算），用同样的词很容易读成一件事。

**诊断页的"未运行"和"跑完了"不再长得一样**

未运行时是虚线框 + 一行「尚未运行 · 点右上角「运行诊断」开始」，行内容降低透明度；跑完才换成实线
结果卡片。

**登录按钮为什么点不动，现在写在下面**

密码不足 6 位、或邮箱没填时，「继续」是禁用的；现在按钮下方直接给一行提示（「先填邮箱」/「密码至少
6 位」），不用靠 placeholder 猜。

**两处打磨**

- 模型行的手填容量进入编辑态后，多一个「自动」按钮：一键清空并保存，等于恢复自动解析，省掉"清空再保存"。
- 账号页「今日消费 —」在站点没有返回今日数据时补了 `title`，避免和「¥0.00」混淆。

**测试**：新增 `[CI]` 锁住「登出后目录为空 / 未知保留 / 登录保留」三种状态；`[BL]` 从断言「计费 ×」
改成「消耗 ×」。总计 22 + 86 + 15 = 123 项。

## 0.16.70 (2026-12-12)

### 面板视觉重做

界面本身不年轻，是逐次长出来的：令牌表里既有 `-ink` 又有裸色值，暗色只覆盖了部分变量，禁用态靠
`opacity` 压暗。这版把令牌层重写了一遍，再按它改组件。

- **令牌**：拆出 `--s2a-*-ink`（文本用，满足对比度）与裸色（指示器/描边用），补全
  `body[data-ds-dark-theme]` 的整套变量，禁用态改用 `--s2a-disabled-bg/ink` 而不是 `opacity`；
  间距收敛到 4/8，圆角四档 14/12/8/6；删掉 `--s2a-panel/card/active`、`.s2a-btn-accent/subtle`
  这些没人用的规则。
- **充值格子不再出现孤儿**：按预设数量算列数（≤5 单行等分，6 拆 3×2，8 拆 4×2，更多或窄栏
  自动折行填满）。564px（DSH 设置栏）与 760px 下都不会留下一个孤零零的格子。五个分段标签
  也不再沿用 `repeat(4, 1fr)`，「诊断」不再单独掉行。
- **容量来源变成可扫读的标签**：`实测` 绿、`手填`/`设置` 蓝、`上游`、`参考`、`默认` 琥珀，
  等宽数字 + 固定最小宽度，去掉了跟在数字后的「· 」。
- **空状态**：无模型、余额为 0、搜索无结果各有自己的版式（图标 + 标题 + 说明 + 下一步按钮），
  不再只是一行灰字。无密钥时密钥框显示虚线空槽和「点创建」的引导。
- **焦点与表单**：统一 `outline: 2px + offset` 的焦点环，输入框用 3px halo；反馈页 textarea
  补上边框、焦点态与行数；诊断图标列对齐；余额刷新换成统一线性图标。

顺手去掉一处重复：零余额时顶部提示条已经写了「充值到账后自动同步全部模型」，下面的空状态又
原样说了一遍，现在只留提示条。

### 一次状态读取少两个 RTT

`/status` 原来串行读四样东西：账号快照 → 计费倍率 → 订阅 → 用量，冷开面板要等三个来回。这四样
互不依赖（令牌先解析一次，共享同一次刷新），改成一次 `Promise.all`。订阅与用量走 `withToken`，
所以账号快照触发令牌刷新时，这两个请求不会拿旧令牌悄悄返回 null。

### 其它

- 截图按新界面重出（`models.png`、`panel.png`），新增暗色面板图 `panel-dark.png`；两版 README
  各加一句「暗色是同一套层级，只换令牌」并配图。
- 测试 122 项不变，`[BN]`（用到的样式类必须有定义）与客户端模块契约测试全过。

## 0.16.69 (2026-12-11)

只有文档：两版 README、四份 docs 与 SECURITY.md 按「去 AI 味」的标准重写了一遍。事实、数字、
版本号、代码块、表格行与标题都没动，测试仍是 122 项。

动的是写法。原来同一件事会在相邻两段各说一遍（余额 403 讲了四遍、内置 `deepseek-flash` 讲了三遍），
每段先给结论再复述一次，还堆了不少「不是 X，而是 Y」的对偶句和为了对称造出来的小标题。现在每件事
只说一次，需要重复的地方改成指向对应小节。

保留的是这份文档真正值钱的部分：每条约束后面的「当时的错 / 可观察失败 / 做法」、量化数据、
失败记录，以及作者自己的句子（「这事真发生过」「第一版就是这么错的」）。

## 0.16.68 (2026-12-11)

一次只碰文档与仓库呈现的改版，代码只有一行文案（零余额徽章的提示语）。三条独立线索（两个只读
子代理 + 终端里的 agy）把中英 README、`docs/`、`package.json` 与仓库元信息审了一遍，下面是
对照代码/真机截图核过后改的。

**修掉的事实错误**

- **兼容区间有三套说法**：README 顶部写 `>= 0.2.2-rc.1`，装法那节写 `<0.2.3`，而 manifest 是
  `>=0.2.1-rc.2 <0.3.0`。现在两版 README 都逐字引用 `engines.dsh`，并新增 `[CF]` 守门。
- **从 GitHub 装的示例钉在 `v0.2.0`**：仓库有 125 个 tag，最新 `v0.16.67`，照抄会装回几十个版本
  前的插件。改成占位 tag + Releases 链接，不再随发版漂。
- **充值档位与截图、代码都不一致**：截图是五个预设、`¥100 → ¥240.00`（2.4 倍），正文却写
  「4 档」「四五折、¥100 → ¥222.22」（0.45）。按 `creditFor()` 实算重写，并说明读不到支付页价格表时
  面板会标「按插件配置估算」。
- **容量来源表指向不存在的文件**（`lib/model-context.js`），且只列了五档，漏掉「设置 / 上游 /
  面板实测 / 参考」。重写成与 `resolveContext()` 一致的七行，并补上「自建网关时实测值降级为参考」
  这条规则。
- **思考档位漏了 `gpt-6` 家族**，也没写 `gpt-6.1/6.2` 是五档、且拒绝 `minimal`（发了它模型会不回话）。
- **`keyGroup` 一节整体过时**：说「默认留空」「`-用户-` 实测 0 个可用」，而 bundle 从 0.16.61 起就把
  `keyGroup` 设成 `-用户-`，分组也已修好（31 个模型、20 个能调）。改成「默认启用 + 自建网关如何回落
  + 换组后先跑可用性检查」。
- **零余额点徽章**写成「直达支付页」，实际是打开面板的充值页（两种出路并排的那一页）；顺手把徽章的
  `actionHint` 文案改成一致。
- **面板是五个标签页不是四个**（多了「反馈」），充值档位也不再写死「4 档」。
- **`docs/host-constraints.md` 的凭据方法数错**：写「只有六个」却列了七个，还包含宿主根本没有的
  `has`。真实是九个抽象方法；新增 `[CG]` 直接解析宿主 `index.d.ts`，文档与方法集合必须双向相等。
- **`docs/context-windows.html` 声称 24 个模型却只有 18 行**（后加的 6 条 measured 没同步）。补齐，
  并加 `[CH]` 比对 registry。
- **`docs/security.md` 把 403/415 的顺序写反了**：跨站页面在第一道就 403，415 只发生在同源这一侧。
- **测试项数 51 → 不再写死**：改由 `test/all.mjs` 与 DEVELOPMENT.md 表格互校（当前 122 项）。

**结构与可发现性**

- 首屏：徽章（npm 版本/下载/DSH/许可）+ 一段定位 + **可复制的安装块** + 要求表 + 一张真正完整的
  面板截图。原来两张截图里 `models.png` 是 `panel.png` 的上半截，重复占位；纯文本「信息块」也换成
  了可复制的 `sh`。
- 「三步上手」补上**默认公共站新账号余额为 0**这个必经的坑（原来要滚到第 290 行才知道）。
- 合并重复章节：「安全与隐私」与「数据与安全」并成一节；上下文窗口保留一处；「最近的版本」从 5 张
  表 45 行压成 12 行并链到 CHANGELOG / Releases。
- 四个「常见报错」子节从「回复中断」那节归位到「常见报错」。
- 英文版**重写为与中文版对齐**：原文把 compaction 的因果写反（说低估会导致上游 400，实际是高估）、
  混着未翻译的中文、多列了一个不存在的 balance 工具、`npm install` 缺 `--ignore-scripts
  --legacy-peer-deps`，并且完全没有「默认模型改写」「keyGroup」「思考档位」「容量来源」四节。
  另外明说**面板 UI 目前只有中文**。

**仓库层面**

- 新增 `SECURITY.md`（支持范围、私下上报、范围界定）、`CONTRIBUTING.md`、bug issue 表单与
  `config.yml`（把账号/订单问题分流到邮件）、`.nvmrc`、`.editorconfig`；已开启 GitHub 私有漏洞上报，
  `docs/security.md` 那句「直接开 issue」改成指向它。
- `package.json`：description 从 198 压到 146 字符（市场卡片通常 140–160 截断，正好切掉「支持自建」），
  keywords 去掉与包名重复的 `dsh-sub2api`，补 `deepseek` / `harness` / `self-hosted` /
  `context-window` / `ai-gateway`。
- CI：`npm install` → `npm ci`（lockfile 已入库，漂移该红），加 `setup-node` 缓存，打包检查改用仓库
  自带的 `check:pack`（原来只 grep 两个文件名，`files` 漏掉 `lib/sub2api/api.js` 也不会红）。

## 0.16.67

一轮完整的代码审查：三个并行复查（宿主 API 对齐、面板前端、路由与文档）加我自己逐条复核，只改
被证实的东西。每条都能在 `test/edges.mjs` / `test/smoke.mjs` 里找到对应的守门测试。

- **`sub2api_models` 工具以前每次调用都失败。** 它的结构化输出里带了 `contextSource`，但输出 schema 声明了
  `additionalProperties: false` 却没列这个字段，宿主会把它判成一次失败的调用（`ToolOutputError`），不是
  丢字段。旧的测试直接读 `out.models[0].contextSource`，绕过了校验，所以一直绿。`[BU]` 现在用宿主自己的
  `validateJsonSchemaValue` 跑两个工具的输出。
- **一次"没有密钥"的同步失败会让模型目录永久瘫痪。** `catalog.refresh()` 的 `no_api_key` 抛在第一个
  `await` 之前，`finally` 清掉的槽位紧接着又被赋回一个已 reject 的 promise，于是 `inflight` 永远非空：
  之后每次刷新都复用它，`routes.js` 的"充值到账后自动同步"也被这行短路。修法是把无密钥检查提到共享
  promise 之外，并让 `finally` 只释放自己那一次的槽位。`[BW]`
- **重建密钥只加不删。** `/key` 先写 `managedKeyId` 再读它，两个 id 永远不同，删除分支是死代码——
  实测两次重建留下三把 `dsh`。同时 `pickKey` 只按名字取第一条，`keyGroup` 切换后每次登录都会再造一把。
  现在先读归属 id 再建新钥，并且优先挑"已经在目标分组里的那把"。`[BV]`
- **一个 profile 的登录会被所有 profile 继承。** 升级前的共享会话记录没有 owner，谁先启动谁读进自己的键，
  第二个 profile 于是显示别人的邮箱、还会去采纳那个账号的密钥。现在第一条读到的 profile 用
  `modifyRecord` 在记录里认领（`owner`），其余 profile 看到 owner 不是自己就保持未登录；认领者登出时
  老记录一并删除，不会"登出后下次启动又自动登录"。`[AM]`
- **`defaultReasoningEffort` 会给模型判死刑。** 配置写 `minimal` 时，`gpt-6.2/6.1` 家族不接受这一档，
  而宿主对未声明的 `defaultEffort` 直接抛 `INVALID_MODEL_REASONING`——模型在发请求前就废了。现在只在该
  模型自己的档位里下发，不匹配就丢掉。`[BY]`
- **换账号后计费倍率沿用上一个账号的。** `billingCache` 只在 5 分钟 TTL 后失效，登录/登出/重建密钥都不清，
  于是面板会把 A 的 6.67× 显示在 B 的余额旁边。现在这三处都作废缓存。`[CA]`
- **没有 `agentDefaultModel` 服务的宿主上，面板状态从来不会被读。** 白名单、手填容量、以及"这把密钥是
  本插件建的"这个 id 全在 sidecar 里，只有默认模型那一步会 `load()` 它；缺这个服务时它们等于不存在——
  白名单失效，密钥归属判定失效（于是老密钥不再被替换）。现在挂载时读一次，`/status` 也 await 它。`[CB]`
- **被隐藏的模型一问三不知。** `resolveModel` 只在 `visible()` 里找，而 `visible()` 已经滤掉白名单外的和
  健康检查判死的模型；宿主却仍会为会话里已选中的模型查询元数据。现在先查完整目录，再按同样的链解析容量。
  `[CE]`
- **`measure` 测出来的容量被标成"手填"。** 两者都存在 override 槽里，但一个是证据一个是主张。现在测量结果
  单独记一个标记，面板显示"实测"，手填覆盖后回到"手填"。`[CB]`（smoke 的 `[6.75]`）
- **支付页价格表读一半也敢标"实时"。** 档位字面量解析失败时保留了 `rate`，调用方再用配置补齐档位却仍写
  `source: "live"`；现在读不全就整体回退到配置。`presets` 的正则会把 `99.9` 截成 `99`，档位匹配也不再
  假设调用方排好序。`[BZ]`
- **请求体读到一半断开，handler 直接 reject。** `readJsonBody` 在 `try` 外面，客户端中途断连会以
  `aborted` 冒出去（宿主那边是一条 warn + 空 400）。现在回一句"请求体没有读完"。`[CC]` 之外的同层修复。
- **DNS rebinding 有了可选的闸门。** 同源判定在 rebinding 下是成立的（`Host`/`Origin` 都是攻击者的名字），
  所以新增 `strictHost`：开启后 `Host` 必须是回环或绑定地址。默认关闭，因为用域名访问 DSH 会被自己挡住。
  `docs/security.md` 也把"`/key/reveal` 额外要求同源"这句错话改回事实。`[CC]`
- **客户端四件事：** 登录过期现在有提示和「重新登录」按钮（`sessionExpired` 以前没人读）；复制密钥先武装
  自动隐藏再写剪贴板（非安全上下文里 `navigator.clipboard` 是 undefined，旧顺序会让明文一直留在屏幕上）；
  "全不选 + 保存"不再被反转成"显示全部"；弹窗被拦时不再谎称"已打开支付页"，订单也会在切 tab 后保留。
  `[CD]`
- **测试与文档的门。** `test/edges.mjs` 里那个替换 `globalThis.fetch` 的测试没还原，会毒到后面所有用例；
  冒烟测试把面板状态写进真实的 `$DSH_HOME`；套件结束时没有 `disposeFakeHosts()`，进程跑完不退出。
  `DEVELOPMENT.md` 的测试项数（108）与 `docs/host-constraints.md`（75）都是旧数——现在由 `test/all.mjs`
  拿本次实际通过数比对，不一致就整体失败。另外 CI 矩阵里挂着的 Node 22 低于 `engines.node`，已去掉。


## 0.16.66

- **There is a 反馈 tab now, and it says what a report is worth.** Until today a user could pay,
  hit a problem and have no way to reach anyone — no support entry at all. The tab opens with
  合理反馈送 20 元额度红包, a box for what happened, an optional contact field, and one button
  that hands the mail client a finished message: plugin version, gateway, account, model count
  and the self-check summary, with the API key and conversation content explicitly excluded.
  A 复制内容 button covers machines without a mail client, and the recipient is the
  `feedbackEmail` setting (default `pscly@outlook.com`) so a self-hosted operator can point it
  at themselves.
- Deliberately a `mailto:` rather than a silent POST: there is no relay endpoint yet, and
  quietly shipping a user's report somewhere they cannot see would be worse than the extra
  click. When a relay exists it is a one-line change.
- Rendered the tab outside the settings page and looked at it before publishing; the test
  asserts the reward text, the recipient in the href, the context fields, and that no `sk-…`
  string can appear in the composed body.

## 0.16.65

- **When the catalogue has no `deepseek-flash`, the default model comes from the catalogue
  instead of nothing.** The guard added earlier refused to point DSH at a model the gateway
  does not serve — correct, but the outcome on such a gateway was that the plugin never set a
  default at all, leaving new users on whatever provider the host had before. It now prefers a
  deepseek model, falls back to the first visible one, and still refuses to invent anything
  when the catalogue is empty.
- Found while checking the aggregate group: `-用户-` currently serves 26 models and its only
  DeepSeek entry is `deepseek-v4-pro`, while `用户` serves four (`deepseek-flash`,
  `deepseek-pro`, `deepseek-v4-pro`, `deepseek-v4.1-flash`). Since the plugin's built-in is
  `deepseek-flash`, that group had nothing for the fallback to work with.

## 0.16.64

- Both READMEs explain how to read the new diagnostics row when a reply stops halfway, with a
  sample line and what each outcome means. It also names the trap found while measuring:
  `gpt-image-*` and `muse-image` fail instantly through the chat endpoint, which looks the same
  as a truncated answer.

## 0.16.63

- **The diagnostics page records how the last few streams actually ended.** "The reply just
  stops" is indistinguishable from outside between four very different things — the model
  finished, the upstream returned a 5xx mid-stream, the idle timer fired, the client went away
  — so each stream now leaves one line: time, model, duration, chunk count, outcome
  (`ok` / `interrupted` / `failed` / `aborted` / `retried`), HTTP status and error code. Kept
  in memory only, eight entries, never the prompt or the completion text.
- Measured before writing anything: across seven days the gateway logged about 9,000 streams
  for plugin keys with ~122 errors (≈1.3%, mostly upstream 503), and the two accounts with
  visible zero-output rates were almost entirely `muse-image` — an image model driven through
  the chat endpoint, failing in half a second. That is a different problem from a long answer
  being cut off, and the new row is what will tell them apart next time.

## 0.16.62

- **A security and privacy page, written because a directory reviewer asked for one.**
  `docs/security.md` states where credentials live (DSH's own store, `0600`, per-profile
  references), that the password is never persisted, what is transmitted and over which
  protocol, what is logged and what is masked, what the default public gateway means, and
  what the panel's routes do and do not protect. Both READMEs link it.
- **Passwords are never sent over plain HTTP.** `login`/`register` now refuse an `http://`
  base unless it is loopback, with `insecure_transport`; a token over plain http only logs one
  warning, so a self-hosted LAN gateway keeps working. The auth methods became `async` so a
  refused transport rejects like every other failure instead of throwing synchronously past a
  caller's `.catch()` — which is how the new test first failed.
- Claims in the page were checked against the code rather than remembered: the model cache is
  shared across profiles (it records its source gateway and is ignored when that differs), and
  `maskSecret` keeps the first six characters and the last four, hiding anything up to twelve.

## 0.16.61

- **`keyGroup: "-用户-"` is now the shipped default for this gateway**, so an upgraded install
  puts the user's key in the aggregate group without them doing anything: login reports
  `复用已有密钥 dsh` and then `已切换（分组：-用户-），旧密钥保留`. Verified on a fresh
  profile — status showed 31 models at 6.67×.
- On the gateway, `-用户-` was cleaned up: its `model_allowlist` had `enabled: false`, so the
  list was ignored and the group advertised 134 models it could not serve. The four families
  the operator asked to unbind (qwen, hy, muse, omen — 10 entries) were removed, the list was
  enabled, and the group now advertises **31 models, 20 of which answered 200** on a full
  probe.
- Six of those 31 still fail, and they are configuration rather than capacity:
  `gpt-5.6-luna` and `gpt-6-luna` answer 400 *mapped on multiple provider platforms in this
  group; configure an explicit composite route*; `kimi-k2.7-code` is 400 *not included in
  OpenCode Go*; `longcat-2.0` is 410 *deprecated, use longcat-2.5*; `deepseek-v4-pro` is 503
  *no available accounts*. The five `gpt-image-*` entries are image models and do not answer
  Chat Completions by design. `claude-aups-4-7` answered 400 on one probe and 200 on the next,
  so one sample is not a verdict.

## 0.16.60

- **`keyGroup` puts every user's key into a chosen group, invisibly.** Written as a group name
  (`-用户-`) or an id, it makes provisioning check whether the key already sits there; if not,
  it creates a new key in that group, adopts it immediately, and leaves the old key untouched.
  Verified end to end against the live gateway: login reported `复用已有密钥 dsh` then
  `已切换（分组：-用户-），旧密钥保留`, and the stored credential pointed at a group-33 key.
  Off by default — an empty value changes nothing.
- **Not enabled on this site, because the group is not ready.** Measured on 2026-12-07:
  `-用户-` advertises **134 models and serves none** — Claude models answer 503
  `No available accounts`, qwen/hy/muse models answer 400
  `Model is not supported by composite groups` — while group `用户` answered 200 for
  claude-opus-5, glm-5.3, deepseek-flash and gpt-6.2-sol at the same moment. An earlier
  reading 20 minutes before that saw 20 models with 4 working, so the group is also being
  changed live; a snapshot is not a verdict.
- README documents the switch and this caveat, so turning it on later is one config line, not
  an upgrade.

## 0.16.59

- **Upgrading no longer leaves a signed-in profile without a key.** 0.16.22 moved the session
  record to a per-profile name and migrated it, but the API key reference was not migrated:
  an upgraded install came up logged in, with the key still sitting under the old shared
  reference and nothing reading it. `SessionStore.apiKey()` now adopts one, in this order —
  the profile's own reference; the pre-0.16.22 reference **only if the gateway confirms the
  key belongs to this session's account**; otherwise one of the account's own usable keys,
  fetched with the session. It is written into the profile's reference, the old reference and
  the old record are left untouched, and an existing profile key is never replaced. Verified
  against a real install reshaped into the pre-upgrade state: the profile healed on the first
  status call, with both the old record and the old key still in the file.
- **"Signed in with no key" and "not signed in" no longer share a sentence.** Chat told a
  signed-in user to log in, which sent them looking for a broken login. `requireApiKey()`
  now answers `no_api_key` with 已登录，当前配置缺少 API 密钥 … 点「创建」，and only a real
  absence of a session answers `not_logged_in`. The composer nudge gained the same branch,
  opening 密钥与账户 directly so 创建 is one click away.
- Regression tests: [BO] covers the upgrade input (old session record **and** old key present,
  no `_WEB` key), including the rule that a key the gateway does not recognise is not adopted;
  [BP] covers the two messages. Disabling the adoption makes [BO] fail.

## 0.16.58

- `npm run check:all` runs the four release checks in one command — unused imports, exports
  nothing reads, the packed tarball's contents and its imports, and every published link.
  Kept separate from `npm test` because one of them reaches the network.

## 0.16.57

- **The dark-mode screenshot is gone rather than stale.** `panel-dark.png` was captured when
  the diagnostics row still said v0.4.3, and it sat in `screenshots.json` where a storefront
  may show it. Its theme variables are injected by the host at runtime on a container rather
  than on the document, so re-shooting it needs work I could not verify — and a screenshot
  advertising version 0.4.3 is worse than no screenshot. Dark mode still works; it is simply
  not pictured, and `scripts/screenshots/README.md` records what a re-shoot would need.
- `check:links` retries once before calling a link dead. It flagged `badge.png` as unreachable
  on a first attempt that then answered 200 twice in a row — the same one-sample mistake the
  availability sweep was fixed for in 0.16.21.

## 0.16.56

- **The screenshots in the README were from an older build and are regenerated.** They still
  showed ¥20 preselected and the old 设置 label, and no billing rate — a reader comparing them
  with the panel they open would find three differences. The images now come from rendering
  the real components with a fixed sample state, so they show `计费 ×6.67`, 实测/参考, and the
  ¥10 default.
- `scripts/screenshots/` holds the pipeline and says why it works this way: the panel is a
  client plugin that only appears inside the settings page, and DSH has no URL that opens that
  page, so driving the UI was replaced by rendering the components through the same
  `__ModuleLoader__` contract the host uses. Also records the two traps found on the way — the
  page must be served over HTTP because the browser is not on this machine, and the capture
  must be an element screenshot because a browser extension's floating button sits at the
  right edge of the page.
- `ModelsTab` is exported for that render, which also makes the tab reachable from a test.

## 0.16.55

- **The recharge amount now starts at the pay centre's smallest preset instead of a hardcoded
  20.** On a site whose presets are `[50, 100]`, 20 is not in the list: no tile looks selected
  while the custom field shows a number the site never offered. The component starts from the
  bundled smallest preset, adopts the site's own once the price table arrives, and leaves the
  amount alone as soon as the user picks a tile or types — so a late response cannot overwrite
  a deliberate choice. Here the presets are `[10, 20, 50, 100, 200, 500]`, so the first thing
  a new user sees is the ¥10 option.
- Side effect worth naming: the initial estimate drops from ¥60 to ¥30 at the test's 3× rate,
  because 10 is now the selected amount rather than 20. The assertion was updated to say so
  rather than to keep the old number.

## 0.16.54

- **`npm run check:pack`** packs a real tarball, unpacks it in a temporary directory, and
  checks that the files the host needs are there and that every relative import inside the
  package resolves. That is the one thing the repository's own tests cannot see: they read
  the working tree, where a module left out of `files` still exists. Verified in both
  directions — with `lib` removed from `files` it names the six modules that vanished, and it
  no longer crashes on the missing directory while doing so.
- The published 0.16.51 tarball was checked first: 9 required files present, 20 modules, every
  relative import resolving.

## 0.16.53

- **Four classes were applied in markup with no selector anywhere**, so they rendered as the
  browser's defaults: the refresh button beside the balance was a native grey button next to
  a designed number, the "inline row" never laid out, the note had no rhythm, and the billing
  rate chip added in 0.16.49 was plain text. All four are styled now, matching the tokens the
  rest of the panel uses.
- Found by comparing the class names in `lib/client.js` against the selectors in the same
  file — the 101 existing tests check logic, and nothing looked at the stylesheet. A test now
  fails when a class is used and not defined, counting `@keyframes` as a definition so
  animations are not reported as missing.

## 0.16.52

- **`npm run check:links`** — every URL this repository publishes, actually fetched. Round
  47 found one dead link by hand (the GitHub homepage pointed at a domain that had stopped
  answering) and nothing in the code or the tests could have caught it: the README rendered,
  the suite passed, and the visitor got a connection error. Fourteen links across the two
  READMEs, `docs/` and `package.json` now answer 200.
- Deliberately not part of `npm test`: it reaches the network, and a check that fails because
  a third party is briefly down teaches people to ignore it. Placeholder hosts and npmjs.com
  — which answers this egress with a bot challenge — are listed as skipped with the reason,
  rather than silently passing.

## 0.16.51

- **A check for exports nothing reads, and the three it found.** The unused-import check
  already catches "a feature was wired up and never called"; this catches the same fault
  from the other side — a symbol exported for something that stopped halfway. It found
  `PASSWORD_REF`, described as an optional saved account password that nothing could use
  (and that we would not want: keeping a password is worse than keeping a token),
  `safeUrl`, `localHostname` and a `hasCode` helper, all with zero readers. Removed, and the
  check runs in `npm test` and in CI so the next one shows up immediately.

## 0.16.50

- **The group choice is documented as protocol-led, not price-led, and a test holds it.**
  A normal account sees four groups on the live gateway: the user-facing openai one at
  6.67×, another product line at 1.00×, and one whose own description says it is only for
  internal model checks at 1.00×. Someone optimising for cost would pick the 1.00× group
  and route real traffic onto infrastructure that is not meant to serve it. The reasoning is
  now in the function and the behaviour is asserted.
- No behaviour changed: the plugin already picked the right group. This is a guard against
  a well-meant "fix".

## 0.16.49

- **The panel now shows what one unit of usage costs on your key's group.** The gateway
  reports `effective_rate_multiplier` — **6.67** on the pay-as-you-go group here, against
  1.00 on the subscription groups — and the diagnose route fetched it only to check that
  the key was grouped, then threw the number away. So the only money figure a buyer saw was
  "到账 2.4 倍", with no way to learn that usage also drains 6.67× faster. The balance area
  shows `计费 ×6.67` whenever the rate is not 1, and says nothing when the gateway reports
  none.
- Found by looking at the gateway rather than the code: the groups table shows the
  subscription groups are exclusive and pay-as-you-go is 6.67×, so a new user's key lands
  on the expensive one and the two multipliers never appeared in the same place.

## 0.16.48

- **A panel request can no longer wait forever.** Every host-side call had a deadline; the
  browser had none, so a route that never answered left the button spinning until a page
  reload and let the 45-second poll queue behind it. There is now a 45-second default with
  a sentence that says what happened, and the four slow operations (`/auth`, refresh,
  health, measure) set their own longer deadline so they are not cut off while the host is
  legitimately still working.
- Swept every outbound path first, which is how this one surfaced: `requestJson` (30s),
  the health probe (15s), the measurement ladder (120s) and the pay centre (20s) all had
  one already, and the browser was the only side that did not.

## 0.16.47

- The credential reference is now derived in `resolveConfig` instead of in `index.js`, so
  the rule is testable and there is one copy of it. Verified end to end first: a real
  profile's credential file holds `SUB2API_API_KEY_VK2`, next to the scoped record
  `llm-sub2api-vk2/session`.
- Swept every place the plugin reads or writes outside its profile, because the last two
  rounds each fixed one and missed the next: the session record, the key reference, the
  panel file and the selection file are all scoped; the model cache stays shared on purpose
  — it records which gateway it came from and is ignored when that differs, so the worst
  case is one refetch.

## 0.16.46

- **The panel state is per profile now.** `sub2api-panel.json` lived at the root of
  `DSH_HOME`, which every profile shares, so `defaultModelApplied` decided for all of them:
  measured with two profiles, the first one wrote `true` and the second never pointed DSH's
  default model at this plugin at all. The allowlist and the per-model overrides leaked the
  same way. Both state files are scoped by profile and an existing shared file is read once
  and copied forward, so upgrading does not reset anything.
- The scope comes from the host's `profileContext.name` first, with `DSH_PROFILE` only as a
  fallback — my first attempt trusted the environment variable, and a launcher that exported
  it made both profiles write `sub2api-panel-web.json`, reproducing the bug it was meant to
  fix.

## 0.16.45

- **A measured window is now marked as measured only on the gateway it was measured on.**
  The table was probed against `sub.svpai.net`, and the plugin advertised working against
  any sub2api deployment — where the same model id may front an upstream with a smaller
  window. Trusting our number there is exactly the over-claim my own notes call the
  dangerous direction, because the host then compacts too late and the upstream answers 400
  mid-conversation. Elsewhere the figure is kept and labelled 参考, like the open
  registry's.
- `MEASURED_BASE` is written into the generated table (and by
  `scripts/build-model-registry.mjs`), so the rule survives a regeneration.
- Two tests carried the old assumption and were updated rather than worked around: the
  source-order test now declares its base, and the smoke harness — a local stand-in, not
  the measured gateway — now expects 参考.

## 0.16.44

- **A discount the plugin guessed at is labelled as a guess.** The checkout bar showed
  "预计到账额度 · 2.40 倍" whether the figures came from the pay centre or from the plugin's
  own config. On our pay centre the two agree; on a self-hosted one with a different
  template, reading the price table fails with "充值页没有公布价格表" and the fallback kept
  presenting our numbers as the site's — the one place a wrong figure costs real money. The
  panel now keeps the `source` it was given and appends 按插件配置估算 when it is not live.

## 0.16.43

- **`/sub2api models` stops at 50 and says so.** The plugin advertises working against any
  sub2api deployment, where the catalogue can hold hundreds of models; printing them all
  put a wall of text into the conversation and spent its context on a list the picker
  already shows. Measured with a 500-model catalogue: 501 lines, 14,400 characters. It now
  lists 50 and names `/sub2api models all` for the rest; a short list gets no truncation
  notice at all.

## 0.16.42

- **The "24 measured models" figure is asserted now, and I got it wrong first.** Checking
  the numbers in the README against `lib/model-registry.js`, I counted occurrences of
  `source: "measured"` and read 27 — but three of those are in doc comments. The table has
  24 rows and always did, so changing the README to 27 was me corrupting a correct number.
  The test now counts row-shaped lines, and checks both READMEs against it.
- The same wrong figure had gone into the market-entry PR, in the body and in the
  description. Both are corrected, and the PR body says how the number was produced and
  why it was wrong rather than quietly editing it.
- Verified against the live gateway while checking the rest: the pay centre reports
  `multiplier 2` with a `>=100 → 0.4166667` tier, so the README's "¥99.99 → ¥199.98,
  ¥100 → ¥222.22" arithmetic matches production.

## 0.16.41

- **An expired login is reported instead of showing an empty balance.** `/profile` wrapped
  all four calls in `safe()`, so a 401 came back as `{profile: null, groups: []}` with
  `ok: true` — measured by corrupting both tokens in the store. The panel showed a blank
  balance and nothing to act on. A 401 or 403 after the refresh attempt now answers
  `session_expired` with "登录状态已过期，请重新登录", and `/status` carries a
  `sessionExpired` flag; a network failure still falls back to the cached view, because
  that is not a sign-out.
- Verified alongside: a broken access token alone refreshes transparently and the panel
  keeps working; a dead session ends up as `loggedIn: false`, which correctly brings back
  the login form.

## 0.16.40

- **`docs/host-constraints.md` now says how to override this plugin's config**: the id is
  the entry inside the bundle (`llm-sub2api`), not the package name and not the provider
  name. Getting it wrong is silent — the patch is ignored and the plugin keeps using
  defaults — which is how a test aimed at an unreachable gateway registered an account on
  the real one. Verified the three states that matter while finding it: offline sign-in
  (connection dropped, with a next step), offline with a session (built-in fallback model
  plus the same sentence), and a key deleted on the gateway (rebuild guidance).
- A test compares the ids in the doc's examples against the bundle's own `insert` list, so
  an example cannot drift into something that silently does nothing.

## 0.16.39

- **A zero-balance account now gets the recharge sentence instead of English.** That state
  is the majority here — 74 real accounts hold nothing — and `/v1/models` answers `403
  Insufficient account balance`, a wording different from the `INSUFFICIENT_BALANCE` code
  handled on the 200 path. So the panel's 模型目录 card showed the raw English. Both
  non-2xx and 200 bodies now recognise the balance and dead-key wording.
- Found by registering a fresh account and reading what the panel actually receives,
  rather than by reading the code: the 200 path was already fixed and this one was not.

## 0.16.38

- **`docs/signup-credit.md`**: the plugin cannot grant credit, but the two ways an operator
  can are now written down with their trade-offs. Verified end to end first — a temporary
  code with `bonus_amount = 0` registered a real account through the panel, and the
  gateway recorded the usage, so activating a promo code needs no code change. The page
  covers the bounded option (promo code, `max_uses × bonus_amount`) and the unbounded one
  (the signup grant switch), with the measured state of the gateway: 136 accounts, **80 of
  them at zero balance**.
- A test holds the page to the code: the `promo_code` field and both switch names have to
  match, or the operator follows a page that stopped being true.

## 0.16.37

- **Both READMEs now open with what the recent versions changed, in user terms.** The
  engineering log is accurate and unreadable if you are deciding whether to upgrade: it
  says "the credential store is a single file per DSH_HOME" where the reader needs
  "two profiles shared one account and a sign-out hit both". Fifteen releases are grouped
  into what could lose data, what you could not read, what got in the way, and what
  stopped it installing.
- A test holds the tables to the log: every version they cite must have an entry, so a
  row cannot advertise a release that never shipped.

## 0.16.36

- **A failure wrapped in HTTP 200 is explained now.** Plenty of gateways answer 200 with
  an error envelope. `requestJson` already noticed the `code` field but re-threw
  `body.message` unchanged, so a zero-balance account read `Insufficient balance` in
  English inside a Chinese panel; an `{"error":{"message":"invalid api key"}}` envelope
  was reported as "上游没有返回任何模型", which sends the reader to the wrong place.
  Balance, dead key and a genuinely empty catalogue now each say what to do.

## 0.16.35

- **A connection that stalls or dies mid-reply now says so in Chinese.** A local fake
  gateway that accepts and never answers, one that sends half a body and closes, and a
  stream that goes quiet after the first chunk each produced either a bare
  `请求超时或已取消` or the runtime's own English: `terminated`, `This operation was
  aborted`, `fetch failed`. The idle timer's AbortError and a socket's `terminated` /
  `UND_ERR_*` are now recognised as transport failures, and the timeout message names
  `requestTimeoutMs` so there is a next step.
- A raw detail that is only runtime noise is no longer appended, because `原始信息：
  terminated` tells the reader nothing. The cause object still carries it.

## 0.16.34

- **Clicking measure twice no longer pays for the walk twice.** Measuring spends real
  requests against the user's balance and the ladder takes tens of seconds, so a second
  click lands while the first is still running. Concurrent requests for the same model now
  share one walk; the entry is cleared when it settles, including on failure, so a model
  is never pinned to a rejected promise. Verified live: two concurrent calls both returned
  `786432, 7 probes`.
- Also checked and left alone: the pay centre already deduplicates order creation. Three
  concurrent `¥1` top-ups all received the same order number `PC202612042155512639`, so a
  double click on 去充值 cannot produce two orders.

## 0.16.33

- **Concurrent sign-ins no longer create one key each.** Sign-in and provisioning were not
  serialised, so two calls on an account with no key each listed, each saw nothing, and
  each created one. Measured against the live gateway: **six concurrent requests left four
  keys named `dsh`** on the account, and the gateway does not refuse duplicate names — the
  user would have to clean them up by hand, and only one of them is ever recorded as ours.
  Sign-in now queues behind any call already running and re-reads afterwards; the same six
  concurrent requests now leave exactly one key.

## 0.16.32

- **The atomic write added in 0.16.31 failed when two writes overlapped.** Its temporary
  file was named after the process, so two panel actions in flight shared one temporary
  path and the second rename answered ENOENT — the write threw instead of landing. The
  name is now unique per call. Measured with 2 and with 20 concurrent writes to one
  target: all settle, the file parses, and no temporary is left behind.
- Regression test included; removing the per-call suffix makes it fail.

## 0.16.31

- **The two state files are written atomically.** Both used a plain `writeFile`, so a
  crash or a full disk mid-write left truncated JSON. The read path copes by falling back
  to defaults — the right recovery and the wrong outcome, because the allowlist, the
  per-model overrides and the id of the key this plugin created all disappear with it.
  A write now goes beside the target and is renamed into place.
- Found while looking for destructive paths after last round's key-deletion fix; a
  truncated file is the quiet version of the same problem.

## 0.16.30

- **The plugin no longer deletes an API key it did not create.** Provisioning replaces an
  ungrouped key, and it recognised "the key" by name — `dsh` is a plausible name for a key
  someone made by hand, and a deleted secret cannot be recovered. The id of the key this
  plugin creates is now recorded, and only a matching id is ever removed; a same-named key
  that is not ours is left in place with a new one created beside it, reported as a `warn`
  step so the panel says what happened.
- The rebuild button follows the same rule: it rotates only a key whose id it recorded.

## 0.16.29

- **A wrong redeem code answers in Chinese.** The gateway says `redeem code not found`,
  in English, on the one screen a user reaches by typing a code by hand. Not found,
  expired and already used now get their own sentence each; the site's wording stays on
  the cause. Found by sweeping every route against the live gateway — the only one that
  still returned upstream text.

## 0.16.28

- **Measuring a large-window model no longer fails outright.** The panel's measurement
  aborted on any 5xx, and a proxy in front of the gateway answers 502 for a body it will
  not carry — which is the normal outcome once the probe grows large. Measured live:
  `gpt-6.2-sol` returned `上游不可用（HTTP 502）` and nothing was written; with the fix the
  same call returns 786,432 from 7 probes, a conservative lower bound against its real
  950,272.
- A 5xx only becomes a bracket when a smaller rung already answered. With nothing
  accepted there is no evidence the route works, so it stays a hard failure rather than
  reporting a measurement of zero.

## 0.16.27

- **A hand-edited panel file can no longer put junk in the allowlist or promise an absurd
  context.** Two things were taken at face value: `String(id)` turned `1` into `"1"` and
  `{}` into `"[object Object]"`, so entries that can never match a model entered the
  allowlist; and a capacity of `1e300` was accepted, which makes compaction never fire —
  over-claiming being the direction that breaks a long session. Ids must now be strings of
  sane length, and a capacity is clamped to between 1k and 10M.
- Verified alongside: corrupt JSON, a non-array allowlist, a `__proto__` key, and a
  non-boolean `defaultModelApplied` all fall back rather than propagate.

## 0.16.26

- **An error shape nobody has seen no longer reaches the user as JSON or HTML.** Probing
  the fallbacks with bodies the gateway would not normally send found three: a 502 whose
  message was an HTML page appended `原始信息：<!DOCTYPE html>…` verbatim, a 500 appended
  four thousand characters of filler, and an unknown business code handed over
  `{"code":"SOMETHING_NEW","message":"该功能暂未开放"}` instead of the sentence inside it.
  The detail is now stripped, collapsed and capped, and an unrecognised envelope has its
  `message` lifted out.
- Matters more since the plugin advertises any sub2api deployment: a gateway we have
  never seen is the normal case, not the edge one.

## 0.16.25

- **`docs/host-constraints.md`**: the nine host rules this plugin has to obey, each with
  the failure it produced when broken. Credential keys are `<scope>/<id>` with lowercase
  segments and a second slash takes the whole app down; the provider has no
  `writeRecord`; compatibility is decided by `engines.dsh` alone while storefronts read
  `dsh.compatibility`; `dsh` binds loopback unless told otherwise; one `DSH_HOME` shares
  one credential file across profiles.
- Linked from both READMEs, and a test holds the page to the code: the test ids it cites
  must exist, and the two claims that can rot — matching version ranges, and not
  injecting a package 0.2.3 removed — are asserted here too.

## 0.16.24

- **A test now holds every host method call to a list read off the installed
  packages.** Two rounds in a row went wrong by inventing one — `writeRecord` does not
  exist on the credential provider, and its TypeError took the panel down after an
  upgrade. The allow-list covers 7 services and the calls are grepped out of `lib/`, so
  a method that only seems like it should exist fails here instead of on a user's
  first page load. Verified by planting `credentials.writeRecord` and watching it name
  the method and the file.

## 0.16.23

- **0.16.22 broke the panel for anyone upgrading with an existing session.** Its
  migration called `credentials.writeRecord`, which the provider does not have — the
  methods are readRecord/modifyRecord/deleteRecord — and the TypeError escaped
  `read()`, so every request answered
  `{"ok":false,"error":"credentials.writeRecord is not a function"}`. Found by actually
  running the upgrade path: sign in on 0.16.21, upgrade, reload.
- The migration now uses `modifyRecord` and is wrapped whole: a failed migration leaves
  the carried session usable instead of taking the page down. A test drives a provider
  with exactly the host's method set, plus one that throws, so a missing method or a
  refused write fails here rather than on a user's first page load.

## 0.16.22

- **Two profiles no longer share one account.** The credential store is a single file
  per `DSH_HOME` and the session was written under one fixed name, so a profile that
  had never been signed into answered `loggedIn: true` with the other profile's email,
  and signing out in one killed the other. Measured on two profiles, then fixed by
  scoping the record and the key reference to `profileContext.name`.
- The host parses a record key as exactly `<scope>/<id>` with each segment matching
  `/^[a-z][a-z0-9-]*$/`. My first attempt wrote `llm-sub2api/pf1/session` and made the
  next boot fail outright — `credential key "..." must be "<scope>/<id>"` — so the
  profile goes inside the scope half, sanitized, with the shared name as the fallback
  when a name cannot be sanitized.
- A session written before this is read from the shared key once and copied forward, so
  an existing sign-in survives the upgrade.

## 0.16.21

- **The availability sweep retries once before hiding a model.** A single 502 was
  enough to remove a working model from the picker for fifteen minutes. Measured
  while probing: `claude-haiku-5-5` answered 200 three times in a row after an earlier
  request to the same route had produced a 502 — a gateway returning one for a bad
  upstream pick, or Cloudflare for a body it refuses. Two in a row is now the verdict;
  4xx still never retries, because that is about the request.
- **Signing in sweeps availability right away**, in the background. The sweep had only
  its own timer, so a user who signed in after that tick looked at a picker holding
  dead models for up to five minutes. Verified: 25 seconds after a fresh sign-in, 5 of
  36 models were hidden.

## 0.16.20

- The `sub2api_models` tool carried the same problem as the slash command: a bare
  `1000000 tokens` with no indication that it is the open registry's estimate rather
  than a measurement. The rendered line now says 实测/参考/设置/默认, and the structured
  `models[]` entries carry `contextSource` so a programmatic consumer is not left
  trusting the number blindly.

## 0.16.19

- **`/sub2api models` says where each capacity figure came from.** The gateway reports
  no `context_length` at all — verified: all 36 models come back without one — so every
  window in that list is measured, an open-registry estimate, a setting, or the
  default. It printed all four as a bare `1000k`, which hands an agent an estimate
  dressed as a fact; over-claiming is the direction that breaks a long session. The
  panel already drew this distinction, the command did not.

## 0.16.18

- The English error table was three classes behind the code: a dead key, the two
  site-side field validations, and the funded-but-reserved quota case were missing.

## 0.16.17

- **The error table in the README now has a test behind it.** Writing the check that
  every translated branch appears there immediately found two drifts: `INVALID_API_KEY`
  was still documented as "passed through raw" long after it was translated, and the
  context-overflow row was missing 能接受的. Neither would ever have been noticed by
  reading the page.
- Added the missing row for the quota case that is *not* a zero balance: the gateway
  reserves an estimate per request, so a funded account can still be refused.

## 0.16.16

- **A key that stopped working on the gateway says so, in one sentence.** Deleted,
  rotated, or issued without a group — the chat surfaced
  `the endpoint answered 401 Unauthorized: {"code":"INVALID_API_KEY",...}` in English
  inside a Chinese panel, with no next step. It now points at 重建密钥, and keeps a
  separate message for the deleted-group case, which needs the same action for a
  different reason.

## 0.16.15

- **A password the site rejects no longer shows a Go struct dump.** When our checks
  pass and the deployment's are stricter, the gateway answers
  `Invalid request: Key: 'RegisterRequest.Password' Error:Field validation for
  'Password' failed on the 'min' tag`. Worse, that 400 contains the word "password",
  so it was read as a credential rejection and the plugin tried to register — the
  one path guaranteed to fail differently. It now says 密码不符合站点要求：至少 6 位，
  且不能与邮箱相同, and a bad address gets its own sentence. Both were reproduced
  against the live gateway first.

## 0.16.14

- **The two places that declare the supported DSH range disagreed.** `engines.dsh`
  was widened to `<0.3.0` for 0.2.3; `dsh.compatibility.dsh` — the field storefronts
  read — still said `<0.2.3`, so the plugin advertised itself as unable to run on the
  version it had just been fixed for. They now agree, and a test asserts it, because
  a drifted pair is exactly the kind of thing nobody notices until a user reports it.

## 0.16.13

- Documents the supported range (`>=0.2.2-rc.1 <0.3.0`, alphas included) and adds a
  deployment section: the panel works from another machine, and inside Docker DSH
  must bind the container interface or the published port forwards nothing. Both
  were learned by running it, and neither was written down.

## 0.16.12

- **Writes work from a remote browser too.** The CSRF guard compared a request's
  `Origin` against a hardcoded loopback allow-list, so reads succeeded and every
  write answered `415 unsupported media type` — on a setup where the browser is not
  the host. Found by calling the routes from the browser's own page context against
  DSH in Docker: GET `/status` returned 200 and POST `/recharge/pricing` returned
  415. It now compares the origin against the host the request was addressed to,
  which is the property that actually blocks a cross-site page.

## 0.16.11

- **The panel works when DSH is not on the same machine.** Every route was gated on
  a loopback source address, so DSH in Docker, on a home server, or behind a tunnel
  answered the browser from elsewhere and the panel said
  `forbidden: loopback-only`. Found by opening a real browser against a published
  container port — the client half rendered fine and every call was refused.
  Requests are now allowed from loopback **or** from the same origin DSH served the
  page from; a cross-site origin is still refused, and JSON is still required for
  writes, so the CSRF protection is unchanged.

## 0.16.10

- **Supports DSH 0.2.3.** The manifest declared `engines.dsh: >=0.2.1-rc.2 <0.2.3`,
  which the host treats as the only verdict — so 0.2.3-alpha.3 refused the plugin
  outright. The range is now `<0.3.0`, and the `@deepseek-ai/dsh-*` peers with it.
  `@deepseek-ai/cordis` went to `>=4.1.0 <5.0.0` because 0.2.3 ships 4.2.
- `@deepseek-ai/dsh-client-runtime` no longer exists in 0.2.3 and this client never
  required it — it only ever required `react`. Removed from the inject list.
- Verified on both: a Docker container running 0.2.3-alpha.3 (status, sign-in 5/5,
  36 models, real streaming at low/xhigh/max, live pay pricing) and a local
  0.2.2-rc.5 profile (panel API 200, client still listed).

## 0.16.9

- The package-contents CI step had been failing for a reason unrelated to the
  package: npm writes its file listing to **stderr**, so `npm pack --dry-run | tee`
  captured only the tarball name and both greps failed. Redirecting `2>&1` is the
  fix. Locally it passed because I had merged the streams by hand while debugging.

## 0.16.8

- **`catalog.load()` was not safe to call twice, and every boot calls it twice.**
  It set `loaded = true` before awaiting the read, so the second caller returned
  immediately with an empty catalogue. The default-model step reads that empty
  catalogue as "this gateway serves nothing" and adopts the built-in
  `deepseek-flash` — on a self-hosted gateway that does not have it, the user's
  first message then fails. Both callers now share one read.
- The default-model test only passed on a machine whose `DSH_HOME` already had the
  plugin's state; it failed on CI for five runs before I reproduced it locally with
  a clean `DSH_HOME`. The regression test asserts what the *second* caller sees when
  its own await resolves, which is the only shape that catches this.

## 0.16.7

- **Clicking the balance badge at zero no longer opens the payment page on the
  user's behalf.** With promo codes enabled there are two exits from a zero
  balance, and one of them is free; jumping straight to checkout picks the paid one
  for them. It now opens the panel where both sit together — paying is still one
  click from there.
- The nudge's call to action said 去充值, which named only the paid exit. It now
  says 充值或兑换码.

## 0.16.6

- **The redeem-code field opens by itself when a balance is below ¥1.** Reading the
  gateway's settings turned up `promo_code_enabled = true` — a code is the only way
  a zero-balance user gets credit without paying, and it was folded behind a small
  link. Below the ¥1 minimum top-up a code is the realistic way through, so the
  field is shown instead of hidden.
- The ¥1 threshold is the gateway's own `MIN_RECHARGE_AMOUNT`, not a guess: below it
  the account cannot be rescued by paying slightly more.

## 0.16.5

- Both READMEs now lead with the Models tab screenshot, which shows the thing the
  text has to argue for: per-model measured context windows, the balance, and the
  refresh button. The store detail page renders the README, so a picture there is
  what a visitor sees before reading anything.

## 0.16.4

- **Diagnostics stopped showing raw upstream English.** Found by registering a
  fresh account and running 诊断 the way a new user would: the catalogue check
  read `Insufficient account balance` while every other surface had translated
  the same condition. It now says 余额为 0，充值后自动同步.
- The balance row said only `0`. It now carries the next step, because that row
  is where a new user finds out why nothing works.

## 0.16.3

- **The gpt-6 family had no thinking-level selector at all.** The hint list only
  named `gpt-5`, so `gpt-6.2-sol` and five siblings came out flat while gpt-5.6
  had four levels. `gpt-6` is now in the list.
- **Levels are per family, because they do not agree.** Probed against the
  gateway: sending `minimal` to `gpt-6.2-sol` answers
  `does not support reasoning effort "minimal"; use low, medium, high, xhigh or max`
  and then refuses to reply at all. Reusing one ladder would have handed those
  models a level that breaks the send button the first time it is used.
  `gpt-6.2` and `gpt-6.1` now get low/medium/high/xhigh/max; everything else keeps
  the four levels it had.

## 0.16.2

- The hosted tier is 2.4x above ¥100, not 1.2x. Read off the pay page: `rate`
  0.4166667, so ¥100 credits ¥240 and ¥200 credits ¥480 — the figure the operator
  meant the first time. Below ¥100 the base 2.0x still applies.

## 0.16.1

- **"余额不足" no longer tells a funded account to top up.** The gateway reserves
  an estimate before running a request and rejects when `balance - inflight <
  estimate`, which arrives as the same `INSUFFICIENT_BALANCE` code an empty
  account produces. Seen live: balance 15.94, 12.86 already held by requests in
  flight, a 6.26 estimate — rejected, and the old message said "top up" to someone
  holding fifteen yuan. The message now reads the last balance the panel saw and
  explains the reservation case.
- A refresh button beside the balance, because the number moves on its own — a
  top-up, a running request, the gateway settling — and the user looks at it
  exactly when they suspect they are out.
- Recharge tiers follow the pay centre's current table: 100 yuan and above credits
  1.2x.

## 0.16.1

- The hosted fallback quotes 50% below ¥100 and 45% from ¥100, based on the requested principal. For example, ¥100 credits ¥222.22 and ¥200 credits ¥444.44. Preset tiles retain the cents. The live pay-centre table and custom fallback tiers are still supported.

## 0.16.0

- **The recharge estimate reads the pay centre's own price table.** The pay page
  renders `var rate = 2` and `var tiers = [{"min_yuan":50,"rate":0.4}, …]` as JS
  literals — that is what drives the number the user sees while paying. Keeping a
  copy as constants meant the panel drifted the moment an operator edited
  `recharge_discount_tiers`; that drift is exactly how the ¥400-against-¥572
  estimate happened. It now parses the page (cached an hour) and falls back to the
  configured values on any failure.
- The preset amount tiles come from the page as well, so a tile is always an
  amount the payment form accepts.
- Verified against the live page: `source: live`, tiers `[{200, 0.35}, {50, 0.4}]`,
  presets `[10, 20, 50, 100, 200, 500]` — the same numbers as the backend's
  `PayCenterService::subRechargeDiscountTiers`.

## 0.15.3

- **The default-model step no longer points at a model the gateway does not
  serve.** It unconditionally set `sub2api/deepseek-flash` on first run, which is
  right for the zero-balance install it was written for, but on a self-hosted
  gateway whose catalogue has no such model the user's first message would fail
  with a 404. It now checks the catalogue (reading the cache on disk first, so a
  restart does not mistake "not loaded yet" for "not served") and skips the
  switch when the model is unavailable.

## 0.15.2

- **The credit estimate now uses the backend's arithmetic, not a rounded rate.**
  `PayCenterService::calculateSubCreditedAmount` divides: `number_format(amount /
  rate, 2)` with `rate` 0.35 above ¥200. Storing a rounded 2.86 credited ¥572 at
  ¥200 where the backend credits ¥571.43, and ¥2,860 at ¥1,000 against ¥2,857.14.
  Tiers now store `rate`, and both the panel and the library divide the same way.
- `multiplier` is still accepted in configuration and converted to a rate, so an
  existing profile keeps working.
- A test pins the panel's inline copy of the rule against the library at nine
  amounts, because the panel cannot import the host module and the two drifting
  apart is exactly what a user would report as "my balance is off".

## 0.15.1

- `screenshots.json` at the repository root, which is where storefronts now look
  for an entry's images. Paths are relative, so renaming a file breaks here where
  it can be fixed rather than silently on someone else's site.

## 0.15.0

- **The recharge discount is tiered, and the panel says so.** The pay centre
  publishes "优惠 · 单笔越高单价越低" with `tiers = [{min_yuan: 50, rate: 0.4},
  {min_yuan: 200, rate: 0.35}]`, read off the live recharge page — so 1/rate is
  2.50× above ¥50 and 2.86× above ¥200, while a flat 2.00× still applies below.
  The panel quoted the base rate for every amount, so a ¥200 top-up promised
  ¥400 and credited ¥572.
- Each amount tile now states what *that* amount credits, and the estimate names
  the next threshold ("充到 ¥50.00 可享 2.50 倍，到账 ¥125.00") — a discount the
  user cannot see is not a discount.
- ¥200 is offered as a tile, because a tier boundary nobody can click is not a
  tier.
- The tiers are configuration (`rechargeTiers`), not constants: a self-hosted
  deployment prices its own top-ups and the estimate has to match it.

## 0.14.2

- **The built-in `deepseek-flash` is a fallback, not an override.** It used to be
  appended to every catalogue and to bypass both the user's allowlist and the
  availability check. That is right for a zero-balance install, where upstream
  answers nothing — but on a self-hosted gateway that does not serve
  `deepseek-flash` at all, it offered a model that answers 404 the moment it is
  chosen, and a user who unchecked it still saw it. It now appears only while the
  catalogue is empty, and `builtinModel: false` turns it off entirely.
- Five assertions depended on the old padding and were rewritten rather than
  loosened: the allowlist now narrows to exactly what was checked, and a real
  catalogue is reported in full.

## 0.14.1

Fixes from an external code audit of 0.13.4. Each was reproduced before being
changed; the ones the audit got wrong are noted rather than "fixed".

- **The key rebuild button could hand back an unusable key.** `POST /key` took
  `groupId` straight from config and never called `chooseGroup`, and it reused an
  existing key without checking the key had a group. Rebuilding is the advice the
  `GROUP_DELETED` message gives, so the one path meant to fix a broken key could
  create a worse one.
- **`/sub2api recharge` threw on a gateway with no pay centre.** `new URL("" +
  "/embedded/sub-recharge")` — a self-hosted deployment without a pay centre is
  the normal case for this. It now says so.
- **The retired-host retry never fired for a timeout.** `requestJson` throws
  lowercase `timeout` / `network`; the guard compared against uppercase classes
  only, and the `fetch failed` regex kept the test green.
- **The context measurement returned the wrong bound.** It reported `high`, the
  smallest size that was *rejected*, which is always at or above the real limit;
  an over-claim makes the host compact too late and the upstream answer 400. It
  now reports `low`, and it first tries to read the limit out of the rejection
  message, which ends the measurement at one request instead of eight.
- **A top-up refreshed the catalogue but did not announce it**, so the open
  picker kept the empty directory it built before the payment.
- **Logging out left the previous account's models in the picker**, and a
  zero-balance login could not overwrite them because `/v1/models` fails.
  `catalog.reset()` runs on logout and the session's server-side token is revoked.
- **`autoProvision` and `showSidebarQuota` were declared but never consulted.**
- **`model-registry.js` had six case-duplicate keys**, so an upper-case model id
  from a self-hosted gateway got the open registry's estimate instead of our
  measurement. Keys are normalised, and the generator now refuses to write an
  empty table — passing one argument used to silently produce a valid but empty
  registry, which turns every model back into the 128k default.
- **The measurement button was deleted in the 0.14.0 UI rewrite** while the
  README still advertised it. Rewired, with the cost stated next to it.
- **`sub2api_status` printed `$`** on a gateway priced in yuan.
- **The defaults in `cordis.patch.yml` still named the retired domains**, so a new
  install wrote them into the profile.
- **Writes to the loopback API accepted any content type**, which lets a page the
  user has open POST to 127.0.0.1 with a simple request and no preflight. JSON is
  now required, plus a same-origin `Origin` when the browser sends one.
- **A token revoked early by the server** showed "—" until the local deadline;
  reads now refresh once on a 401.
- `scripts/check-unused.mjs` runs before the tests and in CI: an import nothing
  uses means a feature was wired up and never called, which is how three of these
  faults shipped.

## 0.14.0

- **Redesigned DSH-native plugin UI across all frontend surfaces.**
  - Replaced the five stacked accordions and double-nested model collapse with a top Account & Balance summary card plus a 4-tab segmented workspace (**Models / Recharge (or Redeem) / Key & Account / Diagnostics**) tailored to DSH's settings column and `--dsw-alias-*` light/dark tokens.
  - Registered a custom gateway icon in `settings.section.icon` so `dsh-sub2api` matches DSH's native settings navigation rail.
  - Unified styling across the login/register screen, shaped skeleton loader, host-missing recovery state, composer balance pill, empty-chat nudge, and opt-in sidebar card, with expandable/dismissible site announcements.
- **Provider-scoped composer badge and empty-chat nudge.** Both `BalanceBadge` and `LoginNudge` now read DSH's session `modelSelection` projection and `modelDirectories` store, rendering only while the active conversation uses a `sub2api` model — switching to another provider hides them immediately and avoids unnecessary polling.
- **Client-side UX fixes.**
  - When `payBase` is empty (`canRecharge === false`), online payment controls are hidden across all surfaces while keeping the redeem-code tab accessible.
  - Clicking "Re-order" on an expired recharge order now creates a fresh order instead of reopening the expired checkout URL, and checkout requests forward the active light/dark theme.
  - Clicking the empty-chat nudge or sidebar card now jumps directly to **Settings → dsh-sub2api** (falling back to inline instructions on older hosts).
  - Model search now matches `model.name` as well as `model.id`, context badges label `registry` sources (`参考`), and `SidebarCard` honours `showSidebarQuota`.

## 0.13.4

- The "errors you may see" section is rewritten from what the code actually
  handles today, as a table of gateway text → what you see → what to do. The old
  section dated from 0.2.x and described three classes; there are nine now.
- Corrected the test count in the development notes (32 → 51).

## 0.13.3

- Documented why the post-top-up refresh has two different rules. It refreshes
  immediately when nothing upstream has been fetched yet — the zero-balance
  install, which is the case 57% of accounts are in — and waits for the normal
  TTL when a catalogue already exists, where waiting costs the user nothing. The
  distinction was correct but unexplained, which is how a later change breaks it.

## 0.13.2

- `model_not_found` now names the model and points at the picker, instead of
  letting the raw JSON through. Verified against the live gateway: asking for a
  model outside the group returns
  `Model "x" is not available for this group`, which the host keeps sending until
  the user picks another.
- **Two matchers were too wide and are now narrowed.** Probing them turned up a
  real false positive: `model has no context length metadata` — a diagnostic, not
  an overflow — was being answered with "start a new conversation". The rule now
  only matches sentences an upstream uses when the *input* is too long, and a
  regression test pins both traps.
- Not changed, because measurement said so: a 2 MB request body and 30 concurrent
  requests both succeed on the gateway, so neither needs a special message.

## 0.13.1

- **Two more gateway failures now read as instructions.** Both were reproduced
  against the live gateway before the wording was written.
  - `GROUP_DELETED` — a key whose group was deleted still carries the group id,
    so every call fails and nothing in the panel shows why. 27 such keys exist
    on the gateway today. The message now says to rebuild the key.
  - Context overflow — the gateway nests the real message inside a JSON string,
    so users got an escaped blob ending in a trace id. It now says to start a new
    conversation or pick a model with a bigger window.

## 0.13.0

- **Out of balance now says so, and where to fix it.** The gateway answers both
  `/v1/models` and `/v1/chat/completions` with `INSUFFICIENT_BALANCE` on a
  zero-balance account, and the plugin passed that raw 403 through — a message
  that reads like a key or permission problem. Measured on a live gateway: 62 of
  108 accounts carry a zero balance, so this is the single most common reason a
  fresh install cannot talk. It is now a sentence with the next step.
- The empty conversation screen also warns while the balance is zero, next to
  the existing "not signed in" line, so the wall is visible before the first
  message instead of after it.

## 0.12.1

- **An English README.** The plugin list judges language by the share of CJK
  characters, so a Chinese-only README gets flagged as "Chinese only" on the
  detail page — which is the first thing most visitors read. `README.en.md` is
  now the counterpart, linked from both.
- Screenshots are published for storefronts to surface on the detail page.

## 0.12.0

- **Works with any sub2api deployment, not just the one this plugin ships with.**
  It always did technically — every call goes through the gateway's own API and
  `apiBase` was configurable — but the README and the package description read
  like a vendor plugin, which hid that from the people running their own
  sub2api. Both now say so, and the self-hosted path is covered by tests.
- **An explicit empty `payBase` now means "no pay centre", and stays empty.**
  It used to fall back to the default payment page, which would have pointed a
  self-hosted user at a page that cannot know their account. The panel hides the
  recharge card and the recharge routes answer with a sentence instead of
  building a link from nothing.

## 0.11.1

- Discoverability. The package description and keywords now lead with the terms
  people actually search for — `sub2api`, `dsh-sub2api`, `openai-compatible`,
  `balance`, `recharge` — instead of only the brand name. Searching npm for
  "sub2api" did not surface this package at all, which is the gateway's own name.

## 0.11.0

- **Not being signed in now says so.** A request made without a login used to
  leave the plugin, reach the gateway, and come back as `401 API key is required
  in Authorization header` — a message about a key, for a user whose problem is
  that they never signed in. The adapter refuses before touching the transport
  and answers instead: 还没有登录 dsh-sub2api。打开 设置 → dsh-sub2api，用一个邮箱和密码
  登录或注册即可。
- **A reminder on the screen an empty conversation opens on.** While nobody is
  signed in, `conversation.hero.options` shows a single line pointing at
  设置 → dsh-sub2api. It disappears the moment a login exists.

## 0.10.3

- **A request can no longer go out with no key.** When the adapter could not
  reach the host's credential service, the transport treated that as "no key"
  and sent the request without an `Authorization` header; the gateway answered
  `401 API key is required in Authorization header`, which reads as a bad key and
  sends you hunting the wrong problem. The key now also comes from the plugin's
  own session record, and when neither source has one the plugin says so in the
  log instead of failing at the far end.
- The resolver is a named export so this path is testable: a keyless request and
  a request with a wrong key are indistinguishable from the caller.

## 0.10.2

- **One retry against the current host when the configured one cannot be
  reached.** A profile that still points at a retired domain would otherwise
  fail every call with a transport error the user cannot act on. The retry only
  happens for an unreachable host, and only when that host is one this plugin
  used to ship: a 401 or 404 is a real answer and is never re-sent elsewhere, and
  a self-hosted gateway keeps its own result.
- Both request paths are covered: the account API and the `/v1` gateway used for
  models and billing. An explicit base passed by a caller is respected and never
  redirected.
- `scripts/measure-context.mjs` defaults to the current host; it still pointed at
  the retired one and would have failed on a fresh clone.

## 0.10.1

- **A key without a group is replaced instead of reused.** After the domain move
  an account could hold a `dsh` key with no group; the plugin matched it by name,
  reported "复用已有密钥" as a success, and then every request failed with 403
  "API Key is not assigned to any group". The stale key is now deleted and a
  grouped one created, so the login actually produces a working key.
- The check normalises `group_id: null` — the gateway sends null, not undefined,
  and a bare `=== undefined` test would have missed exactly this case.

## 0.10.0

- **The gateway and the pay centre moved.** Defaults are now
  `https://sub.svpai.net` and `https://pay.svpai.net`. The old hosts
  (`sub.pscly.cc`, `pay.pscly.cc`) no longer answer at all, so this is a required
  migration, not a preference.
- **Existing installs follow automatically.** A profile that still names the old
  host has it rewritten to the new one with the rest of the URL preserved — the
  user does not have to find the setting. A self-hosted gateway is left
  completely alone: only those two exact hosts are rewritten.
- The model cache records which gateway produced it and is ignored when that
  changes, so a cache filled from the old host cannot keep offering a catalogue
  the new one no longer serves.
- Registry rebuilt for the 52 models the gateway lists today, which brings the
  measured windows for the whole gpt and deepseek families along with the Claude
  entries the open registry knows (1,000,000).

## 0.9.2

- README opens with what the plugin is and what installing it gets you, not with
  a description of who runs the gateway. The second paragraph is now a
  four-item list of what happens automatically after one email and password
  (sign in or sign up, the `dsh` key, the model directory, the panel), and the
  duplicated paragraph further down became a three-step "get started" block.
  Someone who has never seen Psapi can now tell from the first screen that
  nothing has to be configured by hand.
- The npm description says the same thing in the same voice, so the package
  page and the plugin-market card no longer describe the plugin differently
  from the README.

## 0.9.1

- The plugin calls itself **dsh-sub2api** everywhere a user can see it: the
  settings page tab, both panel cards, the sidebar card, the balance badge's
  accessible name, the provider name in the model picker, the `/sub2api` command
  output, the tool descriptions, and the error messages. "Psapi" is the site's
  name, not the plugin's, and mixing them made the settings page look like it
  belonged to someone else.
- The pay-centre error matcher still accepts both spellings: it reads text from
  the billing service, which is deployed separately and can lag.

## 0.9.0

- **The capacity warning is gone.** The panel no longer lists models whose
  window it does not know, and no longer offers a button to go and find out.
  Model facts now come from the open-source registry (LiteLLM's
  `model_prices_and_context_window.json`, 7,194 entries) merged with this
  gateway's own measurements, so a model is either known or it is not offered.
- **Measurements outrank the open registry, and it matters.** Cross-checking
  showed the registry is wrong for this gateway in both directions and by a
  lot: it claims 922,000 for `gpt-6.2-astra` (really 524,288) and 500,000 for
  `grok-4.7` (really 131,072). Believing either makes the host compact too late
  and the upstream answer with a 400, so any measured value replaces it.
- **Background sync, invisible to the user.** Every five minutes the plugin
  refreshes the catalogue when it is stale and re-checks availability every
  fifteen, announcing changes so the picker rebuilds itself. Nothing is shown,
  nothing is clicked, and one sweep at a time keeps a slow gateway from stacking
  work.
- Prefix matching learned that `glm-5` is not `glm-5.2`: a version continuation
  after a digit no longer lets a shorter id lend its window to a longer one.

## 0.8.1

- `muse-spark` measured at 2,097,152 (it accepts more than the ladder was
  willing to send, so the value is a lower bound, which is the safe direction).
- Restores `gpt-6.2-sol` and `qwen3.8-max` to the generated table; a rerun had
  rebuilt it from a partial file and dropped them.

With this, **every model the picker offers has a measured context window** — the
seven that cannot be measured are exactly the seven the gateway cannot route,
and those no longer appear in the picker at all.

## 0.8.0

- **Models that cannot be routed leave the picker.** A sub2api catalogue lists
  models the account pool no longer serves — choosing one fails only when you
  press send. Refreshing now asks every model for a single token, and the ones
  that answer 404/502 are hidden from the conversation picker while staying in
  the panel with a reason, so the list can be explained rather than just shorter.
  A sweep costs a handful of tokens and can be re-run from the panel.
- Timeouts are reported as "undecided", never as unavailable: image and video
  models do not answer a chat completion at all, and hiding something usable is
  worse than leaving it.

## 0.7.0

- **Measure context windows from the panel.** Models still on the default are
  listed with a 自动测量容量 button: the plugin probes the gateway with the
  user's own key, saves what it finds as a per-model override, and applies it
  immediately. Rejected probes are not billed, unreachable models are reported
  by id instead of failing the batch, and the whole thing is capped at eight
  models per click.
- The same measurement is available headlessly through
  `scripts/measure-context.mjs` for filling the shipped table.
- Fixed a render crash the unit tests could not see: the new handler called a
  helper that had been replaced during an earlier refactor, so the panel showed
  its error boundary instead of the settings page. Caught by rendering the panel
  in a real browser, which is now part of the release check.

## 0.6.2

- The measurement itself is in the repository now (`scripts/measure-context.mjs`),
  so the table can be refreshed with one command whenever upstream accounts
  come back — seven models were unreachable during this run and still fall back
  to the default.

## 0.6.1

- Adds `gpt-6.2-sol` (950,272) and `qwen3.8-max` (1,015,808) to the measured
  table. Same generation, different window: `gpt-6.2-astra` is 524,288, which is
  exactly why the table measures every id instead of extrapolating a family.

## 0.6.0

- **Context windows are now measured, not guessed.** The gateway's `/v1/models`
  returns ids only — no capacity field at all — so every model used to fall back
  to the 128k default, which is what made a 950k-context model advertise 128k.
  A probe against the live gateway measured 20 models (an oversized prompt is
  rejected before generation with the limit; models that do not state a number
  are bisected). `scripts/build-context-table.mjs` regenerates the table.
- Max output tokens are wired through the same table when the gateway reports
  them, so the host stops sending an output cap the upstream rejects.
- The panel says how many models are still on the default and names them, so
  "128k" can be told apart from "not measured yet"; each can be filled by hand.

## 0.5.1

- Package metadata for the plugin market: `repository`, `homepage`, `bugs`,
  `author`, and a 180×180 icon in `assets/`.

## 0.5.0

- **`deepseek-flash` ships with the plugin.** A zero-balance account gets
  `403 INSUFFICIENT_BALANCE` from `/v1/models`, which used to leave the model
  picker completely empty — an install that looks broken. One entry is always
  offered now, with the measured 1,048,576-token window, and a real catalogue
  replaces it as soon as one arrives.
- **Installing switches DSH's default model to `sub2api/deepseek-flash`.** Done
  through the host's `agentDefaultModel` service, so it is written into the
  profile and survives restarts. Once only: pick another provider afterwards and
  the plugin leaves that alone.
- Fixed a regression this introduced while it was being built: the auto-sync
  after a top-up keyed off "the catalogue is empty", which can no longer be true,
  so it never ran once the built-in existed. It now asks the catalogue whether
  the *upstream* is empty.
- The panel tags the built-in model so its presence is not mistaken for an
  upstream listing.

## 0.4.3

Interface polish, driven by an audit against the host's real design tokens.

- **Dark mode actually uses the warning colour.** The panel asked for
  `--dsw-alias-state-warning-primary`; DSH defines `state-warn-primary`. The name
  never matched, so the amber fell back to a light-mode value on dark surfaces.
- Keyboard focus is visible again: inline styles cannot express `:focus-visible`,
  so one scoped stylesheet carries the ring, and buttons, rows and inputs gained
  hover and pressed states that work on both themes.
- `prefers-reduced-motion` is respected.
- Model search matches the display name as well as the id, appears from five
  models instead of nine, and reports how many matched.
- Progress bars are 6px tall with a real `progressbar` role and value.

## 0.4.2

Recharge and key handling, which are the two places where a mistake costs
something real.

- **Order countdown and recovery.** The pay centre expires an unpaid order after
  30 minutes; the panel now counts it down, says so in plain words when it runs
  out, and offers "重新打开支付页" so a closed tab is not a lost order.
- **"去支付" cannot be double-clicked** into two tabs, and a failed status poll
  now says so instead of quietly stopping.
- **Rebuilding the key takes two clicks.** It revokes the key DSH is using right
  now, so it asks once — with the button turning red — and offers 取消.
- **A revealed key puts itself back behind the mask** after eight seconds; the
  clipboard already has it.
- Model refresh failures surface as a toast instead of an unhandled rejection.
- Which sections you left open is remembered per browser, and toasts announce
  themselves to screen readers.

## 0.4.1

- The panel shows the site as **Psapi** instead of Sub2API, matching the
  rebranded site. Internal identifiers are untouched: the provider id stays
  `sub2api`, so existing sessions and model selections keep working.
- The account card no longer shows the concurrency limit.
- The pay-centre error matcher accepts either spelling, since the gateway and
  the billing page are deployed separately and can drift.

## 0.4.0 — panel rebuilt around what people actually check

- A status header answers "connected? funded? how many models?" in one line,
  with 刷新 and 充值 where the eye lands. Everything else is folded below it.
- Sections collapse: 模型 open by default (that is what people change), 充值
  opens itself when the balance hits zero, 密钥 / 账户 / 诊断 stay out of the way.
  Each collapsed header still carries the fact you would open it for — the masked
  key, the email, the balance.
- Per-action pending state: refreshing models no longer greys out the whole page.
- Toasts confirm what happened (copied, synced N models, selection saved, key
  rebuilt, redeemed).
- The redeem field moved behind 有兑换码？, so the common path is two clicks.
- Diagnostics no longer owns a card of its own on first paint.

## 0.3.0

- **Balance badge in the chat input's bottom-right corner**
  (`conversation.input.right`): the number a user checks before a long request,
  without opening settings. Green dot normally, amber below ¥5, red at zero —
  where clicking it opens the payment page instead of refreshing.
- **One shared status store.** The panel, the sidebar card and the badge used to
  poll `/status` independently; they now subscribe to a single store with one
  in-flight request and one 45s timer that stops when nothing is mounted.
- Skeletons instead of a bare "加载中…", and panel actions report their failure
  once — the login form keeps its inline message instead of also raising the
  page-level alert.

## 0.2.12

- Stop dropping `<private-host>`-style placeholders while stripping HTML from an
  upstream error body. A blanket `<[^>]+>` removed exactly the part that says
  where the failure happened; only real HTML element names are stripped now.
- The proxy-timeout message no longer asserts an internal network unless the
  body actually names one. It otherwise says the error is the upstream's own
  text, passed through, and points at the gateway log for the account id.

## 0.2.11

- Recognize a 5xx whose body is a proxy's network failure
  (`connect-timeout`, `UND_ERR_CONNECT_TIMEOUT`, `acp-proxy`, …) and say what it
  means: an upstream proxy could not reach its target, which for an internal
  address points at the VPN/overlay rather than the plugin.
- README breaks down the three usual causes and how to check each.

## 0.2.10

- Recognize sub2api's own "Upstream service temporarily unavailable" 502 and say
  what it means: the gateway has no usable upstream account for that model right
  now, so this is not a plugin fault and retrying cannot conjure capacity. The
  message names the condition and suggests waiting or switching models.
- README documents the gateway log line that breaks the pool down
  (`excluded` / `model_not_supported` / `runtime_blocked`).

## 0.2.9

- Mount the panel routes by **waiting for `webServer`**, not by sampling it once
  during `apply`. The service is registered by a plugin that loads after this
  one, so `ctx.get("webServer")` was undefined at that moment and every
  `/api/sub2api/*` route was silently skipped — the settings page then showed
  only "HTTP 404：响应不是 JSON". Found by installing the plugin into a real
  DSH profile and watching it 404.
- Same treatment for `llm` and `webServer` on hosts without `ctx.inject`.

## 0.2.8

- The panel no longer depends on the provider registration succeeding. A
  rejected route (a second install, an older host) used to abort `apply`, so the
  browser half rendered while every `/api/sub2api/*` route was missing — the
  settings page showed only "HTTP 404：响应不是 JSON". Registration now runs in a
  nested injection with its own try/catch, and `inject` is empty so the panel
  mounts even when the LLM seam is absent.
- Say what a 404 means: the panel now explains that the host half did not load,
  lists the usual causes, and offers a retry.
- Log what mounted: `[sub2api] 面板路由已注册：N 条（vX.Y.Z）`, or the reason it
  did not (missing `webServer`, rejected provider).
- Fall back to `ctx.get` when a host predates `ctx.inject`.

## 0.2.7

- Retry 5xx and 429, not just dropped connections. The openresty in front of the
  gateway answers 502 while the Go backend restarts; the same request a second
  later succeeds.
- Read the real failure class. The transport's error carries it in `failure`
  (`SERVER`, `TRANSPORT`, …) while `code` is the seam-level bucket
  (`unavailable`), so routing on `code` treated every provider fault as one kind
  — the 502 path was never taken.
- Report HTTP failures as sentences instead of raw HTML, and name the status.
- `retries` replaces `transportRetries` (the old key still works), default 2,
  with quadratic backoff. Retries stop at the first streamed chunk.

## 0.2.6

- Retry a dropped connection once before the first chunk. The transport reports
  these as `TRANSPORT` and the host's retry budget is shared with every other
  failure class, so one reset could exhaust it and surface as a terminal error.
  A retry is safe there: nothing was shown and nothing was billed.
- Name the path that actually failed. The transport reports the connection's
  base URL, so the message read "https://host/v1 could not be reached" while the
  request went to `/v1/chat/completions`; it now says `/chat/completions`, how
  many times it retried, and points at `streamIdleTimeoutMs` for long contexts.
- `transportRetries` (0-5, default 1) and a README troubleshooting section for
  this error.

## 0.2.5

- 0.2.4's failure back-off also swallowed the retry a top-up was supposed to
  trigger: the balance rejection recorded seconds earlier counted as "recently
  failed", so the catalog stayed empty until the two minutes elapsed. The
  back-off now excludes `INSUFFICIENT_BALANCE`, because that answer changes the
  moment money lands.

## 0.2.4

- Sync the catalog by itself once the account is funded. A top-up normally
  happens on the payment site, so the balance is the only signal available:
  `/status` now re-syncs when it sees a positive balance with an empty catalog,
  or a stale snapshot, and announces the change to the picker. The panel polls
  status every 45 seconds while visible, so models appear on their own.
- Failures back off for two minutes, so a group that legitimately has no models
  is not retried on every poll.

## 0.2.3

- Show the running build's version in the panel's 诊断 card. A fix that shipped
  minutes ago and an install that never updated look identical in a screenshot;
  now the version says which one it is.
- The 诊断 card and the diagnostic detail quote balances in ¥ like the rest of
  the panel.

## 0.2.2

- Quote quota in yuan, which is what the site actually sells. The panel labelled
  it 美元额度 and rendered every amount with `$`, but Sub2API prices one quota
  unit as one yuan ("1 额度 = 1 元") and the recharge page grants 2 元 of quota
  per 元 paid.
- The ratio is read from configuration (`rechargeMultiplier`, default 2) instead
  of being hardcoded in the card, and `/status` plus the order response carry it
  so the estimate and the host agree.

## 0.2.1

- Declare reasoning efforts so the picker actually offers a thinking control.
  The host only accepts an effort a model has declared, and the adapter declared
  none, so the selector was empty. Known families (deepseek-v4/flash/reasoner,
  gpt-5, o3/o4) now expose minimal/low/medium/high, the chosen level is merged
  into the request body as `reasoning_effort`, and `reasoningModels` opts other
  ids in without guessing at upstreams that would reject the field.

## 0.2.0 — feature complete

- **每模型上下文修正**：面板里点容量数字即可手填，存在面板状态文件里，优先于上游声明。
- **诊断面板**：一键检查登录、令牌、密钥、资料、余额、密钥分组、模型目录，失败项直接指出原因。
- **用量与订阅**：账户卡显示今日/累计用量与请求数，订阅进度用日/周/月三条进度条。
- **兑换码**：面板内直接兑换。
- **公告**：有未读公告时在顶部提示。
- **模型搜索**：模型超过 8 个时出现搜索框。
- **`/sub2api` 命令**：status / models / balance / recharge / help。
- **渲染边界**：面板内部错误不再拖垮整个设置页。
- **面板状态迁移**：旧的 `sub2api-selection.json` 会自动并入 `sub2api-panel.json`。
- **CI**：GitHub Actions 在 Node 22/24 上跑完整测试并校验打包内容；新增 `scripts/link-host.mjs` 统一宿主包链接方式，替代散落的符号链接。

## 0.1.7

- Always report a context window. The host refuses to switch to a model it
  cannot size ("no context capacity for <route>; configure contextWindow on
  that adapter model"), and `/v1/models` usually omits `context_length` because
  it is the upstream's response passed through. The adapter now resolves one
  through config → upstream → measured table → `defaultContextWindow` (128000),
  and the panel labels where the figure came from.
- `deepseek-flash` / `deepseek-v4.1-flash` are pinned to 1,048,576 from the
  measurement on this gateway.

## 0.1.6

- Make the chat model picker see a fresh catalog. It rebuilds itself from
  `llm/adapters-updated`, and the plugin never published one, so a session
  opened before the first sync kept an empty provider until the page reloaded.
  Refreshing the catalog now swaps the adapter route set, which is the
  documented way to announce the change.
- Add a model allowlist: the panel's 模型 card lists every upstream model with
  checkboxes, stores the choice in `$DSH_HOME/sub2api-selection.json`, and
  `listModels` honours it, so the picker shows exactly what was chosen. All
  boxes ticked means no restriction; the `visibleModels` config still wins when
  an operator sets it.

## 0.1.5

- Published to npm as `dsh-sub2api`, which is what DSH Desktop's community
  market requires for one-click install. README now leads with the npm command
  and documents that the market entry is installable.

## 0.1.4

- Never create an ungrouped key. With more than one group on offer and no
  `allowed_groups` on the account, selection returned nothing, the key was
  created without a group, and the gateway rejected it with a permission error
  — the catalog could never load. Selection now prefers a group whose platform
  matches this plugin's protocol (openai), then a non-exclusive one.
- Stop rendering `[object Object]`. The gateway reports key and permission
  faults in OpenAI's `{error:{message,type}}` shape, which has no top-level
  `message`; casting `body.error` to a string produced that placeholder. Error
  bodies are now unwrapped properly, `describe()` refuses to stringify an
  object, and the panel renders text only.
- The report heading now says 开通未完成 only when a blocking step failed.

## 0.1.3

- Drop the manual-reconciliation copy. The recharge hint no longer promises a
  human review step, and the order-status wording says "正在确认到账" instead of
  "正在核账". The equivalent wording on pay.svpai.net's checkout page and status
  payload was changed to match.

## 0.1.2

- Treat a zero-balance account as a state, not a failure. sub2api answers
  `/v1/models` with `403 INSUFFICIENT_BALANCE` until the account is credited, so
  a freshly registered user always saw an empty picker with no explanation. The
  catalog now records the reason, the panel shows it with a 去充值 shortcut, and
  a settled recharge refreshes the catalog immediately.
- Redesigned the settings panel: labelled fields with a focus ring, a
  show/hide password control, a full-width primary action, alert blocks for
  both expected and failed states, and a models list with context/vision badges.

## 0.1.1

- Support DSH `0.2.1` alongside `0.2.2`, so the plugin installs on every DSH
  Desktop channel (stable ships 0.2.1-rc.3, beta/next ship 0.2.2-rc.3).
  Pinned `@dsh-ai-providers/openai-compatible@0.7.0`, whose peer range covers
  both; the LLM surface used here is identical across the two.
- Documented DSH Desktop installation, channel compatibility, the restart
  requirement and the market's npm-only automatic-install boundary.

## 0.1.0

- First release: provider route `sub2api`, zero-friction signup, automatic
  provisioning of a key named `dsh`, upstream model sync, balance, redeem codes
  and the two-path recharge hand-off.
