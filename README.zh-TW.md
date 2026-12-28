<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
讓你的 agent 像你一樣工作。<br>它學會你一再對程式設計 agent 強調的標準，並把它們寫到每個 agent 都會讀取的地方。
</h3>

<p align="center">
  <a href="LICENSE"><img alt="授權：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="版本" src="https://img.shields.io/badge/version-0.5.0-informational"></a>
  <a href="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS · Windows · Linux" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white">
  <img alt="本機優先" src="https://img.shields.io/badge/data-local--first-success">
  <a href="CONTRIBUTING.md"><img alt="歡迎 PR" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

<p align="center">
| <a href="#快速開始"><b>快速開始</b></a> | <a href="#運作方式"><b>運作方式</b></a> | <a href="#安裝"><b>安裝</b></a> | <a href="#隱私"><b>隱私</b></a> | <a href="#命令列"><b>命令列</b></a> | <a href="docs/user-guide.md"><b>使用者指南（英文）</b></a> | <a href="docs/dev-guide.md"><b>開發者指南（英文）</b></a> | <a href="ARCHITECTURE.md"><b>架構</b></a> | <a href="CONTRIBUTING.md"><b>參與貢獻</b></a> |
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>繁體中文</b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a></p>

JustLikeMe 會讀取你在這台電腦上對 Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 說過的話，找出你一再重複的指示——怎麼測試、怎麼發布、審查時看什麼、怎麼寫作——並把它們整理成由你核准的規則。它會把這些規則寫入 `CLAUDE.md`、`AGENTS.md` 和 agent 的技能（skill），讓你已經在用的 agent 照你的方式工作。

每條規則都會顯示它出自你的哪些原話。在你接受之前，任何內容都不會成為規則。JustLikeMe 從不以你的名義行事：它只讀取、建議，並寫入你核准的 Markdown。

> **簡單來說：** 你總是對程式設計 agent 重複說同樣的話。JustLikeMe 會注意到這些習慣，把它們草擬成規則，在你核准後寫到你使用的每個 agent 都會讀取的地方。它在你的電腦上執行，透過你已經登入的 agent 命令列工具運作。

