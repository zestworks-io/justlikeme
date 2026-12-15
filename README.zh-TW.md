<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
讓你的 agent 像你一樣工作。<br>它學會你一再對程式設計 agent 強調的標準，並把它們寫到每個 agent 都會讀取的地方。
</h3>

<p align="center">
  <a href="LICENSE"><img alt="授權：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="版本" src="https://img.shields.io/badge/version-0.2.0-informational"></a>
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

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe 的收件匣：依規則手冊分組的建議規則，例如標為紅線的「Never push to main directly」；右側是所選建議引用的開發者原話，以及「接受」「編輯」「拒絕」按鈕。" src=".github/assets/inbox-light.png" width="800">
</picture>
<br><sub>示範資料為虛構：<code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> 會用它啟動應用程式。</sub>
</p>


## 快速開始

```
npm install -g justlikeme   # 或從 Releases 下載桌面應用程式（見「安裝」）
jlm doctor                  # 檢查你的 agent 和 gh，並告訴你要安裝或登入什麼
jlm ui                      # 開啟應用程式：先進行初始設定，接著執行第一次學習
```

在收件匣中審查建議，然後套用（也可以先用 `jlm apply --dry-run` 查看 diff，用 `jlm apply` 寫入，用 `jlm undo <id>` 復原）。

## 隱私

- **它讀取什麼：** 你的 Claude Code 工作階段（`~/.claude/projects`，Claude 桌面應用程式的 Code 分頁和 VS Code 擴充功能的工作階段也存在這裡）、Claude 桌面應用程式的 Cowork 工作階段（`~/Library/Application Support/Claude/local-agent-mode-sessions`）、來自命令列和 IDE 擴充功能的 Codex 工作階段（`~/.codex/sessions` 和 `archived_sessions`）、Gemini CLI 工作階段（`~/.gemini/tmp`）、Cursor agent 對話記錄（`~/.cursor/projects/*/agent-transcripts`；Cursor 沒有公開這種格式的文件，因此只能盡力讀取）、GitHub Copilot 工作階段（Copilot CLI 和 VS Code 的 Copilot agent 位於 `~/.copilot/session-state`，VS Code 編輯器內的聊天位於其 `workspaceStorage/*/chatSessions`）、OpenCode 工作階段（`~/.local/share/opencode/opencode.db`，唯讀）、來自其命令列、VS Code 和 JetBrains 擴充功能的 Kilo Code 工作階段（`~/.local/share/kilo/kilo.db`，唯讀）、來自其 VS Code 擴充功能、命令列和 JetBrains 外掛程式的 Cline 工作階段（`~/.cline/data/sessions`，以及 Cline 4 之前的任務，位於 VS Code 的 `globalStorage/saoudrizwan.claude-dev/tasks`）、Antigravity 對話（`agy` 命令列和桌面應用程式的對話記錄，位於 `~/.gemini/antigravity-cli/brain` 和 `~/.gemini/antigravity/brain`；Antigravity 沒有公開這種格式的文件，因此只能盡力讀取），以及你在 GitHub 上寫的 pull request 審查留言（透過你自己的 `gh` 登入）。在工作階段執行過的每個專案中，它會讀取 `.git`（以得知是哪個儲存庫）、檔名和 `package.json` 這類建置設定檔（以得知專案用什麼建置）；絕不讀取你的原始碼或提交歷史。從 agent 工作階段中，它還會記下你每則訊息前後 agent 編輯過的檔案**路徑**（絕不讀取檔案內容），這樣針對程式碼庫某一部分的規則就能只限於那一部分。
- **它傳送什麼、傳到哪裡：** 你自己訊息的簡短片段，經過遮蔽後，透過**你自己的** `claude`、`codex` 或 `gemini` 命令列傳送——和你平常的工作階段一樣。API 金鑰、權杖、私密金鑰、電子郵件地址和電話號碼會先被移除，模型回傳的內容也會再過濾一次。
- **它把資料存在哪裡：** 一切都保存在 `~/.justlikeme`（Windows 上為 `%APPDATA%\JustLikeMe`），只有你自己能讀取。沒有 JustLikeMe 伺服器，也沒有遙測。
- **其他網路連線：** `gh` 會呼叫 GitHub 的 API（僅在開啟從審查留言學習時），桌面應用程式啟動時會檢查 GitHub Releases 是否有新版本。更新會先下載並驗證，但只有在你選擇*重新啟動以安裝*時才會安裝。設定 → 關於中的*檢查更新*只在你點選時向 npm 查詢最新版本號。完整清單請見 [PRIVACY.md](PRIVACY.md)。
- **它絕不做的事：** 在任何地方發文、修改你的程式碼、提交、推送或合併。透過 Claude Code 或 Gemini CLI 學習時不帶任何工具：只輸入文字，只輸出文字。Codex 無法關閉工具，因此在唯讀沙箱中執行：它能讀取檔案，但不能寫入檔案或存取網路。

