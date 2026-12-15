<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
エージェントが、あなたと同じように働く。<br>コーディングエージェントに何度も伝えている基準を学習し、すべてのエージェントが読む場所に書き込みます。
</h3>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="Version" src="https://img.shields.io/badge/version-0.2.0-informational"></a>
  <a href="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS · Windows · Linux" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white">
  <img alt="Local first" src="https://img.shields.io/badge/data-local--first-success">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

<p align="center">
| <a href="#クイックスタート"><b>クイックスタート</b></a> | <a href="#仕組み"><b>仕組み</b></a> | <a href="#インストール"><b>インストール</b></a> | <a href="#プライバシー"><b>プライバシー</b></a> | <a href="#コマンドライン"><b>コマンドライン</b></a> | <a href="docs/user-guide.md"><b>ユーザーガイド（英語）</b></a> | <a href="docs/dev-guide.md"><b>開発者ガイド（英語）</b></a> | <a href="ARCHITECTURE.md"><b>アーキテクチャ</b></a> | <a href="CONTRIBUTING.md"><b>コントリビュート</b></a> |
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <b>日本語</b> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a></p>

JustLikeMe は、あなたがこのコンピュータで Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity に伝えてきた内容を読み取り、繰り返し出している指示 — テストのやり方、リリースのやり方、レビューで確認すること、文章の書き方 — を見つけて、あなたが承認するルールにまとめます。そのルールを `CLAUDE.md`、`AGENTS.md`、エージェントのスキルに書き込むので、すでに使っているエージェントがあなたと同じやり方で働くようになります。

どのルールにも、元になったあなたの発言がそのまま表示されます。あなたが承認するまで、何もルールにはなりません。JustLikeMe があなたの名前で何かを行うことはありません：読み取り、提案し、あなたが承認した Markdown を書き込むだけです。

> **要するに：** あなたはコーディングエージェントに同じことを何度も伝えています。JustLikeMe はそれに気づき、その習慣をルールとして下書きし、あなたが承認すると、使っているすべてのエージェントが読む場所に書き込みます。あなたのマシン上で、すでにサインインしているエージェントの CLI を通じて動作します。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe の受信トレイ：プレイブックごとにまとめられた提案されたルール。たとえば「main に直接プッシュしない」はレッドラインとして表示され、選択中の提案には開発者の発言と、承認・編集・却下のボタンがあります。" src=".github/assets/inbox-light.png" width="800">
</picture>
<br><sub>架空のサンプルデータです：<code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> でこのデータを使ってアプリが起動します。</sub>
</p>


## クイックスタート

```
npm install -g justlikeme   # または Releases からデスクトップアプリをダウンロード（「インストール」を参照）
jlm doctor                  # エージェントと gh を確認し、インストールやサインインが必要なものを表示
jlm ui                      # アプリを開く：オンボーディングのあと、最初の学習を実行
```

受信トレイで提案をレビューしてから、適用します（先に差分を見るなら `jlm apply --dry-run`、書き込むなら `jlm apply`、元に戻すなら `jlm undo <id>`）。

## プライバシー

