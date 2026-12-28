<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
让你的 agent 像你一样工作。<br>它学会你反复对编程 agent 强调的标准，并把它们写到每个 agent 都会读取的地方。
</h3>

<p align="center">
  <a href="LICENSE"><img alt="许可：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="版本" src="https://img.shields.io/badge/version-0.5.0-informational"></a>
  <a href="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS · Windows · Linux" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white">
  <img alt="本地优先" src="https://img.shields.io/badge/data-local--first-success">
  <a href="CONTRIBUTING.md"><img alt="欢迎 PR" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

<p align="center">
| <a href="#快速开始"><b>快速开始</b></a> | <a href="#工作原理"><b>工作原理</b></a> | <a href="#安装"><b>安装</b></a> | <a href="#隐私"><b>隐私</b></a> | <a href="#命令行"><b>命令行</b></a> | <a href="docs/user-guide.md"><b>用户指南（英文）</b></a> | <a href="docs/dev-guide.md"><b>开发者指南（英文）</b></a> | <a href="ARCHITECTURE.md"><b>架构</b></a> | <a href="CONTRIBUTING.md"><b>参与贡献</b></a> |
</p>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a></p>

JustLikeMe 会读取你在这台电脑上对 Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 说过的话，找出你反复给出的指示——怎么测试、怎么发布、审查时看什么、怎么写作——并把它们整理成由你批准的规则。它把这些规则写入 `CLAUDE.md`、`AGENTS.md` 和 agent 的技能（skill），让你已经在用的 agent 按你的方式工作。

每条规则都会显示它来自你的哪些原话。在你接受之前，什么都不会成为规则。JustLikeMe 从不以你的名义行事：它只读取、建议，并写入你批准的 Markdown。

> **简而言之：** 你总在对编程 agent 重复同样的话。JustLikeMe 注意到这些习惯，把它们起草成规则，在你批准后写到你用的每个 agent 都会读取的地方。它在你的电脑上运行，通过你已经登录的 agent 命令行工具完成工作。

