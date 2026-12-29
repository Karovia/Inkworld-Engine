# InkWorld Engine · SDK 0.1.0

## 快速上手

需要 Node.js 22.22 或更高版本。在解压后的套件目录执行以下命令。安装需要下载第三方依赖，示例本身离线运行。

```sh
npm install
npm start
```

看到 `InkWorld OK` 即表示角色视角和一次完整对话的检查通过。Node 可能显示 SQLite 实验性功能提示。

把两个 tgz 文件一起复制到已有工程，执行 `npm install ./inkworld-core-0.1.0.tgz ./inkworld-runtime-0.1.0.tgz`。要使用 Codex 技能，将整个 `inkworld-engine` 文件夹复制到该工程的 `.agents/skills/`，然后使用下面的提示词。

> 请用 $inkworld-engine 为当前游戏接入持久化记忆。先用离线模型验证守卫的认知与世界事实能分开召回，再接入项目已有模型。

[中文指南](inkworld-engine/references/zh-CN.md) · [10 个示例](inkworld-engine/examples/)

## Quick start

Use Node.js 22.22 or later. Run `npm install` followed by `npm start` in this folder. Installation downloads third-party dependencies. The demo makes no model requests. Look for `InkWorld OK`. Node may print an experimental SQLite warning.

To use an existing app, copy both tgz files to the app root. Run `npm install ./inkworld-core-0.1.0.tgz ./inkworld-runtime-0.1.0.tgz`. For Codex, copy the entire `inkworld-engine` folder to `.agents/skills/` in your project. Try the following prompt.

> Use $inkworld-engine to add persistent story memory to this game. Verify a guard’s beliefs stay distinct from world facts offline, then connect the project’s model.

[Integration skill](inkworld-engine/SKILL.md) · [Source](https://github.com/Karovia/Inkworld-Engine)
