---
name: inkworld-engine
license: MITNC-1.0 (see LICENSE)
description: Integrate or debug InkWorld memory, context planning, character viewpoints and SQLite saves in Node.js narrative games. 用于在角色扮演、互动小说和多角色对话中接入 InkWorld 引擎及排查记忆召回。
---

# InkWorld Engine

中文项目参见[中文集成指南](references/zh-CN.md)，含角色视角、在线备份和故障排查。

Find the host's Node server or desktop process, model adapter and save lifecycle. Keep the host UI and model choice intact. Use Node 22.22+ with ESM. Keep SQLite, API keys and provider calls on the host side.

## Connect the SDK

- In the engine checkout run `pnpm install --frozen-lockfile` and `pnpm build`. Use `pnpm pack:sdk` to produce two local packages and this skill in `build/sdk/`.
- In another application use the project's package manager to install **both** local tarballs from the kit together. For npm use `npm install ./inkworld-core-0.4.0.tgz ./inkworld-runtime-0.4.0.tgz` with paths adjusted to the kit. The package names alone do not imply registry publication.
- For a standalone check, run `npm install` and `npm start` in the unpacked kit. [Example 08](examples/08-角色视角与预览.ts) asserts that subjective memory stays with the intended character. The examples import the installed SDK, so run them from the engine checkout, the kit, or a copy inside the host project.

## Build the first interaction

```ts
import { EchoProvider, InkWorld } from '@inkworld/runtime'

const session = await InkWorld.open({ path: ':memory:', provider: new EchoProvider() })
try {
  const guard = session.entities.add({ name: '守卫', kind: 'person', aliases: ['看门人'] })
  session.facts.add({ entityId: guard, content: '左臂受伤', keys: ['伤势'] })
  const plan = session.preview('看门人的伤势如何？')
  if (!plan.selected.some(item => item.source === 'fact')) throw new Error('Missing fact')
  const result = await session.turn('看门人的伤势如何？')
  console.log(result.reply, result.violations)
} finally {
  await session.closeWhenIdle()
}
```

For a persistent story, allocate one file and one session per save. Seed entities and lore once when creating it. Reopening a save loads its data. Calling `add` again can duplicate lore or fail on unique names. Close on host shutdown. Use `await session.backupTo(newPath)` for a complete independent copy while WAL is active.

## Choose the integration

| Task | API and example |
| --- | --- |
| Start offline | [01](examples/01-开一局.ts) uses a deterministic EchoProvider. It returns scripted text. |
| Enforce a literal rule | [02](examples/02-写世界观与铁律.ts) uses `lore.load`. Hard rules require nonempty `forbid`. Nonconstant soft lore uses literal keys. |
| Add entities, facts and directed relations | [03](examples/03-手工建实体与事实.ts) shows the full fields. For simple facts only `entityId` and `content` are required. |
| Inspect the state | [04](examples/04-读取记忆与关系图.ts) covers `facts.query`, `relations.graph`, `timeline`, `turns.range` and snapshot export. |
| Trace a turn | [05](examples/05-查一轮到底发生了什么.ts) uses `inspect` and `log.query`. A completed turn returns the narrator sequence. Look up `result.seq - 1` for context and model calls. |
| Correct a record | [06](examples/06-纠正记错的事实.ts) reads `facts.history` with before/after values. Include actor and reason on updates. |
| Import a world book | [07](examples/07-导入现成世界书.ts) uses `lore.importSillyTavern`. Inspect warnings for ignored fields. |
| Limit subjective knowledge | [08](examples/08-角色视角与预览.ts) uses `preview` and `turn` with `viewpointEntityId`. Only beliefs on facts and relations are filtered. Dialogue, summaries, rules and pinned descriptions are shared. |
| Fork or undo | [09](examples/09-分岔路与撤销.ts) backs up a save and reverts the latest content edit. If `REVERT_UNSAFE` occurs, inspect later changes before making a correction. |
| Connect a model | [10](examples/10-接入聊天模型.ts) supplies an offline transport. Remove the fake fetch for a real Chat Completions endpoint or implement `complete` and `summarizeAndExtract`. |
| Test exact branch replay | [11](examples/11-校验后重放.ts) scopes replay to an explicit provider and checks the result source. |
| Show a committed reply early | [12](examples/12-先读回复再等摘要.ts) exposes final checked text before waiting for summary work. |
| Test identical branches at the same time | [13](examples/13-并发复用相同分支.ts) shares one approved generation across independent saves. |
| Reuse shared history across different choices | [14](examples/14-不同选择共用旧文摘要.ts) checks two different replies and one shared extraction. |

