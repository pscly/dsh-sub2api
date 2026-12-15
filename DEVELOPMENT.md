# 开发说明

`dsh-sub2api`：把 sub2api 中转站接进 DSH。当前版本 0.16.76，已在 npm 发布，
在官方市场（DSH Discover 的数据源）与 4 个第三方目录站有收录。

## 一分钟上手

```sh
npm install --ignore-scripts --legacy-peer-deps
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
| `lib/routes.js` | 面板 HTTP 接口（19 条路由） |
| `lib/client.js` | 面板 UI（React，单文件） |
| `lib/adapter.js` | LLM 适配器、错误翻译、流式记录 |
| `lib/sub2api/` | 网关这一侧：api / auth / provision / catalog / session / measure / health |
| `lib/model-registry.js` | 24 个模型的实测上下文容量 |
| `lib/pay.js` | 支付站价格表解析 |

## 发版

```sh
npm version patch        # 只递增 patch（用户约定）
npm run check:all
npm publish --ignore-scripts
git push && git push --tags
gh release create v<版本> --title "v<版本> — <一句话>" --notes-file <从 CHANGELOG 摘出来的那一节>
```

> 发布前先 `curl https://registry.npmjs.org/dsh-sub2api/latest` 看一眼当前 latest，
> 避免和别的会话撞版本号——这事真发生过。
>
> 顺带记一笔：`npm publish` 之后 registry 上的 `latest` 可能几分钟才更新，`npm view` 会先空一阵，
> 别急着以为失败又发一次。
>
> GitHub Release 不是每版都必须，但从 0.16.67 起每版都建：右侧栏的 Latest Release 是访客判断
> 「这项目还活着吗」的第一信号，停在半年前的版本等于自己宣布停更。0.15.x–0.16.66 不回填。

## 测试布局

| 文件 | 项数 | 覆盖 |
|---|---|---|
| `test/smoke.mjs` | 21 | 假网关 + 假支付站 + 内存凭据，跑真实入口 |
| `test/edges.mjs` | 103 | 宿主接口白名单、凭据语法、并发、迁移、密钥归属、工具输出契约、strictHost、注册确认/用户名登录、文档一致性 |
| `test/client-load.mjs` | 15 | 复现 ModuleLoader 契约，渲染组件 |

这张表由 `test/all.mjs` 校验：每跑完一个套件，它把实际 "N/N 通过" 与这里写的数字比一次，
不一致就整体失败。以前这几个数字各写各的（`108`、`75`，实际 109），谁也没发现。

改代码后 `npm test` 必须全绿再提交。
