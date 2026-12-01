# 24 个模型的上下文上限实测（DeepSeek Harness / sub2api 网关）

模型菜单里显示 128k，不代表模型只有 128k。多数 OpenAI 兼容网关的 `/v1/models`
只返回模型名，**一个容量字段都没有**，客户端只能按默认值兜底，于是所有模型都被
显示成 128k。

这份数据是实测的，不是抄文档的。

## 怎么测的

给模型发一个超过它上限的 prompt，服务端会在**生成之前**拒绝，并在错误信息里报出
真实上限：

```
This model's maximum context length is 1048576 tokens;
the prompt has 1100031 tokens
```

不报数字的模型（比如 gpt 系列只说 `Your input exceeds the context window`），就用
二分法在「能过」和「过不了」之间逼近，取被拒绝的最小值——**这个值永远不会高估**。

被拒绝的请求不计费，**但通过的那几次按实际输入计费** —— 怀疑某个模型的上限时，最省的做法是先发一个远超上限的请求，让报错直接说出数字。

整轮 56 个模型测下来花了不到 1 元，其中 24 个报出了明确数字。现在脚本会优先从报错里解析这个数字，命中就只花一次被拒绝的请求（不计费）。

## 实测结果（24 个模型）

| 模型 | 上下文上限 |
|---|---|
| `muse-image` | 2,097,152 |
| `muse-spark` | 2,097,152 |
| `deepseek-flash` | 1,048,576 |
| `deepseek-pro` | 1,048,576 |
| `deepseek-v4-pro` | 1,048,576 |
| `deepseek-v4.1-flash` | 1,048,576 |
| `deepseek/deepseek-v4-pro` | 1,048,576 |
| `deepseek/deepseek-v4.1-flash` | 1,048,576 |
| `glm-5.3` | 1,048,576 |
| `qwen3.8-max` | 1,015,808 |
| `codex-auto-review` | 950,272 |
| `gpt-5.6-luna` | 950,272 |
| `gpt-5.6-sol` | 950,272 |
| `gpt-5.6-terra` | 950,272 |
| `gpt-6-astra` | 950,272 |
| `gpt-6-luna` | 950,272 |
| `gpt-6-sol` | 950,272 |
| `gpt-6.1-sol` | 950,272 |
| `gpt-6.1-terra` | 950,272 |
| `gpt-6.2-sol` | 950,272 |
| `gpt-reserve` | 950,272 |
| `gpt-6.2-astra` | 524,288 |
| `muse-video` | 262,144 |
| `grok-4.7` | 131,072 |

## 两个值得注意的地方

**同代模型容量可能差一倍。** `gpt-6.2-astra` 是 524,288，而同代的 `gpt-6.2-sol`
是 950,272。按前缀猜家族值一定会出错。

**开源的容量表在这个网关上不准。** 拿 LiteLLM 的公开注册表（7,194 条）对照，
它给 `gpt-6.2-astra` 写的是 922,000（实际 524,288），给 `grok-4.7` 写的是
500,000（实际 131,072）——**都是高估**。高估是最危险的方向：客户端会等到上下文
远超真实上限才压缩，然后收到上游的 400。

## 怎么用

如果你在用 DeepSeek Harness，装这个插件后容量直接从表里读，不用自己填：

```sh
dsh plugin add dsh-sub2api
```

数据在 [`lib/model-registry.js`](../lib/model-registry.js)，每条都标了来源
（`measured` = 实测，`open` = 开源注册表）。仓库里带了复现脚本：

```sh
node scripts/measure-context.mjs --key sk-... --out /tmp/ctx.json
node scripts/build-model-registry.mjs \
  /tmp/lm_resume.json /tmp/ctx.json
```

---

数据采集：2026-11 / 网关 `sub.svpai.net` / 未计费拒绝请求