## Reduce UI latency

Call `const turn = session.startTurn(input)` once. Read `await turn.committed`, check `violations`, then display the text if appropriate. Await `turn.finished` before reading or changing extracted memories. Later turns use the same queue. If generation or the dialogue write fails, both stages reject. A summary failure after commit is logged and the dialogue stays saved.

If repeated summary requests dominate latency, test `compressionTargetRatio: 0.7` on representative stories and compare recall, omission logs and request counts. This per-open setting only applies after the recent budget overflows. A lower target groups more text in a single extraction. The default 1 retains the original boundaries. Use `compressionLimits(budget, ratio)` from `@inkworld/core` to inspect the trigger and target in tokens.

## Inspect preview, prefix and replay metrics

Call `session.previewMany(inputs, { viewpointEntityId })` to compare choices at the same point. Passing an unchanged input to `turn` reuses a validated plan. Check `session.previewCacheStats()`, or use `previewCacheSize: 0` to opt out. The preview cache contains plans only. Use `hits - reusedForTurns` to count actual preview hits. Within-batch duplicates are tracked separately as `batchCoalesced`.

The Chat Completions adapter defaults to `historyMode: 'prefix'`. Stable system blocks precede conditional lore and summaries. Explicit depth injections and chat roles stay in place. Choose `'chat'` for original system block order, or `'legacy'` for older adapters. If the service supports it, pass an opaque `promptCacheKey` to the provider. Keep keys scoped to one app and tenant. Read `result.usage.cachedPromptTokens` and `cacheHitRate` from the model service. A null value means the service did not supply usable measurements. Keep local preview hits separate.

Reserve `ReplayCache` for explicitly repeatable work such as testing a story branch from a fixed save. Pass it to individual turns. Use one instance per provider, user and story. Require a pure synchronous `accept` predicate to check curated text or a response schema when appropriate. A rejection bypasses reuse. Always validate before display. Compare `replySource`, `usage.modelCalls` and `replayCache.stats()` separately from provider token counts. Clear cached text on logout and whenever model settings change.

Use `coalesce: true` only for simultaneous, identical branches in the same trust domain. Prepare each copy first. A waiting branch validates the committed reply against its own rules and writes its own log. Handle `REPLAY_UNAVAILABLE`, `REPLAY_CLEARED` and `REPLAY_CAPACITY` explicitly. Avoid automatically retrying an entire group. A timeout or cancellation on a waiting branch leaves the original request running.

For forks with different replies and a shared past, use `new ExtractionCache(provider)` and pass `{ extractionCache }` to individual turns. Keep one per user, story and provider configuration. Only enable it for an extractor that depends exclusively on its input. Do not enable reply replay for creative branches. Confirm both branches generate their own replies, compare `extractionSource` and check the stored summaries, quotes and audit rows. Clear the cache at the end. Extraction failure preserves dialogue and may log a warning. Avoid automatic resubmission.

SDK 0.4.0 upgrades v1 and v2 saves to v3 on open. Work on an independent backup first. For a copy readable by SDK 0.2 or 0.3, use `await session.backupTo(newPath, { schemaVersion: 2 })`. Verify the copy using the target version. Reading raw context events requires `decodeLogPayload(type, payload)`.

## Verify before handing off

- Before adding a fact that might already exist, read every relevant page of `session.facts.query` with the same filters. Start at `page: 1` and stop when the record is found or `page * pageSize >= total`. The default page size is 50. Finish the lookup before editing.
- Assert the expected memory id, `matchedKeys`, and role in a preview. An absent candidate points to keys, visibility or validity. A record in `dropped` points to its priority or bucket. Lower `order` wins. Use `always` sparingly.
- Check `result.violations` before displaying a reply. At the regeneration limit the engine commits and returns the reply with violations. The host decides what to show.
- `turn` queues on one session. Re-read after `SESSION_CONFLICT`. A canceled generation leaves the dialogue uncommitted. A failure during extraction after commitment preserves the reply and records a warning. Avoid resending that turn.
- For real adapters, test a small token budget that forces extraction. Return the requested coverage and source ids. Fact quotes must occur in the supplied turns. Bad quotes are quarantined. Merges receive `sourceSummaries`.
- Verify save, close and reopen on a temporary file. Request full logging only when needed. Summary logs still contain dialogue and selected memory. Keep private saves and credentials out of commits and issues.

[MIT + NO CLAUDE license (MITNC-1.0)](LICENSE) applies to the InkWorld SDK and this skill. Retain the notice when redistributing them.
