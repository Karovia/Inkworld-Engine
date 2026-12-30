# InkWorld Engine

[English](README.en.md) · [快速集成 Skill](skill/SKILL.md) · [中文指南](skill/references/zh-CN.md) · [性能与复现](docs/performance.md) · [架构指南](docs/architecture.md) · [版本记录](CHANGELOG.md)

[发布页](https://inkworld-engine.superkarovia.chatgpt.site/?lang=zh) · [3 分钟介绍](https://inkworld-engine.superkarovia.chatgpt.site/?lang=zh#film) · [SDK 0.4.0 + Skill](https://inkworld-engine.superkarovia.chatgpt.site/?lang=zh#start)

**给互动小说、角色扮演游戏和多角色对话用的 TypeScript 记忆框架。** 宿主负责界面和模型选择，InkWorld 记录故事、挑选当前需要的上下文，并解释每一条记忆为什么入选。

旅人是王子，城门口的守卫却以为他是铁匠。把前者写成世界事实，把后者标上 `believedBy: guard`。预览时，守卫视角会得到世界事实和自己的判断，其他角色不会拿到这条主观判断。这样，写到第三百轮，仍然能查清一场误会的来龙去脉。

## 先运行一个离线故事

使用 Node.js 22.22+ 和 pnpm 9.12。安装依赖后，示例无需模型密钥。Node 可能显示 `node:sqlite` 实验性功能提示。

```sh
pnpm install --frozen-lockfile
pnpm build
node --experimental-strip-types skill/examples/08-角色视角与预览.ts
```

看到 `InkWorld OK` 即表示两种视角和一次完整对话都通过了断言。

```ts
import { EchoProvider, InkWorld } from '@inkworld/runtime'

const session = await InkWorld.open({
  path: ':memory:',
  provider: new EchoProvider(),
  historyMode: 'chat',
})
try {
  const guard = session.entities.add({ name: '守卫', kind: 'person' })
  const traveler = session.entities.add({ name: '旅人', kind: 'person' })
  session.facts.add({ entityId: traveler, content: '旅人是王子', keys: ['身份'] })
  session.facts.add({
    entityId: traveler, content: '旅人是铁匠', keys: ['身份'], believedBy: guard,
  })

  const input = '旅人的身份是什么？'
  const options = { viewpointEntityId: guard }
  const plan = session.preview(input, options)
  console.log(plan.selected, plan.dropped)
  const result = await session.turn(input, options)
  console.log(result.reply, result.violations, result.timings)
} finally {
  await session.closeWhenIdle()
}
```

`preview` 只读，不消耗模型请求。`EchoProvider` 返回预设文本。使用文件路径可以持久保存故事，重开存档时只加载已有世界，跳过初始数据写入。

## 接入你的应用

1. 运行 `pnpm pack:sdk` 生成 `build/sdk/`，含两个本地安装包、Skill 和十四个示例。可把目录复制到仓库之外，执行 `npm install` 和 `npm start`。安装包无需发布到 npm。
2. 在应用中同时安装两个 `.tgz`。将套件中的整个 `inkworld-engine/` 目录复制到项目的 `.agents/skills/`。可直接向 Codex 提出「用 $inkworld-engine 为这个游戏接入存档，先验证守卫的视角，再接入已有模型」。详见[套件说明](docs/starter.md)。
3. 参照[示例 10](skill/examples/10-接入聊天模型.ts)，以 `ChatCompletionsProvider` 替换 `EchoProvider`。删除示例中的模拟 `fetch`，传入完整 HTTPS 或本机回环地址、模型名，以及服务端提供的可选密钥。可用 `extractionModel` 单独配置摘要模型。自定义适配器实现 `complete` 与 `summarizeAndExtract`。

## 一轮故事如何发生

| 模块 | 职责 |
| --- | --- |
| [Core](packages/core/src) | 纯函数按时间、视角过滤，保留必选项，匹配关键词与别名，组装近期原文和分层摘要，按 token 预算取舍。返回所选内容、命中原因、丢弃记录和用量。 |
| [Runtime](packages/runtime/src) | `Session` 排队处理回合，`TurnRunner` 编排模型请求、规则检查、提交和压缩。`SessionStore` 增量维护快照，SQLite 负责原文、记忆、日志与字段审计。 |
| [Harness](packages/harness/src) | 确定性长会话测试检查矛盾、引用、黄金召回与必选项。用固定种子的合成数据独立验证引擎行为。 |
| [Skill](skill/) | 交给编程助手的接入流程和[十四个可执行示例](skill/examples/)，包括世界书导入、纠错、分支存档和模型接入。 |

- **互动小说**可以在关键选择前调用 `await session.backupTo(newPath)`，生成独立可打开的支线。用 `timeline` 追踪事实和关系的变化。
- **角色扮演**可以给事实和关系标注认知主体，按视角召回。原文、摘要、世界书和钉住的描述仍然共享。宿主需要单独处理严格保密的剧情。
- **创作者工具**可以在调用模型前预览计划，用 `session.inspect(result.seq - 1)` 回查上下文，再用 `facts.history` 查看修改人和理由。`log.revert` 只接受最后一次可安全恢复的文本修改。
- **长对话**保留原文，提取的事实必须引用给定原句。校验不通过的引文会被隔离。字面禁词可以触发重生成，宿主展示前仍需检查 `violations`。

## 回复何时能显示

可以继续使用 `await session.turn(input)` 等待整个回合。接入聊天窗口时，用 [`startTurn`](skill/examples/12-先读回复再等摘要.ts) 分两步读取同一次请求。

```ts
const pending = session.startTurn('灯是什么颜色？')
const accepted = await pending.committed
if (!accepted.violations.length) console.log(accepted.reply)
const result = await pending.finished
console.log(result.timings.compressionMs)
```

`committed` 在原文事务成功后返回，报告最终回复及规则检查结果。写入失败时，两项都以同一错误结束。`finished` 包括摘要、抽取和日志，后续回合会排队等它完成。检查记忆、编辑存档或关闭会话前等到这一步。若此时抽取失败，原文已经保留，查看警告后再处理。

默认在近期原文超出额度时，只摘要刚好超出的部分。打开会话时设置 `compressionTargetRatio: 0.7`，会在超限后把未摘要原文压到额度的七成以内。在 500 轮合成测试中，摘要与合并请求从 490 次降至 153 次。更大的片段会改变抽取粒度，请用自己的故事验证。这个配置每次打开时传入，默认值为 1。

## 预览、前缀和重放

`session.previewMany([输入一, 输入二], options)` 在同一个快照里比较选项。相同时间点、视角和输入的预览可以直接用于接下来的正式回合。用 `session.previewCacheStats()` 查看命中和淘汰，用 `session.clearPreviewCache()` 主动清空。每个会话默认保留 8 个计划，`previewCacheSize: 0` 关闭复用。批量预览只组装没命中的输入。统计中，`hits - reusedForTurns` 是预览命中数，`batchCoalesced` 单独记录同批重复选项。预览缓存只保存计划。

聊天适配器默认使用 `historyMode: 'prefix'`。常驻系统内容放在易变的关键词记忆和摘要之前，保留原文角色与显式深度插入。若服务支持，可配置不含个人信息的 `promptCacheKey`。每轮的 `usage.cachedPromptTokens` 和 `usage.cacheHitRate` 以模型服务实报为准，缺失或异常的计数显示为 `null`。需要逐块保留原来的排列时请选 `'chat'`。

如果要重复验证同一剧情，可为同一用户的同一故事创建 `new ReplayCache(provider, { accept })`，只给允许重放的 `turn(input, { replayCache })` 传入它。独立分支的轮次、视角和完整消息必须相同。默认不开启。缓存保留回复正文，换用户或模型配置时清空。命中时 `replySource` 为 `'replay'`，生成请求计数为零，压缩和存档照常执行。校验仅决定复用，显示前仍需检查内容。见[示例 11](skill/examples/11-校验后重放.ts)。

多个独立存档要同时验证同一个选择时，可显式传入 `new ReplayCache(provider, { accept, coalesce: true })`。等待者在首个分支提交后重查规则，再各自保存。一次[免费在线测试](docs/benchmarks/coalesce-online.json)里，8 份存档共用 1 次生成，全部答对。这个优化只适用于相同分支。[示例 13](skill/examples/13-并发复用相同分支.ts) 展示了独立提交和请求计数。

如果玩家从同一存档分别去东港和西城，两个回答应该各写一次。系统要是恰好需要总结同一段旧剧情，可以只做一次抽取。

```ts
import { ExtractionCache } from '@inkworld/runtime'

// 同一用户、同一故事、同一模型配置共享。两份独立存档都从刚才的路口开始。
const extractionCache = new ExtractionCache(provider)
const east = await left.turn('向左走', { extractionCache })
const west = await right.turn('向右走', { extractionCache })
console.log(east.extractionSource, west.extractionSource)
extractionCache.clear()
```

开启这个选项后，每个分支仍会单独生成新回复。只有视角和完整抽取请求相同、抽取内容通过校验且首份存档已提交时才会命中。`extractionSource` 为 `'provider'`、`'cache'` 或 `null`。最后一种表示本轮没有成功写入的抽取，可能尚未触发摘要，也可能发生过错误。见[示例 14](skill/examples/14-不同选择共用旧文摘要.ts)。

## 性能与边界

在 Apple M1、Node 22.22.3 上，[SDK 0.4.0](docs/benchmarks/paired-0.4.0.json) 完成 500 轮离线会话的中位耗时为 **2.103 秒**。原版为 **218.781 秒**，两者相差 **104.1 倍**，单组为 84.0 至 133.8 倍。计时包含引擎处理与 SQLite 存档。每轮调用确定性提供方，保留完整日志，两类内容缓存都关闭。500 轮提示词、最终状态、关键事件和 14,080 条审计记录的校验结果均一致。

| 版本与原始数据 | 原版 `9c40a6a` | 优化版 | 中位耗时比 |
| --- | ---: | ---: | ---: |
| [**0.4.0**](docs/benchmarks/paired-0.4.0.json) | 218.781 s | 2.103 s | 104.1× |
| [0.3.0](docs/benchmarks/paired-0.3.0.json) | 184.422 s | 1.743 s | 105.8× |
| [0.2.0](docs/benchmarks/paired-release.json) | 209.421 s | 2.171 s | 96.5× |
| [影片早期复测](docs/benchmarks/paired-final.json) | 101.342 s | 0.892 s | 113.6× |

每行各自交替测试五组，机器负载不同。请在同一行内比较。表中耗时不含网络或远程模型推理。

- **长存档**。[四组 5,000 轮对照](docs/benchmarks/long-paired-0.4.0.json)中，存档中位大小从 522.5 MiB 降至 110.6 MiB，比 0.3.0 小 **78.8%**。中位耗时从 54.320 秒降至 43.836 秒，其中一组新版更慢。142,001 条审计、提示词和状态校验一致。
- **免费在线模型**。[分岔试验](docs/benchmarks/fork-online.json)中，首次走左路、改走右路、重走左路分别调用模型 **2、1、0 次**。计入开场问答，服务报告命中 365 / 1,538 个输入 token（23.7%）。另做的 [25 次前缀测试](docs/performance.md)均答中预期词，命中量为 0 / 33,035。服务端命中随请求和路由变化。重放速度也不能用于估计新问题的生成速度。

[原始数据与复现方法](docs/performance.md) · [升级与兼容备份](CHANGELOG.md)

`result.timings` 拆分上下文、模型、提交、压缩和日志耗时。`usage` 覆盖生成阶段，含违规重试的成功响应，摘要调用另计。分词采用 cl100k_base，其他模型的实际计费可能不同。

## 存档与升级

- 在长存档里查找事实时，`session.facts.query` 默认每页返回 50 条。从 `page: 1` 开始，保持筛选条件不变，读到目标记录或 `page * pageSize >= total` 再结束。先完成查询再写入，以免翻页时跳过记录。
- 升级前先用旧版本关闭存档并保留完整备份。SDK 0.4.0 首次打开 v1 或 v2 存档时，会在事务内升级到 v3。原有日志保留原字节。需要给 SDK 0.2 或 0.3 继续使用时，执行 `await session.backupTo(newPath, { schemaVersion: 2 })` 创建独立的兼容副本。文件数据库启用 WAL，运行中使用 `backupTo`，目标必须是新路径。直接复制主文件可能遗漏尚未合并的写入。
- 对同一文件优先复用一个会话。遇到 `SESSION_CONFLICT` 时重新读取状态。生成阶段取消不会写入新对话，提交后抽取失败则保留回复，先检查日志再决定如何补救。
- Chat Completions 适配器默认将历史写为交替角色。已有自定义 provider 保留 `legacy` 模式，可用 `historyMode: 'chat'` 切换。软世界书条目设置关键词后按命中注入，常驻条目请显式设置 `always`。
- 通过 `inspect` 或 `log.query` 获取解码后的事件。直接查询 SQLite 的调用方使用 `decodeLogPayload(type, payload)` 展开压缩的入选项和淘汰清单。即使只记摘要日志，存档也可能含原文和敏感信息。

## 开发

```sh
pnpm check           # 项目与测试类型检查、单元和集成测试
pnpm test:examples   # 构建并运行全部 Skill 示例
pnpm benchmark       # 默认三次 500 轮离线实验
pnpm pack:sdk        # 构建可移植的本地套件
```

[初始设计](InkWorld_PRD.md) · [历史实施计划](docs/superpowers/) · [MIT + NO CLAUDE](LICENSE)

## 许可

从 SDK 0.2.0 起，InkWorld 引擎及集成 Skill 按 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE) 提供源码。第 2 条排除 Anthropic 及条款中定义的相关方。独立用户为自身目的选择工具的范围见第 2(c) 条。此前按 MIT 分发的副本保留原许可，第三方依赖适用各自的许可。
