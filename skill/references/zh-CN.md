# 接入和排查

在 Node.js 22.22 以上的宿主进程中使用 ESM。让宿主管理存档路径、密钥、网络和界面。每个故事使用一个 SQLite 文件，加载已有存档时不要重复写入初始角色和设定。

## 从一个可运行示例开始

- 在仓库执行 `pnpm install --frozen-lockfile` 和 `pnpm build`，再运行 `node --experimental-strip-types skill/examples/08-角色视角与预览.ts`。
- 在下载的 SDK 套件中执行 `npm install`，再执行 `npm start`。这一步使用 EchoProvider，不会请求外部模型。
- 在已有工程中，使用宿主包管理器一次性安装套件中的两个本地 tgz 文件。以 npm 为例，执行 `npm install ./inkworld-core-0.4.0.tgz ./inkworld-runtime-0.4.0.tgz`，按实际目录调整路径。将 `inkworld-engine` 文件夹放入宿主项目的 `.agents/skills/` 后，可用 `$inkworld-engine` 指定此技能。

## 从预览到真模型

1. 用 [示例 03](../examples/03-手工建实体与事实.ts) 建角色、别名和事实。事实只需 entityId 和 content。用 believedBy 标记某人相信的内容。
2. 用 [示例 08](../examples/08-角色视角与预览.ts) 在调用模型前核对 selected、matchedKeys 和 dropped。指定 viewpointEntityId 后，事实与关系仅保留客观条目和指定角色的认知。原文、规则、摘要和角色介绍仍然共享。
3. 用 [示例 10](../examples/10-接入聊天模型.ts) 替换模型。示例 fetch 是离线模拟，接入时移除它并传入实际端点和模型名。凭据由宿主服务端注入。自定义适配器需实现 complete 和 summarizeAndExtract，合章时从 sourceSummaries 取得内容。
4. 调用 turn 后先看 violations。超过重生成次数时，回复已入库，是否展示由宿主决定。result.seq 是叙述者句号，用 inspect(result.seq - 1) 查本轮上下文。完整日志受保留窗口限制，摘要日志中仍可能含敏感故事文字。
5. 对话完成后执行 await session.closeWhenIdle()。用 [示例 09](../examples/09-分岔路与撤销.ts) 备份并验证两条剧情可独立继续。运行中的 WAL 存档应使用 backupTo，直接复制主文件可能遗漏刚提交的内容。

## 提前显示已保存的回复

[示例 12](../examples/12-先读回复再等摘要.ts) 中，调用一次 `const turn = session.startTurn(input)`，等待 `turn.committed`，检查 `violations` 后再显示。等待 `turn.finished` 后再读写记忆。原文没有写入时两项都会失败。摘要失败时，已提交的原文依然保留。下一个回合会等待前一轮的记忆处理完成。

[示例 13](../examples/13-并发复用相同分支.ts) 用 `coalesce: true` 合并同一用户、同一故事的相同并发请求。先准备独立存档，再同时调用。等待者收到已提交的回复后会重查铁律并写入自己的存档。没有可用回复、缓存被清空或容量已满时，分别处理 `REPLAY_UNAVAILABLE`、`REPLAY_CLEARED`、`REPLAY_CAPACITY`，避免整批自动重试。取消等待者不会取消首个请求。

如果摘要请求频繁，可在打开会话时试用 `compressionTargetRatio: 0.7`。只有近期原文超出额度才会多处理一批，给后续回合留出空间。`compressionLimits(budget, ratio)` 可计算触发线和目标值。默认比例为 1。批量处理会改变抽取粒度，先用真实故事测试召回和事实密度。

## 分支预览和缓存

使用 `session.previewMany([输入一, 输入二], { viewpointEntityId })` 并排查看剧情选择。同一快照下，对相同视角和输入调用 `turn` 可复用计划，默认情况下，每次正式回复仍会请求模型。`session.previewCacheStats()` 中，`hits - reusedForTurns` 代表预览命中量，`batchCoalesced` 单独记录同批合并的重复输入。配置 `previewCacheSize: 0` 即可关闭。

聊天适配器默认以 `prefix` 排列常驻内容，临时触发的设定和摘要随后进入系统消息，显式深度位置和聊天角色保留。需要严格保留原来各块顺序时选 `historyMode: 'chat'`。支持路由键的服务可选配 `promptCacheKey`，避免包含个人信息。通过 `result.usage.cachedPromptTokens` 和 `cacheHitRate` 查询服务端报告，null 表示没有可靠数据。

[示例 11](../examples/11-校验后重放.ts) 演示显式重放。固定剧情的回归测试可以把同一用户、同一故事、同一模型实例的 `ReplayCache` 传给需要复用的回合，普通互动保持默认。用同步 `accept` 校验可复用的正文，查看 `replySource` 和 `replayCache.stats()`。正文缓存命中和模型输入 token 的命中率分开计算。退出或更换模型配置时调用 `clear()`。即使拒绝缓存，首次回答仍正常返回，宿主需要自行验证后再展示。

[示例 14](../examples/14-不同选择共用旧文摘要.ts) 让两个选择各自生成新回复，只复用同一段旧文的摘要。对只依赖请求内容的抽取器，可为同一用户、故事和模型配置创建 `new ExtractionCache(provider)`。按需传给 `turn(input, { extractionCache })`。比较 `replySource` 和 `extractionSource`，核对摘要、引用和审计。玩家离开或配置变化时清空缓存。创意分支无需开启回复重放。

## 旧存档

SDK 0.4.0 打开 v1 或 v2 存档会升级到 v3。先在独立备份上验证。用 `await session.backupTo(newPath, { schemaVersion: 2 })` 给 SDK 0.2 或 0.3 创建兼容副本，再用目标版本验证。直接读取 SQLite 上下文事件时用 `decodeLogPayload(type, payload)` 解码。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| 记录很多，查不到旧事实 | `session.facts.query` 默认每页 50 条。用相同条件从 `page: 1` 逐页查到目标或 `page * pageSize >= total`，完成查询后再写入。 |
| 关键条目完全没出现 | 查 enabled、validFrom、validUntil、角色视角、别名和 keys。关键词按字面匹配。 |
| 关键条目在 dropped | 检查预算和 order。数值较小者优先，always 仅用于确需常驻的内容。 |
| 抽取失败 | 查看 warning 和 sourceTurn。原文已保存，下一轮会继续尝试压缩。无依据的事实会被停用。 |
| 需要纠错 | 查 facts.history 或 log.changes。log.revert 只支持最后一次文本更新。存在后续写入或原值被截断时会拒绝撤销。 |
| SESSION_CONFLICT | 另一个写入先完成了。重新预览，在新进度上决定是否重试。 |

引擎与本技能采用 [MIT + NO CLAUDE 许可协议（MITNC-1.0）](../LICENSE)。再分发时请一并保留许可声明。
