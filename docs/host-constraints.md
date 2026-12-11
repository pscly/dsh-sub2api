# 宿主约束

改这个插件之前先读这一页。下面每一条都是在真实运行里炸出来的，没一条是从文档抄的；当时的可观察失败也一并记下来，下次踩到能直接对上。

版本锚点：DSH `0.2.2-rc.5` 与 `0.2.3-alpha.3`。宿主还在 developer preview，约束会变，变了就顺手改这一页，别让下一个人再炸一遍。

---

## 1. 凭据键必须是 `<scope>/<id>`，段名只能小写

| 项 | 规则 |
|---|---|
| 整体形状 | 恰好两个段，用 `/` 连接 |
| 每个段 | `/^[a-z][a-z0-9-]*$/` —— 小写字母开头，其后只允许小写字母、数字、连字符 |

校验发生在读取凭据文档时，也就是每次启动。

**当时的错**：我给会话记录写 `llm-sub2api/pf1/session`，想用第三段区分 profile。

**可观察失败**：DSH 直接起不来。

```
dsh: startup failed: 1 required plugin did not activate

Failed plugins (1):
  credentials
    TypeError: credential key "llm-sub2api/pf1/session" must be "<scope>/<id>"
```

注意失败点在 `credentials` 插件，不在我们自己的插件里，报错里完全看不到本插件的名字。

**做法**：把 profile 并进 scope 段（`llm-sub2api-pf1/session`），并且净化名字：

```js
const safe = profile.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");
const scope = safe === "" ? "llm-sub2api" : `llm-sub2api-${safe}`;
```

净化失败就退回共享键：共用一份记录是坏事，起不来更坏。

---

## 2. 凭据引用是另一套语法

`apiKeyEnv` 传的是**引用**（环境变量式的名字），不是键：

```
/^[A-Za-z_][A-Za-z0-9_]*$/
```

所以 `SUB2API_API_KEY_PF1` 合法，而第 1 条里的键规则不允许大小写混合。
两套语法容易混，因为它们在同一个包里。

---

## 3. 凭据提供者只有九个方法

`@deepseek-ai/dsh-credentials` 的 `CredentialProvider` 抽象类（0.2.2-rc.5，`lib/types/index.d.ts`）：

```
resolve / describe / set / unset
readRecord / describeRecord / listRecords / modifyRecord / deleteRecord
```

里面没有 `writeRecord`，也没有 `has`。以前以为有 `has` 并写进了代码，结果运行起来直接抛 `TypeError`，并不会降级。

**当时的错**：迁移旧会话时我写了 `credentials.writeRecord(key, {...})`。

**可观察失败**：升级后整个面板每个请求都返回

```json
{"ok":false,"error":"credentials.writeRecord is not a function"}
```

而且 `await credentials.writeRecord(...).catch(() => {})` 里的 `.catch` 不生效：`TypeError` 在求值这次调用时就同步抛出，还没轮到给返回值挂 `.catch`。

**做法**：写记录用 `modifyRecord(key, async () => value)`；迁移整体包 `try/catch`，迁移失败也要让读到的会话可用。

> `test/edges.mjs` 的 `[AN]` 用白名单卡住这件事（并且会核对本节列出的方法名都真实存在于宿主 d.ts），
> `[AL]` 卡住第 1 条的语法。

---

## 4. 兼容性只认 `engines.dsh`

判定逻辑在 `dsh-app-boot` 的 `plugin-compatibility.ts`：

> An own `engines.dsh` range decides **alone** and peerDependencies are **ignored**

也就是说，只要写了 `engines.dsh`，`peerDependencies` 里的 `@deepseek-ai/dsh-*` 就完全不参与判断。

**当时的错**：`engines.dsh` 写成 `>=0.2.1-rc.2 <0.2.3`，结果 0.2.3 上一律判不兼容，连我们刚为它修好的版本也被拒了。

另外，商店读的是 `dsh.compatibility.dsh`，不看 `engines.dsh`。两处都写就得保持一致，否则会出现「代码能跑、商店说装不了」。

> `[AE]` 断言两者相等。

当前的两处数字（本节写死过一次，就漂过一次，所以直接列出来）：

| 位置 | 值 | 谁在用 |
|---|---|---|
| `engines.dsh` 与 `dsh.compatibility.dsh` | `>=0.2.1-rc.2 <0.3.0` | 宿主判定与商店 |
| `peerDependencies` 的 `@deepseek-ai/dsh-*` | `>=0.2.2-rc.1 <0.3.0` | 只是共享实例的声明，判定时被忽略 |