## 安裝

你需要安裝並登入 **Claude Code**、**Codex** 或 **Gemini CLI**：學習會透過你在 設定 → 學習 中選擇的那一個執行（首次啟動時會選第一個可用的）。Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 的工作階段也會被讀取，並同樣會收到你的規則，但無法用來執行學習。GitHub CLI（`gh`）為選用，用於從你的審查留言中學習。

| 平台 | 下載 | 備註 |
|---|---|---|
| macOS（Apple Silicon / Intel） | 從 [Releases](https://github.com/zestworks-io/justlikeme/releases) 下載 `.dmg` | 尚未經過 Apple 簽署：第一次開啟時選擇 **強制打開**（見下文） |
| Windows 10+ | 從 Releases 下載 `.msi` 或 `.exe` | 早期版本未簽署：在 SmartScreen 提示中選擇 **其他資訊 → 仍要執行** |
| Linux | 從 Releases 下載 `.AppImage`、`.deb` 或 `.rpm` | |
| 命令列（任何作業系統） | `npm install -g justlikeme` | 需要 Node.js 22.13 或更新版本 |

**第一次開啟 macOS 應用程式。** 它尚未經過 Apple 簽署，所以 macOS 會提示*無法驗證* JustLikeMe。點選 **完成**，開啟「系統設定 → 隱私權與安全性」，捲動到 JustLikeMe 已被阻擋的訊息，選擇 **強制打開** 並確認。只需要做一次（也可以在終端機執行 `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app`）。由於沒有簽署，更新後 macOS 可能會再次詢問能否存取你的桌面、文件等檔案夾；如果開關已開啟但檔案夾仍被阻擋，請在「隱私權與安全性 → 檔案與檔案夾」中先關閉再重新開啟。

應用程式首次啟動時會檢查 `claude`、`codex`、`gemini` 和 `gh`，並為缺少的工具顯示安裝或登入指令。

JustLikeMe 啟動 Claude Code 時會加上 `--setting-sources ""`，因此它的執行不會載入你的任何 Claude Code 設定檔（hooks、權限）。這也表示只在設定檔中設定的登入方式——`apiKeyHelper`，或在 `~/.claude/settings.json` 的 `env` 中設定的 Amazon Bedrock / Google Vertex AI——不會被 JustLikeMe 的執行使用：請用 `claude auth login` 登入，或在 JustLikeMe 啟動的環境中設定這些環境變數。如果你的設定使用了其中一種，`jlm doctor` 會發出警告。

Gemini CLI 無法略過它的設定，也無法不儲存聊天，所以透過它學習的方式有所不同：每次呼叫都在 JustLikeMe 自己的資料夾（`~/.justlikeme/gemini/runs`）中執行，使用一條 Admin 層級的政策隱藏所有工具（包括 MCP 工具），且不載入任何擴充功能或 MCP 伺服器；Gemini CLI 為該次呼叫儲存的聊天會在之後刪除，JustLikeMe 也絕不會把它當成你說的話讀回來。你的 Gemini CLI hooks 仍會執行，你的 `~/.gemini/GEMINI.md` 也會被它讀取。當 Gemini CLI 的設定中指定了驗證方式（首次互動執行時會設定），或設定了 `GEMINI_API_KEY`（或它的其他驗證變數）時，就視為已登入。

## 運作方式

1. **讀取** — 每 10 分鐘讀取一次新的 Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline 和 Antigravity 工作階段。只有你自己輸入的訊息才算數；agent 的回覆只用來理解你在糾正什麼。你可以在「工作階段」頁面排除一個專案（整個儲存庫，連同它的 GitHub 審查留言）或單一工作階段：在那裡說過的話會被遺忘，被排除的專案也不會被寫入任何規則。
2. **提煉** — 預設每 4 小時一次（設定 → 學習 → *學習間隔*：1、2、4、6 或 12 小時，或每天一次；*立即執行* 則隨時可用），你說的話會被歸類，整理成規則手冊的候選規則。每個人一開始都有同一套內建規則手冊，依開發者一天的工作順序排列：設計與使用者體驗、AI 功能、測試（行動裝置、網頁、後端）、寫作與文件、發布、審查與稽核，以及工作方式。這套規則手冊會隨你的工作方式擴充。「測試 — 行動裝置」同時涵蓋 iOS 和 Android；只針對單一平台的規則會限定在該平台，只寫入你的 iOS（或 Android）專案。第一次學習結束後，初始設定會顯示「你的規則手冊」：根據你說過的所有內容建議的規則手冊，再加上其他內建規則手冊（除了一律保留的「工作方式」）——如果為它們找到了內容，或你的專案與它們相關，就會被勾選；在審查之前可以保留、重新命名或取消勾選。之後，當幾條規則主題相同、卻沒有規則手冊涵蓋時（堆在「工作方式」裡，或在某本已經變得太廣泛的規則手冊裡），學習會在收件匣中建議一本新的規則手冊——建立它（可以重新命名），這些規則就會移進去；或選擇「不用了」，它就不會再被建議。每條規則都有類型（規則、流程、環境設定、紅線）、適用範圍（所有專案、某個平台或單一專案），還可以選擇性地指定它針對的檔案（「僅在處理這些檔案時」`packages/ui/**` 或 `**/*.test.ts`，會根據你說這句話時 agent 正在編輯的檔案來建議），以及支持它的原話。
3. **審查** — 在收件匣中接受、編輯、調整適用範圍或拒絕每條候選規則。只會建議你自己的工作標準：產品決策（某個應用程式提供什麼、定價、畫面）會被排除。彼此重疊的建議會合併成一條簡短的規則，所以你不會把同一件事審查兩次。只說過三次或更少的話會等到你說第四次（紅線除外；需要的次數可在設定 → 學習中修改）。收件匣就像電子郵件收件匣，分組清單旁邊是所選的項目：建議的規則手冊、和你已接受的規則矛盾的建議（你可以取代那條規則或兩條都保留，絕不會意外發生）、agent 沒有遵守的規則、依規則手冊分組的新規則，接著是收合起來的：已接受規則已經涵蓋的建議、可能已過時的規則，以及等待更多提及的建議。只是重述某條已接受規則（且適用範圍至少一樣廣）的建議，會自動以更多原話的形式併入那條規則；它涵蓋的其他建議則由你逐條或一次全部合併。待決定的項目超過 10 項時，會一次給你 10 項，最重要的排在前面（先是矛盾，再是其他），側邊欄的徽章會顯示這一批還剩多少；*顯示全部* 會列出所有項目。選取一列即可查看完整內容；直接在新規則那一列做決定（滑鼠移過去，或按 A / R；J / K 移動，X 勾選；在建議的規則手冊上，A 是建立，R 是婉拒），也可以勾選多條一起接受或拒絕。視窗較窄時，清單和項目會輪流顯示。每張卡片都會呈現你說過最直接的那句話。被拒絕的規則不會再被提出；你的編輯也會讓它學到東西。這一批不想審查？收件匣的*幫我決定*按鈕可以幫你決定這一次（或以後都幫你決定）。完全不想審查？把 設定 → 學習 → 審查建議 設為*幫我決定*（或在初始設定時選擇它）：每次學習後，JustLikeMe 會接受學到的規則、把重複的併入你現有的規則、建立建議的規則手冊、為未被遵守的規則換上更明確的措辭，然後套用。互相矛盾和可能已過時的規則仍然會等你決定；含有連結、指令、設定（環境變數或命令列參數）、憑證路徑，或措辭並非來自你自己訊息（可能來自 agent 回覆或貼上的內容）的建議也一樣，所以不是你寫的文字不會未經你閱讀就進入 agent。每一次都會以*已幫你決定*列在「動態」中，每條規則都可以刪除，每次套用都可以復原。
4. **套用** — 已接受的規則會寫入 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 和 `~/.gemini/GEMINI.md` 中一個標記清楚的區塊，每本規則手冊也會為它們各自成為一個技能（Codex 的在 `~/.agents/skills`，這是 Codex 現在查找的位置；舊版本留在 `~/.codex/skills` 的連結會被移除）。專案規則會寫入 `CLAUDE.local.md`；Codex 和 Gemini CLI 沒有不提交的專案檔案，所以會以專案區塊的形式寫進它們各自的檔案；Cursor 本身會讀取 `~/.claude/CLAUDE.md` 和 `~/.claude/skills`，每個專案會再得到一個一律套用的 `.cursor/rules/justlikeme.mdc`。GitHub Copilot 會得到 `~/.copilot/copilot-instructions.md`（由 Copilot CLI 讀取；VS Code 編輯器內的 agent 在開啟 `chat.useClaudeMdFile` 時改為讀取 `~/.claude/CLAUDE.md`）。OpenCode 在沒有自己的 `~/.config/opencode/AGENTS.md` 時會讀取 `~/.claude/CLAUDE.md`；JustLikeMe 會維持這樣，除非你選擇*給 OpenCode 專屬的檔案*，這會把你在 CLAUDE.md 中寫的內容一併帶過去。Kilo Code 對 `~/.config/kilo/AGENTS.md` 也是如此；JustLikeMe 絕不建立這個檔案，只有在你已經有它時才會寫入。Cline 會得到一個專屬的檔案 `~/.cline/rules/justlikeme.md`。Antigravity 會讀取 `~/.gemini/GEMINI.md`，所以只要 Antigravity 開著，這個區塊就會繼續寫入，即使 Gemini CLI 的開關是關的（不會為它連結 Gemini CLI 的技能）。Copilot、OpenCode、Kilo Code 和 Cursor 會讀取 Claude Code 的技能，因此不會另外得到自己的副本。限定於某些檔案的規則會以各 agent 自己的格式寫入：Claude Code 的 `.claude/rules/jlm-*.md`（`paths:`）、Cursor 的 `.cursor/rules/justlikeme-*.mdc`（`globs:`）、Copilot 的 `.instructions.md`（`applyTo:`）；沒有這種格式的 agent 會把它寫在「When working on …:」標題下。`CLAUDE.local.md` 和我們寫的每個專案檔案都透過儲存庫自己的 `.git/info/exclude` 排除在 git 之外，絕不更動受追蹤的 `.gitignore`。（在「Agent」頁面上，Claude Code 和 Codex 共用一個開關——*同時寫入各專案的 CLAUDE.md* / *AGENTS.md*——開啟後會把專案規則也寫進這兩個檔案；git 通常會追蹤它們。）只會為你電腦上已安裝的 agent 寫入。「Agent」頁面（在側邊欄中）會列出所有 agent，旁邊是你選取的那一個（已安裝的排在前面，圓點標示需要你處理的）：它從哪裡學習、它從哪些檔案讀取你的規則（可預覽）、尚未寫給它的規則變更（查看 diff 並只為這個 agent 套用）、任何可一鍵修正的問題，以及兩個開關：從它的工作階段學習，以及把你的規則寫給它（關閉後，下次套用時會移除這些規則）。套用有一個獨立的頁面：側邊欄中的**套用**，它的數字顯示等待寫入或移除的規則數（每條這樣的規則在規則手冊中顯示*尚未套用*）；收件匣會顯示帶*檢查並套用*的提醒（一批做完或全部決定後，它是第一個按鈕），點開就是這個頁面。頁面列出將寫入的規則以及每條寫給哪些 agent（新的、寫給 agent 之後改過的，或只是寫到新的地方），每條都可以在寫入前編輯、暫不傳送（留在規則手冊裡但不寫入，直到你重新傳送）或刪除；還列出將移除的內容及其來自哪些 agent，以及寫入的 agent，每個都可以在這裡停用。你會先看到 diff，每次以前的套用都會列出它寫入和移除的規則，每次套用都可以復原。如果你在預覽和套用之間編輯了某個檔案，你的編輯會被保留：我們的區塊會依檔案當時的內容插入，而整份由我們產生、但被你改過的檔案會被略過。檔案會一次完整取代（以符號連結指向的 `~/.claude/CLAUDE.md` 仍維持為符號連結），而且同一時間只會執行一次套用，無論來自應用程式還是 `jlm`。
5. **有效嗎？** — 一條規則寫給 agent 之後，你再說一遍就代表 agent 沒有遵守它。如果在規則套用後才開始的 agent 工作階段中，有兩個以上你又說了它（在它適用的專案裡），它就會以*未被遵守*出現在收件匣中，附上原話和模型建議的更明確措辭（在學習期間針對每種措辭詢問一次）。你可以使用該措辭、改成紅線、編輯它，或繼續觀察。改寫規則、變更其類型或復原套用都會重新計算。
6. **清理** — 限定於某些專案或某個平台的規則，如果你 90 天沒在那裡工作過（或它的專案資料夾已不存在），這段期間也沒有人說過它，就會顯示為*可能已過時*：移除它，或再保留 90 天。適用於所有專案的規則要在 120 天沒有人提到之後（從你接受它的時候算起）才會提示，而且只是請你確認，不是建議移除：agent 一直遵守的規則，你本來就很少會再提起。

設定 → 學習 中還有：每月學習預算、讀取歷史記錄所用的模型、未決定的建議在收件匣中保留多久（預設 30 天），以及「動態」保留多久（預設 90 天；本月的記錄一律保留）。

規則手冊是 `~/.justlikeme/playbooks/` 中的一般 Markdown。你可以手動編輯；沒有 JustLikeMe 它們也照樣能用。在「規則手冊」頁面上，「新增規則手冊」可以加入你自己的，「編輯規則手冊」可以重新命名、說明哪些規則屬於這裡（學習會據此歸類建議），以及 agent 什麼時候該使用它（技能據以被找到的那一行）。每個區段（紅線、規則、流程、環境設定）都有「全部編輯」：以文字和適用範圍逐列編輯其中的規則，可以新增、移除或（流程）重新排序，保留下來的每條規則，其歷史都會自動幫你維護（被移除的規則算作刪除：不會再被建議）；「以文字編輯整個檔案」則用於你自己的筆記和區段。任何規則手冊都可以刪除，其中的規則會移到你選的規則手冊，只有「工作方式」例外：它收納其他地方都不適合的規則，可以重新命名。舊版本中被合併的規則手冊（「測試 — iOS」和「測試 — Android」併入「測試 — 行動裝置」，「文件」併入「寫作與文件」）會在首次啟動時移轉，它們的檔案以 `*.md.merged-*` 留在其他檔案旁邊；下次套用時會取代它們的技能。

## 命令列

```
jlm ui                 在瀏覽器中開啟應用程式（需要時會啟動背景服務）
jlm daemon             在前景執行背景服務
jlm status             學到了什麼，以及背景服務是否正在執行
jlm doctor             檢查你的 agent（Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity）和 GitHub CLI
jlm learn              立即讀取新的工作階段並從中學習（使用你的 agent，相當於應用程式中的「立即執行」）
jlm apply --dry-run    顯示將寫給 agent 的內容
jlm apply              寫入（會印出一個 id，供 `jlm undo <id>` 使用）
jlm undo <id>          復原一次套用
jlm upgrade            將 jlm 及其網頁介面升級到最新版本，桌面應用程式開啟時也一併升級（--check 只檢查）
jlm uninstall          移除 JustLikeMe 寫入的所有內容，取消登入時開啟，刪除 ~/.justlikeme
jlm uninstall --keep-data   同上，但保留 ~/.justlikeme（規則、規則手冊、歷史記錄）
```

除了 `daemon` 之外，每個指令都支援 `--json`（輸出機器可讀的格式）；所有指令都支援 `-h` / `--help`。不帶 id 的 `jlm undo` 會列出最近的套用記錄；`jlm uninstall` 在終端機中會先詢問（`--yes` 略過；指令碼中必須加上）。

應用程式或 `jlm daemon` 執行時，`jlm apply` 和 `jlm undo` 會透過它進行。`jlm uninstall` 需要先結束它。它會移除每次套用記錄下的所有區塊、規則檔案、專案檔案、技能連結和忽略項目（以及依目前規則會寫入、屬於我們的任何內容），但只限於我們的標記仍然存在的地方：你之後已改為自行維護的檔案會被列為保留，不會被更動。在 macOS 和 Linux 上，它會移除應用程式的登入項目；在 Windows 上，它會告訴你到哪裡關閉。接著它會印出移除了什麼、保留了什麼，應用程式本身則由你移到垃圾桶。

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