- **読み取るもの：** Claude Code のセッション（`~/.claude/projects`。Claude デスクトップアプリの Code タブと VS Code 拡張機能のセッションもここに保存）、Claude デスクトップアプリの Cowork セッション（`~/Library/Application Support/Claude/local-agent-mode-sessions`）、CLI と IDE 拡張機能からの Codex のセッション（`~/.codex/sessions` と `archived_sessions`）、Gemini CLI のセッション（`~/.gemini/tmp`）、Cursor のエージェントのトランスクリプト（`~/.cursor/projects/*/agent-transcripts`。Cursor はこの形式を公開していないため、読み取りはベストエフォートです）、GitHub Copilot のセッション（Copilot CLI と VS Code の Copilot エージェントは `~/.copilot/session-state`、VS Code のエディタ内チャットは `workspaceStorage/*/chatSessions`）、OpenCode のセッション（`~/.local/share/opencode/opencode.db`、読み取り専用）、CLI、VS Code 拡張機能、JetBrains 拡張機能からの Kilo Code のセッション（`~/.local/share/kilo/kilo.db`、読み取り専用）、VS Code 拡張機能、CLI、JetBrains プラグインからの Cline のセッション（`~/.cline/data/sessions`。Cline 4 より前のタスクは VS Code の `globalStorage/saoudrizwan.claude-dev/tasks`）、Antigravity の会話（`agy` CLI とデスクトップアプリのトランスクリプト、`~/.gemini/antigravity-cli/brain` と `~/.gemini/antigravity/brain`。Antigravity はこの形式を公開していないため、読み取りはベストエフォートです）、あなたが GitHub で書いたプルリクエストのレビューコメント（あなた自身の `gh` ログインを通じて）。セッションが実行された各プロジェクトでは、`.git`（リポジトリを知るため）、ファイル名、`package.json` などのビルドマニフェスト（何で作られているかを知るため）を読み取ります。ソースコードやコミット履歴は読み取りません。エージェントのセッションからは、あなたの各メッセージの前後でエージェントが編集したファイルの**パス**も記録します（内容は記録しません）。これにより、コードベースの一部に関するルールをその部分だけに限定できます。
- **送信するもの、送信先：** あなた自身のメッセージの短い抜粋を、機密情報を伏せたうえで、**あなた自身の** `claude`、`codex`、`gemini` コマンドラインを通じて送信します — 普段のセッションと同じ仕組みです。API キー、トークン、秘密鍵、メールアドレス、電話番号は送信前に取り除かれ、モデルが返した内容からも再び取り除かれます。
- **保存場所：** すべて `~/.justlikeme`（Windows では `%APPDATA%\JustLikeMe`）に保存され、あなただけが読み取れます。JustLikeMe のサーバーはなく、テレメトリもありません。
- **その他のネットワーク通信：** `gh` が GitHub の API を呼び出します（レビューコメントからの学習がオンのときのみ）。また、デスクトップアプリは起動時に GitHub Releases で新しいバージョンを確認します。アップデートはダウンロードされて検証されますが、インストールされるのは *再起動してインストール* を選んだときだけです。設定 → このアプリについて の *アップデートを確認* は、クリックしたときだけ npm に最新のバージョン番号を問い合わせます。すべての一覧は [PRIVACY.md](PRIVACY.md) を参照してください。
- **決して行わないこと：** どこかへの投稿、コードの変更、コミット、プッシュ、マージ。Claude Code や Gemini CLI を通じた学習は、ツールを一切使わずに実行されます：テキストを入れて、テキストを受け取るだけです。Codex はツールを無効にできないため、読み取り専用のサンドボックスで実行されます：ファイルを読むことはできますが、書き込みやネットワークの利用はできません。

## インストール

**Claude Code**、**Codex**、**Gemini CLI** のいずれかがインストールされ、サインイン済みである必要があります：学習は 設定 → 学習 で選んだものを通じて実行されます（初回起動時は、動作する最初のものが選ばれます）。Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity のセッションも読み取られ、ルールも書き込まれますが、学習を実行することはできません。GitHub CLI（`gh`）は任意で、レビューコメントから学習するためのものです。

