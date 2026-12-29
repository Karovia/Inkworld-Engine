# InkWorld performance report · 性能与复现

[中文介绍](../README.md) · [English overview](../README.en.md) · [Raw measurements](benchmarks/)

In [five alternating pairs](benchmarks/paired.json) of deterministic 500-turn offline sessions, the median fell from **91.623 s to 0.812 s (112.8×)** on a single Apple M1. It includes the full engine loop and SQLite writes. Online inference was tested separately. The free online service reported **zero cached input tokens across 15 prefix tests**. Three validated branch replays avoided three generation calls. These tests do not establish a speedup for generating new text.

## 500 轮完整会话

在同一台 Apple M1、macOS arm64、Node 22.22.3、pnpm 9.12.0 上，[交替测试两版](benchmarks/paired.json)。第 1、3、5 组先运行原版，第 2、4 组先运行优化版。每次启动新的子进程，使用独立存档，10 次运行均为串行。主指标取会话总耗时的中位数，逐轮分位数取各进程分位数的中位数。

| 指标 | 原版 `9c40a6a` | 优化版 `972afd6` |
| --- | ---: | ---: |
| 500 轮会话中位耗时 | 91,622.60 ms | 812.48 ms |
| 单轮 p50 | 156.67 ms | 1.31 ms |
| 单轮 p95 | 407.42 ms | 1.95 ms |
| 关闭后的数据库文件 | 47,460,352 B | 17,977,344 B |
| 全部上下文 / 回复生成次数 | 500 / 500 | 500 / 500 |
| 事实 / 摘要 / 字段审计 | 404 / 490 / 14,080 | 404 / 490 / 14,080 |

用两个未经四舍五入的中位数相除得到 112.768。原版五次用时为 90.558 至 95.807 秒，优化版为 0.797 至 0.922 秒。各组的耗时比分别为 111.5×、117.1×、114.5×、100.3×、103.9×。此次对比没有启用回复重放，两版每轮都调用确定性合成器。

早期测量先连续运行[原版](benchmarks/baseline.json)五次，再分别测量[0417df3](benchmarks/candidate.json)、[fbe17f8](benchmarks/recheck.json)、[33815b0](benchmarks/release.json) 和 [972afd6](benchmarks/replay-build.json)。短片中的第一组数据来自 `33815b0`，中位数从 101.917 秒降到 0.729 秒，约 139.7×。各次机器负载不同，主结论采用交替重测结果。

- 工作负载固定为 8 个实体、种子 20260820、2000 token 上下文预算、完整日志和 10 轮完整提示词保留窗口。合成器执行生成、引用校验、压缩、分层合并、记忆写入和审计，故意包含错误引用及冲突。
- 计时从创建临时存档之前开始，包括建表、原文提交、日志维护和关闭数据库时的 WAL 检查点。首次分词初始化单独列在 JSON 的 `initMs` 中。计时结束后才做哈希、完整性与质量检查。
- 核对 500 份真实返回的 `plan.messages`、最终世界状态、关键事件的解码载荷和按字段排序的审计记录。新旧版本的三个 SHA-256 摘要相等。所有进程通过 SQLite 完整性、外键检查和四项质量门槛，未解决冲突、溯源断裂、误删必选项均为 0，黄金召回率 100%。发布候选额外校验了命中的别名以及真实丢弃集合。匹配仅覆盖此固定工作负载。
- 优化包括增量会话快照、事务内原文和审计写入、部分索引定位待裁剪日志、无损压缩大型丢弃列表、共享别名扫描和精确的 cl100k_base 计数。保留 `synchronous=FULL`。时钟和空闲资源会影响结果，后台负载未做系统级隔离。

## 分解测试

| 工作负载 | 对照 | 优化 | 结果 |
| --- | ---: | ---: | ---: |
| [逐条组装 200 条不同输入](benchmarks/context.json) | 1,021.75 ms | 18.68 ms | 54.7× |
| [同一节点一次比较 200 条分支](benchmarks/batch.json) | 1,010.74 ms | 13.21 ms | 76.5× |
| [本地预览缓存开关，360 次预览](benchmarks/preview.json) | 15.15 ms | 10.07 ms | 1.50× |

前两行只计内核，使用 40 个实体、480 条事实、120 句对话、10 条世界设定。每个子进程预热 5 次，再计时 200 条不同输入，分别运行 5 次取总耗时中位数。逐条测量对应 0417df3，批量测量对应 fbe17f8。批量原版用 `map(assemble)`，新接口 `assembleMany` 包含建立索引和复制结果的成本。200 个问题有 40 组相同触发集合，输出都含 29,000 个入选项，整份计划摘要相同。分支完全不重合时，分组的收益会下降。

