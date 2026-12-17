# 发了一条消息，为什么有多笔用量

[English](#check-one-conversation-offline)

先在站点打开用量，核对**时间、模型、输入输出 token 数和实际扣减**。不用再发一条消息测试。站点账单可能比回复稍晚，部分服务对缓存、推理 token 的统计也不同。

- 一次提问可能有多步。比如让 DSH 读文件后总结，模型先决定读取文件。工具返回内容后，模型再根据内容作答。这个例子中两次模型请求都可能计费。
- 如果没有在对话，短时间却出现许多不同模型，先停止仍在运行的旧版 DSH。关网页后，服务可能还在。检查所有设备及 profile，更新并重启。只换密钥不能确保旧进程已经停下。可用[离线版本脚本](check-dsh-versions.mjs)核对磁盘上的安装。
- 如果用量来自其他客户端、背景任务或已删除的会话，在当前会话中可能找不到对应事件。插件从 Sub 0.16.90 和 New API 0.3.25 起移除了模型探测。

## 可选的本机核对方法

有本机会话文件时，可以查看[脚本源码](check-dsh-turn.mjs)，将原始文件保存为 `check-dsh-turn.mjs`。使用 Node.js 24.9 或更高版本。无需另装依赖。插件不会自行运行这个脚本。

1. 在自己的 DSH 数据目录找到要查的那次会话。通常位于 `DSH_HOME/sessions` 或 `~/.dsh/sessions` 下的项目、会话子目录。文件名可能是 `session.v4.jsonl.zstd`。认不出文件时可以直接对照站点账单，无需查遍所有会话。
2. 确认会话已经写完。在保存脚本的目录运行下面一条命令。将示例路径换成自己选择的单个文件。`--latest` 只列最后一轮，`--at` 列出指定时刻前后五分钟内出现过回复的完整轮次。请写时区。
3. 对照 `steps` 和 `replies`。输出时间为 UTC，示例中的北京时间 15:30 对应 07:30 UTC。`input`、`output` 和 `cacheRead` 是本机记录的 token 数，`null` 表示没有该数值。不要把缓存量再次相加。

```sh
node check-dsh-turn.mjs --latest "/path/to/session.v4.jsonl.zstd"
node check-dsh-turn.mjs --at 2026-12-01T15:30+08:00 "/path/to/session.v4.jsonl.zstd"
```

如果第一步有 `toolsCalled: 1`、`toolResults: 1`，第二步又出现回复，说明本机记录了工具和后续回答。`titleEvents` 是 DSH 请求生成标题的次数。开启本地标题时也可能出现这个事件，不能把它算成一笔费用。是否扣减和扣了多少，仍要核对站点记录。

**保护隐私。** 脚本只在本机解析你明确指定的那份文件。它会在内存中读取会话，不扫描目录、不联网、不调用模型、不写文件。输出只包含时间、轮次、步骤、已知网关类别、工具与标题事件次数和用量等有限信息。请不要上传会话文件、命令历史、账号信息、密钥或完整的诊断输出。需要客服核实时，只提供必要的脱敏数字和时间。

只支持普通 JSONL 和 Zstandard 压缩 JSONL，不支持数据库、链接文件、仍在写入或不兼容的记录。原文件最多 64 MiB，压缩文件最多 32 MiB，解压后最多 64 MiB，最多 100,000 行。`sequenceGaps` 表示序号不连续或上一轮缺少结束事件，`ended: null` 表示未见该轮结束。退出码 1 表示历史可能不完整、选中的轮次尚未结束或未能定位回复，2 表示参数、文件或事件无法可靠解析。没有记录不能证明没有发生费用。

## Check one conversation offline

Compare the timestamp, model, input and output tokens, and actual charges in your site's usage history. A single turn may involve one model request to ask for a file, a local read, and another model request to answer. If many models appear while you are idle, stop older DSH processes on **every** device and profile. [Check versions](check-dsh-versions.mjs), update and restart. Rotating a key does not stop the old process.

For a local cross-check, inspect and save [check-dsh-turn.mjs](check-dsh-turn.mjs). Use Node.js 24.9 or later and one explicitly selected, completed JSONL or Zstandard JSONL file from your own DSH sessions directory. The two commands above select the last turn or whole turns with a reply within five minutes of a timestamp with an explicit time zone. Results use UTC. No dependencies are required.

Compare each step's `replies` with the ledger. A tool result may be followed by another answer. A `titleEvents` entry can occur even when the title was generated locally. Missing counts appear as `null`. Site accounting can differ, and activity by other clients may be absent. Local events alone cannot establish a charge or its cause.

The script parses the selected file in memory. It does not search directories, change files, contact a server, or print message bodies, tool contents, file paths or session IDs. Keep the original file, history and full output private. Only share the necessary redacted times and counts. Limits are 32 MiB compressed, 64 MiB uncompressed and 100,000 lines. A missing end event or sequence gap can indicate incomplete history. Exit code 1 means a possible gap, an unfinished turn, or no matching reply. Code 2 means an invalid argument, unavailable file or unsupported data.
