# InkWorld Engine 0.4.0

[中文](#中文) · [English](#english) · [SDK](starter.md) · [Skill](../skill/SKILL.md) · [实测 / Measurements](performance.md)

```mermaid
flowchart TD
    App["Host application"] --> Session["Session"]
    Session --> Plan["Core · filter, match, allocate, render"]
    Plan --> Preview["preview / previewMany"]
    Plan --> Reply["TurnRunner · generate or replay"]
    Reply -. "fresh reply" .-> Model["ModelProvider.complete"]
    Model --> Rules["Rule checks"]
    Reply -. "exact replay" .-> Rules
    Rules --> Save["SQLite · dialogue and audit"]
    Save --> UI["committed"]
    Save --> Budget{"Compress?"}
    Budget -- yes --> Extract["ModelProvider.summarizeAndExtract"]
    Extract --> Validate["Check coverage and quotations"]
    Validate --> Memory["SQLite · memory and journal"]
    Budget -- no --> Logs["Journal"]
    Memory --> Done["finished"]
    Logs --> Done
```

## 中文

### 哪些数据能进入提示词

用同一场景检查接入是否正确。旅人是王子，守卫相信旅人是铁匠。给「王子」这条事实保留默认归属，给「铁匠」设置 `believedBy: guard`。在相同存档上用两个角色的 `viewpointEntityId` 调用 `session.preview`。守卫应看到客观事实和标明归属的认知，旅人只会看到客观事实。[示例 08](../skill/examples/08-角色视角与预览.ts) 提供可运行的断言。

1. [可见性筛选](../packages/core/src/visibility.ts)处理有效期、启用状态和视角。角色视角只限制事实与关系中的主观认知。对话、摘要和世界书共享。需要隔离不同玩家的私有内容时，分开存档和缓存。
2. [关键词匹配](../packages/core/src/trigger.ts)扫描当前输入和近几句原文，支持实体别名及关系两端。某条信息从未出现在 `selected` 或 `dropped` 时，先查有效期、归属和触发词。
3. [预算分配](../packages/core/src/budget.ts)先保留铁律和常驻项。新存档的默认分配额度是 8,000 tokens，近期对话、记忆、摘要和世界书分别占 50%、25%、15% 和 10%。未用完的额度会再分配。铁律在额度外，常驻项即使超额也会保留。还要给本轮输入、消息封装和回复预留模型窗口。
4. [消息渲染](../packages/core/src/messages.ts)决定模型实际接收的角色和顺序。聊天适配器默认用 `prefix`，先放稳定的系统块。可通过 `plan.messages` 检查本轮内容。历史预览使用当前存档仍保留的状态，需要核对当时实际发送的请求时，应查保留的完整日志。

### 哪个阶段可以显示回复

同一个 `Session` 串行处理回合与 `backupTo`。单次 `turn` 会等待整轮结束。UI 需要先显示回复时，调用一次 `startTurn`，分别观察下面两个结果。

| 等待点 | 已完成的工作 | 宿主接下来的处理 |
| --- | --- | --- |
| `committed` | 已检查最终回复，玩家和叙述者的原文、序号、字段审计已同事务提交。 | 检查 `violations` 后决定是否展示。达到重生成上限时仍可能有违规。 |
| `finished` | 本轮摘要、抽取和诊断日志处理已结束。 | 查警告、读写记忆、备份或关闭。提取失败时保留已提交的原文，避免重复提交玩家操作。 |

[TurnRunner](../packages/runtime/src/session/turn-runner.ts) 不会跨模型请求持有 SQLite 写事务。[SessionStore](../packages/runtime/src/storage/session-store.ts) 在提交前核对同连接写入和其他连接的版本。文件存档启用 WAL 和 `synchronous=FULL`。有抽取时，通常在第二个事务中写入抽取结果及日志。存在自定义触发器时，日志独立提交。诊断日志允许降级，字段审计和原文一起提交。备份时用 `await session.backupTo(newPath)` 创建新文件，避免漏掉 WAL 中的提交。

### 如何选择缓存

| 目标 | 选项和指标 | 边界 |
| --- | --- | --- |
| 比较剧情选项 | `previewMany` 与 `previewCacheStats()` | 每个会话默认保留 8 份计划。命中计划的正式回合仍会生成新回复，除非另行开启重放。 |
| 复用服务端前缀 | `historyMode: 'prefix'`、可选 `promptCacheKey` 与 `usage.cacheHitRate` | 由服务决定是否命中。缺失计数时返回 `null`，明确报告未命中才会记录零。 |
| 重复固定分支 | [示例 11](../skill/examples/11-校验后重放.ts) 的 `ReplayCache` 与同步 `accept` | 同一模型实例、轮次、视角和完整消息。缓存包含回复正文，默认 5 分钟、32 条、总计 1 MiB。更换用户、故事或模型配置时清空并更换实例。 |
| 同时执行相同的独立分支 | [示例 13](../skill/examples/13-并发复用相同分支.ts) 的 `coalesce: true` | 等待原文提交后各自校验并写入。等待者的取消信号、超时和规则彼此独立。默认各自生成摘要。 |
| 不同选择共用过去 | [示例 14](../skill/examples/14-不同选择共用旧文摘要.ts) 给 `turn` 传入 `extractionCache`。 | 新回复各自生成。只有抽取输入完全一致的已提交旧文才有机会复用。 |

[ExtractionCache](../packages/runtime/src/session/extraction-cache.ts) 和 [ReplayCache](../packages/runtime/src/session/replay-cache.ts) 互相独立。两个实例都保留内容，默认各自最多保留 32 条、1 MiB、5 分钟。只在一个用户、故事和模型配置内共享。退出、更换用户或改动模型时清空并更换实例。要求抽取器只依赖传入的请求，避免复用依赖时钟、随机数或外部状态的答案。

摘要缓存比较视角、原文、来源摘要和顺序、实体名、覆盖边界及目标层级。不同摘要即使编号相同也会区分。引擎在首份存档成功写入后才允许发布结果，不复用带取代 ID、引用不符或被宿主 `accept` 拒绝的抽取。每份存档仍要校验事务版本、解析实体、核对引用并写入独立审计。命中表示获得可用的结果，不能保证最终提交一定成功。

`result.extractionSource` 取值为 `'provider'`、`'cache'` 或 `null`。最后一种情况表示无需抽取或未成功提交。可用 `session.log.query({ type: 'warning' })` 核对原因。开启 `coalesce: true` 后，同一请求可等待首个分支提交。清空、并发键达到上限或首个结果无法共享时，等待失败只跳过本批抽取。保留原文，不自动补发请求。

### 存档格式和兼容副本

先在旧版本中关闭并备份存档。SDK 0.4.0 首次打开 v1、v2 文件时在事务内迁移到 v3，保留已有事件的原始内容。新生成的大型上下文日志按来源编码编号差值，并无损压缩入选项和淘汰清单。消息保留在外层，仍按完整日志保留窗口单独清理。用 `inspect`、`log.query`，或对 SQL 读取的数据调用 `decodeLogPayload(type, payload)`。压缩不能保护隐私。缓存和存档可能包含故事原文。

```ts
await session.backupTo('branch.db')                       // 完整 v3 副本
await session.backupTo('branch-v2.db', { schemaVersion: 2 }) // SDK 0.2、0.3
```

[兼容备份](../packages/runtime/src/session/backup.ts) 只在临时副本内展开新格式。数据库和外键检查通过后才创建目标文件，已有文件不会被覆盖。转换期间请预留额外磁盘空间。日志表或版本表带有自定义触发器时，兼容导出会拒绝转换，普通备份仍可使用。请勿用旧 SDK 直接打开 v3 文件。

### 模型与故障处理

[模型接口](../packages/runtime/src/provider/types.ts) 要求 `complete` 和 `summarizeAndExtract`。每次请求接收独立的 `AbortSignal`。生成默认最多尝试 4 次，失败重试与违反规则时最多 2 次的重新生成分别计数。默认 60 秒的超时针对单次请求。要控制整轮时长或处理玩家退出，请另传取消信号。摘要请求失败会跳过本批并尝试记录警告。

[抽取校验](../packages/runtime/src/session/extraction.ts) 会核对层级、覆盖边界和来源摘要 ID。合并时阅读 `sourceSummaries`，避免仅凭 ID 生成内容。事实引用必须能在本批提供的原文中逐字找到。缺乏有效引用的事实会被隔离，缺乏有效引用的关系会被跳过。

| 信号 | 建议操作 |
| --- | --- |
| `SESSION_CONFLICT` | 重新读取存档并预览。让宿主决定旧请求是否还适用。 |
| `REPLAY_UNAVAILABLE` | 检查首个分支是否提交、校验谓词、容量及本分支规则。避免自动重试整组。 |
| `REPLAY_CLEARED` / `REPLAY_CAPACITY` | 前者终止旧等待者，后者表示不同并发键已达到容量。可以在应用层排队。 |
| `TURN_ABORTED` / `PROVIDER_TIMEOUT` | 确认取消来源和单次请求时限，先检查原文是否已经提交。 |
| `SESSION_BUSY` | 用 `await session.closeWhenIdle()` 等待已入队的工作结束。 |

## English

### Inspect the prompt

The traveller is a prince. A guard believes the traveller is a blacksmith. Store the first fact without an owner and set `believedBy: guard` on the second. Preview the same input twice with different values of `viewpointEntityId`. The guard should see both the world fact and the attributed belief. The traveller should see only the world fact. [Example 08](../skill/examples/08-角色视角与预览.ts) runs these assertions.

1. [Visibility](../packages/core/src/visibility.ts) filters by time, enabled state and perspective. Perspective restricts subjective facts and relationships. Dialogue, summaries and lore are shared. Isolate private player data in separate saves and caches.
2. [Trigger matching](../packages/core/src/trigger.ts) checks input and recent dialogue, including entity aliases and both ends of a relationship. If a record is absent from both `selected` and `dropped`, check validity, ownership and triggers first.
3. [Allocation](../packages/core/src/budget.ts) reserves hard rules and always-on items. The default 8,000-token allocation assigns 50% to recent dialogue, 25% to memories, 15% to summaries and 10% to lore. Unused capacity is redistributed. Hard rules sit outside that budget and mandatory items can exceed it. Leave space for the new input, message framing and the completion.
4. [Rendering](../packages/core/src/messages.ts) chooses roles and order. The Chat Completions adapter defaults to `prefix`, which places stable system blocks first. Inspect `plan.messages`. A historical preview uses the state still available in the current save. For an exact past request, consult retained full logs.

### Display the reply

A session queues turns and backups. Use `turn` for one result, or call `startTurn` once and observe both promises.

| Await | What has happened | Host action |
| --- | --- | --- |
| `committed` | Rule checks have finished. The input, reply, sequence and field changes committed together. | Inspect `violations` before displaying text. A reply can still violate rules after the regeneration limit. |
| `finished` | Summary processing, extraction and logging have finished. | Inspect warnings, edit memory, back up or close. An extraction failure preserves the original exchange. Avoid sending the same action again. |

[TurnRunner](../packages/runtime/src/session/turn-runner.ts) releases SQLite write locks before awaiting the provider. [SessionStore](../packages/runtime/src/storage/session-store.ts) checks for local and external changes before writes. File saves use WAL and `synchronous=FULL`. Extraction and diagnostics normally share the second transaction. Custom triggers move logging to a separate transaction. Diagnostic logs are best effort. Field auditing is transactional. Use `await session.backupTo(newPath)` for a new independent copy that includes committed WAL data.

### Choose a cache

| Goal | Option or measurement | Scope |
| --- | --- | --- |
| Compare choices | `previewMany`, `previewCacheStats()` | Eight plans per session by default. A plan hit still generates a fresh reply unless replay is enabled. |
| Improve provider prefix reuse | `historyMode: 'prefix'`, optional `promptCacheKey`, `usage.cacheHitRate` | The service decides whether to reuse work. Missing usable measurements give `null`. A reported miss gives zero. |
| Repeat a fixed branch | [Example 11](../skill/examples/11-校验后重放.ts) uses `ReplayCache` with synchronous `accept`. | Same provider instance, sequence, perspective and full messages. Defaults are 5 minutes, 32 records and 1 MiB total text. Keep separate instances per user and story. Clear cached text on logout or model changes. |
| Run identical copies together | [Example 13](../skill/examples/13-并发复用相同分支.ts) opts into `coalesce: true`. | Each waiting branch checks and commits its own copy once the first reply is saved. Cancellation, timeouts and rules stay local. By default, each branch requests its own summary. |
| Reuse the past across different choices | Pass `extractionCache` to `turn` as in [example 14](../skill/examples/14-不同选择共用旧文摘要.ts). | Each branch can generate its own reply while reusing the same extraction request. |

[ExtractionCache](../packages/runtime/src/session/extraction-cache.ts) works independently of [ReplayCache](../packages/runtime/src/session/replay-cache.ts). Both keep content in memory. Each defaults to 32 entries, 1 MiB and five minutes. Scope each instance to one user, story and provider configuration. Clear and replace it on logout or configuration changes. Use a deterministic extractor whose answer depends only on its request.

The extraction key covers perspective, source turns, ordered summaries, entity names, coverage and level. Matching IDs alone are insufficient. A result becomes available after the first save commits. Entries with supersession IDs, invalid quotes or a failed `accept` check are ineligible. Each branch still resolves entities, checks its own revision and citations and writes its own audit. A cache hit records a successful lookup. A conflicting edit can still prevent the commit.

`result.extractionSource` is `'provider'` or `'cache'` after a write. A `null` value means there was no extraction or the write failed. Inspect `session.log.query({ type: 'warning' })` to distinguish failures. With `coalesce: true` identical extraction requests may wait for the first write. Clearing the cache, saturating concurrent keys or receiving an unshareable result can skip an extraction. Dialogue stays committed. No automatic retries are sent for waiters.

### Save formats and compatible copies

Close and back up old saves first. SDK 0.4.0 upgrades v1 and v2 files to v3 in a transaction. Existing event payloads stay intact. Large new context records use per-source ID deltas and lossless compression of selected and dropped items. Messages stay outside the compressed data for retention cleanup. Use `inspect`, `log.query` or `decodeLogPayload(type, payload)` when reading raw SQL. Treat these logs and caches as private story data.

```ts
await session.backupTo('branch.db')                         // v3
await session.backupTo('branch-v2.db', { schemaVersion: 2 }) // SDK 0.2 and 0.3
```

A [compatible backup](../packages/runtime/src/session/backup.ts) converts only the temporary copy and verifies database integrity and foreign keys before creating the destination. It never overwrites files. Allow extra disk space during conversion. Custom triggers on the event log or version table prevent compatible export. Normal backups still work. Older SDKs require a v2 copy.

### Connect a model and handle failures

A [provider](../packages/runtime/src/provider/types.ts) implements `complete` and `summarizeAndExtract`. Honor each request's `AbortSignal`. Default generation settings allow four attempts per generation and two additional generations for rule violations. The 60-second timeout applies to one request. Pass an outer signal to enforce an overall deadline. A failed extraction skips the batch and attempts to write a warning.

[Extraction validation](../packages/runtime/src/session/extraction.ts) checks levels, coverage and source summary IDs. Read `sourceSummaries` when merging. A fact must cite an exact quote in the supplied turns. Facts with invalid quotations are quarantined. Relationships with invalid quotations are skipped.

| Signal | Recovery |
| --- | --- |
| `SESSION_CONFLICT` | Refresh the save and preview again. Decide whether the old action is still appropriate. |
| `REPLAY_UNAVAILABLE` | Check the first commit, acceptance predicate, limits and local rules. Avoid retrying the entire group. |
| `REPLAY_CLEARED` / `REPLAY_CAPACITY` | Clearing a cache cancels waiters. Saturated concurrent keys can be queued by the host. |
| `TURN_ABORTED` / `PROVIDER_TIMEOUT` | Check the caller's signal, request deadlines and whether dialogue has already committed. |
| `SESSION_BUSY` | Wait for queued work with `await session.closeWhenIdle()`. |
