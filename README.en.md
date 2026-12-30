# InkWorld Engine

[中文](README.md) · [Integration skill](skill/SKILL.md) · [Examples](skill/examples/) · [Benchmarks](docs/performance.md) · [Architecture](docs/architecture.md#english) · [Changelog](CHANGELOG.md)

[Website](https://inkworld-engine.superkarovia.chatgpt.site/?lang=en) · [3-minute film](https://inkworld-engine.superkarovia.chatgpt.site/?lang=en#film) · [SDK 0.4.0 + Skill](https://inkworld-engine.superkarovia.chatgpt.site/?lang=en#start)

**A TypeScript memory framework for interactive fiction, role-playing games and ensemble dialogue.** Bring your own interface and model. InkWorld preserves the story, chooses what goes into a prompt and shows why each memory made the cut.

A traveller is a prince. The guard at the gate thinks he is a blacksmith. Record the first statement as a world fact and tag the second with `believedBy: guard`. The guard's preview contains both the shared fact and the guard's belief. Other characters do not receive that belief. Hundreds of turns later, a writer can still inspect the misunderstanding.

## Run a story offline

Use Node.js 22.22+ and pnpm 9.12. After installing dependencies, the examples run without API keys. Node may display an experimental `node:sqlite` warning.

```sh
pnpm install --frozen-lockfile
pnpm build
node --experimental-strip-types skill/examples/08-角色视角与预览.ts
```

Look for `InkWorld OK`. The example checks both perspectives and commits one turn.

```ts
import { EchoProvider, InkWorld } from '@inkworld/runtime'

const session = await InkWorld.open({
  path: ':memory:',
  provider: new EchoProvider(),
  historyMode: 'chat',
})
try {
  const guard = session.entities.add({ name: 'Guard', kind: 'person' })
  const traveler = session.entities.add({ name: 'Traveller', kind: 'person' })
  session.facts.add({ entityId: traveler, content: 'The traveller is a prince.', keys: ['identity'] })
  session.facts.add({
    entityId: traveler, content: 'The traveller is a blacksmith.', keys: ['identity'], believedBy: guard,
  })

  const input = 'What is the traveller’s identity?'
  const options = { viewpointEntityId: guard }
  const plan = session.preview(input, options)
  console.log(plan.selected, plan.dropped)
  const result = await session.turn(input, options)
  console.log(result.reply, result.violations, result.timings)
} finally {
  await session.closeWhenIdle()
}
```

`preview` makes no writes or model requests. `EchoProvider` returns scripted text. To persist a world, use a file path and seed it only once. Reopening the file loads the existing state.

## Integrate with a host app

1. Run `pnpm pack:sdk`. Copy the resulting `build/sdk/` folder outside this workspace, then run `npm install` and `npm start` there. The kit includes two local tarballs, an integration skill and fourteen executable examples.
2. Install both tarballs together in your app. For Codex, copy the entire `inkworld-engine/` folder from the kit into your project's `.agents/skills/`. Try “Use $inkworld-engine to add persistent memory to this game. Verify the guard's viewpoint offline before connecting its model.” See the [starter guide](docs/starter.md).
3. For a Chat Completions endpoint, start with [example 10](skill/examples/10-接入聊天模型.ts). Remove the mock `fetch`, supply a full HTTPS or loopback URL, a model name and an optional server-side API key. Set `extractionModel` for a separate summariser. Other adapters implement `complete` and `summarizeAndExtract`.

## How a turn works

| Layer | Responsibility |
| --- | --- |
| [Core](packages/core/src) | Pure functions filter by time and perspective, reserve mandatory items, match keywords and aliases, assemble recent dialogue and layered summaries, then apply a token budget. Plans include selected items, reasons, omissions and usage. |
| [Runtime](packages/runtime/src) | `Session` queues turns. `TurnRunner` coordinates model calls, rule checks, commits and compression. `SessionStore` updates snapshots incrementally. SQLite stores the transcript, memories, logs and field-level audit trail. |
| [Harness](packages/harness/src) | A deterministic provider drives long sessions. Quality checks cover conflicting facts, provenance, recall and mandatory items. |
| [Skill](skill/) | Guides a coding agent through integration with [fourteen examples](skill/examples/), including world-book imports, corrections, save branches and model wiring. |

- **Interactive fiction** can fork a save with `await session.backupTo(newPath)` before a choice. Follow changes to facts and relationships on the timeline.
- **Role-playing games** can scope beliefs on facts and relationships to a character. Dialogue, summaries, lore and pinned descriptions remain shared. Keep private information separate in the host.
- **Authoring tools** can inspect a plan before generation, examine the context with `session.inspect(result.seq - 1)`, and trace edits with `facts.history`. `log.revert` accepts only the most recent safe text edit.
- **Long conversations** retain the original dialogue. Extracted facts with invalid quotations are quarantined. Literal forbidden terms may trigger regeneration. Always check `violations` before displaying a reply.

## When can I display a reply?

Use `await session.turn(input)` to wait for the entire turn. For chat interfaces, [`startTurn`](skill/examples/12-先读回复再等摘要.ts) exposes two stages of the same request.

```ts
const pending = session.startTurn('What colour is the lantern?')
const accepted = await pending.committed
if (!accepted.violations.length) console.log(accepted.reply)
const result = await pending.finished
console.log(result.timings.compressionMs)
```

`committed` resolves after the dialogue transaction succeeds, with the final reply and rule violations. If the write fails, both promises reject. `finished` includes compression, extraction and logging. Later turns wait for this stage. Wait for it before editing or inspecting memories. If extraction fails after commit, check the warning log. The dialogue is already saved.

By default, compression only covers enough old dialogue to bring recent text back within budget. Set `compressionTargetRatio: 0.7` when opening a session to bring unsummarised text down to 70% of that limit after an overflow. This reduced summary and merge requests from 490 to 153 on the 500-turn synthetic test. Larger batches change fact granularity. Test your own stories before adopting this option. It defaults to 1 on each open.

## Preview plans, provider prefixes and exact replay

Use `session.previewMany([first, second], options)` to compare choices. A matching turn reuses a preview at the same snapshot, time and viewpoint. Read `session.previewCacheStats()` and clear entries with `session.clearPreviewCache()`. Each session retains up to eight plans by default. Set `previewCacheSize: 0` to disable reuse. A preview entry holds only a plan. A batch only assembles missing inputs. Use `hits - reusedForTurns` for preview hits. `batchCoalesced` counts repeated inputs within one batch separately.

The Chat Completions adapter defaults to `historyMode: 'prefix'`. Stable system content comes before keyword matches and summaries. Chat roles and explicit depth injections are preserved. Use an opaque `promptCacheKey` only on services that support it. The service supplies `usage.cachedPromptTokens` and `usage.cacheHitRate`. A missing or invalid report yields `null`. Choose `'chat'` for the original system block order.

For reproducible branch tests, create `new ReplayCache(provider, { accept })` per user and story. Opt in on individual calls with `turn(input, { replayCache })`. Reuse requires the same provider instance, turn number, viewpoint and exact messages. On a hit, `replySource` is `'replay'` and generation counts are zero. Saving and compression still run. Entries contain response text, so clear them on sign-out or configuration changes. Check output before display. The predicate governs reuse only. See [example 11](skill/examples/11-校验后重放.ts).

For identical branches started together, opt in with `new ReplayCache(provider, { accept, coalesce: true })`. Each waiting branch checks its own rules after the first reply commits, then writes its own save. In [one free online test](docs/benchmarks/coalesce-online.json), eight simultaneous copies used one generation and all recorded the correct answer. See [example 13](skill/examples/13-并发复用相同分支.ts).

Two choices at a crossroads need fresh replies. They can still share a summary when the exact same passage falls out of the recent history window. Enable this separately from replay.

```ts
import { ExtractionCache } from '@inkworld/runtime'

// Two independent copies of the same user's save, with the same provider instance.
const extractionCache = new ExtractionCache(provider)
const east = await left.turn('Turn left', { extractionCache })
const west = await right.turn('Turn right', { extractionCache })
console.log(east.extractionSource, west.extractionSource)
extractionCache.clear()
```

Reuse requires the same perspective and extraction inputs, a valid result and a successful commit. `extractionSource` is `'provider'` or `'cache'` after a successful write. A value of `null` means there was no extraction or it did not commit. See [example 14](skill/examples/14-不同选择共用旧文摘要.ts).

## Performance

SDK 0.4.0 completed 500 offline turns in a median **2.103 seconds**, down from **218.781 seconds** on the original build. The ratio of medians was **104.1×**. Individual pairs ranged from 84.0× to 133.8×. Each build ran on an Apple M1 with Node 22.22.3, SQLite saves, full logging and deterministic generation on every turn. Both content caches were disabled. All prompts, final state, key events and 14,080 audit records matched.

| Build and raw data | Original `9c40a6a` | Candidate | Ratio of medians |
| --- | ---: | ---: | ---: |
| [**0.4.0**](docs/benchmarks/paired-0.4.0.json) | 218.781 s | 2.103 s | 104.1× |
| [0.3.0](docs/benchmarks/paired-0.3.0.json) | 184.422 s | 1.743 s | 105.8× |
| [0.2.0](docs/benchmarks/paired-release.json) | 209.421 s | 2.171 s | 96.5× |
| [Earlier film comparison](docs/benchmarks/paired-final.json) | 101.342 s | 0.892 s | 113.6× |

Each row represents five independent pairs with alternating run order. Compare values within a row because system load changed between experiments. Timings exclude network and remote inference.

- **Long saves**. In [four 5,000-turn pairs](docs/benchmarks/long-paired-0.4.0.json), median file size fell from 522.5 MiB to 110.6 MiB, **78.8% smaller** than SDK 0.3.0. Median runtime fell from 54.320 to 43.836 seconds. One pair was slower on the new build. All 142,001 audit rows, prompts and state digests matched.
- **Free online model**. In a [branching trial](docs/benchmarks/fork-online.json), taking the left path, changing to the right path and repeating the left took **2, 1 and 0 calls**. Including the opening exchange, the service reported 365 / 1,538 cached input tokens (23.7%). In [25 separate prefix tests](docs/performance.md), every answer contained the expected term and the service reported 0 / 33,035 cached input tokens. Provider hits vary by request and routing. Replay timings cannot predict latency for new questions.

[Raw data and reproduction](docs/performance.md) · [Upgrades and compatibility](CHANGELOG.md)

Use `result.timings` to distinguish context, model, commit, compression and logging time. `usage` covers reply generation including successful regenerations. Extraction calls are separate. Estimates use cl100k_base and may differ from your provider's billing.

## Saves and upgrades

- In long saves, `session.facts.query` returns 50 records per page by default. Start with `page: 1` and keep the filters fixed. Continue until you find the record or `page * pageSize >= total`. Finish reading before writing so pages do not shift.
- Close and back up old saves before upgrading. Opening a v1 or v2 file in SDK 0.4.0 upgrades it to v3 in a transaction. Existing logs keep their original bytes. For use with SDK 0.2 or 0.3, create a separate copy with `await session.backupTo(newPath, { schemaVersion: 2 })`. File databases use WAL. Use `backupTo` with a fresh path for online copies, since copying the main file alone can miss pending writes.
- Prefer one live session per save. Re-read state after `SESSION_CONFLICT`. Cancellation during generation leaves the dialogue uncommitted. Extraction failure after commit preserves the reply, so check the log before resending.
- The Chat Completions adapter uses role-aware history. Existing custom providers keep `legacy` mode by default. Set `historyMode: 'chat'` to opt in. Keyed soft lore now requires a match unless `always` is set.
- `inspect` and `log.query` decode events for you. Raw SQLite readers should call `decodeLogPayload(type, payload)` to recover selected and omitted entries. Summary logs can still contain private dialogue and memories.

## Development

```sh
pnpm check           # Type-check project and tests, then run the suite
pnpm test:examples   # Build and execute all skill examples
pnpm benchmark       # Three independent 500-turn sessions by default
pnpm pack:sdk        # Produce a portable starter kit
```

[Original design](InkWorld_PRD.md) · [Implementation notes](docs/superpowers/) · [MIT + NO CLAUDE](LICENSE)

## License

Starting with SDK 0.2.0, InkWorld Engine and its integration skill are source-available under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). Section 2 excludes Anthropic and the parties defined there. See Section 2(c) for independent users’ choice of tools. Copies previously distributed under MIT retain their original terms. Third-party dependencies retain their own licenses.
