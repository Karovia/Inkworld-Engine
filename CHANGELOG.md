# InkWorld Engine · 版本记录 / Changelog

[架构 / Architecture](docs/architecture.md) · [复现实测 / Benchmarks](docs/performance.md) · [接入 / Integration](skill/SKILL.md)

| 下载 / Download | 存档格式 / Save format | 主要变化 / Main change |
| --- | --- | --- |
| [SDK 0.4.0](https://inkworld-engine.superkarovia.chatgpt.site/InkWorld-SDK-0.4.0.zip) | v3 | 不同选择共用旧文提取结果 / Shared history across choices |
| [SDK 0.3.0](https://inkworld-engine.superkarovia.chatgpt.site/InkWorld-SDK-0.3.0.zip) | v2 | 相同分支共用一次生成 / Concurrent replay |
| [SDK 0.2.0](https://inkworld-engine.superkarovia.chatgpt.site/InkWorld-SDK-0.2.0.zip) | v2 | 预览、分支和可检查的记忆 / Previews, branching and inspectable memory |

## 升级 / Upgrading

先用旧版本正常关闭数据库并保留完整备份。运行中的 WAL 存档可能有尚未合并的写入，单独复制主文件可能丢失这些写入。支持 `backupTo` 的版本可在运行时创建完整副本。请先用副本验证应用，并同时更新 `@inkworld/core` 和 `@inkworld/runtime`。

SDK 0.4.0 首次打开 v1 或 v2 数据库时会在事务中升级至 v3。旧 SDK 无法直接打开 v3。需要回到 0.2.0 或 0.3.0 时，使用 0.4.0 导出兼容副本，目标文件必须尚不存在。

Close the old database cleanly and keep a complete backup. Copying a live SQLite file alone can omit committed changes still in the write-ahead log. Use `backupTo` for a live snapshot when available. Upgrade both packages together and test your application on a copy.

Opening a v1 or v2 save in SDK 0.4.0 upgrades it to v3 in a transaction. To resume with 0.2.0 or 0.3.0, use 0.4.0 to export a v2 copy to a new path. Older SDKs cannot open the v3 file directly.

```ts
await session.backupTo('story-v2.db', { schemaVersion: 2 })
```

[从 v1 升级 / From v1](docs/benchmarks/upgrade-v1-v3.json) · [从 v2 升级 / From v2](docs/benchmarks/upgrade-v2-v3.json) · [0.2.0 往返 / Round trip](docs/benchmarks/roundtrip-0.2.0.json) · [0.3.0 往返 / Round trip](docs/benchmarks/roundtrip-0.3.0.json)

## 0.4.0

- 增加 `ExtractionCache`。同一位玩家从同一存档尝试新选择时，新回复仍需生成。旧文和视角相同、引用有效并通过复用规则时，可以共用已提交的摘要、事实和关系。含有存档内部替换目标的记录不会跨分支复用。
- `turn()` 的结果新增 `extractionSource`。`provider` 表示重新提取，`cache` 表示复用，`null` 表示没有提交提取结果。需要判断是否发生错误时检查警告日志。
- 对较长的上下文决策记录做无损压缩。`log.query` 和 `inspect` 会自动解码。通过 SQL 读取日志时，请用 `decodeLogPayload`。
- 新增[示例 14](skill/examples/14-不同选择共用旧文摘要.ts)和 `npm run check:fork`。检查默认离线，显式加上 `-- --live` 才向匿名服务发送虚构剧情。见[在线分支结果](docs/benchmarks/fork-online.json)。

An opt-in `ExtractionCache` lets different choices share a committed extraction of identical history. The reply for a new choice is still generated. Reuse requires the same viewpoint, valid quotations and approval under the configured rules. References that would supersede a save-specific record prevent sharing. Keep caches scoped to one user, story and provider configuration.

Read `extractionSource` for the provider, a cache hit or `null` when no extraction committed. Check warning logs to distinguish a skipped extraction from a failure. Large decision traces use lossless compression. SQL consumers can use `decodeLogPayload`. Example 14 and the bundled `check:fork` demonstrate the two caches. The optional `--live` flag sends only the fictional fixture.

## 0.3.0

减少长会话中重复组装历史的工作。开启 `ReplayCache` 的 `coalesce` 选项后，并发的相同分支可在第一份回复提交后分别校验并保存。新增 `npm run check:branches` 和[示例 13](skill/examples/13-并发复用相同分支.ts)。

Long sessions assemble less unused history. With `coalesce` enabled, identical concurrent requests wait for the first committed response. Each branch then applies its own checks and persists its own turn. See the [online trial](docs/benchmarks/coalesce-online.json) and [source](https://github.com/Karovia/Inkworld-Engine/tree/d9c8673d5a7a062400648ff639e882bf63a5f881).

## 0.2.0

增加批量预览、分阶段回复、模型适配器、备份和受控重放。SDK 和 Skill 从本版起采用 [MIT + NO CLAUDE](LICENSE)。此前按 MIT 分发的副本保留原许可。

Added batch previews, staged replies, a model adapter, SQLite backups and opt-in validated replay. SDK and Skill distributions use MITNC-1.0 from this version. Earlier copies distributed under MIT keep their original terms. See the [release comparison](docs/benchmarks/paired-release.json).
