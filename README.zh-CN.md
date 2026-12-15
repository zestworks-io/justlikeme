<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
让你的 agent 像你一样工作。<br>它学会你反复对编程 agent 强调的标准，并把它们写到每个 agent 都会读取的地方。
</h3>

<p align="center">
  <a href="LICENSE"><img alt="许可：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="版本" src="https://img.shields.io/badge/version-0.2.0-informational"></a>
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

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe 的收件箱：按规则手册分组的建议规则，例如标为红线的“Never push to main directly”；右侧是选中建议所引用的开发者原话，以及“接受”“编辑”“拒绝”按钮。" src=".github/assets/inbox-light.png" width="800">
</picture>
<br><sub>示例数据为虚构：<code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> 会用它启动应用。</sub>
</p>


## 快速开始

```
npm install -g justlikeme   # 或从 Releases 下载桌面应用（见“安装”）
jlm doctor                  # 检查你的 agent 和 gh，并告诉你需要安装什么、登录什么
jlm ui                      # 打开应用：先引导设置，然后进行第一次学习
```

在收件箱中审阅建议，然后应用（也可以先用 `jlm apply --dry-run` 查看 diff，用 `jlm apply` 写入，用 `jlm undo <id>` 撤销）。

## 隐私

- **它读取什么：** 你的 Claude Code 会话（`~/.claude/projects`，Claude 桌面应用的 Code 标签页和 VS Code 扩展的会话也存在这里）、Claude 桌面应用的 Cowork 会话（`~/Library/Application Support/Claude/local-agent-mode-sessions`）、来自命令行和 IDE 扩展的 Codex 会话（`~/.codex/sessions` 和 `archived_sessions`）、Gemini CLI 会话（`~/.gemini/tmp`）、Cursor agent 对话记录（`~/.cursor/projects/*/agent-transcripts`；Cursor 没有公开这种格式的文档，因此只能尽力读取）、GitHub Copilot 会话（Copilot CLI 和 VS Code 的 Copilot agent 在 `~/.copilot/session-state`，VS Code 编辑器内聊天在其 `workspaceStorage/*/chatSessions`）、OpenCode 会话（`~/.local/share/opencode/opencode.db`，只读）、来自其命令行、VS Code 和 JetBrains 扩展的 Kilo Code 会话（`~/.local/share/kilo/kilo.db`，只读）、来自其 VS Code 扩展、命令行和 JetBrains 插件的 Cline 会话（`~/.cline/data/sessions`，以及 Cline 4 之前的任务，位于 VS Code 的 `globalStorage/saoudrizwan.claude-dev/tasks`）、Antigravity 对话（`agy` 命令行和桌面应用的对话记录，位于 `~/.gemini/antigravity-cli/brain` 和 `~/.gemini/antigravity/brain`；Antigravity 没有公开这种格式的文档，因此只能尽力读取），以及你在 GitHub 上写的拉取请求审查评论（通过你自己的 `gh` 登录）。在会话运行过的每个项目里，它会读取 `.git`（以了解是哪个仓库）、文件名和 `package.json` 这类构建清单（以了解项目用什么构建）；从不读取你的源代码或提交历史。在 agent 会话中，它还会记下你每条消息前后 agent 编辑过的文件的**路径**（从不读取文件内容），这样针对代码库某一部分的规则就可以只限于那一部分。
- **它发送什么、发到哪里：** 你自己消息的简短片段，经过脱敏后，通过**你自己的** `claude`、`codex` 或 `gemini` 命令行发送——和你平时的会话一样。API 密钥、令牌、私钥、邮箱和电话号码会先被移除，模型返回的内容也会再过滤一遍。
- **它把数据存在哪里：** 一切都保存在 `~/.justlikeme`（Windows 上为 `%APPDATA%\JustLikeMe`），只有你自己能读取。没有 JustLikeMe 服务器，也没有遥测。
- **其他网络请求：** `gh` 会调用 GitHub 的 API（仅在开启了从审查评论学习时），桌面应用启动时会检查 GitHub Releases 上是否有新版本。更新会被下载并校验，但只有在你选择*重启以安装*时才会安装。设置 → 关于中的*检查更新*只在你点击时向 npm 查询最新版本号。完整列表见 [PRIVACY.md](PRIVACY.md)。
- **它从不做的事：** 在任何地方发帖、修改你的代码、提交、推送或合并。通过 Claude Code 或 Gemini CLI 学习时不带任何工具：只输入文本，只输出文本。Codex 无法关闭工具，因此在只读沙箱中运行：它能读取文件，但不能写入文件或访问网络。

