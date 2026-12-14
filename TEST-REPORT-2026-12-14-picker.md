# 模型列表去重与 DeepSeek 置顶（2026-12-14 下午）

你反馈的两件事：选择器里有重复模型、希望 DeepSeek 系列置顶。

## 重复是从哪来的

网关把部分 DeepSeek 模型**连名字一起列两遍**。插件生成容量表时抓过这个网关的 `/v1/models`
（`lib/model-registry.js` 里 54 个 id），里面有两对这样的孪生：

```
deepseek-v4-pro           ←→  deepseek/deepseek-v4-pro
deepseek-v4.1-flash       ←→  deepseek/deepseek-v4.1-flash
```

按「忽略大小写与 `-` `.` `/`」归并一遍，全表只有这两对重合，其余 50 个都是独立模型。所以重复不是插件
自己拼重了，而是上游确实把同一个模型列了两个名字。

## 怎么改的（0.16.85）

- **合并**：带命名空间的 id，如果它的裸名也在同一份目录里，就并进裸名。选择器与面板都只剩一行。
  裸名是规范名——插件默认值、文档、以前的会话都用它。
- **别名不丢**：被并掉的名字记在 `aliases` 上。老会话里选的可能正是 `deepseek/deepseek-v4-pro`，
  `resolveModel` 会按 aliases 找到它，**容量照旧是 1049k**，不会退回 128k 兜底（那样宿主会报
  「no context capacity」，压缩就停了）。
- **别的网关不受影响**：目录里只有带命名空间的那一个时，它就是它自己，不会被删掉。
- **排序**：DeepSeek 系列先，其余按字母。这条顺序同时喂给 `listModels()`，也就是对话里的选择器；
  排序键稳定，同一次目录不会每轮轮询重排。

## 验证（真宿主 + 真选择器）

假上游按真站点的样子列出 7 个 id（含两对孪生）：

```
deepseek-v4.1-flash, deepseek/deepseek-v4.1-flash,
deepseek-v4-pro, deepseek/deepseek-v4-pro,
glm-5.2, gpt-5.6-vision, kimi-k3
```

对话里点开模型选择器，实际渲染出来是 5 行，顺序正是：

```
deepseek-v4-pro        ✓
deepseek-v4.1-flash
glm-5.2
gpt-5.6-vision
kimi-k3
```

面板的模型页同样是 5 行、同样顺序，页脚写「全部 5 个已启用」。截图在
`test-report/s2-picker-2026-12-14/`。

## 测试

新增两组：

- `[CR]` 同名模型只出现一次 + deepseek 置顶：折叠、别名保留、只有命名空间时不误删、排序、`bareTwinOf` /
  `isDeepSeekModel` 的边界（`my-deepseek-proxy` 不算、`deepseek/v4` 算）
- `[CS]` 老会话选的是折叠掉的名字，容量仍答得出来

`test/edges.mjs` 96 → 98，总计 **22 + 98 + 15 = 135**，全绿。

## 发布

`0.16.85`，tag `v0.16.85`，npm `latest`。容器里用 npm 上的真安装了一遍，面板版本行显示 `v0.16.85`，
选择器与面板都是 5 行。
