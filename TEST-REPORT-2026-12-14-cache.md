# 提示词缓存：命中率到底行不行（2026-12-14）

你的担心是对的——缓存直接决定花钱，而「命中」和「没命中」在外部看起来一模一样。下面是我能测到的全部。

- 环境：容器 + DSH 0.2.2-rc.5 + 一个记录原始请求体的假网关（会回传缓存字段）
- 被测版本：`0.16.86` → 加了一行可观测后发布 **0.16.87**
- 本机 `~/.dsh` 未改动；容器测完删除

## 一、结论

**链路是通的，而且前缀是「只追加」的。** 具体三件事都成立：

1. 插件不会打乱请求：同一段对话连发三轮，system 与 33 个工具的哈希一字不差，前 N 条消息逐字节相同，只有尾部多出 2 条（assistant + user）。
2. 缓存数字能被带回来并显示：OpenAI 的 `prompt_tokens_details.cached_tokens` 和 DeepSeek 的 `prompt_cache_hit_tokens` 两种写法，界面都显示「缓存命中 80%」。
3. 四类上游（chat 原生 / OpenAI responses / Anthropic / DeepSeek）在这个网关上都有一条明确的路径把缓存读数映射回 chat 客户端。

## 二、实测：请求体是只追加的

三轮对话（同一会话，依次发三句），把网关收到的原始 body 存下来比较：

| 轮次 | body | 消息数 | tools | system sha | tools sha |
|---|---|---|---|---|---|
| 第 1 轮 | 54316 B | 5 | 33 | `544e272f` | `8df4987c` |
| 第 2 轮 | 54442 B | 7 | 33 | `544e272f` | `8df4987c` |
| 第 3 轮 | 54570 B | 9 | 33 | `544e272f` | `8df4987c` |

- 第 2 轮：**前 5 条消息与第 1 轮逐字节相同**，只多了 assistant + user 两条；
- 第 3 轮同样，前 7 条与前一轮完全相同；
- 除 `messages` 外，`model`、`stream`、`stream_options`、`tools` 三轮完全一致。

这正是缓存需要的样子：前缀稳定，只在尾部增长。所以从第 2 轮开始，system + 历史 + 工具定义那一大段都应该命中，命中率随对话变长而上升。

（顺带说明一个容易误读的数字：如果按「字节共同前缀」算只有 16%，那是因为 JSON 里 `messages` 写在 `tools` 前面——工具那 33KB 在报文后段。实际提示词里工具定义是固定块，不影响缓存。）

## 三、实测：两种 usage 写法都能显示

假网关分别用两种口径回传，DSH 输入框下方都显示 80%：

| 上游写法 | 界面 |
|---|---|
| `prompt_tokens_details.cached_tokens: 800`（OpenAI 口径） | `3K tok·缓存命中 80%` |
| `prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200`（DeepSeek 口径） | `3K tok·缓存命中 80%` |

插件侧的计算是 `cacheReadTokens` + `inputTokens`（后者已扣掉缓存部分），与 DSH 的百分比口径一致。

## 四、网关源码：四类上游各自怎么把缓存读数带回来

| 上游平台 | 路径 | 缓存字段 |
|---|---|---|
| chat 原生（DeepSeek / GLM / Kimi / Qwen…） | 原样透传（网关强制上游 `include_usage`） | `prompt_cache_hit_tokens` 或 `prompt_tokens_details.cached_tokens` 原样到达客户端 |
| OpenAI responses 系（gpt / codex） | responses → chat 转换 | `input_tokens_details.cached_tokens` → `prompt_tokens_details.cached_tokens` |
| Anthropic（Claude） | Anthropic 事件 → responses → chat | `cache_read_input_tokens` → `cached_tokens`，并且把 cache_read/cache_creation 加回 input 总数（避免总数对不上） |

另外两条值得知道的：

- **Claude 的自动缓存是网关加上的**：`applyChatCompletionsAnthropicAutoCache` 对「API Key 类型的 Claude 账号」自动注入 Anthropic 的 `cache_control`；只有客户端在请求里显式写 `cache_control: null/false` 才会跳过。插件不写这个字段，所以不会被误关。OAuth/SetupToken 类型的 Claude 账号走的是 Claude Code 断点管线。
- **计费按缓存读打折**：网关从 usage 里取 `CacheReadInputTokens` 参与计价（`cache_read_price`），所以面板「今日已用」反映的是打完折的钱。

## 五、会让命中率掉下来的几件事（不是 bug，但要知道）

1. **换模型**：缓存按模型分，切一次就是全新前缀。
2. **改早期消息 / 重新生成 / 压缩上下文**：前缀变了，那一轮全 miss。
3. **很短的对话**：第一轮必然 0%，因为没有任何东西可复用。
4. **上游本身没开缓存**：如果接入的是「中转的中转」，它可能根本不返回缓存字段——这时界面会长期 0%，插件无能为力，但诊断会说清这个可能。
5. **会话标题生成**会额外发一条小请求（`reasoning_effort: minimal`、`max_tokens: 4096`，只有 system + 一句 JSON），几乎不可能命中，但只有几百 token。

## 六、这一版新增：诊断页能直接看

`0.16.87` 在诊断里加了一项「提示词缓存」，并把命中率写进「最近流式请求」的每一行：

```
提示词缓存   最近一次命中 80%，近 4 次平均 80%
提示词缓存   最近 6 次都没命中。同一段对话里换模型、改早期消息或压缩上下文都会让前缀失效；
             一直为 0 也可能这个上游没有开缓存
最近流式请求 09:55:55 deepseek-v4.1-flash · 0.0s · 5 片 · 正常结束 · 缓存 80%
```

两种分支都在真宿主里验过：80% 时 `ok=true`，0% 时标黄并给出常见原因。

## 七、测试与发布

- 新增 `[CZ]`：usage 块形状（`{type:"usage", usage:{…}}`）、两种口径的换算、诊断项与流式行都带命中率
- `22 + 105 + 15 = 142` 全绿
- `0.16.87`，tag `v0.16.87`，npm latest

## 八、还没验到的

- **真站点上的真实命中率**：测试账号余额 0，`/v1/models` 与推理都被 403 挡住，没法发一次真实请求看上游回什么数字。等你充值或者给一个有余额的 key，我可以跑一轮「同一段话连发 5 次」把真实曲线测出来。
- **Claude / gpt 的真实缓存字段**：上面第四节是读网关源码得到的映射关系，没有在真上游上跑过一次。