两者下限不同是故意的：`engines.dsh` 管「装得进」，peers 标的是这套宿主 API 从哪版开始有。0.2.1 上可能装得进，但没有 `registerConfigurableProviders`，表现为面板正常、provider 没注册。对外文案（README）必须引用 `engines.dsh` 这一行，`[CA]` 会核对它逐字出现在 README 里。

---

## 5. 客户端声明里的包名必须在该版本真实存在

`package.json` 的 `dsh.client.inject` 列出客户端需要的模块。名字写错或该版本已删除时，宿主不会报错，只是这个插件不再出现在页面的模块清单里，设置页里也就没有它。

**当时的错**：`inject` 里留了 `@deepseek-ai/dsh-client-runtime`，而 0.2.3 已经没有这个包。

**做法**：只列代码真正 `require` 的东西。本插件客户端只 `require("react")`，
其余注入项要么确有用途要么删掉。

---

## 6. `dsh` 默认只绑回环

```
$ dsh web --host 0.0.0.0
error: --host 0.0.0.0 is an unspecified (wildcard) address, which is not supported
```

必须给一个**具体地址**：

```sh
dsh web --host <容器IP或本机网卡IP> --port 3080 --trusted-host <外部访问地址>
```

Docker 里跑时如果忘了这一步，端口映射是通的、但转发不到任何东西，表现为连接挂起。

---

## 7. 面板要能从别的机器访问，就不能只认回环

我们自己的路由原来要求 `socket.remoteAddress` 是回环。本机这么写没问题，但把 DSH 放到 Docker、服务器或隧道后面就全挂，面板会显示

```
面板无法连接插件后端 forbidden: loopback-only
```

**做法**：放行回环或同源（`Origin`/`Referer` 的 host 等于 `Host`）。跨站页面伪造不了同源，写接口仍然要求 `application/json`，CSRF 防护不变。

同样的问题还出在 CSRF 检查里：把 `Origin` 的 hostname 和白名单 `['127.0.0.1','localhost','::1']` 比对，结果远程浏览器的所有写操作都返回

```
415 unsupported media type: expected application/json
```

提示语和真实原因完全对不上，这里同样改成与 `Host` 比较。

---

## 8. 一个 `DSH_HOME` 下所有 profile 共用一个凭据文件

`~/.dsh/.credentials.yaml` 是全局的。键名如果固定，第二个 profile 会**穿上第一个 profile 的账号**
（实测：从未登录过的 profile 返回 `loggedIn: true` 和别人的邮箱），在任一 profile 登出会杀掉其余。

**做法**：会话记录与 API Key 引用都按 `profileContext.name` 隔离，并保留旧键的读迁移。迁移时必须认领：第一条读到旧记录的 profile 把 `owner` 写进去，别的 profile 看到 owner 不是自己就不认，否则第二个 profile 还是会穿上第一个的账号（我第一版就是这么错的，`[AM]` 现在卡这一点）。键和引用的语法见第 1、2 条。

---

## 9. 配置补丁的 id 是 `llm-sub2api`，不是包名

要覆盖本插件的配置（比如把 `apiBase` 指向测试网关），写在 profile 的
`cordis.patch.yml` 里：

```yaml
- id: llm-sub2api
  config:
    apiBase: http://127.0.0.1:9
```

`id` 必须用包内条目 id（`llm-sub2api`，定义在本包 `cordis.patch.yml` 的 `insert` 段），不能填 npm 包名 `dsh-sub2api`，也不能填 provider 名 `sub2api`。

**当时的错**：先写了包名 `dsh-sub2api`，又试了 provider 名 `sub2api`，两个都不匹配。

**可观察失败**：没有任何报错，补丁被安静地忽略，插件照旧用默认值连生产网关。我第一次这么测时，本来想验证「网关不可达」，结果直接在真实网关上注册了一个测试账号（已删除）。改完配置先验证它真的生效：

```bash
curl -s -b cookies.txt http://127.0.0.1:PORT/api/sub2api/status | jq .data.apiBase
```

返回的还是生产地址，就说明补丁没匹配上。

---

## 10. 凭据键不是无限的

`profileContext` 只在真实宿主里提供，测试和工具里没有。所有使用点都必须可选，拿不到就退回共享名，否则纯 Node 环境（单测、脚本）直接抛异常。

---

## 改完自查

```sh
npm test          # 含上面几条的守门测试
```

下面这几条守门测试各自对应一个真实故障：

| 测试 | 防什么 |
|---|---|
| `[AE]` | 两处版本声明漂移 |
| `[AH]` | 改了翻译没改 README 对照表 |
| `[AL]` | 凭据键语法违规 |
| `[AM]` | 升级迁移把人登出或把面板弄崩 |
| `[AN]` | 调用了宿主不存在的方法 |

碰到新约束时，先加一条测试再改代码——这一页记下的每一条都是这么留住的。
