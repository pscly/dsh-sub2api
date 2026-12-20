# 开发说明

`dsh-sub2api` 将 sub2api 网关接入 DSH。版本以 `package.json` 和 npm registry 为准。

## 一分钟上手

```sh
npm ci --ignore-scripts --legacy-peer-deps
node scripts/link-host.mjs     # 把宿主包链进来
npm test                        # 全部单元/边界/客户端测试，不联网
npm run check:all               # 发布前：未用导入、死导出、打包完整性、外链
```

装进本机 DSH：

```sh
dsh plugin --profile <你的profile> add $PWD
```

配置写在 profile 的 `cordis.patch.yml` 里：

```yaml
- id: llm-sub2api          # 包内条目 id，不是包名
  config:
    apiBase: "https://sub.svpai.net"
    keyGroup: "-用户-"      # 可选：把用户密钥放进指定分组
```

安装包和直接调用 `apply` 在公共站都默认使用 `-用户-`。显式传入 `keyGroup: ""` 取消偏好。直接接入自建站不会自动套用公共组名，使用包内补丁时请明确覆盖该项。指定组名不存在时，登录步骤会报告未能核实，禁止悄悄换组。已登录用户升级后保留原有凭据，换组前先核对型号与倍率。

测试分组时，请使用同一账号的两把同名密钥，用 `/v1/models` 对照站点目录。用假网关覆盖掩码、缺页、同名、延迟返回和切号，不要轮流向生产模型发送测试对话。

跨组更换凭据要保留原组的有效密钥。覆盖目录读取失败、恢复凭据与重建并发、旧标签页请求、站点返回错误分组等情况。列表中的别名仍可能有不同价格。用本地网关核对发出去的完整型号，不能把已有对话自动改到其他价格。

## 先读这两份

- **[docs/host-constraints.md](docs/host-constraints.md)** —— 宿主有十条硬约束，
  违反了不是降级而是直接炸（凭据键语法、`engines.dsh` 判定、Docker 绑定地址……）。
  **改任何涉及凭据、配置、启动的东西之前先读它。**
- **[docs/security.md](docs/security.md)** —— 凭据存哪、传什么、日志里有什么。
  改涉及密码或密钥的代码时对照一下。

## 目录

| 路径 | 管什么 |
|---|---|
| `lib/index.js` | 接线 |
| `lib/routes.js` | 面板 HTTP 接口与 DSH 准入 |
| `lib/client.js` | 面板 UI（React，单文件） |
| `lib/adapter.js` | LLM 适配器、错误翻译、流式记录 |
| `lib/sub2api/` | 网关这一侧：api / auth / provision / catalog / session / password |
| `lib/model-registry.js` | 24 个模型的实测上下文容量 |
| `lib/pay.js` | 报价、订单和状态。账单字段由 `lib/billing.js` 处理 |

## 验证与发布

使用干净的 `HOME`、`DSH_HOME` 和 profile。可通过 `DSH_PACKAGES` 指定独立安装的宿主 `node_modules/@deepseek-ai`。切换宿主版本后必须重新链接。测试会使用本机模拟网关，避免注入任何生产凭据。

`test/all.mjs` 会核对以下三个套件的项目数。`npm test` 还会继续执行下述 Node 测试。

| 文件 | 项数 | 覆盖 |
|---|---|---|
| `test/smoke.mjs` | 22 | 登录、目录、原始型号、对话、兑换和模拟收银台 |
| `test/edges.mjs` | 107 | 宿主兼容、凭据、账户、错误翻译和文档 |
| `test/client-load.mjs` | 21 | 客户端加载、渲染、键盘焦点和公告存储 |

- `test/safety.mjs` 覆盖本地标题、零重试、并发切换、身份准入与计费字段。
- `test/client-deadline.mjs` 对响应头和响应体分别模拟等待超时，检查计时器清理、换号后旧响应隔离、刷新失败和待核对充值信息的生命周期。
- `test/checkout.mjs` 检查实时报价、限额、订单恢复、账号与支付站变更、迟到的查单回执和签名地址。
- 打开或复制原支付链接前，先通过 `/recharge/status` 只读核对原单，再通过 `/recharge/check-link` 核对当前 DSH 内存里的身份和最近查单结果。后者不访问收银台，不返回支付链接，也不延长原单有效期。不能根据查单失败自动补建订单。
- `test/versions.mjs` 和 `test/turns.mjs` 覆盖离线版本核查和单次会话核对。用合成会话验证多帧 Zstandard、时间选择、损坏文件和隐私边界。不要提交真实会话文件。

发版前核对远端分支、npm 当前版本和锁文件。运行 `npm test`、`npm run check:all`，使用 `npm pack` 生成待发布包，装进隔离 profile 测试。目录同步、诊断与设置默认模型必须产生零推理请求。对话和支付使用模拟服务验证。真实站点验证须使用专用账号，任何计费验证必须由操作者明确发起。

发布后核对 npm 完整性、Git 标签、Release 和实际安装的版本。更新说明、截图、版本记录和变更涉及的回归测试。不要上传凭据、客户记录、真实订单或含签名参数的链接。

## 回归资料

[历史测试摘要](test/reports)仅用于追查旧版本行为。公开报告不保留测试账号、管理地址、上游映射和备份位置。当前回归以 `npm test` 为准，`test/safety.mjs` 与 `test/checkout.mjs` 覆盖计费、密钥和订单边界。

[本地组件预览](scripts/screenshots/README.md)使用样例数据生成，不登录站点。发布前需要用实际安装了候选包的 DSH 另行验收交互。

## 依赖与发布检查

请先在干净的源码副本执行 `npm ci`，再用 `DSH_PACKAGES` 指向同一套 DSH 的 `@deepseek-ai` 目录。`node scripts/link-host.mjs` 会核对模块名称与版本。遇到缺失的必需模块、混装版本或已有的实体目录时会停止。检查脚本的 semver 只用于开发。不要在日常 profile 中运行开发脚本。

DSH 通过宿主加载器提供共享模块。直接在独立 profile 里运行 `pnpm peers check` 可能报告缺少这些模块。请在包含真实宿主的环境核对版本和插件加载结果，避免在 profile 里单独补装第二份运行时。对话协议组件另有[可复现构建步骤](docs/TRANSPORT.md)，提交前运行 `npm run check:transport`。

隔离回归使用 `DSH_CHECK_LINKS_OFFLINE=1 npm run check:all`。该模式检查外链格式和包内文件，明确跳过公网可达性。默认的 `npm run check:all` 会访问公开链接。
