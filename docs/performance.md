# InkWorld performance report · 性能与复现

[中文介绍](../README.md) · [English overview](../README.en.md) · [Raw measurements](benchmarks/)

[SDK 0.4.0](benchmarks/paired-0.4.0.json) measured **218.781 s → 2.103 s (104.1×)** over 500 offline turns. Each of five alternating pairs used a fresh save, a deterministic provider and full logging. The individual ratios ranged from 84.0× to 133.8×. These figures exclude network and remote generation. In a separate [free online run](benchmarks/fork-online.json), two different choices required two calls then one. An exact repeat used zero. See the [5,000-turn comparison](benchmarks/long-paired-0.4.0.json) for the storage and timing tradeoff.

[SDK 0.3.0](benchmarks/paired-0.3.0.json) completed the 500-turn workload in **1.743 s**, down from **184.422 s (105.8×)** on an Apple M1. The five individual ratios ranged from 53.1× to 122.3×. The workload includes the engine loop and SQLite writes. A [separate online check](benchmarks/coalesce-online.json) used one model call across eight identical branches. The free service reported zero cached input tokens across 15 prefix tests. Fresh model latency still depends on the service.

The introductory film shows [an earlier set of five alternating pairs](benchmarks/paired-final.json) at **101.342 s → 0.892 s (113.6×)**. The two builds, timing details and full retests follow below.

## 500 轮完整会话

在同一台 Apple M1、macOS arm64、Node 22.22.3、pnpm 9.12.0 上，[交替测试两版](benchmarks/paired-final.json)。第 1、3、5 组先运行原版，第 2、4 组先运行优化版。每次启动新的子进程，使用独立存档，10 次运行均为串行。主指标取会话总耗时的中位数，逐轮分位数取各进程分位数的中位数。

| 指标 | 原版 `9c40a6a` | 优化版 `8ab6f7b` |
| --- | ---: | ---: |
| 500 轮会话中位耗时 | 101,342.11 ms | 891.80 ms |
| 单轮 p50 | 171.16 ms | 1.40 ms |
| 单轮 p95 | 459.19 ms | 2.72 ms |
| 关闭后的数据库文件 | 47,460,352 B | 17,977,344 B |
| 全部上下文 / 回复生成次数 | 500 / 500 | 500 / 500 |
| 事实 / 摘要 / 字段审计 | 404 / 490 / 14,080 | 404 / 490 / 14,080 |

用两个未经四舍五入的中位数相除得到 113.638。原版五次用时为 93.523 至 112.290 秒，优化版为 0.860 至 0.973 秒。各组的耗时比分别为 128.2×、106.0×、112.9×、108.7×、108.7×。此次对比没有启用回复重放，两版每轮都调用确定性合成器。

早期测量先连续运行[原版](benchmarks/baseline.json)五次，再分别测量[0417df3](benchmarks/candidate.json)、[fbe17f8](benchmarks/recheck.json)、[33815b0](benchmarks/release.json) 和 [972afd6](benchmarks/replay-build.json)。短片中的第一组数据来自 `33815b0`，中位数从 101.917 秒降到 0.729 秒，约 139.7×。[上一次交替测试](benchmarks/paired.json)对应 `972afd6`，91.623 秒降到 0.812 秒，约 112.8×。短片中的交替复测与表格对应 `8ab6f7b`。机器负载会影响各次运行，比较两版时请以同组测试为准。

- 工作负载固定为 8 个实体、种子 20260820、2000 token 上下文预算、完整日志和 10 轮完整提示词保留窗口。合成器执行生成、引用校验、压缩、分层合并、记忆写入和审计，故意包含错误引用及冲突。
- 计时从创建临时存档之前开始，包括建表、原文提交、日志维护和关闭数据库时的 WAL 检查点。首次分词初始化单独列在 JSON 的 `initMs` 中。计时结束后才做哈希、完整性与质量检查。
- 核对 500 份真实返回的 `plan.messages`、最终世界状态、关键事件的解码载荷和按字段排序的审计记录。新旧版本的三个 SHA-256 摘要相等。所有进程通过 SQLite 完整性、外键检查和四项质量门槛，未解决冲突、溯源断裂、误删必选项均为 0，黄金召回率 100%。发布候选额外校验了命中的别名以及真实丢弃集合。匹配仅覆盖此固定工作负载。
- 优化包括增量会话快照、事务内原文和审计写入、部分索引定位待裁剪日志、无损压缩大型丢弃列表、共享别名扫描和精确的 cl100k_base 计数。保留 `synchronous=FULL`。时钟和空闲资源会影响结果，后台负载未做系统级隔离。