**隐私优先：** 没有 JustLikeMe 服务器，也没有遥测。学习时，它只把你自己消息的简短摘录（已去除密钥等敏感信息）发送给你自己的 agent 命令行工具背后的模型，不会发往别处。[它读取和发送什么](#隐私)。

<p align="center">
  <img alt="27 秒了解 JustLikeMe：开发者在三个项目里四次要求 agent 运行测试；收件箱据此建议一条规则，并附上这四句原话；接受、查看 diff、应用之后，CLAUDE.md、AGENTS.md、GEMINI.md 和 Copilot 的指令文件都写入了同一行。" src=".github/assets/demo.gif" width="800">
<br><sub>示例数据为虚构：<code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> 会用它启动应用。</sub>
</p>

## 快速开始

```
npm install -g justlikeme   # 或从 Releases 下载桌面应用（见“安装”）
jlm doctor                  # 检查你的 agent 和 gh，并告诉你需要安装什么、登录什么
jlm ui                      # 打开应用：先引导设置，然后进行第一次学习
```

在收件箱（或终端里的 `jlm review`）中审阅建议，然后应用（也可以先用 `jlm apply --dry-run` 查看 diff，用 `jlm apply` 写入，用 `jlm undo <id>` 撤销）。

## 隐私

- **它读取什么：** 你的 Claude Code 会话（`~/.claude/projects`，Claude 桌面应用的 Code 标签页和 VS Code 扩展的会话也存在这里）、Claude 桌面应用的 Cowork 会话（`~/Library/Application Support/Claude/local-agent-mode-sessions`）、来自命令行和 IDE 扩展的 Codex 会话（`~/.codex/sessions` 和 `archived_sessions`）、Gemini CLI 会话（`~/.gemini/tmp`）、Cursor agent 对话记录（`~/.cursor/projects/*/agent-transcripts`；Cursor 没有公开这种格式的文档，因此只能尽力读取）、GitHub Copilot 会话（Copilot CLI 和 VS Code 的 Copilot agent 在 `~/.copilot/session-state`，VS Code 编辑器内聊天在其 `workspaceStorage/*/chatSessions`）、OpenCode 会话（`~/.local/share/opencode/opencode.db`，只读）、来自其命令行、VS Code 和 JetBrains 扩展的 Kilo Code 会话（`~/.local/share/kilo/kilo.db`，只读）、来自其 VS Code 扩展、命令行和 JetBrains 插件的 Cline 会话（`~/.cline/data/sessions`，以及 Cline 4 之前的任务，位于 VS Code 的 `globalStorage/saoudrizwan.claude-dev/tasks`）、Antigravity 对话（`agy` 命令行和桌面应用的对话记录，位于 `~/.gemini/antigravity-cli/brain` 和 `~/.gemini/antigravity/brain`；Antigravity 没有公开这种格式的文档，因此只能尽力读取），以及你在 GitHub 上写的拉取请求审查评论（通过你自己的 `gh` 登录）。在会话运行过的每个项目里，它会读取 `.git`（以了解是哪个仓库）、文件名和 `package.json` 这类构建清单（以了解项目用什么构建）；从不读取你的源代码或提交历史。在 agent 会话中，它还会记下你每条消息前后 agent 编辑过的文件的**路径**（从不读取文件内容），这样针对代码库某一部分的规则就可以只限于那一部分。
- **它发送什么、发到哪里：** 你自己消息的简短片段，经过脱敏后，通过**你自己的** `claude`、`codex` 或 `gemini` 命令行发送——和你平时的会话一样。API 密钥、令牌、私钥、邮箱和电话号码会先被移除，模型返回的内容也会再过滤一遍。
- **它把数据存在哪里：** 一切都保存在 `~/.justlikeme`（Windows 上为 `%APPDATA%\JustLikeMe`），只有你自己能读取。没有 JustLikeMe 服务器，也没有遥测。
- **其他网络请求：** `gh` 会调用 GitHub 的 API（仅在开启了从审查评论学习时），桌面应用启动时以及每天一次（可关闭）会检查 GitHub Releases 上是否有新版本。更新会被下载并校验，但只有在你选择*重启以安装*时才会安装。设置 → 关于中的*检查更新*只在你点击时向 npm 查询最新版本号。完整列表见 [PRIVACY.md](PRIVACY.md)。
- **它从不做的事：** 在任何地方发帖、修改你的代码、提交、推送或合并。通过 Claude Code 或 Gemini CLI 学习时不带任何工具：只输入文本，只输出文本。Codex 无法关闭工具，因此在只读沙箱中运行：它能读取文件，但不能写入文件或访问网络。

## 安装

你需要安装并登录 **Claude Code**、**Codex** 或 **Gemini CLI**：学习通过你在 设置 → 学习 中选择的那个运行（首次启动时会选第一个可用的）。Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 的会话也会被读取，并同样会收到你的规则，但不能用来运行学习。GitHub CLI（`gh`）是可选的，用于从你的审查评论中学习。

| 平台 | 下载 | 说明 |
|---|---|---|
| 命令行（任意系统） | `npm install -g justlikeme` | 需要 Node.js 22.13 或更高版本 |
| macOS（Apple Silicon / Intel） | 从 [Releases](https://github.com/zestworks-io/justlikeme/releases) 下载 `.dmg` | 暂未经过 Apple 签名：第一次打开时选择 **仍要打开**（见下文） |
| Windows 10+ | 从 Releases 下载 `.msi` 或 `.exe` | 早期版本未签名：在 SmartScreen 提示中选择 **更多信息 → 仍要运行** |
| Linux | 从 Releases 下载 `.AppImage`、`.deb` 或 `.rpm` | |

**第一次打开 macOS 应用。** 它暂未经过 Apple 签名，所以 macOS 会提示*无法验证* JustLikeMe。点 **完成**，打开“系统设置 → 隐私与安全性”，滚动到 JustLikeMe 已被阻止的提示，选择 **仍要打开** 并确认。只需做一次（也可以在终端里运行 `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app`）。由于没有签名，更新后 macOS 可能会再次询问能否访问你的桌面、文稿等文件夹；如果开关已打开但文件夹仍被阻止，请在“隐私与安全性 → 文件与文件夹”中先关闭再重新打开。

应用首次启动时会检查 `claude`、`codex`、`gemini` 和 `gh`，并为缺少的工具显示安装或登录命令。

JustLikeMe 启动 Claude Code 时带有 `--setting-sources ""`，因此它的运行不会加载你的任何 Claude Code 设置文件（hooks、权限）。这也意味着只在设置中配置的登录方式——`apiKeyHelper`，或在 `~/.claude/settings.json` 的 `env` 中配置的 Amazon Bedrock / Google Vertex AI——不会被 JustLikeMe 的运行使用：请用 `claude auth login` 登录，或在 JustLikeMe 启动的环境中设置这些环境变量。如果你的设置用了其中某一种，`jlm doctor` 会发出警告。

Gemini CLI 无法跳过它的设置，也无法不保存聊天，所以通过它学习的方式有所不同：每次调用都在 JustLikeMe 自己的文件夹（`~/.justlikeme/gemini/runs`）中运行，使用一条 Admin 级别的策略隐藏所有工具（包括 MCP 工具），并且不加载任何扩展或 MCP 服务器；Gemini CLI 为这次调用保存的聊天会在之后删除，JustLikeMe 也从不会把它当作你的话读回来。你的 Gemini CLI hooks 仍会运行，你的 `~/.gemini/GEMINI.md` 也会被它读取。当 Gemini CLI 的设置中指定了认证方式（首次交互运行时会设置），或设置了 `GEMINI_API_KEY`（或它的其他认证变量）时，就视为已登录。

## 工作原理

1. **读取：** 每 10 分钟读取一次你在各个 agent 会话中亲手输入的消息（也可以包括你的 GitHub 审查评论）。
2. **提炼：** 每 4 小时，把你反复说的话整理成建议规则，每条都附上你的原话。默认说过 4 次才会建议；红线（agent 绝不能做的事）会立即建议。
3. **审阅：** 在收件箱中逐条接受、编辑或拒绝。被拒绝的规则不会再次建议。
4. **应用：** 先查看 diff，再把规则写入每个 agent 自己文件中带标记的区段，以及技能（skill）。你自己写的内容不会被改动，每次应用都可以撤销。
5. **检查：** 如果规则应用后你又在两个或更多会话中重复了它，它会被标为“未被遵守”，并提供更强硬的措辞。

规则可以适用于所有项目、某个平台、某个项目或特定文件。[工作原理详解（英文）](docs/how-it-works.md)列出了每个步骤和每个 agent 得到的具体文件；[用户指南（英文）](docs/user-guide.md)带你逐页了解应用。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe 的收件箱：按规则手册分组的建议规则，例如标为红线的“Never push to main directly”；右侧是选中建议所引用的开发者原话，以及“接受”“编辑”“拒绝”按钮。" src=".github/assets/inbox-light.png" width="800">
</picture>
</p>

## 与同类工具的比较

其他工具也在解决同样的问题，其中某一个可能更适合你：

| | 从哪里学习 | 写到哪里 | 适合你，如果 |
|---|---|---|---|
| **JustLikeMe** | 九种 agent 的会话，以及你的 GitHub 审查评论 | 每个 agent 自己的规则文件，以及技能 | 你使用不止一个 agent，想在应用里审阅规则，并想知道哪些规则没有被遵守 |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | Claude Code，输入时实时捕捉或读取过往会话 | `CLAUDE.md`、`AGENTS.md`、技能文件 | 你主要使用 Claude Code，希望在会话中直接捕捉纠正 |
| [context-autopilot](https://www.npmjs.com/package/context-autopilot) | Claude Code 和 Cursor 的会话 | `CLAUDE.md`、`AGENTS.md` | 你想要一个同样会显示原话的小型命令行工具或 MCP 服务器，或者用 CI 检查过时的上下文文件 |
| [claude-doctor](https://github.com/millionco/claude-doctor) | Claude Code 的会话 | 输出规则，由你自己粘贴 | 你想快速诊断会话的情况 |

<sub>依据各项目自己的文档，2026 年 12 月。有误或已过时？请提交 issue。</sub>

## 命令行

```
jlm ui                 在浏览器中打开应用（需要时会启动后台服务）
jlm daemon             在前台运行后台服务
jlm status             学到了什么，以及后台服务是否在运行
jlm doctor             检查你的 agent（Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity）和 GitHub CLI
jlm learn              立即读取新会话并从中学习（使用你的 agent，相当于应用中的“立即运行”）
jlm review             逐条处理等你决定的建议：接受、编辑、暂不处理或拒绝，每条按一个键
jlm review list        列出这些建议及其 id（用 jlm review accept|skip|reject <id> 处理单条）
jlm rules              已接受的规则：打开一条来编辑、暂缓、发送、改变适用范围或删除（--here：只看此文件夹的）
jlm add "<规则>"       添加一条你自己的规则，立即接受（未给出时会询问 playbook 和类型）
jlm config             设置：选择一项来修改（或 config list、get <设置>、set <设置> <值>）
jlm apply --dry-run    显示将要写给 agent 的内容
jlm apply              写入（会打印一个 id，供 `jlm undo <id>` 使用）
jlm undo <id>          撤销一次应用
jlm export [playbook]  把 playbook 存为文件，送给别人或带到另一台电脑
jlm import <file>      把导出的 playbook 中的规则放进收件箱，由你决定是否接受
jlm upgrade            将 jlm 及其网页界面升级到最新版本，桌面应用打开时也一并升级（--check 只检查）
jlm uninstall          移除 JustLikeMe 写入的所有内容，取消登录时打开，删除 ~/.justlikeme
jlm uninstall --keep-data   同上，但保留 ~/.justlikeme（规则、规则手册、历史记录）
```

除 `daemon` 外，每个命令都支持 `--json`（输出机器可读的结果）；所有命令都支持 `-h` / `--help`，显示该命令的用法、选项和按键。不带 id 的 `jlm undo` 会列出最近的应用记录；`jlm uninstall` 在终端中会先询问（`--yes` 跳过；脚本中必须加上）。

应用的「规则手册」页面也能做到：单个手册的 **导出…**、「全部」中的 **导出全部…**，以及可一次选择多个文件的 **导入规则手册**。

当应用或 `jlm daemon` 在运行时，所有会做出更改的 `jlm` 命令都会通过它执行。`jlm uninstall` 需要先退出它。它会移除每次应用记录下的所有区块、规则文件、项目文件、技能链接和忽略条目（以及按当前规则会写入的、属于我们的任何内容），但只在我们的标记仍然存在的地方：你之后已改为自己维护的文件会被列为保留，不会被动。在 macOS 和 Linux 上，它会移除应用的登录项；在 Windows 上，它会告诉你去哪里关闭。然后它会打印移除了什么、保留了什么，应用本身则由你拖到废纸篓。

## 添加 agent

每个 agent 都是 `packages/core/src/agents/descriptors.ts` 中的一个条目：它的主目录、全局规则文件、项目规则写到哪里、它有自己的技能还是读取 Claude Code 的、它如何接收限定路径的规则，以及它的会话读取器。会话读取器位于 `packages/core/src/sources/`：实现 `Source` 接口（`home()`、`files(home)`、`parse(file)`，以及会话不是每个一个文件时的 `stat(file)`），只返回用户输入的消息并带上 `isOriginal: true`（并在这些消息上通过 `sources/edits.ts` 附上 agent 编辑过的文件），再在 `packages/core/test/` 中现有测试旁边添加一个基于测试夹具的测试。

## 开发

```
pnpm install
pnpm -r test                                   # 所有测试
pnpm --filter @justlikeme/ui dev               # 带热重载的 UI
pnpm --filter @justlikeme/desktop tauri dev    # 桌面应用（需要 Rust）
node apps/desktop/scripts/smoke.mjs            # 桌面冒烟测试
```

工作流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，各部分如何配合见 [ARCHITECTURE.md](ARCHITECTURE.md)。安全问题报告：[SECURITY.md](SECURITY.md)。

## 许可

MIT © Zestworks。应用支持 English、简体中文、繁體中文、日本語、한국어 和 Español（设置 → 通用 → 语言）；规则保留你书写时使用的语言。

JustLikeMe 是独立项目，与 Anthropic、OpenAI、Google、GitHub、Anysphere（Cursor）、OpenCode 项目、Kilo Code 及 Cline 均无关联，也未获其认可。Claude Code、Codex、Gemini CLI、GitHub Copilot、Cursor、OpenCode、Kilo Code、Cline 和 Antigravity 是其各自所有者的商标，此处提及仅为说明 JustLikeMe 支持哪些工具。

构建包含第三方软件，按其各自的许可使用。`scripts/notices.mjs` 会把它们的声明以 `THIRD_PARTY_NOTICES.txt` 写入每个构建：应用和 `jlm ui` 在 设置 → 通用 → 开源许可 中显示它。