## 安装

你需要安装并登录 **Claude Code**、**Codex** 或 **Gemini CLI**：学习通过你在 设置 → 学习 中选择的那个运行（首次启动时会选第一个可用的）。Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 的会话也会被读取，并同样会收到你的规则，但不能用来运行学习。GitHub CLI（`gh`）是可选的，用于从你的审查评论中学习。

| 平台 | 下载 | 说明 |
|---|---|---|
| macOS（Apple Silicon / Intel） | 从 [Releases](https://github.com/zestworks-io/justlikeme/releases) 下载 `.dmg` | 暂未经过 Apple 签名：第一次打开时选择 **仍要打开**（见下文） |
| Windows 10+ | 从 Releases 下载 `.msi` 或 `.exe` | 早期版本未签名：在 SmartScreen 提示中选择 **更多信息 → 仍要运行** |
| Linux | 从 Releases 下载 `.AppImage`、`.deb` 或 `.rpm` | |
| 命令行（任意系统） | `npm install -g justlikeme` | 需要 Node.js 22.13 或更高版本 |

**第一次打开 macOS 应用。** 它暂未经过 Apple 签名，所以 macOS 会提示*无法验证* JustLikeMe。点 **完成**，打开“系统设置 → 隐私与安全性”，滚动到 JustLikeMe 已被阻止的提示，选择 **仍要打开** 并确认。只需做一次（也可以在终端里运行 `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app`）。由于没有签名，更新后 macOS 可能会再次询问能否访问你的桌面、文稿等文件夹；如果开关已打开但文件夹仍被阻止，请在“隐私与安全性 → 文件与文件夹”中先关闭再重新打开。

应用首次启动时会检查 `claude`、`codex`、`gemini` 和 `gh`，并为缺少的工具显示安装或登录命令。

JustLikeMe 启动 Claude Code 时带有 `--setting-sources ""`，因此它的运行不会加载你的任何 Claude Code 设置文件（hooks、权限）。这也意味着只在设置中配置的登录方式——`apiKeyHelper`，或在 `~/.claude/settings.json` 的 `env` 中配置的 Amazon Bedrock / Google Vertex AI——不会被 JustLikeMe 的运行使用：请用 `claude auth login` 登录，或在 JustLikeMe 启动的环境中设置这些环境变量。如果你的设置用了其中某一种，`jlm doctor` 会发出警告。

Gemini CLI 无法跳过它的设置，也无法不保存聊天，所以通过它学习的方式有所不同：每次调用都在 JustLikeMe 自己的文件夹（`~/.justlikeme/gemini/runs`）中运行，使用一条 Admin 级别的策略隐藏所有工具（包括 MCP 工具），并且不加载任何扩展或 MCP 服务器；Gemini CLI 为这次调用保存的聊天会在之后删除，JustLikeMe 也从不会把它当作你的话读回来。你的 Gemini CLI hooks 仍会运行，你的 `~/.gemini/GEMINI.md` 也会被它读取。当 Gemini CLI 的设置中指定了认证方式（首次交互运行时会设置），或设置了 `GEMINI_API_KEY`（或它的其他认证变量）时，就视为已登录。

## 工作原理

1. **读取** — 每 10 分钟读取一次新的 Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 会话。只有你自己输入的消息才算数；agent 的回复只用来理解你在纠正什么。可以在“会话”页面排除一个项目（整个仓库，连同它的 GitHub 审查评论）或单个会话：在那里说过的话会被遗忘，也不会再往被排除的项目里写规则。
2. **提炼** — 默认每 4 小时一次（设置 → 学习 → *学习间隔*：1、2、4、6 或 12 小时，或每天一次；随时可以*立即运行*），你说的话会被归类，整理成规则手册的候选规则。每个人一开始都有同一套内置规则手册，按开发者一天的工作顺序排列：设计与体验、AI 功能、测试（移动端、Web、后端）、写作与文档、发布、审查与审计，以及工作方式。这套规则手册会随你的工作方式扩展。“测试 — 移动端”同时涵盖 iOS 和 Android；只针对一个平台的规则会限定在该平台，只写入你的 iOS（或 Android）项目。第一次学习结束后，引导流程会显示“你的规则手册”：根据你说过的所有内容建议的规则手册，加上其他内置规则手册（除了始终保留的“工作方式”）——如果为它们找到了内容，或你的项目与它们相关，就会被勾选；在审阅之前可以保留、重命名或取消勾选。此后，当几条规则主题相同、却没有规则手册涵盖时（堆在“工作方式”里，或在某本已经变得太宽泛的规则手册里），学习会在收件箱中建议一本新的规则手册——创建它（可以重命名），这些规则就会移进去；或者选择“不用了”，它就不会再被建议。每条规则都有类型（规则、流程、环境设置、红线）、适用范围（所有项目、某个平台或某一个项目），可选地还有它针对的文件（“仅在处理这些文件时” `packages/ui/**` 或 `**/*.test.ts`，根据你说这句话时 agent 正在编辑的文件来建议），以及支撑它的原话。
3. **审阅** — 在收件箱中接受、编辑、调整范围或拒绝每条候选规则。只会建议你自己的工作标准：产品决策（某个应用提供什么、定价、界面）会被排除。相互重叠的建议会合并成一条简短的规则，所以你不会把同一件事审阅两次。只说过三次或更少的话会等到你说第四次（红线除外；需要的次数可在设置 → 学习中修改）。收件箱就像邮件收件箱，左边是分组的列表，旁边是选中的条目：建议的规则手册、和你已接受的规则矛盾的建议（你可以替换那条规则或两条都保留，绝不会意外发生）、agent 没有遵守的规则、按规则手册分组的新规则，然后是折叠起来的：已接受规则已经覆盖的建议、可能已过时的规则，以及等待更多提及的建议。如果一条建议只是重复了某条已接受的规则（且那条规则的适用范围至少一样广），它会自动并入那条规则，成为更多原话；被覆盖的其他建议由你逐条或全部合并。待决定的事项超过 10 项时，会每次给出 10 项，最重要的排在前面（先是矛盾，然后是其余的），侧边栏的数字显示这一批还剩多少；*显示全部*会列出所有事项。选中一行即可查看完整内容；在新规则的那一行直接做决定（悬停，或按 A / R；J / K 移动，X 勾选；在建议的规则手册上，A 创建它，R 拒绝它），也可以勾选多条一起接受或拒绝。窗口较窄时，列表和条目会轮流显示。每张卡片都会展示你说过的最直接的那句话。被拒绝的规则不会再被提出；你的编辑也会让它学到东西。这一批不想审阅？收件箱的*帮我决定*按钮可以帮你决定这一次（或以后都帮你决定）。完全不想审阅？把 设置 → 学习 → 审阅建议 设为*帮我决定*（或在引导流程中选择它）：每次学习后，JustLikeMe 会接受学到的规则，把重复的并入已有规则，创建建议的规则手册，为没有被遵守的规则换上更明确的措辞，并应用。互相矛盾和可能过时的规则仍然等你决定；含有链接、命令、设置（环境变量或命令行参数）、凭据路径，或措辞并非来自你自己消息（可能来自 agent 回复或粘贴内容）的建议也一样，所以不是你写的文字不会未经你阅读就进入 agent。每一次都会以*已帮你决定*列在“动态”中，每条规则都可以删除，每次应用都可以撤销。
4. **应用** — 已接受的规则会写入 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 和 `~/.gemini/GEMINI.md` 中一个有清晰标记的区块，每本规则手册都会为它们各自生成一个技能（Codex 的在 `~/.agents/skills`，这是 Codex 现在查找的位置；旧版本留在 `~/.codex/skills` 的链接会被移除）。项目规则写入 `CLAUDE.local.md`；Codex 和 Gemini CLI 没有不提交的项目文件，所以会把它们作为项目区块写进各自的文件；Cursor 自己会读取 `~/.claude/CLAUDE.md` 和 `~/.claude/skills`，每个项目会再得到一个始终生效的 `.cursor/rules/justlikeme.mdc`。GitHub Copilot 得到 `~/.copilot/copilot-instructions.md`（由 Copilot CLI 读取；VS Code 编辑器内的 agent 在开启 `chat.useClaudeMdFile` 时改为读取 `~/.claude/CLAUDE.md`）。OpenCode 在没有自己的 `~/.config/opencode/AGENTS.md` 时会读取 `~/.claude/CLAUDE.md`；JustLikeMe 会保持这样，除非你选择*给 OpenCode 单独的文件*，这会把你在 CLAUDE.md 中写的内容一并带过去。Kilo Code 对 `~/.config/kilo/AGENTS.md` 也是如此；JustLikeMe 从不创建这个文件，只有在你已经有它时才会写入。Cline 会得到一个自己的文件 `~/.cline/rules/justlikeme.md`。Antigravity 读取 `~/.gemini/GEMINI.md`，所以只要 Antigravity 开着，这个区块就会继续写入，即使 Gemini CLI 的开关是关的（不会为它链接 Gemini CLI 的技能）。Copilot、OpenCode、Kilo Code 和 Cursor 会读取 Claude Code 的技能，因此不会再得到自己的副本。限定于某些文件的规则会按各 agent 自己的格式写入：Claude Code 的 `.claude/rules/jlm-*.md`（`paths:`）、Cursor 的 `.cursor/rules/justlikeme-*.mdc`（`globs:`）、Copilot 的 `.instructions.md`（`applyTo:`）；没有这种格式的 agent 会把它写在“When working on …:”标题下。`CLAUDE.local.md` 和我们写的每个项目文件都通过仓库自己的 `.git/info/exclude` 排除在 git 之外，从不改动被跟踪的 `.gitignore`。（在“Agent”页面，Claude Code 和 Codex 共用一个开关——*同时写入每个项目的 CLAUDE.md* / *AGENTS.md*——开启后会把项目规则也写进这两个文件；git 通常会跟踪它们。）只为你电脑上已安装的 agent 写入。“Agent”页面（在侧边栏中）列出所有 agent，旁边是你选中的那个（已安装的排在前面，圆点标出需要你处理的）：它从哪里学习、它从哪些文件读取你的规则（可预览）、还没写给它的规则改动（查看 diff 并只为这个 agent 应用）、任何可一键修复的问题，以及两个开关：从它的会话中学习，和把你的规则写给它（关闭后，下次应用时会移除这些规则）。应用有一个单独的页面：侧边栏中的**应用**，它的数字显示等待写入或移除的规则数（每条这样的规则在规则手册中显示*尚未应用*）；收件箱会显示带*检查并应用*的提醒（一批做完或全部决定后，它是第一个按钮），点开就是这个页面。页面列出将写入的规则以及每条写给哪些 agent（新的、写给 agent 之后改过的，或只是写到新的地方），每条都可以在写入前编辑、暂不发送（留在规则手册里但不写入，直到你重新发送）或删除；还列出将移除的内容及其来自哪些 agent，以及写入的 agent，每个都可以在这里停用。你会先看到 diff，每次以前的应用都会列出它写入和移除的规则，每次应用都可以撤销。如果你在预览和应用之间编辑了某个文件，你的编辑会被保留：我们的区块会按文件当时的样子插入，而被你改过的、整份由我们生成的文件会被跳过。文件一步替换（符号链接的 `~/.claude/CLAUDE.md` 仍然是符号链接），并且同一时间只运行一次应用，无论来自应用还是 `jlm`。
5. **有效果吗？** — 一条规则写给 agent 之后，你再说一遍就意味着 agent 没有遵守它。如果一条规则应用之后，你又在两个或更多新开始的 agent 会话中（在它适用的项目里）说了它，它就会以*未被遵守*出现在收件箱中，附上原话和模型建议的更明确措辞（在学习时针对每种措辞询问一次）。你可以用这个措辞、改成红线、编辑它，或继续观察。改写规则、改变类型或撤销应用都会重新计数。
6. **清理** — 限定于某些项目或某个平台的规则，如果你 90 天没在那里工作过（或它的项目文件夹已不在），这段时间也没人说过它，就会显示为*可能已过时*：删除它，或再保留 90 天。适用于所有项目的规则，只有在连续 120 天没人说过它之后（从你接受它时开始计算）才会被提示，而且只是提醒你检查，并不建议删除：agent 一直遵守的规则，你很少会再重复。

设置 → 学习 中还可以设置每月学习预算、读取历史所用的模型、未决定的建议在收件箱中保留多久（默认 30 天），以及动态保留多久（默认 90 天；本月的总会保留）。

规则手册是 `~/.justlikeme/playbooks/` 中的普通 Markdown。你可以手动编辑；没有 JustLikeMe 它们也照样能用。在“规则手册”页面，“新建规则手册”可以添加你自己的，“编辑规则手册”可以重命名、说明哪些规则放在这里（学习据此归类建议），以及 agent 在什么时候使用它（技能据此被找到的那一行）。每个分区（红线、规则、流程、环境设置）都有“编辑全部”：以文本和适用范围逐行编辑其中的规则，可以添加、移除或（流程）重新排序，每条保留规则的历史都会替你维护（被移除的规则算作删除：不会再被建议）；“以文本形式编辑整个文件”用于写你自己的笔记和分区。任何规则手册都可以删除，其中的规则会移到你选的规则手册，只有“工作方式”除外：它收纳其他地方都不合适的规则，可以重命名。旧版本中被合并的规则手册（“测试 — iOS”和“测试 — Android”并入“测试 — 移动端”，“文档”并入“写作与文档”）会在首次启动时迁移，它们的文件以 `*.md.merged-*` 留在其他文件旁边；下次应用时会替换它们的技能。

## 命令行

```
jlm ui                 在浏览器中打开应用（需要时会启动后台服务）
jlm daemon             在前台运行后台服务
jlm status             学到了什么，以及后台服务是否在运行
jlm doctor             检查你的 agent（Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity）和 GitHub CLI
jlm learn              立即读取新会话并从中学习（使用你的 agent，相当于应用中的“立即运行”）
jlm apply --dry-run    显示将要写给 agent 的内容
jlm apply              写入（会打印一个 id，供 `jlm undo <id>` 使用）
jlm undo <id>          撤销一次应用
jlm upgrade            将 jlm 及其网页界面升级到最新版本，桌面应用打开时也一并升级（--check 只检查）
jlm uninstall          移除 JustLikeMe 写入的所有内容，取消登录时打开，删除 ~/.justlikeme
jlm uninstall --keep-data   同上，但保留 ~/.justlikeme（规则、规则手册、历史记录）
```

除 `daemon` 外，每个命令都支持 `--json`（输出机器可读的结果）；所有命令都支持 `-h` / `--help`。不带 id 的 `jlm undo` 会列出最近的应用记录；`jlm uninstall` 在终端中会先询问（`--yes` 跳过；脚本中必须加上）。

当应用或 `jlm daemon` 在运行时，`jlm apply` 和 `jlm undo` 会通过它执行。`jlm uninstall` 需要先退出它。它会移除每次应用记录下的所有区块、规则文件、项目文件、技能链接和忽略条目（以及按当前规则会写入的、属于我们的任何内容），但只在我们的标记仍然存在的地方：你之后已改为自己维护的文件会被列为保留，不会被动。在 macOS 和 Linux 上，它会移除应用的登录项；在 Windows 上，它会告诉你去哪里关闭。然后它会打印移除了什么、保留了什么，应用本身则由你拖到废纸篓。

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