最后一行用同一候选版本，分别关闭缓存与保留 8 个条目。两种路径各预热一次，随后交替顺序跑 6 组。60 个剧情节点，每次依次查看 A、B、C、A、B、A，然后提交 A。只计预览，排除写入与哈希。每组有 180 次预览复用和 60 次正式回合复用，仍生成 60 份回复。跨会话、修改记录、变更角色视角与事务回滚分别有独立测试。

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

## 校验后重放分支

`ReplayCache` 只在明确传入时启用。每个缓存绑定一个 provider 实例。使用者应按用户和故事分别创建实例，配置变更或退出时调用 `clear()`。在同一轮次、视角和消息序列上重用已提交的回复，会重查铁律，照常执行存档、日志和可能的摘要抽取。它只省去新的对话生成。普通剧情不传缓存即可获得新回答。

用免费在线服务同一个别名测试三条剧情，分别是守卫、旅人和改写认知后的守卫。每条剧情从相同的起点备份成两个独立数据库，第一次生成，再用独立副本重放。计时覆盖 `await session.turn(...)`，包括提交原文和写日志。打开副本、准备数据、关闭数据库和遵守限流的等待均在计时区间外。

- [最初的开放提问](benchmarks/replay-unverified.json)有 1 道答中预期词。三个副本均逐字复用了回答，其中两次也复现了模型错误。仅检查提示词是否一致，无法判断回答是否正确。
- [增加明确的摘录指令并校验](benchmarks/replay-verified.json)后，三个首次回答分别为铁匠、王子、画师，符合预期。三个副本复用对应回答，生成调用从六次降到三次。三次首次回合中位耗时 7,509.50 毫秒，三次重放中位耗时 1.19 毫秒。服务端对首次请求上报的缓存 token 为 0。重放没有请求服务，计数为 `null`。
- 两组指令不同，不能把回答质量的变化归因于缓存。脚本里的 `accept` 根据剧情已知身份检查两字答案。实际工程可检查固定任务的响应格式或许可的动作。校验失败时不会复用，首次回答仍需由应用审核。命中率取决于同一分支出现的频率。三组数据无法预测连续新剧情的命中率。

The optional replay cache stores complete replies in process memory, limited by entry count, lifetime and byte size. Exact branch replay skipped three generation requests in the validated run. Two wrong answers were also reusable in an earlier unvalidated run. The second run used a clearer question and an explicit output check. Neither test measures faster generation of new text.

## Reproduce · 复现

Run the same benchmark script against two built checkouts. A full history is needed for the baseline commit. The reference worktree can be built without changing the current checkout. The paired script runs each build five times and checks that all ten outputs agree. To repeat the exact comparison, build and pass a second worktree at `972afd6` via `--candidate`.

```sh
pnpm install --frozen-lockfile
pnpm build
git worktree add --detach ../inkworld-reference 9c40a6a3df4461aab439469901b60eccbc27fbbf
pnpm --dir ../inkworld-reference install --frozen-lockfile
pnpm --dir ../inkworld-reference build

node scripts/benchmark.mjs --root ../inkworld-reference --runs 5 > before.json
node scripts/benchmark.mjs --runs 5 > after.json
node -e "const a=require('./before.json'),b=require('./after.json'); require('node:assert/strict').deepEqual(a.checks,b.checks); console.log(a.medianMs/b.medianMs)"

node scripts/benchmark-context.mjs --root ../inkworld-reference
node scripts/benchmark-context.mjs
node scripts/benchmark-context.mjs --batch --root ../inkworld-reference
node scripts/benchmark-context.mjs --batch
node scripts/benchmark-preview.mjs
node scripts/benchmark-paired.mjs --baseline ../inkworld-reference --pairs 5
```

The online script defaults to an offline comparison of prompts. The optional `--live` flag sends the public fictional fixture only. Requests run sequentially, at least 47 seconds apart. The service may change its free tier, rate limits or routed model. Check its model list before running. A missing provider measurement is reported as `null`. Only compare token counts from the same model and service.

```sh
node scripts/benchmark-online.mjs
node scripts/benchmark-online.mjs --live
node scripts/benchmark-online.mjs --live --routed
node scripts/benchmark-replay.mjs --verified
node scripts/benchmark-replay.mjs --live
node scripts/benchmark-replay.mjs --live --verified
```
