# InkWorld performance report · 性能与复现

[中文介绍](../README.md) · [English overview](../README.en.md) · [Raw measurements](benchmarks/)

The **139.7×** result measures a deterministic 500-turn offline session on a single Apple M1. It includes the full engine loop and SQLite writes. Online inference was tested separately. The anonymous service reported **zero cached prompt tokens** in both arms. Neither the offline speedup nor a longer common prefix establishes a model-side speedup.

## 500 轮完整会话

在同一台 Apple M1、macOS arm64、Node 22.22.3、pnpm 9.12.0 上，先测原版，再测候选版。每个版本独立启动 5 个串行子进程，各用新文件。主指标取会话总耗时的中位数，逐轮分位数取各进程分位数的中位数。

| 指标 | [原版 9c40a6a](benchmarks/baseline.json) | [发布候选 33815b0](benchmarks/release.json) |
| --- | ---: | ---: |
| 500 轮会话中位耗时 | 101,916.70 ms | 729.39 ms |
| 单轮 p50 | 171.53 ms | 1.19 ms |
| 单轮 p95 | 471.10 ms | 1.97 ms |
| 关闭后的数据库文件 | 47,460,352 B | 17,977,344 B |
| 全部上下文 / 回复生成次数 | 500 / 500 | 500 / 500 |
| 事实 / 摘要 / 字段审计 | 404 / 490 / 14,080 | 404 / 490 / 14,080 |

用两个未经四舍五入的中位数相除得到 139.729。原版五次用时在 93.69 至 108.00 秒之间，候选版为 0.696 至 0.795 秒。保留两个开发阶段的独立测量，分别为 [0417df3 的 142.2×](benchmarks/candidate.json) 和 [fbe17f8 的 137.9×](benchmarks/recheck.json)。各阶段共享同一组原版样本，发布结论采用最后一次复测。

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

## Reproduce · 复现

Run the same benchmark script against two built checkouts. A full history is needed for the baseline commit. The reference worktree can be built without changing the current checkout.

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
```

The online script defaults to an offline comparison of prompts. The optional `--live` flag sends the public fictional fixture only. Requests run sequentially, at least 47 seconds apart. The service may change its free tier, rate limits or routed model. Check its model list before running. A missing provider measurement is reported as `null`. Only compare token counts from the same model and service.

```sh
node scripts/benchmark-online.mjs
node scripts/benchmark-online.mjs --live
node scripts/benchmark-online.mjs --live --routed
```