| プラットフォーム | ダウンロード | 備考 |
|---|---|---|
| macOS（Apple Silicon / Intel） | [Releases](https://github.com/zestworks-io/justlikeme/releases) から `.dmg` | まだ Apple の署名はありません：初回は **このまま開く** を選んでください（下記） |
| Windows 10+ | Releases から `.msi` または `.exe` | 初期のビルドは未署名です：SmartScreen の画面で **詳細情報 → 実行** を選んでください |
| Linux | Releases から `.AppImage`、`.deb` または `.rpm` | |
| コマンドライン（全 OS） | `npm install -g justlikeme` | Node.js 22.13 以降が必要 |

**macOS アプリを初めて開くとき。** まだ Apple の署名がないため、macOS は JustLikeMe を*検証できなかった*と表示します。**完了** をクリックし、システム設定 → プライバシーとセキュリティ を開いて、JustLikeMe がブロックされたというメッセージまでスクロールし、**このまま開く** を選んで確認します。これは一度だけです（ターミナルで `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` を実行しても構いません）。署名がないため、アップデート後に macOS がデスクトップや書類などのフォルダへのアクセスを再度確認することがあります。スイッチがオンなのにフォルダがブロックされたままなら、プライバシーとセキュリティ → ファイルとフォルダ でいったんオフにしてからオンに戻してください。

アプリは初回起動時に `claude`、`codex`、`gemini`、`gh` を確認し、足りないもののインストールやサインインに必要なコマンドを表示します。

JustLikeMe は Claude Code を `--setting-sources ""` 付きで起動するため、JustLikeMe の実行では Claude Code の設定ファイル（フック、権限）は一切読み込まれません。そのため、設定だけで構成されたサインイン — `apiKeyHelper`、または `~/.claude/settings.json` の `env` による Amazon Bedrock / Google Vertex AI — も JustLikeMe の実行では使われません：`claude auth login` でサインインするか、JustLikeMe が起動する環境にそれらの環境変数を設定してください。設定でこれらのいずれかを使っている場合、`jlm doctor` が警告します。

Gemini CLI には設定を読み込まないようにする方法も、チャットを保存しないようにする方法もないため、Gemini CLI を通じた学習は動作が異なります：各呼び出しは JustLikeMe 専用のフォルダ（`~/.justlikeme/gemini/runs`）で実行され、MCP ツールを含むすべてのツールを隠す Admin 階層のポリシーが適用され、拡張機能や MCP サーバーも使いません。その呼び出しのために Gemini CLI が保存したチャットはあとで削除され、JustLikeMe がそれをあなたの発言として読み込むことはありません。Gemini CLI のフックは引き続き実行され、`~/.gemini/GEMINI.md` も読み込まれる内容に含まれます。Gemini CLI は、設定に認証方法が指定されている場合（最初の対話的な実行で指定されます）、または `GEMINI_API_KEY`（または他の認証用変数）が設定されている場合に、サインイン済みとみなされます。

## 仕組み

1. **読み取り** — Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity の新しいセッションを 10 分ごとに読み取ります。対象になるのはあなたが入力したメッセージだけで、エージェントの返答はあなたが何を訂正していたのかを理解するためだけに使われます。プロジェクト（リポジトリ全体と、その GitHub のレビューコメントを含む）や個々のセッションは、セッションのページで除外できます：そこでの発言は消去され、除外したプロジェクトにはルールが書き込まれません。
2. **抽出** — デフォルトでは 4 時間ごとに（設定 → 学習 → *学習の間隔*：1、2、4、6、12 時間、または 1 日 1 回。*今すぐ実行* でいつでも実行できます）、あなたの発言をグループにまとめ、プレイブックのためのルール候補にします。最初は誰でも同じ組み込みのプレイブックから始まり、開発者の一日の流れに沿って並んでいます：デザインと UX、AI 機能、テスト（モバイル、Web、バックエンド）、文章とドキュメント、リリース、レビューと監査、そして仕事の進め方。プレイブックはあなたの仕事の進め方に合わせて増えていきます。テスト — モバイル は iOS と Android をまとめて扱います。一方のプラットフォームだけのルールはその適用範囲に限定され、iOS（または Android）のプロジェクトにだけ書き込まれます。最初の学習が終わるとすぐ、オンボーディングで「あなたのプレイブック」が表示されます：あなたの発言全体から提案されたプレイブックと、その他の組み込みプレイブック（常に保持される 仕事の進め方 以外）で、該当する内容が見つかったものやあなたのプロジェクトに関係するものにはチェックが入っています。レビューの前に、残す、名前を変える、チェックを外すのいずれかを選べます。その後、どのプレイブックにも当てはまらないテーマを複数のルールが共有している場合（仕事の進め方 にたまっている、または範囲が広くなりすぎたプレイブックの中にある場合）、学習は受信トレイで新しいプレイブックを提案します — 作成すれば（名前を変えても構いません）それらのルールが移動し、「見送る」を選べば二度と提案されません。各ルールには種類（ルール、手順、環境設定、レッドライン）、適用範囲（すべて、プラットフォーム、または 1 つのプロジェクト）、必要に応じて対象のファイル（「次のファイルの作業時のみ」`packages/ui/**` や `**/*.test.ts`。あなたが発言したときにエージェントが編集していたファイルから提案されます）、そしてそれを裏付ける発言があります。
3. **レビュー** — 受信トレイで各候補を承認、編集、適用範囲の変更、または却下します。提案されるのはあなた自身の作業基準だけです：プロダクトに関する決定（あるアプリが何を提供するか、価格、画面）は除外されます。重複する提案は 1 つの短いルールにまとめられるので、同じものを二度レビューすることはありません。3 回以下しか言っていないことは、4 回目を言うまで待機します（レッドラインは例外。必要な回数は設定 → 学習で変えられます）。受信トレイは、メールの受信トレイのように、選択中の項目の横にグループ分けされた一覧として表示されます：提案されたプレイブック、承認済みのルールとの矛盾（そのルールを置き換えるか両方残すかを選びます。うっかり置き換わることはありません）、エージェントが守っていないルール、プレイブックごとの新しいルール、そして折りたたまれた状態で、承認済みのルールにすでに含まれているもの、古くなった可能性のあるルール、さらなる発言を待っているもの。承認済みのルール（少なくとも同じ範囲に適用されるもの）を言い直しただけの提案は、自動でそのルールに統合され、発言として加わります。それ以外の含まれているものは、1 つずつ、またはまとめて統合します。判断待ちが 10 件を超えると、重要なものから順に（まず矛盾、次にそれ以外）10 件ずつ表示され、サイドバーのバッジはそのバッチの残りを数えます。*すべて表示* ですべてを一覧できます。行を選ぶと全体が表示されます。新しいルールはその行から判断でき（ホバー、または A / R。J / K で移動、X でチェック。提案されたプレイブックでは A で作成、R で見送り）、複数にチェックを入れてまとめて承認や却下もできます。ウィンドウの幅が狭いときは、一覧と項目が交互に表示されます。各カードには、あなたの発言のうちいちばん要点を突いたものが表示されます。却下したルールが再び提案されることはなく、あなたの編集も学習に生かされます。このバッチをレビューしたくない場合は、受信トレイの *おまかせ* ボタンで一度だけ（または今後ずっと）判断を任せられます。レビュー自体をしたくない場合は、設定 → 学習 → 提案のレビュー を *おまかせ* にしてください（オンボーディング中に選ぶこともできます）：学習のたびに、JustLikeMe は学習した内容を承認し、重複をルールに統合し、提案されたプレイブックを作成し、守られていないルールにはより強い文言を採用して、適用します。矛盾と古くなったルールは引き続きあなたを待ちます。リンク、コマンド、設定（環境変数やフラグ）、認証情報のパス、あなた自身のメッセージにない言い回し（エージェントの返答や貼り付けたテキストから来た可能性があるもの）を含む提案も同様で、あなたが書いていない文章が読まれないままエージェントに届くことはありません。各処理はアクティビティに *おまかせで決定* として記録され、どのルールも削除でき、どの適用も元に戻せます。
4. **適用** — 承認したルールは `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、`~/.gemini/GEMINI.md` の明確にマークされたセクションに書き込まれ、各プレイブックはそれぞれのエージェント用のスキルになります（Codex の分は、Codex が現在参照する `~/.agents/skills` に置かれます。以前のバージョンが `~/.codex/skills` に残したリンクは取り除かれます）。プロジェクトのルールは `CLAUDE.local.md` に書き込まれます。コミットされないプロジェクトファイルを持たない Codex と Gemini CLI には、それぞれ専用のファイル内のプロジェクトセクションとして書き込まれます。`~/.claude/CLAUDE.md` と `~/.claude/skills` を自分で読み取る Cursor には、プロジェクトごとに常に適用される `.cursor/rules/justlikeme.mdc` が書き込まれます。GitHub Copilot には `~/.copilot/copilot-instructions.md` が書き込まれます（Copilot CLI が読み取ります。VS Code のエディタ内エージェントは、`chat.useClaudeMdFile` がオンのときは代わりに `~/.claude/CLAUDE.md` を読み取ります）。OpenCode は、専用の `~/.config/opencode/AGENTS.md` がない間は `~/.claude/CLAUDE.md` を読み取ります。*OpenCode に専用のファイルを用意* を選ばない限り、JustLikeMe はその状態を変えません。選んだ場合は、CLAUDE.md に書いた内容が引き継がれます。Kilo Code も `~/.config/kilo/AGENTS.md` について同様です。JustLikeMe がこのファイルを作ることはなく、すでにある場合にだけ書き込みます。Cline には専用のファイル `~/.cline/rules/justlikeme.md` が用意されます。Antigravity は `~/.gemini/GEMINI.md` を読み取るため、Antigravity がオンの間は、Gemini CLI のスイッチがオフでもそのブロックは書き込まれたままです（Gemini CLI のスキルは Antigravity 向けにはリンクされません）。Copilot、OpenCode、Kilo Code、Cursor は Claude Code のスキルを読み取るため、専用のコピーは作られません。ファイルを限定したルールは、各エージェント独自の形式で書き込まれます：Claude Code の `.claude/rules/jlm-*.md`（`paths:`）、Cursor の `.cursor/rules/justlikeme-*.mdc`（`globs:`）、Copilot の `.instructions.md`（`applyTo:`）。独自の形式がないエージェントには「When working on …:」見出しの下に書き込まれます。`CLAUDE.local.md` と JustLikeMe のすべてのプロジェクトファイルは、追跡される `.gitignore` ではなく、リポジトリ自身の `.git/info/exclude` によって git から除外されます。（エージェントページでは、Claude Code と Codex で 1 つのスイッチ *各プロジェクトの CLAUDE.md にも書き込む* / *AGENTS.md* を共有しており、プロジェクトのルールをこの両方のファイルにも書き込みます。これらは通常 git で管理されています。）書き込まれるのは、このコンピュータにインストールされているエージェントだけです。エージェントページ（サイドバー）では、選択中のエージェントの横にすべてのエージェントが一覧表示されます（インストール済みのものが先で、対応が必要なものには点が付きます）：何から学習するか、ルールを読み取る実際のファイル（プレビュー付き）、まだ反映されていないルールの変更（差分を確認して、そのエージェントだけに適用できます）、ワンクリックで修正できる問題、そして 2 つのスイッチ：セッションから学習する、ルールを渡す（オフにすると、次回の適用でルールが取り除かれます）。適用には専用のページ、サイドバーの **適用** があり、そのバッジは書き込みまたは削除を待つルールの数を示します（そうしたルールにはプレイブックで *未適用* と表示されます）。受信トレイには *確認して適用* 付きのリマインダーが表示され（バッチが終わったときやすべて判断したときは最初のボタンになります）、このページを開きます。ページには、送られるルールとそれぞれの送り先のエージェント（新規、エージェントに届いてから変更されたもの、または新しい場所に送られるだけのもの）が一覧され、それぞれ送る前に編集、保留（プレイブックには残すが、もう一度送るまで送らない）、削除ができます。さらに、削除される行とその削除元のエージェント、書き込み先のエージェント（ここで止めることもできます）が表示されます。先に差分が表示され、過去の各適用では書き込んだルールと削除したルールを確認でき、どの適用も元に戻せます。プレビューから適用までの間にあなたが編集したファイルは、その編集が保持されます：JustLikeMe のセクションはその時点のファイルに挿入され、あなたが変更した JustLikeMe 専用のファイルはスキップされます。ファイルは一度に置き換えられ（シンボリックリンクの `~/.claude/CLAUDE.md` はシンボリックリンクのまま残ります）、アプリからでも `jlm` からでも、適用は一度に 1 つずつ実行されます。
5. **効果は出ているか？** — ルールがエージェントに届いたあとで同じことをもう一度言うのは、エージェントがそれを守っていないということです。ルールの適用後に始まった 2 つ以上のエージェントのセッションで（ルールが適用されるプロジェクトで）もう一度言ったルールは、受信トレイに *守られていない* として表示され、発言と、モデルが提案するより強い文言が添えられます（学習中に、文言ごとに一度だけ問い合わせます）。その文言を使う、レッドラインにする、編集する、または様子を見るのいずれかを選べます。ルールの文言や種類を変えたり、適用を元に戻したりすると、カウントはやり直しになります。
6. **整理** — 90 日間作業していないプロジェクトやプラットフォームに限定されたルールで（またはプロジェクトフォルダがなくなったもの）、その期間中に誰も言っていないものは、*古くなった可能性あり* として表示されます：削除するか、さらに 90 日間残すかを選べます。すべてに適用されるルールは、誰も言わないまま 120 日が過ぎてはじめて（承認した時点から数えます）、削除ではなく確認として表示されます：エージェントが守っているルールは、繰り返し言われることがあまりないからです。

設定 → 学習 では、ほかに毎月の学習予算、履歴の読み取りに使うモデル、未判断の提案を受信トレイに残す期間（デフォルトは 30 日）、アクティビティを保持する期間（デフォルトは 90 日。今月の分は常に残ります）も設定できます。

プレイブックは `~/.justlikeme/playbooks/` にあるプレーンな Markdown です。必要なら手で編集できますし、JustLikeMe がなくても機能し続けます。プレイブックのページでは、「新しいプレイブック」で独自のものを追加でき、「プレイブックを編集」で名前の変更、何を入れるか（学習はこれをもとに提案を振り分けます）、エージェントがいつ使うか（スキルが見つけられる手がかりになる行）を設定できます。各セクション（レッドライン、ルール、手順、環境設定）には「すべて編集」があります：ルールがテキストと適用範囲の行として並び、追加、削除、（手順なら）並べ替えができ、残したルールの履歴は自動で引き継がれます（削除したルールは削除扱いになり、再び提案されません）。独自のメモやセクションには「ファイル全体をテキストで編集」を使えます。どのプレイブックも削除でき、そのルールは選んだプレイブックに移ります。ただし 仕事の進め方 は例外です：他のどこにも合わないものを受け入れるプレイブックで、名前の変更はできます。以前のバージョンで統合されたプレイブック（テスト — iOS と Android は テスト — モバイル へ、Docs は 文章とドキュメント へ）は最初の起動時に移行され、元のファイルは `*.md.merged-*` として他のファイルの横に残ります。次回の適用でそれらのスキルが置き換えられます。

## コマンドライン

```
jlm ui                 ブラウザでアプリを開く（必要ならバックグラウンドサービスを起動）
jlm daemon             バックグラウンドサービスをフォアグラウンドで実行
jlm status             学習した内容と、バックグラウンドサービスが動作中かどうか
jlm doctor             エージェント（Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity）と GitHub CLI を確認
jlm learn              新しいセッションを読み取り、今すぐ学習する（アプリの「今すぐ実行」と同じく、エージェントを使用）
jlm apply --dry-run    エージェントに書き込まれる内容を表示
jlm apply              書き込む（`jlm undo <id>` 用の id を表示）
jlm undo <id>          適用を元に戻す
jlm upgrade            jlm と Web UI、開いていればデスクトップアプリも最新版に更新（--check は確認のみ）
jlm uninstall          JustLikeMe が書き込んだものをすべて削除し、ログイン時の起動を止め、~/.justlikeme を削除
jlm uninstall --keep-data   同上。ただし ~/.justlikeme（ルール、プレイブック、履歴）は残す
```

`daemon` 以外のコマンドは機械可読な出力用の `--json` を受け付けます。`-h` / `--help` はすべてのコマンドで使えます。id なしの `jlm undo` は最近の適用を一覧表示し、`jlm uninstall` はターミナルでは先に確認します（`--yes` で省略、スクリプトでは必須）。

アプリまたは `jlm daemon` が動作している間は、`jlm apply` と `jlm undo` はそれを経由して実行されます。`jlm uninstall` は、先にそれを終了しておく必要があります。適用時に記録されたすべてのブロック、ルールファイル、プロジェクトファイル、スキルのリンク、除外設定の行（および現在のルールで書き込まれるはずの JustLikeMe のもの）を取り除きますが、JustLikeMe のマーカーが残っている場所に限ります：その後あなたが自分のものにしたファイルは、残したものとして一覧に表示され、手を加えません。macOS と Linux ではアプリのログイン項目を削除し、Windows ではそれをオフにする場所を案内します。最後に削除したものと残したものを表示します。アプリ本体はご自分でゴミ箱に移してください。

## エージェントを追加する

各エージェントは `packages/core/src/agents/descriptors.ts` の 1 つのエントリです：ホーム、グローバルのルールファイル、プロジェクトのルールの書き込み先、独自のスキルを持つか Claude Code のスキルを読み取るか、パスを限定したルールをどう受け取るか、そしてセッションの読み取り処理。セッションの読み取り処理は `packages/core/src/sources/` にあります：`Source` インターフェース（`home()`、`files(home)`、`parse(file)`、セッションが 1 ファイルずつでない場合は `stat(file)`）を実装し、ユーザーが入力したメッセージだけを `isOriginal: true` 付きで返し（それらには、`sources/edits.ts` を使ってエージェントが編集したファイルも付けます）、`packages/core/test/` の既存のテストの隣にフィクスチャを使ったテストを追加してください。

## 開発

```
pnpm install
pnpm -r test                                   # すべてのテスト
pnpm --filter @justlikeme/ui dev               # ホットリロード付きの UI
pnpm --filter @justlikeme/desktop tauri dev    # デスクトップアプリ（Rust が必要）
node apps/desktop/scripts/smoke.mjs            # デスクトップのスモークテスト
```

ワークフローは [CONTRIBUTING.md](CONTRIBUTING.md)、各部分の構成は [ARCHITECTURE.md](ARCHITECTURE.md) を参照してください。セキュリティに関する報告：[SECURITY.md](SECURITY.md)。

## ライセンス

MIT © Zestworks。アプリは English、简体中文、繁體中文、日本語、한국어、Español に対応しています（設定 → 一般 → 言語）。ルールは書かれた言語のままです。

JustLikeMe は独立したプロジェクトであり、Anthropic、OpenAI、Google、GitHub、Anysphere（Cursor）、OpenCode プロジェクト、Kilo Code、Cline とは提携しておらず、これらによる承認も受けていません。Claude Code、Codex、Gemini CLI、GitHub Copilot、Cursor、OpenCode、Kilo Code、Cline、Antigravity は各所有者の商標であり、JustLikeMe が対応するツールを示すためにのみ記載しています。

ビルドには、それぞれのライセンスに従うサードパーティのソフトウェアが含まれています。`scripts/notices.mjs` がそれらの表示を各ビルドに `THIRD_PARTY_NOTICES.txt` として書き込みます：アプリと `jlm ui` では 設定 → 一般 → オープンソースライセンス で確認できます。