**隱私優先：** 沒有 JustLikeMe 伺服器，也沒有遙測。學習時，它只把你自己訊息的簡短摘錄（已移除金鑰等敏感資訊）傳送給你自己的 agent 命令列工具背後的模型，不會傳到別處。[它讀取和傳送什麼](#隱私)。

<p align="center">
  <img alt="27 秒認識 JustLikeMe：開發者在三個專案裡四次要求 agent 執行測試；收件匣據此建議一條規則，並附上這四句原話；接受、查看 diff、套用之後，CLAUDE.md、AGENTS.md、GEMINI.md 和 Copilot 的指示檔都寫入了同一行。" src=".github/assets/demo.gif" width="800">
<br><sub>示範資料為虛構：<code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> 會用它啟動應用程式。</sub>
</p>

## 快速開始

```
npm install -g justlikeme   # 或從 Releases 下載桌面應用程式（見「安裝」）
jlm doctor                  # 檢查你的 agent 和 gh，並告訴你要安裝或登入什麼
jlm ui                      # 開啟應用程式：先進行初始設定，接著執行第一次學習
```

在收件匣（或終端機裡的 `jlm review`）中審查建議，然後套用（也可以先用 `jlm apply --dry-run` 查看 diff，用 `jlm apply` 寫入，用 `jlm undo <id>` 復原）。

## 隱私

- **它讀取什麼：** 你的 Claude Code 工作階段（`~/.claude/projects`，Claude 桌面應用程式的 Code 分頁和 VS Code 擴充功能的工作階段也存在這裡）、Claude 桌面應用程式的 Cowork 工作階段（`~/Library/Application Support/Claude/local-agent-mode-sessions`）、來自命令列和 IDE 擴充功能的 Codex 工作階段（`~/.codex/sessions` 和 `archived_sessions`）、Gemini CLI 工作階段（`~/.gemini/tmp`）、Cursor agent 對話記錄（`~/.cursor/projects/*/agent-transcripts`；Cursor 沒有公開這種格式的文件，因此只能盡力讀取）、GitHub Copilot 工作階段（Copilot CLI 和 VS Code 的 Copilot agent 位於 `~/.copilot/session-state`，VS Code 編輯器內的聊天位於其 `workspaceStorage/*/chatSessions`）、OpenCode 工作階段（`~/.local/share/opencode/opencode.db`，唯讀）、來自其命令列、VS Code 和 JetBrains 擴充功能的 Kilo Code 工作階段（`~/.local/share/kilo/kilo.db`，唯讀）、來自其 VS Code 擴充功能、命令列和 JetBrains 外掛程式的 Cline 工作階段（`~/.cline/data/sessions`，以及 Cline 4 之前的任務，位於 VS Code 的 `globalStorage/saoudrizwan.claude-dev/tasks`）、Antigravity 對話（`agy` 命令列和桌面應用程式的對話記錄，位於 `~/.gemini/antigravity-cli/brain` 和 `~/.gemini/antigravity/brain`；Antigravity 沒有公開這種格式的文件，因此只能盡力讀取），以及你在 GitHub 上寫的 pull request 審查留言（透過你自己的 `gh` 登入）。在工作階段執行過的每個專案中，它會讀取 `.git`（以得知是哪個儲存庫）、檔名和 `package.json` 這類建置設定檔（以得知專案用什麼建置）；絕不讀取你的原始碼或提交歷史。從 agent 工作階段中，它還會記下你每則訊息前後 agent 編輯過的檔案**路徑**（絕不讀取檔案內容），這樣針對程式碼庫某一部分的規則就能只限於那一部分。
- **它傳送什麼、傳到哪裡：** 你自己訊息的簡短片段，經過遮蔽後，透過**你自己的** `claude`、`codex` 或 `gemini` 命令列傳送——和你平常的工作階段一樣。API 金鑰、權杖、私密金鑰、電子郵件地址和電話號碼會先被移除，模型回傳的內容也會再過濾一次。
- **它把資料存在哪裡：** 一切都保存在 `~/.justlikeme`（Windows 上為 `%APPDATA%\JustLikeMe`），只有你自己能讀取。沒有 JustLikeMe 伺服器，也沒有遙測。
- **其他網路連線：** `gh` 會呼叫 GitHub 的 API（僅在開啟從審查留言學習時），桌面應用程式啟動時以及每天一次（可關閉）會檢查 GitHub Releases 是否有新版本。更新會先下載並驗證，但只有在你選擇*重新啟動以安裝*時才會安裝。設定 → 關於中的*檢查更新*只在你點選時向 npm 查詢最新版本號。完整清單請見 [PRIVACY.md](PRIVACY.md)。
- **它絕不做的事：** 在任何地方發文、修改你的程式碼、提交、推送或合併。透過 Claude Code 或 Gemini CLI 學習時不帶任何工具：只輸入文字，只輸出文字。Codex 無法關閉工具，因此在唯讀沙箱中執行：它能讀取檔案，但不能寫入檔案或存取網路。

## 安裝

你需要安裝並登入 **Claude Code**、**Codex** 或 **Gemini CLI**：學習會透過你在 設定 → 學習 中選擇的那一個執行（首次啟動時會選第一個可用的）。Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 的工作階段也會被讀取，並同樣會收到你的規則，但無法用來執行學習。GitHub CLI（`gh`）為選用，用於從你的審查留言中學習。

| 平台 | 下載 | 備註 |
|---|---|---|
| 命令列（任何作業系統） | `npm install -g justlikeme` | 需要 Node.js 22.13 或更新版本 |
| macOS（Apple Silicon / Intel） | 從 [Releases](https://github.com/zestworks-io/justlikeme/releases) 下載 `.dmg` | 尚未經過 Apple 簽署：第一次開啟時選擇 **強制打開**（見下文） |
| Windows 10+ | 從 Releases 下載 `.msi` 或 `.exe` | 早期版本未簽署：在 SmartScreen 提示中選擇 **其他資訊 → 仍要執行** |
| Linux | 從 Releases 下載 `.AppImage`、`.deb` 或 `.rpm` | |

**第一次開啟 macOS 應用程式。** 它尚未經過 Apple 簽署，所以 macOS 會提示*無法驗證* JustLikeMe。點選 **完成**，開啟「系統設定 → 隱私權與安全性」，捲動到 JustLikeMe 已被阻擋的訊息，選擇 **強制打開** 並確認。只需要做一次（也可以在終端機執行 `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app`）。由於沒有簽署，更新後 macOS 可能會再次詢問能否存取你的桌面、文件等檔案夾；如果開關已開啟但檔案夾仍被阻擋，請在「隱私權與安全性 → 檔案與檔案夾」中先關閉再重新開啟。

應用程式首次啟動時會檢查 `claude`、`codex`、`gemini` 和 `gh`，並為缺少的工具顯示安裝或登入指令。

JustLikeMe 啟動 Claude Code 時會加上 `--setting-sources ""`，因此它的執行不會載入你的任何 Claude Code 設定檔（hooks、權限）。這也表示只在設定檔中設定的登入方式——`apiKeyHelper`，或在 `~/.claude/settings.json` 的 `env` 中設定的 Amazon Bedrock / Google Vertex AI——不會被 JustLikeMe 的執行使用：請用 `claude auth login` 登入，或在 JustLikeMe 啟動的環境中設定這些環境變數。如果你的設定使用了其中一種，`jlm doctor` 會發出警告。

Gemini CLI 無法略過它的設定，也無法不儲存聊天，所以透過它學習的方式有所不同：每次呼叫都在 JustLikeMe 自己的資料夾（`~/.justlikeme/gemini/runs`）中執行，使用一條 Admin 層級的政策隱藏所有工具（包括 MCP 工具），且不載入任何擴充功能或 MCP 伺服器；Gemini CLI 為該次呼叫儲存的聊天會在之後刪除，JustLikeMe 也絕不會把它當成你說的話讀回來。你的 Gemini CLI hooks 仍會執行，你的 `~/.gemini/GEMINI.md` 也會被它讀取。當 Gemini CLI 的設定中指定了驗證方式（首次互動執行時會設定），或設定了 `GEMINI_API_KEY`（或它的其他驗證變數）時，就視為已登入。

## 運作方式

1. **讀取：** 每 10 分鐘讀取一次你在各個 agent 工作階段中親手輸入的訊息（也可以包括你的 GitHub 審查留言）。
2. **提煉：** 每 4 小時，把你反覆說的話整理成建議規則，每條都附上你的原話。預設說過 4 次才會建議；紅線（agent 絕不能做的事）會立即建議。
3. **審閱：** 在收件匣中逐條接受、編輯或拒絕。被拒絕的規則不會再次建議。
4. **套用：** 先查看 diff，再把規則寫入每個 agent 自己檔案中帶標記的區段，以及技能（skill）。你自己寫的內容不會被更動，每次套用都可以復原。
5. **檢查：** 如果規則套用後你又在兩個或更多工作階段中重複了它，它會被標為「未被遵守」，並提供更強硬的措辭。

規則可以適用於所有專案、某個平台、某個專案或特定檔案。[運作方式詳解（英文）](docs/how-it-works.md)列出了每個步驟和每個 agent 得到的具體檔案；[使用者指南（英文）](docs/user-guide.md)帶你逐頁了解應用程式。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe 的收件匣：依規則手冊分組的建議規則，例如標為紅線的「Never push to main directly」；右側是所選建議引用的開發者原話，以及「接受」「編輯」「拒絕」按鈕。" src=".github/assets/inbox-light.png" width="800">
</picture>
</p>

## 與同類工具的比較

其他工具也在解決同樣的問題，其中某一個可能更適合你：

| | 從哪裡學習 | 寫到哪裡 | 適合你，如果 |
|---|---|---|---|
| **JustLikeMe** | 九種 agent 的工作階段，以及你的 GitHub 審查留言 | 每個 agent 自己的規則檔，以及技能 | 你使用不只一個 agent，想在應用程式裡審閱規則，並想知道哪些規則沒有被遵守 |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | Claude Code，輸入時即時捕捉或讀取過往工作階段 | `CLAUDE.md`、`AGENTS.md`、技能檔 | 你主要使用 Claude Code，希望在工作階段中直接捕捉糾正 |
| [context-autopilot](https://www.npmjs.com/package/context-autopilot) | Claude Code 和 Cursor 的工作階段 | `CLAUDE.md`、`AGENTS.md` | 你想要一個同樣會顯示原話的小型命令列工具或 MCP 伺服器，或者用 CI 檢查過時的上下文檔案 |
| [claude-doctor](https://github.com/millionco/claude-doctor) | Claude Code 的工作階段 | 輸出規則，由你自己貼上 | 你想快速診斷工作階段的情況 |

<sub>依據各專案自己的文件，2026 年 12 月。有誤或已過時？請提交 issue。</sub>

## 命令列

```
jlm ui                 在瀏覽器中開啟應用程式（需要時會啟動背景服務）
jlm daemon             在前景執行背景服務
jlm status             學到了什麼，以及背景服務是否正在執行
jlm doctor             檢查你的 agent（Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity）和 GitHub CLI
jlm learn              立即讀取新的工作階段並從中學習（使用你的 agent，相當於應用程式中的「立即執行」）
jlm review             逐條處理等你決定的建議：接受、編輯、暫不處理或拒絕，每條按一個鍵
jlm review list        列出這些建議及其 id（用 jlm review accept|skip|reject <id> 處理單條）
jlm rules              已接受的規則：開啟一條來編輯、暫緩、送出、改變適用範圍或刪除（--here：只看此資料夾的）
jlm add "<規則>"       新增一條你自己的規則，立即接受（未提供時會詢問 playbook 和類型）
jlm config             設定：選擇一項來修改（或 config list、get <設定>、set <設定> <值>）
jlm apply --dry-run    顯示將寫給 agent 的內容
jlm apply              寫入（會印出一個 id，供 `jlm undo <id>` 使用）
jlm undo <id>          復原一次套用
jlm export [playbook]  把 playbook 存成檔案，送給別人或帶到另一台電腦
jlm import <file>      把匯出的 playbook 中的規則放進收件匣，由你決定是否接受
jlm upgrade            將 jlm 及其網頁介面升級到最新版本，桌面應用程式開啟時也一併升級（--check 只檢查）
jlm uninstall          移除 JustLikeMe 寫入的所有內容，取消登入時開啟，刪除 ~/.justlikeme
jlm uninstall --keep-data   同上，但保留 ~/.justlikeme（規則、規則手冊、歷史記錄）
```

除了 `daemon` 之外，每個指令都支援 `--json`（輸出機器可讀的格式）；所有指令都支援 `-h` / `--help`，顯示該指令的用法、選項和按鍵。不帶 id 的 `jlm undo` 會列出最近的套用記錄；`jlm uninstall` 在終端機中會先詢問（`--yes` 略過；指令碼中必須加上）。

應用程式的「規則手冊」頁面也能做到：單一手冊的 **匯出…**、「全部」中的 **匯出全部…**，以及可一次選擇多個檔案的 **匯入規則手冊**。

應用程式或 `jlm daemon` 執行時，所有會做出變更的 `jlm` 命令都會透過它進行。`jlm uninstall` 需要先結束它。它會移除每次套用記錄下的所有區塊、規則檔案、專案檔案、技能連結和忽略項目（以及依目前規則會寫入、屬於我們的任何內容），但只限於我們的標記仍然存在的地方：你之後已改為自行維護的檔案會被列為保留，不會被更動。在 macOS 和 Linux 上，它會移除應用程式的登入項目；在 Windows 上，它會告訴你到哪裡關閉。接著它會印出移除了什麼、保留了什麼，應用程式本身則由你移到垃圾桶。

## 新增 agent

每個 agent 都是 `packages/core/src/agents/descriptors.ts` 中的一個項目：它的主目錄、全域規則檔案、專案規則寫到哪裡、它有自己的技能還是讀取 Claude Code 的、它如何接收限定路徑的規則，以及它的工作階段讀取器。工作階段讀取器位於 `packages/core/src/sources/`：實作 `Source` 介面（`home()`、`files(home)`、`parse(file)`，以及工作階段不是一個檔案對應一個時所需的 `stat(file)`），只回傳使用者輸入的訊息並帶上 `isOriginal: true`（並在這些訊息上透過 `sources/edits.ts` 附上 agent 編輯過的檔案），再在 `packages/core/test/` 中現有測試旁邊加上一個以測試夾具為基礎的測試。

## 開發

```
pnpm install
pnpm -r test                                   # 所有測試
pnpm --filter @justlikeme/ui dev               # 支援熱重載的 UI
pnpm --filter @justlikeme/desktop tauri dev    # 桌面應用程式（需要 Rust）
node apps/desktop/scripts/smoke.mjs            # 桌面冒煙測試
```

工作流程請見 [CONTRIBUTING.md](CONTRIBUTING.md)，各部分如何搭配請見 [ARCHITECTURE.md](ARCHITECTURE.md)。安全性問題回報：[SECURITY.md](SECURITY.md)。

## 授權

MIT © Zestworks。應用程式支援 English、简体中文、繁體中文、日本語、한국어 和 Español（設定 → 一般 → 語言）；規則會保留你撰寫時使用的語言。

JustLikeMe 是獨立專案，與 Anthropic、OpenAI、Google、GitHub、Anysphere（Cursor）、OpenCode 專案、Kilo Code 及 Cline 均無關聯，也未獲其認可。Claude Code、Codex、Gemini CLI、GitHub Copilot、Cursor、OpenCode、Kilo Code、Cline 和 Antigravity 是其各自所有者的商標，此處提及僅為說明 JustLikeMe 支援哪些工具。

建置中包含第三方軟體，並依各自的授權條款使用。`scripts/notices.mjs` 會把它們的聲明以 `THIRD_PARTY_NOTICES.txt` 寫入每個建置：應用程式和 `jlm ui` 會在 設定 → 一般 → 開放原始碼授權 中顯示。
