# InkWorld Agent Skill

InkWorld 是一个 AI 角色扮演文字游戏的**记忆引擎** SDK。它管记忆、拼上下文、校验铁律；
它**不管**界面，也**不替你选模型**——你实现一个 provider 接口接上任意模型，其余交给它。

## 什么时候用它

玩家玩到第 300 句，AI 突然忘了「左臂骨裂」的设定、忘了守卫被骗过、把死了的角色又写活了。
InkWorld 就是为消灭这类事故而生：每一句原文、每一条记忆、每一轮实际递给了模型什么，
全部落盘可查、可改、可回滚。

## 心智模型：导演 / 演员 / 舞台

向非技术的人解释时用这个比喻：

- **导演（内核 `@inkworld/core`）**——决定这一场递给演员哪几页剧本：世界观、铁律、
  关键事实、最近的台词。导演是纯函数，不联网、不花钱，你可以在任何时候打印它的决定逐条检查。
- **演员（模型，通过 provider 接入）**——照着递上来的剧本演。演得好不好是演员的事；
  递漏了设定是导演的事。两层分开，出问题时能分清病因。
- **舞台（SQLite 存档，一局一个文件）**——一切发生过的事都在台上留痕：原文永不删除，
  每条记忆带着「从第几句学来的」，每次改动记着谁改的、改之前是什么。

## 典型搭建流程

```
1. 开一局            InkWorld.open({ path, provider })          → 示例 01
2. 载入规则文件      session.lore.load('./世界观.md')            → 示例 02
3. 建实体与事实      session.entities.add / facts.add           → 示例 03
4. 跑一轮            await session.turn('我推开门')              → 示例 01
5. 查一轮发生了什么  session.inspect(seq)、session.log.query    → 示例 05
6. 读取与纠错        session.facts.query / facts.history        → 示例 04、06
7. 导入现成世界书    importSillyTavernLorebook                  → 示例 07
```

## 公开 API 一览

| API | 一句话说明 | 示例 |
|---|---|---|
| `InkWorld.open(options)` | 打开（或新建）一局存档 | 01 |
| `session.turn(input)` | 跑一轮：拼上下文 → 调模型 → 查铁律 → 存原文 → 该压缩时压缩 | 01 |
| `session.lore.load(path)` | 载入 Markdown 规则文件（铁律必须带 forbid） | 02 |
| `session.lore.add(entry)` | 手工加一条设定 | 02 |
| `session.entities.add({name, kind, aliases})` | 建实体；aliases 承担关键词命中 | 03 |
| `session.entities.pin(id, description)` | 钉住实体：设定每轮必给 | 03 |
| `session.facts.add(fact)` | 记一条事实（状态、属性） | 03 |
| `session.relations.add(relation)` | 记一条关系（从谁 → 到谁 → 什么关系） | 03 |
| `session.facts.query({entityId, validAt, ...})` | 查事实列表，支持按时间点回看 | 04 |
| `session.relations.graph({entityId, depth})` | 关系图，返回 nodes + edges 直接画 | 04 |
| `session.timeline({entityId})` | 记忆演变时间线（她怎么从信任变恨） | 04 |
| `session.turns.range({fromSeq, toSeq})` | 原文回看 | 04 |
| `session.facts.history(factId)` | 单条记忆的完整修改史，含旧值与改动人 | 06 |
| `session.inspect(seq)` | 某一轮的完整事件流 | 05 |
| `session.log.query({type, minDurationMs})` | 查日志（慢事件、警告） | 05 |
| `session.facts.update(id, patch, {actor, reason})` | 改记忆（变更历史自动记录） | 06 |
| `session.facts.disable(id)` | 软关闭一条记忆（不删只停用） | 06 |
| `exportSnapshot(db, sessionId)` | 全量快照导出（JSON） | — |
| `renderSnapshotMarkdown(snapshot)` | 人类可读的快照（Markdown） | — |
| `importSillyTavernLorebook(context, json)` | 导入 SillyTavern 世界书 | 07 |
| `assemble / planCompression / applyExtraction / checkHardRules` | 内核四函数（纯函数，断网可测） | — |

## 常见错误与处置

**铁律缺 `forbid` 被拒载入。** 铁律靠字面禁则词硬拦，没有 forbid 的铁律拦不住任何东西。
报错自带修法，照抄即可：

```
- 本世界没有火器 <!-- forbid: 枪, 手枪, 子弹 -->
```

**枚举传错（kind / position / confidence）。** 报错会列出全部合法值。比如 `kind` 只接受
`person / place / item / org / concept`，传 `character` 会被告知「想描述人物请用 person」。
照抄报错里的合法值即可，不要瞎猜。

**更新不存在的条目被拒绝。** `facts.update(999, ...)` 会报「读不到现值，拒绝写入」——
这是 fail-safe：读不到现值就无法记录变更历史的 before。处置：先 `facts.query` 拿到真实 id。

**存档损坏拒绝打开。** 引擎不做「尽力恢复」——读出半个错乱的世界比打不开更糟。
处置：从备份或 `exportSnapshot` 的快照重建，不要试图手工修 db 文件。

**「AI 好像忘了设定」的排查路径。** 按顺序走：

1. `session.inspect(seq)` 看那轮的 `context_assembled`——先确认设定**在不在候选池**；
2. 不在候选池 → 是**召回问题**：检查那条记忆的 `keys` 与实体的 `aliases` 是否覆盖了
   玩家实际的措辞（关键词召回认字面，不认指代）；
3. 在候选池但出现在 `dropped` 里 → 是**预算问题**：调小该条目的 `order`（先注入）
   或设 `always: true`（必选池，永不砍）。

**怎么撤销一次改错的写入。** v1 没有 `revert()`。替代路径：`facts.history(id)` 找到那次
改动的 `before` 值，再 `facts.update()` 写回去。完整演示见示例 `06-纠正记错的事实.ts`。
原文永不删除、变更历史全量留存，所以任何改错都可以手工复原。

## 已知局限（v1）

- **关键词召回对指代无能**：玩家说「她受伤了吗」，若「她」不在任何 aliases 里，召回不到。
  语义召回（向量）是延后项。
- **抽取幻觉无法根治**，只能拦截：抽取器声称的原文引用必须在指定轮次里真实存在，
  否则该条被隔离（`enabled=false`、`confidence=low`），人工审查后可放行。
- **铁律只拦字面**：「本世界没有火器」能拦「枪」，拦不住「会喷火的铁器」。
  语义级校验需要额外一次模型调用，属延后项。

## 运行示例

```bash
pnpm install
pnpm build
node --experimental-strip-types skill/examples/01-开一局.ts
```

需要 Node >= 22.22（`node:sqlite`）。示例全部用临时目录，跑完自动清理。
