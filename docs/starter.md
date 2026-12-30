# InkWorld Engine · SDK 0.4.0

## 快速上手

需要 Node.js 22.22 或更高版本。在解压后的套件目录执行以下命令。安装需要下载第三方依赖，示例本身离线运行。

```sh
npm install
npm start
```

看到 `InkWorld OK` 即表示角色视角和一次完整对话的检查通过。Node 可能显示 SQLite 实验性功能提示。

把两个 tgz 文件一起复制到已有工程，执行 `npm install ./inkworld-core-0.4.0.tgz ./inkworld-runtime-0.4.0.tgz`。要使用 Codex 技能，将整个 `inkworld-engine` 文件夹复制到该工程的 `.agents/skills/`，然后使用下面的提示词。

> 请用 $inkworld-engine 为当前游戏接入持久化记忆。先用示例验证守卫的认知与世界事实能分开召回，再接入项目已有模型。

[中文指南](../skill/references/zh-CN.md) · [14 个示例](../skill/examples/)

如需额外验证，运行 `npm run check:branches` 做离线流程检查。要用免费在线模型实测，执行 `npm run check:branches -- --live`。脚本先确认 Pollinations 仍把 `openai-fast` 列为匿名可用，再发送一个虚构的灯色问题。它在临时目录准备八份相同分支和一份后续重放存档，无需密钥，也不读取你的故事。成功时 `attempts` 为 1，`concurrent.stats.hits` 为 7。模型答错或服务不可用时检查会失败，脚本不会切换到其他模型。

[示例 14](../skill/examples/14-不同选择共用旧文摘要.ts) 展示了如何在两条不同剧情之间复用旧文摘要。`npm run check:fork` 可在离线环境验证分岔流程。加上 `-- --live` 才会向免费服务发送虚构故事。成功运行共发送四次模型请求，包含开场、两个不同选择和一次摘要。为配合服务限流，每次请求之间等待 65 秒。服务额度用完或回答与预期不同会中止试验。

SDK 0.4.0 会把旧存档升级到 v3。先备份，再在副本上测试。需要给 0.2 或 0.3 使用时，以 `await session.backupTo(newPath, { schemaVersion: 2 })` 导出新文件。

## Quick start

Use Node.js 22.22 or later. Run `npm install` followed by `npm start` in this folder. Installation downloads third-party dependencies. The demo makes no model requests. Look for `InkWorld OK`. Node may print an experimental SQLite warning.

To use an existing app, copy both tgz files to the app root. Run `npm install ./inkworld-core-0.4.0.tgz ./inkworld-runtime-0.4.0.tgz`. For Codex, copy the entire `inkworld-engine` folder to `.agents/skills/` in your project. Try the following prompt.

> Use $inkworld-engine to add persistent story memory to this game. Verify a guard’s beliefs stay distinct from world facts offline, then connect the project’s model.

[Integration skill](../skill/SKILL.md) · [Source](https://github.com/Karovia/Inkworld-Engine)

Optionally, run `npm run check:branches` for a dry run or `npm run check:branches -- --live` for a free online check. The script confirms that Pollinations still lists `openai-fast` as anonymous, then submits one fictional question about a lantern. It uses independent temporary saves, reads no game data and needs no keys. Look for `attempts` equal to 1 and `concurrent.stats.hits` equal to 7 for eight simultaneous branches. A wrong answer or unavailable service fails the check.

[Example 14](../skill/examples/14-不同选择共用旧文摘要.ts) shares a summary across two different choices. `npm run check:fork` tests the flow offline. Only `npm run check:fork -- --live` sends the fictional story. It uses four requests on success, with a 65-second pause between requests. The run stops if the anonymous service is unavailable or answers fail validation.

SDK 0.4.0 upgrades older saves to v3. Keep the original and test on a copy. Use `await session.backupTo(newPath, { schemaVersion: 2 })` to export a separate file for SDK 0.2 or 0.3.

## 许可 / License

InkWorld SDK 及集成 Skill 采用 [MIT + NO CLAUDE（MITNC-1.0）](../LICENSE)。第三方依赖保留各自的许可。

The InkWorld SDK and integration skill are distributed under [MIT + NO CLAUDE (MITNC-1.0)](../LICENSE). Third-party dependencies retain their respective licenses.