### SDK 0.4.0 · df0d36e

[最近五组 500 轮会话](benchmarks/paired-0.4.0.json)对照原版与 `df0d36e`。逐轮提示词、最终状态、关键事件、404 条事实、490 条摘要和 14,080 条字段审计的校验结果均与之前三轮对照一致。两类内容缓存都未启用。每个进程单轮 p95 的中位数从 1023.55 毫秒变为 7.78 毫秒。

| 组 / Pair | 9c40a6a | df0d36e | 倍率 / Ratio |
| ---: | ---: | ---: | ---: |
| 1 | 218.781 s | 1.898 s | 115.3× |
| 2 | 281.313 s | 2.103 s | 133.8× |
| 3 | 216.222 s | 2.574 s | 84.0× |
| 4 | 224.352 s | 2.293 s | 97.9× |
| 5 | 178.249 s | 1.404 s | 127.0× |
| **中位数 / Median** | **218.781 s** | **2.103 s** | **104.1×** |

The original measurements retain the local commit ID in `commits.candidate`. Before the first push, the three unpublished commits were assigned a GitHub no-reply email. The public revision [df0d36e](https://github.com/Karovia/Inkworld-Engine/tree/df0d36e9cd7eba141bca9d5cf16e3f3ad8ab377c) and the measured revision share Git tree `127515c4089a5d459ced6f4021e53ebd64c4325b`. Run `git rev-parse 'df0d36e^{tree}'` to verify the published tree. The report records this mapping under `publishedCandidate`. All timings and checks are unchanged.

原始记录保留了测试时的本地提交号。首次推送前改用了 GitHub 隐私邮箱，逐一核对了三个提交的 Git 文件树。公开版本文件完全一致，所有测量值照录。后续 5,000 轮对照和存档升级验证直接使用了公开提交号。

#### 长存档与日志体积 / Long saves

[两次 2,000 轮](benchmarks/long-session-0.4.0.json)用时 14.269 秒和 14.099 秒，56,726 条字段审计与上版一致。最初单独运行一次 5,000 轮时，[0.3.0](benchmarks/long-5000-0.3.0.json) 用时 46.029 秒，[0.4.0](benchmarks/long-5000-0.4.0.json) 用时 50.976 秒。为避免依据单组结果判断速度，又做了[四组交替测试](benchmarks/long-paired-0.4.0.json)。本表的基准为上一版 `d9c8673`。所有 5,000 轮记录均通过 SQLite 完整性和外键检查，142,001 条字段审计、所有输入和关键事件校验一致。未发现召回遗漏、未解冲突或断开的引用。

| 组 / Pair | 0.3.0 | 0.4.0 | 0.3.0 ÷ 0.4.0 |
| ---: | ---: | ---: | ---: |
| 1 | 61.564 s | 41.061 s | 1.5× |
| 2 | 39.328 s | 46.612 s | 0.8× |
| 3 | 50.044 s | 37.041 s | 1.4× |
| 4 | 58.596 s | 57.363 s | 1.0× |
| **中位数 / Median** | **54.320 s** | **43.836 s** | **1.24×** |

关闭 SQLite 后，5,000 轮存档文件的中位大小从 **522.5 MiB** 降至 **110.6 MiB**，减少 **78.8%**。单轮 p95 中位数从 23.52 毫秒变为 16.83 毫秒。存储收益来自对长决策清单的增量编码与无损压缩。编码和解码需要 CPU，耗时还受磁盘与系统负载影响。内部计时包含关库，后续独立的全量核验不计入时间。

The four additional alternating 5,000-turn pairs compare SDK 0.3.0 with 0.4.0. Closed saves were 78.8% smaller. Engine time went from 54.320 to 43.836 seconds. Each build generated every reply with the same synthetic provider. All 142,001 audit rows and the state and prompt digests matched. The storage ratio measures file size. It cannot predict model speed.

[格式 v1](benchmarks/upgrade-v1-v3.json) 和 [v2](benchmarks/upgrade-v2-v3.json) 的存档副本升级到 v3 后，旧记录、时间戳和审计保持一致。另取 18 轮都带有压缩记录的 v3 存档，导出兼容副本，分别用真实 [0.2.0](benchmarks/roundtrip-0.2.0.json) 和 [0.3.0](benchmarks/roundtrip-0.3.0.json) 安装包重开、续写、升级并再次续写。每次换版本都核对状态、解码日志和审计，原件未变。[兼容备份说明](architecture.md)。

### SDK 0.3.0 · fe6bd52

[本次五组交替测试](benchmarks/paired-0.3.0.json)对比原版与 `fe6bd52`。每个进程在文件数据库上执行 500 轮，保留完整日志，关闭回复重放。五组中位耗时从 **184.422 秒降至 1.743 秒，约 105.8 倍**。每轮提示词、最终状态、关键事件和 14,080 条字段审计的校验摘要与前两次交替测量一致。负载和磁盘同步耗时会波动，各次结果应成组解读。

| 组 / Pair | 9c40a6a | fe6bd52 | 倍率 / Ratio |
| ---: | ---: | ---: | ---: |
| 1 | 184.422 s | 3.471 s | 53.1× |
| 2 | 203.232 s | 3.589 s | 56.6× |
| 3 | 182.751 s | 1.495 s | 122.3× |
| 4 | 166.466 s | 1.448 s | 115.0× |
| 5 | 202.224 s | 1.743 s | 116.0× |
| **中位数 / Median** | **184.422 s** | **1.743 s** | **105.8×** |

末行使用两列未舍入的中位数相除。各进程单轮 p95 再取中位数，从 845.72 ms 降至 6.31 ms。原文仍先独立提交。没有宿主触发器时，抽取和日志通常共享第二次提交，避免为同一轮重复同步磁盘。日志引发事务回滚时，只有在存档边界和外部版本都匹配的情况下，才在新事务里恢复一次已验证的抽取结果，不重发模型请求。

[新版两次 2,000 轮测试](benchmarks/long-session-0.3.0.json)用时 12.842 秒和 14.029 秒，均与 [0.2.0 的长会话](benchmarks/long-session-2000.json)校验摘要一致。每次保留 4,000 行对话和 56,726 条字段审计，四项质量检查通过。

The [SDK 0.3.0 comparison](benchmarks/paired-0.3.0.json) measured **184.422 s → 1.743 s (105.8×)** for a complete offline 500-turn session. The last row divides unrounded column medians. Each process used a fresh database and the same deterministic provider, with reply replay disabled. All three digests matched, including the audit trail. SQLite still used `synchronous=FULL`. Machine load affects the ratio. This workload excludes network calls and remote inference.

### 历史组装与升级 / History and upgrades

大部分历史记录在预算外。新版按时间合并候选序列，只为进入上下文的原文和摘要创建完整记录，聊天角色表也只索引入选项。公开的 `dropped` 仍按原顺序记录每个落选条目。下表将 SDK 0.3.0 与 0.2.0 的 `6fdf5bd` 做[纯内核对比](benchmarks/history-0.3.0.json)。

| 原文消息 / Messages | 摘要 / Summaries | 事实 / Facts | legacy | chat | prefix |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 500 | 400 | 1.45× | 1.73× | 2.12× |
| 4,000 | 2,000 | 1,600 | 1.90× | 2.76× | 2.40× |

逐项核对 2,160 份含乱序、视角、历史时间点和不同预算的计划，以及实际计时的 1,350 份计划。所有字段一致。每种组合使用五对交替进程。每个进程预热 60 次，随后计时五组并报告中位数。每组分别调用 `assemble` 360 次或 90 次。表中的加速倍数取两版各五个进程的中位数相除。固定合成 token 数，排除 SQLite 和模型耗时。

The three history modes produced identical plans across versions, including all dropped entries and their order. We checked 2,160 randomized plans plus all 1,350 timed inputs. The table reports ratios of median planning time for each mode relative to 0.2.0. It does not compare the modes to one another.

[原版 v1 存档](benchmarks/upgrade-v1.json)与 [0.2.0 v2 存档](benchmarks/upgrade-v2.json)均由对应版本实际生成。先关闭并复制 24 轮存档，再用新版打开副本，对比完整状态、原有日志列和所有字段审计。另存一条分支，在主线继续一轮，重开后确认分支仍有 48 行对话，主线有 50 行。两份初始存档均保持原样。原始日志含时间戳，只有同一次运行的升级前后摘要适合直接比较。

The upgrade checks open independent copies of saves written by the actual earlier runtimes. State, original log columns and field changes survived reopening. Each fork retained its original dialogue after a new turn on the main path. Logs include timestamps, so compare checksums within one run.

### 发布包与长存档复测

[SDK 0.2.0 的单侧复测](benchmarks/release-0.2.0.json)使用 `8e90ea2`，五次 500 轮的中位数为 1.786 秒，各项输出摘要与上表一致。该次只运行了新版，后台负载未隔离，因此不能用另一时段的旧版时间计算倍率。

[负载变化后的五组交替测试](benchmarks/paired-release.json)比较 `9c40a6a` 与 `654acda`，后者包含分页修复，Core 和 Runtime 的源码与 `8ab6f7b` 一致。旧版中位耗时 209.421 秒，新版 2.171 秒，约 **96.5×**。逐组耗时比为 73.7×、109.5×、84.9×、102.5×、96.5×。两组实验的逐轮提示词、世界状态、关键事件及 14,080 条字段审计的校验摘要完全一致。后台任务和 I/O 并未隔离，不能由此保证所有环境达到 100×。

A second [five-pair release test](benchmarks/paired-release.json) on the same computer measured **209.421 s → 2.171 s (96.5×)**, with identical checksums. Both runs used the same Core and Runtime sources. Background load varied. Neither benchmark establishes a minimum speedup or measures remote inference.

[2,000 轮长存档](benchmarks/long-session-2000.json)使用 `63fc7e8`，两次独立运行分别为 14.677 秒与 17.798 秒。每次产生 4,000 行对话、1,642 条事实、1,990 条摘要和 56,726 条字段审计。两次提示词、审计、最终状态和关键事件的校验摘要一致，数据库完整性、外键与四项质量检查均通过。这组没有旧版对照。

首次把合成测试延长到 2,000 轮时发现 37 条未解决冲突。测试程序每 40 轮写入一次新观察，只在第一页 50 条事实中查找旧值。现在按页查找到目标或记录末尾，再写入新值并关联旧值。[回归用例](../packages/harness/test/long-session.test.ts)验证第二页上的旧值、失效时刻及替代关系。质量门槛保持不变。

Two independent 2,000-turn sessions produced matching prompt, audit and state digests. Both passed SQLite integrity, foreign-key and memory quality checks. The harness now follows every page when looking for the synthetic fact to supersede. There is no 2,000-turn baseline.

## 分解测试

| 工作负载 | 对照 | 优化 | 结果 |
| --- | ---: | ---: | ---: |
| [逐条组装 200 条不同输入](benchmarks/context.json) | 1,021.75 ms | 18.68 ms | 54.7× |
| [同一节点一次比较 200 条分支](benchmarks/batch.json) | 1,010.74 ms | 13.21 ms | 76.5× |
| [本地预览缓存开关，360 次预览](benchmarks/preview.json) | 15.15 ms | 10.07 ms | 1.50× |

前两行只计内核，使用 40 个实体、480 条事实、120 句对话、10 条世界设定。每个子进程预热 5 次，再计时 200 条不同输入，分别运行 5 次取总耗时中位数。逐条测量对应 0417df3，批量测量对应 fbe17f8。批量原版用 `map(assemble)`，新接口 `assembleMany` 包含建立索引和复制结果的成本。200 个问题有 40 组相同触发集合，输出都含 29,000 个入选项，整份计划摘要相同。分支完全不重合时，分组的收益会下降。

最后一行用同一候选版本，分别关闭缓存与保留 8 个条目。两种路径各预热一次，随后交替顺序跑 6 组。60 个剧情节点，每次依次查看 A、B、C、A、B、A，然后提交 A。只计预览，排除写入与哈希。每组有 180 次预览复用和 60 次正式回合复用，仍生成 60 份回复。跨会话、修改记录、变更角色视角与事务回滚分别有独立测试。

### 批量预览

[批量对照实验](benchmarks/preview-batch.json)模拟编辑分支的过程。每个节点有 A 到 E 五个选项。编辑者依次预览 ABCD、DABC、BECA、AEDC 四组，再提交 A。每轮换一组新输入，共 60 轮、960 条预览。对照版 `00166a5` 会写入预览计划，但没有在 `previewMany` 中读取它们。新版本只组装缺失的部分，并按请求顺序返回独立副本。

| 路径 | 960 条预览的中位耗时 | 预览读命中 | 提交时复用预览 |
| --- | ---: | ---: | ---: |
| 原版批量预览，容量 8 | 41.41 ms | 0 | 60 |
| 新版关闭缓存 | 39.02 ms | 0 | 0 |
| 新版容量 8 | 23.38 ms | 660 | 60 |

三条路径各预热一次，按三者的六种顺序各测一遍。所有计划的 SHA-256 摘要相同。耗时只计算批量预览。每轮 16 个位置里，5 个选项首次出现，11 个已在前面的批次里出现。于是 `(hits - reusedForTurns) / 960` 为 68.75%。同一批中合并的冷请求另记在 `batchCoalesced`，本例为 0。所有路径都仍有 60 次对话生成。

In the batch preview test, 660 of 960 choices were already in the preview cache. Preview time fell from 41.41 to 23.38 ms. Each of the 60 selected choices still triggered a fresh dialogue request.

## 调整摘要批次

越过近期对话预算后，`compressionTargetRatio` 控制压缩后希望保留的预算比例。默认值 1 延续原来的策略。较低的值允许一次压缩更多旧对话，给后续回合留下空间。比例只影响近期窗口，原始记录保留在数据库内。

[四个设置的对照](benchmarks/compression.json)均使用种子 20260820、500 轮确定性对话和 8 个实体。提取次数包含首次分段与分层合并。

| 目标比例 | 对话生成 | 摘要提取 | 合计请求 | 最终事实数 |
| --- | ---: | ---: | ---: | ---: |
| 1.00（默认） | 500 | 490 | 990 | 404 |
| 0.85 | 500 | 306 | 806 | 257 |
| 0.70 | 500 | 153 | 653 | 135 |
| 0.50 | 500 | 102 | 602 | 94 |

0.70 在这组负载下减少 68.8% 的提取请求，总请求数减少 34.0%。四种设置下的 1,000 行原文哈希一致，五道固定召回题均通过，溯源断裂为 0。合成器每段生成一条事实，大段提取会改变提示词和事实粒度。样本无法证明记忆等价，真实模型的费用也与每次请求长度有关。启用前请用自己的故事评估重要细节的召回。

Setting `compressionTargetRatio` to 0.70 cut extraction requests from 490 to 153 on this fixture. The transcript survived intact, but the synthetic extractor returned fewer facts. Test recall on representative stories before changing the default.

## 提前显示已提交的回复

`session.startTurn(input)` 提供两个等待点。用 `committed` 读取已完成规则检查并写入数据库的回复，显示前仍须检查 `violations`。用 `finished` 等待摘要、记忆提取和日志，并处理后续警告或错误。下一轮在队列中等待这些工作完成。需要一次取回完整结果时继续用 `session.turn(input)`。

[在线实测](benchmarks/stages-online.json)使用下文的免费入口和虚构的蓝灯场景。第一条请求用时 6.635 秒，启动后 6.683 秒可读到「蓝色」。此时数据库已有两行原文、零条摘要。第二条请求用时 8.469 秒，返回「旅人把一盏蓝色的灯交给守卫。」，覆盖第 1、2 行。两个请求都返回 HTTP 200，均报告 0 个缓存 token。总耗时 62.164 秒包含脚本为遵守限流主动等待的 47.003 秒。此例验证回复和摘要可以分阶段取得，不能用于估算模型加速倍数。

In one free online trial, `committed` returned the saved reply after 6.683 s. The summary arrived later. The 62.164 s total includes an intentional 47.003 s pause between requests. Always check rule violations before showing a reply, and handle `finished` even if the user already sees the text.

## 免费在线模型

通过 [Pollinations 公开模型目录](https://text.pollinations.ai/models) 所列的匿名入口 `openai-fast` 发送自编的雨港地方志与五道问题。响应报告的模型为 `accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b`，服务层级是 `anonymous`。没有使用密钥、本地模型权重、实际玩家剧情或私有存档。[逐轮数据](benchmarks/online.json)保留模型标识、答案、延迟及用量。

| 相同的 5 个问题 | chat | prefix |
| --- | ---: | ---: |
| 答案含预期名词 | 5 / 5 | 5 / 5 |
| 相邻消息序列共有前缀，首轮除外 | 85 字符 | 1,171 字符 |
| 服务报告的输入量 | 6,609 tokens | 6,609 tokens |
| 服务报告的缓存命中量 | 0 | 0 |
| 模型请求中位耗时，含网络 | 8.266 s | 8.079 s |

先运行 chat 再运行 prefix。每组从相同的空会话和世界书开始，逐轮改变当值地点，入选设定逐条比较。字符数按 JSON 序列化后的 UTF-16 单元统计。命中率只计算实际报告的缓存 token 总量除以输入 token 总量。两组均为 0。模型请求耗时包含网络和完整生成，服务没有提供单独的首 token 延迟或预填充时间。样本小，不能据此判断两种排列的线上时延差异。

另用一份新编号的地方志做了[路由提示试验](benchmarks/routed.json)。在 prefix 模式下，五轮沿用相同的 `promptCacheKey`。5 题全部命中预期名词，5 次提交均复用了各自的预览计划。服务端上报 6,599 个输入 token，其中 0 个命中缓存，模型请求的中位耗时为 8.319 秒。该服务接受参数，无法据此确认它采用了此路由提示。

### 0.4.0 在线复测 / Follow-up

在一次分支实验中观察到真实输入缓存命中后，用新编号的雨港地方志[重做相同的 10 次提问](benchmarks/online-0.4.0.json)。使用 `node scripts/benchmark-online.mjs --live`，未指定路由提示。先完成 chat，再用相同的五道题和设定测 prefix。不同模式各自使用一份全新存档，未开启重放或抽取缓存。两组的五次选择都复用了预览计划，各自仍需生成五次。

| 指标 / Metric | chat | prefix |
| --- | ---: | ---: |
| 答案含预期词 / Contains expected term | 5 / 5 | 5 / 5 |
| 服务报告缓存量 / Cached input tokens | 0 / 6,609 | 0 / 6,609 |
| 输入命中率 / Input hit rate | 0.0% | 0.0% |
| 模型请求中位耗时 / Median request | 7.674 s | 7.351 s |

两组共 10 个答案含有预期词。缓存命中只按服务端实际返回的字段统计。相同的消息前缀可能由不同服务器处理，提示词顺序也可能影响模型输出。这是一次小样本、固定执行顺序的记录，无法确定两种模式的普遍差距。

The second run used a fresh fixture identifier with the same five questions. Every answer was generated online. Server-reported cached input is independent of local preview reuse. Since each mode had only five requests, always in the same group order, use the results to inspect this particular run. They do not establish a general speed gain or a guaranteed hit rate.

## 校验后重放分支

`ReplayCache` 只在明确传入时启用。每个缓存绑定一个 provider 实例。使用者应按用户和故事分别创建实例，配置变更或退出时调用 `clear()`。在同一轮次、视角和消息序列上重用已提交的回复，会重查铁律，照常执行存档、日志和可能的摘要抽取。它只省去新的对话生成。普通剧情不传缓存即可获得新回答。

用免费在线服务同一个别名测试三条剧情，分别是守卫、旅人和改写认知后的守卫。每条剧情从相同的起点备份成两个独立数据库，第一次生成，再用独立副本重放。计时覆盖 `await session.turn(...)`，包括提交原文和写日志。打开副本、准备数据、关闭数据库和遵守限流的等待均在计时区间外。

- [最初的开放提问](benchmarks/replay-unverified.json)有 1 道答中预期词。三个副本均逐字复用了回答，其中两次也复现了模型错误。仅检查提示词是否一致，无法判断回答是否正确。
- [增加明确的摘录指令并校验](benchmarks/replay-verified.json)后，三个首次回答分别为铁匠、王子、画师，符合预期。三个副本复用对应回答，生成调用从六次降到三次。三次首次回合中位耗时 7,509.50 毫秒，三次重放中位耗时 1.19 毫秒。服务端对首次请求上报的缓存 token 为 0。重放没有请求服务，计数为 `null`。
- 两组指令不同，不能把回答质量的变化归因于缓存。脚本里的 `accept` 根据剧情已知身份检查两字答案。实际工程可检查固定任务的响应格式或许可的动作。校验失败时不会复用，首次回答仍需由应用审核。命中率取决于同一分支出现的频率。三组数据无法预测连续新剧情的命中率。

[从公开发布页下载 SDK 0.2.0 后复测](benchmarks/sdk-replay-verified.json)。在独立目录安装两个本地包，使用相同的校验脚本和全新的虚构名册编号。视角变化与编辑记忆正确触发了新请求，三个首次回合中位耗时 6,672.60 毫秒，三次对应重放中位耗时 2.28 毫秒。六次结果均符合固定预期，服务只收到三次请求。在线首次请求上报 0 个缓存 token。重放耗时包含本地存档写入。

The release kit was also tested from a clean installation with the free online endpoint. Three initial requests took a median of 6.67 seconds. Three validated replays took a median of 2.28 milliseconds with no generation requests. These measurements apply only to the identical saved branches.

The optional replay cache stores complete replies in process memory, limited by entry count, lifetime and byte size. Exact branch replay skipped three generation requests in the validated run. Two wrong answers were also reusable in an earlier unvalidated run. The second run used a clearer question and an explicit output check. Neither test measures faster generation of new text.

### 并发请求合并 / Concurrent branch replay

[SDK 0.3.0 实测记录](benchmarks/coalesce-online.json)使用匿名 `openai-fast` 和虚构的夜巡记录。8 个独立 SQLite 存档完成预览后，同时询问灯的颜色。首个分支发出一次请求，耗时 5.859 秒。另 7 个分支等待原文提交，再分别校验、写入和记日志。整批用时 5.882 秒，8 个答案都是「蓝色」。第 9 份独立存档随后直接重放，用时 7.25 毫秒。服务报告命中 0 / 79 输入 token。计时包含 `session.turn`，不含准备、预览、关库和事后检查。仅一次测量，无法推算普通新问题的耗时。

[示例 13](../skill/examples/13-并发复用相同分支.ts) 显式选择 `coalesce: true`，默认关闭。共享范围仅限同一进程内同一个缓存实例。请按用户、故事和模型实例隔离。每个等待者有独立的超时和取消信号，首个分支的摘要与日志不会阻塞其他副本。首个请求没有留下可用回复时，等待者收到 `REPLAY_UNAVAILABLE`。清空缓存会唤醒等待者并返回 `REPLAY_CLEARED`，不会取消已经发往模型的请求。不同并发键的上限也由 `capacity` 控制，达到上限后新键返回 `REPLAY_CAPACITY`。以上情况都不会替等待者自动补发。计数器 `waits` 包含已中止的等待，`pending` 是尚在生成的不同键数，`hits` 记录校验后读取缓存的次数。存档并发变更仍可能令最后一次提交失败。

The optional `coalesce` setting let eight independent saves share one online generation. The group took 5.882 s including the original 5.859 s request. A ninth warm replay took 7.25 ms. The service reported zero cached input tokens. This single trial measures duplicate work avoided. It does not establish an improvement in model latency. The same cache instance must stay within a single user, story and provider. Each waiting branch rechecks the committed reply, applies its own timeout and can abort independently. Handle unavailable replies, cache clearing and capacity errors without automatically retrying the entire group.

### 不同选择共用旧文 / Shared history

在[免费在线试验](benchmarks/fork-online.json)中，夜班守卫收下了一盏蓝灯。开场发出一次提问，得到「蓝色」。从同一存档备份出三份，依次尝试以下选择。两个缓存分别校验目的地和摘要里的灯色，每个分支都写入独立的 SQLite 存档。对照摘要、事实和关系，确认没有把新选择写进过去。

| 选择 / Choice | 回答 / Answer | 正文 / Reply | 旧文 / Extraction | 请求 / Calls | 本轮耗时，扣除主动等待 / Active time |
| --- | --- | --- | --- | ---: | ---: |
| 左路 / Left | 东港 | provider | provider | 2 | 17.727 s |
| 右路 / Right | 西城 | provider | cache | 1 | 8.140 s |
| 重走左路 / Repeat left | 东港 | replay | cache | 0 | 2.82 ms |

这四次请求中，服务端报告命中 **365 / 1,538 个输入 token（23.7%）**。左路为 365 / 428，右路为 0 / 428。重走左路未发送请求，不计入服务端分母。之前的 15 次前缀测试为 0 / 19,817。测试时间、提示词与路由条件不同，无法将差异全部归因于 SDK。

| 调用 / Request | 服务端命中 / Cached | 输入 / Prompt | 比例 / Share | 请求耗时 / HTTP |
| --- | ---: | ---: | ---: | ---: |
| 开场 / Opening | 0 | 366 | 0.0% | 7.824 s |
| 左路 / Left | 365 | 428 | 85.3% | 8.687 s |
| 摘要 / Extraction | 0 | 316 | 0.0% | 9.017 s |
| 右路 / Right | 0 | 428 | 0.0% | 8.132 s |
| **合计 / Total** | **365** | **1,538** | **23.7%** | — |

The provider reported **365 / 1,538 cached input tokens (23.7%)** across these four requests. Left accounted for 365 / 428 and right for 0 / 428. A replay sends no prompt. The earlier 15 prefix tests reported 0 / 19,817. Differences in prompts, timing and routing prevent a causal comparison.

一次初试因免费额度不足，在开场后中断，随后的一次检查也收到 HTTP 402。额度恢复后，一次开场回答把蓝灯说成了「红色」，脚本在创建分支前就停止了。[未完成记录](benchmarks/fork-incomplete.json)单独保留。完整试验重新从空存档开始，共发出四次匿名模型请求，均为 HTTP 200。每次额外请求前主动等 65 秒，结果中单列了 `cooldownMs`。计时包含各回合引擎与网络，排除备份、另开存档和事后校验。只测试了这个故事，完整重放不代表新内容的推理速度。

The [fork test](benchmarks/fork-online.json) used a free anonymous route after the daily quota reset. The right turn generated a different answer and reused only the extraction from the shared history. Repeating the left turn replayed both validated results. Counts exclude the initial exchange. Times exclude the explicit cooldown. Earlier [incomplete attempts](benchmarks/fork-incomplete.json) include quota errors and an incorrect answer to the opening question. That answer never reached a branch. No local model, credentials or player saves were used.

## Reproduce · 复现

Run the same benchmark script against two built checkouts. A full history is needed for the baseline commit. The reference worktree can be built without changing the current checkout. The paired script runs each build five times and checks that all ten outputs agree. To repeat the exact comparison, build and pass a second worktree at `8ab6f7b` via `--candidate`.

```sh
pnpm install --frozen-lockfile
pnpm build
git worktree add --detach ../inkworld-reference 9c40a6a3df4461aab439469901b60eccbc27fbbf
pnpm --dir ../inkworld-reference install --frozen-lockfile
pnpm --dir ../inkworld-reference build

node scripts/benchmark.mjs --root ../inkworld-reference --runs 5 > before.json
node scripts/benchmark.mjs --runs 5 > after.json
node scripts/benchmark.mjs --turns 2000 --runs 2 > long-session.json
node -e "const a=require('./before.json'),b=require('./after.json'); require('node:assert/strict').deepEqual(a.checks,b.checks); console.log(a.medianMs/b.medianMs)"

node scripts/benchmark-context.mjs --root ../inkworld-reference
node scripts/benchmark-context.mjs
node scripts/benchmark-context.mjs --batch --root ../inkworld-reference
node scripts/benchmark-context.mjs --batch
node scripts/benchmark-preview.mjs
node scripts/benchmark-preview.mjs --batch
node scripts/benchmark-compression.mjs
node scripts/benchmark-paired.mjs --baseline ../inkworld-reference --pairs 5
node scripts/verify-upgrade.mjs --baseline ../inkworld-reference

git worktree add --detach ../inkworld-020 6fdf5bddb91cf49552f81660d65f6499584937b6
pnpm --dir ../inkworld-020 install --frozen-lockfile
pnpm --dir ../inkworld-020 build
node scripts/verify-upgrade.mjs --baseline ../inkworld-020
node scripts/benchmark-history.mjs --baseline ../inkworld-020 --pairs 5
node scripts/verify-roundtrip.mjs --previous ../inkworld-020/packages/runtime/dist/index.js

git worktree add --detach ../inkworld-030 d9c8673d5a7a062400648ff639e882bf63a5f881
pnpm --dir ../inkworld-030 install --frozen-lockfile
pnpm --dir ../inkworld-030 build
node scripts/verify-roundtrip.mjs --previous ../inkworld-030/packages/runtime/dist/index.js
node scripts/verify-upgrade.mjs --baseline ../inkworld-030
node scripts/benchmark-paired.mjs --baseline ../inkworld-030 --turns 5000 --pairs 4
```

For a three-way comparison with the earlier batch implementation, use a second reference checkout.

```sh
git worktree add --detach ../inkworld-pre-batch 00166a5720c6ccf6ab758a9b631fb050310c4170
pnpm --dir ../inkworld-pre-batch install --frozen-lockfile
pnpm --dir ../inkworld-pre-batch build
node scripts/benchmark-preview.mjs --batch --reference ../inkworld-pre-batch
```

Online scripts default to a dry run. The optional `--live` flag sends the public fictional fixture only. Run live scripts separately. Allow at least 47 seconds between runs. Each script checks that the model is listed for anonymous use. Multiple generation requests within a trial are spaced at least 47 seconds apart. The service may change its free tier, rate limits or routed model. Check its model list before running. A missing provider measurement is reported as `null`. Only compare token counts from the same model and service.

```sh
node scripts/benchmark-online.mjs
node scripts/benchmark-online.mjs --live
node scripts/benchmark-online.mjs --live --routed
node scripts/benchmark-replay.mjs --verified
node scripts/benchmark-replay.mjs --live
node scripts/benchmark-replay.mjs --live --verified
node scripts/benchmark-stages.mjs
node scripts/benchmark-stages.mjs --live
node scripts/benchmark-coalesce.mjs
node scripts/benchmark-coalesce.mjs --live
node scripts/benchmark-fork.mjs
node scripts/benchmark-fork.mjs --live
```
