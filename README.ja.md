<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
エージェントが、あなたと同じように働く。<br>コーディングエージェントに何度も伝えている基準を学習し、すべてのエージェントが読む場所に書き込みます。
</h3>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="Version" src="https://img.shields.io/badge/version-0.5.0-informational"></a>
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

**プライバシー重視：** JustLikeMe のサーバーもテレメトリもありません。学習時には、あなた自身のメッセージの短い抜粋を、秘密情報を取り除いたうえで、あなたが使っているエージェント CLI のモデルに送ります。それ以外には送りません。[読み取るもの・送るもの](#プライバシー)。

<p align="center">
  <img alt="27 秒でわかる JustLikeMe：開発者が 3 つのプロジェクトでエージェントに 4 回テストの実行を求める。受信トレイがその 4 つの発言を引用してルールを 1 つ提案し、承認して diff を確認し適用すると、CLAUDE.md、AGENTS.md、GEMINI.md、Copilot の指示ファイルに同じ 1 行が書き込まれる。" src=".github/assets/demo.gif" width="800">
<br><sub>架空のサンプルデータです：<code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> でこのデータを使ってアプリが起動します。</sub>
</p>

## クイックスタート

```
npm install -g justlikeme   # または Releases からデスクトップアプリをダウンロード（「インストール」を参照）
jlm doctor                  # エージェントと gh を確認し、インストールやサインインが必要なものを表示
jlm ui                      # アプリを開く：オンボーディングのあと、最初の学習を実行
```

受信トレイ（またはターミナルで `jlm review`）で提案をレビューしてから、適用します（先に差分を見るなら `jlm apply --dry-run`、書き込むなら `jlm apply`、元に戻すなら `jlm undo <id>`）。

## プライバシー

- **読み取るもの：** Claude Code のセッション（`~/.claude/projects`。Claude デスクトップアプリの Code タブと VS Code 拡張機能のセッションもここに保存）、Claude デスクトップアプリの Cowork セッション（`~/Library/Application Support/Claude/local-agent-mode-sessions`）、CLI と IDE 拡張機能からの Codex のセッション（`~/.codex/sessions` と `archived_sessions`）、Gemini CLI のセッション（`~/.gemini/tmp`）、Cursor のエージェントのトランスクリプト（`~/.cursor/projects/*/agent-transcripts`。Cursor はこの形式を公開していないため、読み取りはベストエフォートです）、GitHub Copilot のセッション（Copilot CLI と VS Code の Copilot エージェントは `~/.copilot/session-state`、VS Code のエディタ内チャットは `workspaceStorage/*/chatSessions`）、OpenCode のセッション（`~/.local/share/opencode/opencode.db`、読み取り専用）、CLI、VS Code 拡張機能、JetBrains 拡張機能からの Kilo Code のセッション（`~/.local/share/kilo/kilo.db`、読み取り専用）、VS Code 拡張機能、CLI、JetBrains プラグインからの Cline のセッション（`~/.cline/data/sessions`。Cline 4 より前のタスクは VS Code の `globalStorage/saoudrizwan.claude-dev/tasks`）、Antigravity の会話（`agy` CLI とデスクトップアプリのトランスクリプト、`~/.gemini/antigravity-cli/brain` と `~/.gemini/antigravity/brain`。Antigravity はこの形式を公開していないため、読み取りはベストエフォートです）、あなたが GitHub で書いたプルリクエストのレビューコメント（あなた自身の `gh` ログインを通じて）。セッションが実行された各プロジェクトでは、`.git`（リポジトリを知るため）、ファイル名、`package.json` などのビルドマニフェスト（何で作られているかを知るため）を読み取ります。ソースコードやコミット履歴は読み取りません。エージェントのセッションからは、あなたの各メッセージの前後でエージェントが編集したファイルの**パス**も記録します（内容は記録しません）。これにより、コードベースの一部に関するルールをその部分だけに限定できます。
- **送信するもの、送信先：** あなた自身のメッセージの短い抜粋を、機密情報を伏せたうえで、**あなた自身の** `claude`、`codex`、`gemini` コマンドラインを通じて送信します — 普段のセッションと同じ仕組みです。API キー、トークン、秘密鍵、メールアドレス、電話番号は送信前に取り除かれ、モデルが返した内容からも再び取り除かれます。
- **保存場所：** すべて `~/.justlikeme`（Windows では `%APPDATA%\JustLikeMe`）に保存され、あなただけが読み取れます。JustLikeMe のサーバーはなく、テレメトリもありません。
- **その他のネットワーク通信：** `gh` が GitHub の API を呼び出します（レビューコメントからの学習がオンのときのみ）。また、デスクトップアプリは起動時と 1 日 1 回（オフにできます） GitHub Releases で新しいバージョンを確認します。アップデートはダウンロードされて検証されますが、インストールされるのは *再起動してインストール* を選んだときだけです。設定 → このアプリについて の *アップデートを確認* は、クリックしたときだけ npm に最新のバージョン番号を問い合わせます。すべての一覧は [PRIVACY.md](PRIVACY.md) を参照してください。
- **決して行わないこと：** どこかへの投稿、コードの変更、コミット、プッシュ、マージ。Claude Code や Gemini CLI を通じた学習は、ツールを一切使わずに実行されます：テキストを入れて、テキストを受け取るだけです。Codex はツールを無効にできないため、読み取り専用のサンドボックスで実行されます：ファイルを読むことはできますが、書き込みやネットワークの利用はできません。

## インストール

**Claude Code**、**Codex**、**Gemini CLI** のいずれかがインストールされ、サインイン済みである必要があります：学習は 設定 → 学習 で選んだものを通じて実行されます（初回起動時は、動作する最初のものが選ばれます）。Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity のセッションも読み取られ、ルールも書き込まれますが、学習を実行することはできません。GitHub CLI（`gh`）は任意で、レビューコメントから学習するためのものです。

| プラットフォーム | ダウンロード | 備考 |
|---|---|---|
| コマンドライン（全 OS） | `npm install -g justlikeme` | Node.js 22.13 以降が必要 |
| macOS（Apple Silicon / Intel） | [Releases](https://github.com/zestworks-io/justlikeme/releases) から `.dmg` | まだ Apple の署名はありません：初回は **このまま開く** を選んでください（下記） |
| Windows 10+ | Releases から `.msi` または `.exe` | 初期のビルドは未署名です：SmartScreen の画面で **詳細情報 → 実行** を選んでください |
| Linux | Releases から `.AppImage`、`.deb` または `.rpm` | |

**macOS アプリを初めて開くとき。** まだ Apple の署名がないため、macOS は JustLikeMe を*検証できなかった*と表示します。**完了** をクリックし、システム設定 → プライバシーとセキュリティ を開いて、JustLikeMe がブロックされたというメッセージまでスクロールし、**このまま開く** を選んで確認します。これは一度だけです（ターミナルで `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` を実行しても構いません）。署名がないため、アップデート後に macOS がデスクトップや書類などのフォルダへのアクセスを再度確認することがあります。スイッチがオンなのにフォルダがブロックされたままなら、プライバシーとセキュリティ → ファイルとフォルダ でいったんオフにしてからオンに戻してください。

アプリは初回起動時に `claude`、`codex`、`gemini`、`gh` を確認し、足りないもののインストールやサインインに必要なコマンドを表示します。

JustLikeMe は Claude Code を `--setting-sources ""` 付きで起動するため、JustLikeMe の実行では Claude Code の設定ファイル（フック、権限）は一切読み込まれません。そのため、設定だけで構成されたサインイン — `apiKeyHelper`、または `~/.claude/settings.json` の `env` による Amazon Bedrock / Google Vertex AI — も JustLikeMe の実行では使われません：`claude auth login` でサインインするか、JustLikeMe が起動する環境にそれらの環境変数を設定してください。設定でこれらのいずれかを使っている場合、`jlm doctor` が警告します。

Gemini CLI には設定を読み込まないようにする方法も、チャットを保存しないようにする方法もないため、Gemini CLI を通じた学習は動作が異なります：各呼び出しは JustLikeMe 専用のフォルダ（`~/.justlikeme/gemini/runs`）で実行され、MCP ツールを含むすべてのツールを隠す Admin 階層のポリシーが適用され、拡張機能や MCP サーバーも使いません。その呼び出しのために Gemini CLI が保存したチャットはあとで削除され、JustLikeMe がそれをあなたの発言として読み込むことはありません。Gemini CLI のフックは引き続き実行され、`~/.gemini/GEMINI.md` も読み込まれる内容に含まれます。Gemini CLI は、設定に認証方法が指定されている場合（最初の対話的な実行で指定されます）、または `GEMINI_API_KEY`（または他の認証用変数）が設定されている場合に、サインイン済みとみなされます。

## 仕組み

1. **読み取り：** 各エージェントのセッションであなたが入力したメッセージを（希望すれば GitHub のレビューコメントも）10 分ごとに読み取ります。
2. **抽出：** 4 時間ごとに、繰り返し言っていることをルールの提案にまとめます。どの提案にもあなたの発言が引用されます。既定では 4 回言うと提案され、レッドライン（エージェントが決してしてはならないこと）はすぐに提案されます。
3. **レビュー：** 受信トレイで 1 つずつ承認、編集、却下します。却下したルールは二度と提案されません。
4. **適用：** diff を確認してから、各エージェント自身のファイルの目印付きセクションとスキルにルールを書き込みます。あなたが書いた文章は変更されず、適用はいつでも元に戻せます。
5. **確認：** 適用後に 2 つ以上のセッションで同じことをまた言うと、「守られていない」ルールとして、より強い文言とともに表示されます。

ルールの範囲は、すべてのプロジェクト、特定のプラットフォーム、1 つのプロジェクト、特定のファイルから選べます。各ステップと、各エージェントに書き込まれるファイルの詳細は[仕組みの詳細（英語）](docs/how-it-works.md)、アプリの使い方は[ユーザーガイド（英語）](docs/user-guide.md)をご覧ください。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe の受信トレイ：プレイブックごとにまとめられた提案されたルール。たとえば「main に直接プッシュしない」はレッドラインとして表示され、選択中の提案には開発者の発言と、承認・編集・却下のボタンがあります。" src=".github/assets/inbox-light.png" width="800">
</picture>
</p>

## ほかのツールとの比較

同じ問題に取り組むツールはほかにもあり、そちらのほうが合う場合もあります。

| | 学習元 | 書き込み先 | こんな人に |
|---|---|---|---|
| **JustLikeMe** | 9 種類のエージェントのセッションと、GitHub のレビューコメント | 各エージェント自身のルールファイルとスキル | 複数のエージェントを使い、アプリでルールをレビューし、守られていないルールも知りたい |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | Claude Code（入力中、または過去のセッション） | `CLAUDE.md`、`AGENTS.md`、スキルファイル | 主に Claude Code を使い、セッション内で訂正を拾ってほしい |
| [context-autopilot](https://www.npmjs.com/package/context-autopilot) | Claude Code と Cursor のセッション | `CLAUDE.md`、`AGENTS.md` | 同じく発言を引用する小さな CLI や MCP サーバー、または古くなったコンテキストファイルの CI チェックがほしい |
| [claude-doctor](https://github.com/millionco/claude-doctor) | Claude Code のセッション | ルールを出力（自分で貼り付け） | セッションの状態を手早く診断したい |

<sub>各プロジェクトのドキュメントに基づく（2026 年 12 月）。誤りや古い情報があれば issue でお知らせください。</sub>

## コマンドライン

```
jlm ui                 ブラウザでアプリを開く（必要ならバックグラウンドサービスを起動）
jlm daemon             バックグラウンドサービスをフォアグラウンドで実行
jlm status             学習した内容と、バックグラウンドサービスが動作中かどうか
jlm doctor             エージェント（Claude Code、Codex、Gemini CLI、Cursor、GitHub Copilot、OpenCode、Kilo Code、Cline、Antigravity）と GitHub CLI を確認
jlm learn              新しいセッションを読み取り、今すぐ学習する（アプリの「今すぐ実行」と同じく、エージェントを使用）
jlm review             待っている提案を確認する：承認、編集、後で、却下をそれぞれキー 1 つで
jlm review list        提案を ID 付きで一覧表示（jlm review accept|skip|reject <id> で 1 件ずつ決定）
jlm rules              承認済みのルール：開いて編集、保留、送信、適用範囲の変更、削除（--here：このフォルダーのものだけ）
jlm add "<ルール>"     自分のルールを追加し、すぐに承認する（プレイブックと種類は省略すると尋ねる）
jlm config             設定：選んで変更する（または config list、get <設定>、set <設定> <値>）
jlm apply --dry-run    エージェントに書き込まれる内容を表示
jlm apply              書き込む（`jlm undo <id>` 用の id を表示）
jlm undo <id>          適用を元に戻す
jlm export [playbook]  プレイブックをファイルに保存し、人に渡したり別のコンピューターへ移したりする
jlm import <file>      エクスポートしたプレイブックのルールを受信トレイに入れる（承認するかは自分で決める）
jlm upgrade            jlm と Web UI、開いていればデスクトップアプリも最新版に更新（--check は確認のみ）
jlm uninstall          JustLikeMe が書き込んだものをすべて削除し、ログイン時の起動を止め、~/.justlikeme を削除
jlm uninstall --keep-data   同上。ただし ~/.justlikeme（ルール、プレイブック、履歴）は残す
```

`daemon` 以外のコマンドは機械可読な出力用の `--json` を受け付けます。`-h` / `--help` はすべてのコマンドで使え、そのコマンドの書式、オプション、キー操作を表示します。id なしの `jlm undo` は最近の適用を一覧表示し、`jlm uninstall` はターミナルでは先に確認します（`--yes` で省略、スクリプトでは必須）。

アプリのプレイブックページでも同じことができます。各プレイブックの **エクスポート…**、「すべて」の **すべてエクスポート…**、複数のファイルを一度に選べる **インポート** です。

アプリまたは `jlm daemon` が動作している間は、何かを変更する `jlm` コマンドはすべてそれを経由して実行されます。`jlm uninstall` は、先にそれを終了しておく必要があります。適用時に記録されたすべてのブロック、ルールファイル、プロジェクトファイル、スキルのリンク、除外設定の行（および現在のルールで書き込まれるはずの JustLikeMe のもの）を取り除きますが、JustLikeMe のマーカーが残っている場所に限ります：その後あなたが自分のものにしたファイルは、残したものとして一覧に表示され、手を加えません。macOS と Linux ではアプリのログイン項目を削除し、Windows ではそれをオフにする場所を案内します。最後に削除したものと残したものを表示します。アプリ本体はご自分でゴミ箱に移してください。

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
