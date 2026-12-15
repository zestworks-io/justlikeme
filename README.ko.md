<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
나처럼 일하는 에이전트.<br>코딩 에이전트에게 반복해서 말하는 기준을 학습하고, 모든 에이전트가 읽는 곳에 기록합니다.
</h3>

<p align="center">
  <a href="LICENSE"><img alt="라이선스: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="버전" src="https://img.shields.io/badge/version-0.2.0-informational"></a>
  <a href="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS · Windows · Linux" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white">
  <img alt="로컬 우선" src="https://img.shields.io/badge/data-local--first-success">
  <a href="CONTRIBUTING.md"><img alt="PR 환영" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

<p align="center">
| <a href="#빠른-시작"><b>빠른 시작</b></a> | <a href="#작동-방식"><b>작동 방식</b></a> | <a href="#설치"><b>설치</b></a> | <a href="#개인정보-보호"><b>개인정보 보호</b></a> | <a href="#명령줄"><b>명령줄</b></a> | <a href="docs/user-guide.md"><b>사용자 가이드(영어)</b></a> | <a href="docs/dev-guide.md"><b>개발자 가이드(영어)</b></a> | <a href="ARCHITECTURE.md"><b>아키텍처</b></a> | <a href="CONTRIBUTING.md"><b>기여하기</b></a> |
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <b>한국어</b> · <a href="README.es.md">Español</a></p>

JustLikeMe는 컴퓨터에서 Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity에게 한 말을 읽고, 반복해서 내리는 지시(테스트 방법, 배포 방법, 리뷰에서 확인하는 것, 글쓰기 방식)를 찾아 사용자가 승인하는 규칙으로 바꿉니다. 그리고 이 규칙을 `CLAUDE.md`, `AGENTS.md`, 에이전트 스킬에 기록하여 이미 사용 중인 에이전트가 나와 같은 방식으로 일하게 합니다.

모든 규칙에는 그 규칙이 나온 원래 말이 그대로 표시됩니다. 수락하기 전에는 아무것도 규칙이 되지 않습니다. JustLikeMe는 절대 사용자의 이름으로 행동하지 않습니다. 읽고, 제안하고, 승인한 Markdown을 기록할 뿐입니다.

> **요약:** 코딩 에이전트에게 같은 말을 계속 반복하고 있습니다. JustLikeMe는 이를 알아차리고 그 습관을 규칙 초안으로 만들며, 승인하면 사용하는 모든 에이전트가 읽는 곳에 기록합니다. 이미 로그인되어 있는 에이전트 CLI를 통해 내 컴퓨터에서 실행됩니다.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe 수신함: 플레이북별로 묶인 제안된 규칙들. 'main에 직접 push하지 않기'가 레드라인으로 표시되어 있고, 선택한 제안에 대한 개발자의 인용과 수락, 편집, 거절 버튼이 보입니다." src=".github/assets/inbox-light.png" width="800">
</picture>
<br><sub>예시용으로 만든 데이터입니다. <code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code>를 실행하면 이 데이터로 앱이 시작됩니다.</sub>
</p>


## 빠른 시작

```
npm install -g justlikeme   # 또는 Releases에서 데스크톱 앱 다운로드(설치 참고)
jlm doctor                  # 에이전트와 gh를 확인하고, 설치하거나 로그인할 것을 알려 줍니다
jlm ui                      # 앱 열기: 온보딩 후 첫 학습 실행
```

수신함에서 제안을 검토한 다음 적용하십시오(`jlm apply --dry-run`으로 diff를 먼저 확인하고, `jlm apply`로 기록하고, `jlm undo <id>`로 되돌릴 수도 있습니다).

## 개인정보 보호

- **읽는 내용:** Claude Code 세션(`~/.claude/projects`, Claude 데스크톱 앱의 Code 탭 세션과 VS Code 확장 프로그램의 세션도 여기에 저장됨), Claude 데스크톱 앱의 Cowork 세션(`~/Library/Application Support/Claude/local-agent-mode-sessions`), CLI와 IDE 확장 프로그램의 Codex 세션(`~/.codex/sessions` 및 `archived_sessions`), Gemini CLI 세션(`~/.gemini/tmp`), Cursor 에이전트 대화 기록(`~/.cursor/projects/*/agent-transcripts`. Cursor가 이 형식을 공개 문서로 제공하지 않으므로 최선을 다해 읽습니다), GitHub Copilot 세션(`~/.copilot/session-state`에 있는 Copilot CLI와 VS Code Copilot 에이전트의 세션, VS Code 편집기 내 채팅의 `workspaceStorage/*/chatSessions`), OpenCode 세션(`~/.local/share/opencode/opencode.db`, 읽기 전용), CLI, VS Code 및 JetBrains 확장 프로그램의 Kilo Code 세션(`~/.local/share/kilo/kilo.db`, 읽기 전용), VS Code 확장 프로그램, CLI 및 JetBrains 플러그인의 Cline 세션(`~/.cline/data/sessions`, 그리고 Cline 4 이전의 작업은 VS Code의 `globalStorage/saoudrizwan.claude-dev/tasks`), Antigravity 대화(`~/.gemini/antigravity-cli/brain` 및 `~/.gemini/antigravity/brain`에 있는 `agy` CLI와 데스크톱 앱의 대화 기록. Antigravity가 이 형식을 공개 문서로 제공하지 않으므로 최선을 다해 읽습니다), GitHub에 작성한 풀 리퀘스트 리뷰 댓글(본인의 `gh` 로그인을 통해). 세션이 실행된 각 프로젝트에서는 `.git`(저장소 파악용), 파일 이름, `package.json` 같은 빌드 매니페스트(기술 스택 파악용)를 읽습니다. 소스 코드나 커밋 기록은 절대 읽지 않습니다. 에이전트 세션에서는 각 메시지 전후로 에이전트가 편집한 파일의 **경로**도 기록하므로(내용은 절대 기록하지 않음) 코드베이스의 특정 부분에 대한 규칙을 그 부분으로 한정할 수 있습니다.
- **보내는 내용과 대상:** 내가 보낸 메시지의 짧은 발췌문을 비밀 정보를 가린 채 **본인의** `claude`, `codex` 또는 `gemini` 명령줄을 통해 보냅니다. 평소 세션과 같은 방식입니다. API 키, 토큰, 개인 키, 이메일, 전화번호는 먼저 제거되며, 모델이 반환하는 내용에서도 다시 제거됩니다.
- **저장 위치:** 모든 것은 `~/.justlikeme`(Windows에서는 `%APPDATA%\JustLikeMe`)에 저장되며 본인만 읽을 수 있습니다. JustLikeMe 서버도 원격 측정도 없습니다.
- **기타 네트워크 호출:** `gh`는 GitHub API를 호출하며(리뷰 댓글 학습이 켜져 있을 때만), 데스크톱 앱은 실행 시 GitHub Releases에서 새 버전을 확인합니다. 업데이트는 다운로드되고 검증되지만 *다시 시작하여 설치*를 선택할 때만 설치됩니다. 설정 → 정보의 *업데이트 확인*은 클릭할 때만 npm에 최신 버전 번호를 묻습니다. 전체 목록은 [PRIVACY.md](PRIVACY.md)를 참고하십시오.
- **절대 하지 않는 일:** 어디에도 게시하지 않고, 코드를 변경하지 않으며, 커밋, push, 병합을 하지 않습니다. Claude Code나 Gemini CLI를 통한 학습은 도구 없이 실행됩니다. 텍스트를 넣고 텍스트를 받을 뿐입니다. Codex는 도구를 끌 수 없어 읽기 전용 샌드박스에서 실행됩니다. 파일을 읽을 수는 있지만 쓰거나 네트워크를 사용할 수는 없습니다.

## 설치

**Claude Code**, **Codex** 또는 **Gemini CLI**가 설치되어 있고 로그인되어 있어야 합니다. 학습은 설정 → 학습에서 선택한 에이전트를 통해 실행됩니다(처음 실행할 때 작동하는 첫 번째 에이전트가 선택됩니다). Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity 세션도 읽고 규칙도 전달받지만, 학습을 실행할 수는 없습니다. GitHub CLI(`gh`)는 선택 사항이며 리뷰 댓글에서 학습할 때 사용합니다.

| 플랫폼 | 다운로드 | 참고 |
|---|---|---|
| macOS (Apple Silicon / Intel) | [Releases](https://github.com/zestworks-io/justlikeme/releases)의 `.dmg` | 아직 Apple 서명이 없습니다. 처음에는 **그래도 열기**를 선택하십시오(아래 참고) |
| Windows 10+ | Releases의 `.msi` 또는 `.exe` | 초기 빌드는 서명되지 않았습니다. SmartScreen 창에서 **추가 정보 → 실행**을 선택하십시오 |
| Linux | Releases의 `.AppImage`, `.deb` 또는 `.rpm` | |
| 명령줄(모든 OS) | `npm install -g justlikeme` | Node.js 22.13 이상 필요 |

**macOS 앱을 처음 열 때.** 아직 Apple 서명이 없어 macOS가 JustLikeMe를 *확인할 수 없다*고 표시합니다. **완료**를 클릭하고 시스템 설정 → 개인정보 보호 및 보안을 연 다음, JustLikeMe가 차단되었다는 메시지까지 스크롤하여 **그래도 열기**를 선택하고 확인하십시오. 한 번만 하면 됩니다(또는 터미널에서 `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` 실행). 서명이 없기 때문에 업데이트 후 macOS가 데스크탑, 문서 등의 폴더 접근을 다시 물을 수 있습니다. 스위치가 켜져 있는데도 폴더가 계속 차단되면 개인정보 보호 및 보안 → 파일 및 폴더에서 껐다가 다시 켜십시오.

앱은 처음 실행할 때 `claude`, `codex`, `gemini`, `gh`를 확인하고, 없는 항목을 설치하거나 로그인하는 명령을 보여 줍니다.

JustLikeMe는 Claude Code를 `--setting-sources ""`로 시작하므로 Claude Code 설정 파일(훅, 권한)은 JustLikeMe 실행에 불러오지 않습니다. 따라서 설정에서만 구성한 로그인 방식(`apiKeyHelper`, 또는 `~/.claude/settings.json`의 `env`를 통한 Amazon Bedrock / Google Vertex AI)은 JustLikeMe 실행에 사용되지 않습니다. `claude auth login`으로 로그인하거나, JustLikeMe가 시작되는 환경에 해당 환경 변수를 설정하십시오. 설정에서 이 중 하나를 사용하면 `jlm doctor`가 경고합니다.

Gemini CLI에는 설정을 건너뛰거나 채팅을 저장하지 않는 방법이 없으므로, Gemini CLI를 통한 학습은 다르게 작동합니다. 모든 호출은 JustLikeMe 전용 폴더(`~/.justlikeme/gemini/runs`)에서 MCP 도구를 포함한 모든 도구를 숨기는 Admin 등급 정책으로, 확장 프로그램이나 MCP 서버 없이 실행됩니다. Gemini CLI가 그 호출에 대해 저장한 채팅은 이후 삭제되며, JustLikeMe는 이를 사용자의 말로 다시 읽지 않습니다. Gemini CLI 훅은 여전히 실행되며, `~/.gemini/GEMINI.md`도 읽는 내용에 포함됩니다. Gemini CLI는 설정에 인증 방식이 지정되어 있거나(첫 대화형 실행 시 지정됨) `GEMINI_API_KEY`(또는 다른 인증 변수)가 설정되어 있으면 로그인된 것으로 간주됩니다.

## 작동 방식

1. **읽기** — 새 Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity 세션을 10분마다 읽습니다. 직접 입력한 메시지만 반영되며, 에이전트의 답변은 무엇을 바로잡으려 했는지 이해하는 데만 사용됩니다. 세션 페이지에서 프로젝트(GitHub 리뷰 댓글을 포함한 저장소 전체)나 개별 세션을 제외할 수 있습니다. 그곳에서 한 말은 삭제되며, 제외된 프로젝트에는 규칙이 기록되지 않습니다.
2. **정제** — 기본적으로 4시간마다(설정 → 학습 → *학습 주기*: 1, 2, 4, 6, 12시간 또는 하루에 한 번. *지금 실행*으로 언제든 실행 가능) 내가 한 말을 묶어 플레이북에 들어갈 규칙 후보로 만듭니다. 모두가 같은 기본 플레이북으로 시작하며, 개발자의 하루 순서대로 디자인 및 UX, AI 기능, 테스트(모바일, 웹, 백엔드), 글쓰기 및 문서, 릴리스, 리뷰 및 감사, 작업 방식이 있습니다. 이 구성은 작업 방식에 맞게 늘어납니다. 테스트 — 모바일은 iOS와 Android를 함께 다룹니다. 한 플랫폼 전용 규칙은 적용 대상이 그 플랫폼으로 한정되어 iOS(또는 Android) 프로젝트에만 기록됩니다. 첫 학습이 끝나면 온보딩에서 '내 플레이북'을 보여 줍니다. 내가 한 모든 말에서 제안된 플레이북과, 관련 내용이 발견되었거나 프로젝트가 해당되는 다른 기본 플레이북(항상 유지되는 작업 방식을 제외한 모든 플레이북)이 체크되어 있습니다. 검토 전에 유지하거나, 이름을 바꾸거나, 체크를 해제하십시오. 그 후 어떤 플레이북도 다루지 않는 주제를 여러 규칙이 공유하면(작업 방식에 쌓이거나 범위가 넓어진 플레이북 안에서), 학습이 수신함에 새 플레이북을 제안합니다. 만들면(원하면 이름을 바꿔서) 해당 규칙이 그리로 옮겨지고, 괜찮다고 하면 다시는 제안되지 않습니다. 각 규칙에는 유형(규칙, 절차, 환경 설정, 레드라인), 적용 대상(모든 곳, 플랫폼, 또는 하나의 프로젝트), 선택적으로 대상 파일(`packages/ui/**` 또는 `**/*.test.ts`에 대한 "다음 파일 작업 시에만". 그 말을 할 때 에이전트가 편집하던 파일에서 제안됨), 그리고 근거가 되는 인용이 있습니다.
3. **검토** — 수신함에서 각 후보를 수락, 편집, 적용 대상 변경 또는 거절합니다. 나만의 작업 기준만 제안되며, 제품 결정(특정 앱의 기능, 가격, 화면)은 제외됩니다. 겹치는 제안은 하나의 짧은 규칙으로 합쳐지므로 같은 내용을 두 번 검토하지 않습니다. 세 번 이하로 한 말은 네 번째로 말할 때까지 기다립니다(레드라인은 예외. 필요한 횟수는 설정 → 학습에서 바꿀 수 있습니다). 수신함은 메일 수신함처럼 선택한 항목 옆에 그룹별 목록으로 표시됩니다. 제안된 플레이북, 수락한 규칙과의 모순(그 규칙을 대체하거나 둘 다 유지하며, 실수로 처리되는 일은 없음), 에이전트가 지키지 않는 규칙, 플레이북별로 묶인 새 규칙, 그리고 접힌 상태로 이미 수락한 규칙에 포함된 항목, 오래되었을 수 있는 규칙, 더 많은 언급을 기다리는 항목이 있습니다. 수락한 규칙(적용 범위가 같거나 더 넓은 규칙)을 다시 말하는 것에 불과한 제안은 저절로 그 규칙에 인용으로 더해지며, 그 밖에 이미 포함된 제안은 하나씩 또는 한꺼번에 병합합니다. 결정할 항목이 10개를 넘으면 가장 중요한 항목부터(모순, 그다음 나머지) 10개씩 나오며, 사이드바 배지에는 이번 묶음에서 남은 수가 표시됩니다. *모두 보기*를 누르면 전부 볼 수 있습니다. 행을 선택하면 전체 내용을 볼 수 있습니다. 새 규칙은 행에서 바로 결정하거나(마우스를 올리거나 A / R. J / K로 이동, X로 체크. 제안된 플레이북에서는 A로 만들고 R로 거절), 여러 개를 체크해 함께 수락하거나 거절할 수 있습니다. 창이 좁으면 목록과 항목이 번갈아 표시됩니다. 각 카드에는 내가 한 말 중 가장 핵심적인 말이 표시됩니다. 거절한 규칙은 다시 제안되지 않으며, 편집한 내용도 학습에 반영됩니다. 이번 묶음을 검토하고 싶지 않으신가요? 수신함의 *대신 결정* 버튼으로 한 번(또는 계속) 결정을 맡길 수 있습니다. 아예 검토하고 싶지 않으신가요? 설정 → 학습 → 제안 검토를 *대신 결정*으로 설정하십시오(온보딩 중에 선택할 수도 있습니다). 학습이 실행될 때마다 JustLikeMe가 학습한 내용을 수락하고, 반복된 내용을 기존 규칙에 병합하고, 제안된 플레이북을 만들고, 지켜지지 않는 규칙에 더 단호한 문구를 적용한 뒤 적용합니다. 모순과 오래된 규칙은 여전히 직접 결정해야 하며, 링크, 명령, 설정(환경 변수나 플래그), 자격 증명 경로, 또는 직접 쓴 메시지에 없는 표현(에이전트 답변이나 붙여넣은 내용에서 왔을 수 있음)이 담긴 제안도 마찬가지입니다. 직접 쓰지 않은 글이 읽히지 않은 채 에이전트에 전달되는 일은 없습니다. 매번의 처리는 활동에 *대신 결정함*으로 표시되고, 모든 규칙은 삭제할 수 있고 모든 적용은 취소할 수 있습니다.
4. **적용** — 수락한 규칙은 `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`의 명확히 표시된 섹션에 기록되며, 각 플레이북은 각 에이전트의 스킬이 됩니다(Codex의 스킬은 Codex가 현재 찾는 위치인 `~/.agents/skills`에 있으며, 이전 버전이 `~/.codex/skills`에 남긴 링크는 제거됩니다). 프로젝트 규칙은 `CLAUDE.local.md`에 기록됩니다. 커밋되지 않는 프로젝트 파일이 없는 Codex와 Gemini CLI는 자체 파일의 프로젝트 섹션으로 받습니다. `~/.claude/CLAUDE.md`와 `~/.claude/skills`를 직접 읽는 Cursor는 프로젝트마다 항상 적용되는 `.cursor/rules/justlikeme.mdc`를 받습니다. GitHub Copilot은 `~/.copilot/copilot-instructions.md`를 받습니다(Copilot CLI가 읽으며, VS Code 편집기 내 에이전트는 `chat.useClaudeMdFile`이 켜져 있으면 대신 `~/.claude/CLAUDE.md`를 읽습니다). OpenCode는 자체 `~/.config/opencode/AGENTS.md`가 없는 동안 `~/.claude/CLAUDE.md`를 읽습니다. JustLikeMe는 *OpenCode에 별도 파일 제공*을 선택하지 않는 한 그대로 두며, 이를 선택하면 CLAUDE.md에 작성한 내용이 옮겨집니다. Kilo Code도 `~/.config/kilo/AGENTS.md`에 대해 같은 방식으로 동작합니다. JustLikeMe는 이 파일을 만들지 않으며, 파일이 이미 있을 때만 기록합니다. Cline은 자체 파일 `~/.cline/rules/justlikeme.md`를 받습니다. Antigravity는 `~/.gemini/GEMINI.md`를 읽으므로, Antigravity가 켜져 있는 동안에는 Gemini CLI의 스위치가 꺼져 있어도 해당 블록이 계속 기록됩니다(Gemini CLI의 스킬은 Antigravity용으로 링크되지 않습니다). Copilot, OpenCode, Kilo Code, Cursor는 Claude Code의 스킬을 읽으므로 별도 사본을 받지 않습니다. 파일로 한정된 규칙은 각 에이전트의 형식으로 기록됩니다. Claude Code의 `.claude/rules/jlm-*.md`(`paths:`), Cursor의 `.cursor/rules/justlikeme-*.mdc`(`globs:`), Copilot의 `.instructions.md`(`applyTo:`)이며, 이런 형식이 없는 에이전트는 "When working on …:" 제목 아래에 받습니다. `CLAUDE.local.md`와 JustLikeMe가 만드는 모든 프로젝트 파일은 추적되는 `.gitignore`가 아니라 저장소 자체의 `.git/info/exclude`를 통해 git에서 제외됩니다. (에이전트 페이지에서 Claude Code와 Codex는 *각 프로젝트의 CLAUDE.md에도 쓰기* / *AGENTS.md* 스위치 하나를 공유하며, 이 스위치는 프로젝트 규칙을 두 파일에도 기록합니다. 이 파일들은 보통 git으로 추적됩니다.) 컴퓨터에 설치된 에이전트에만 기록합니다. 사이드바의 에이전트 페이지에는 선택한 에이전트 옆에 모든 에이전트가 나열되며(설치된 에이전트가 먼저, 점은 확인이 필요한 에이전트 표시), 학습 대상, 규칙을 읽는 정확한 파일(미리 보기 포함), 전달 대기 중인 규칙 변경 사항(diff를 검토하고 해당 에이전트에만 적용 가능), 원클릭으로 고칠 수 있는 문제, 그리고 두 개의 스위치(세션에서 학습, 내 규칙 전달. 끄면 다음 적용 시 규칙이 제거됨)가 표시됩니다. 적용에는 전용 페이지인 사이드바의 **적용**이 있고, 그 배지는 들어가거나 빠질 규칙 수를 셉니다(그런 규칙은 플레이북에 *아직 적용 안 됨*으로 표시됩니다). 수신함에는 *검토 후 적용* 알림이 나타나며(배치를 마치거나 모두 결정했을 때는 첫 번째 버튼), 이 페이지를 엽니다. 페이지에는 나갈 규칙과 각 규칙이 가는 에이전트(새 규칙, 에이전트에 전달된 뒤 바뀐 규칙, 또는 새 위치로만 가는 규칙)가 나열되며, 각각 나가기 전에 편집, 보류(플레이북에는 남기지만 다시 보낼 때까지 보내지 않음), 삭제할 수 있습니다. 빠질 줄과 그 에이전트, 그리고 기록 대상 에이전트(여기서 중지 가능)도 표시됩니다. diff를 먼저 확인할 수 있고, 이전의 각 적용에서 넣고 뺀 규칙을 볼 수 있으며, 모든 적용은 취소할 수 있습니다. 미리 보기와 적용 사이에 편집한 파일은 편집 내용이 유지됩니다. JustLikeMe의 섹션은 그 시점의 파일에 삽입되며, 변경된 JustLikeMe 전용 파일은 건너뜁니다. 파일은 한 번에 교체되며(심볼릭 링크인 `~/.claude/CLAUDE.md`는 심볼릭 링크로 유지됨), 앱에서든 `jlm`에서든 적용은 한 번에 하나씩만 실행됩니다.
5. **효과가 있나요?** — 규칙이 에이전트에 전달된 후에도 같은 말을 다시 한다면 에이전트가 그 규칙을 지키지 않는다는 뜻입니다. 적용 후 시작된 두 개 이상의 에이전트 세션에서(해당 규칙이 적용되는 프로젝트에서) 다시 말한 규칙은 수신함에 *지켜지지 않음*으로 표시되며, 인용과 모델이 제안한 더 단호한 문구(학습 중 문구마다 한 번 요청)가 함께 표시됩니다. 그 문구를 사용하거나, 레드라인으로 만들거나, 편집하거나, 계속 지켜볼 수 있습니다. 규칙의 문구나 유형을 바꾸거나 적용을 취소하면 집계가 다시 시작됩니다.
6. **정리** — 90일 동안 작업하지 않은 프로젝트나 플랫폼으로 한정된 규칙(또는 프로젝트 폴더가 없어진 규칙) 중 그 기간에 아무도 말하지 않은 규칙은 *오래되었을 수 있음*으로 표시됩니다. 제거하거나 90일 더 유지할 수 있습니다. 모든 곳에 적용되는 규칙은 아무도 말하지 않은 채 120일(수락한 시점부터 계산)이 지나야 표시되며, 제거가 아니라 확인을 위한 것입니다. 에이전트가 지키는 규칙은 다시 말할 일이 거의 없기 때문입니다.

설정 → 학습에서는 월간 학습 예산, 기록 읽기용 모델, 결정하지 않은 제안이 수신함에 남아 있는 기간(기본 30일), 활동 기록 보관 기간(기본 90일. 이번 달 기록은 항상 보관)도 설정할 수 있습니다.

플레이북은 `~/.justlikeme/playbooks/`에 있는 일반 Markdown 파일입니다. 원하면 직접 편집할 수 있으며, JustLikeMe 없이도 계속 작동합니다. 플레이북 페이지에서 새 플레이북으로 직접 플레이북을 추가할 수 있고, 플레이북 편집으로 이름을 바꾸거나, 포함할 내용(학습이 이를 기준으로 제안을 분류)과 에이전트가 사용할 시점(스킬을 찾는 기준이 되는 문장)을 지정할 수 있습니다. 각 섹션(레드라인, 규칙, 절차, 환경 설정)에는 모두 편집이 있습니다. 규칙을 텍스트와 적용 대상의 행으로 편집하며 추가, 제거, (절차의 경우) 순서 변경을 할 수 있고, 유지되는 각 규칙의 기록은 자동으로 관리됩니다(제거한 규칙은 삭제된 것으로 간주되어 다시 제안되지 않습니다). 메모나 직접 만든 섹션을 위해서는 전체 파일을 텍스트로 편집을 사용하십시오. 모든 플레이북은 삭제할 수 있으며 그 규칙은 선택한 플레이북으로 옮겨집니다. 단, 작업 방식은 예외입니다. 다른 곳에 맞지 않는 규칙이 들어가는 곳이며, 이름은 바꿀 수 있습니다. 이전 버전에서 병합된 플레이북(테스트 — iOS와 Android는 테스트 — 모바일로, 문서는 글쓰기 및 문서로)은 처음 시작할 때 옮겨지며, 해당 파일은 `*.md.merged-*`로 다른 파일 옆에 보관됩니다. 다음 적용 시 해당 스킬이 교체됩니다.

## 명령줄

```
jlm ui                 브라우저에서 앱 열기(필요하면 백그라운드 서비스 시작)
jlm daemon             백그라운드 서비스를 포그라운드에서 실행
jlm status             학습한 내용과 백그라운드 서비스 실행 여부
jlm doctor             에이전트(Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity)와 GitHub CLI 확인
jlm learn              새 세션을 지금 읽고 학습(앱의 '지금 실행'처럼 에이전트를 사용)
jlm apply --dry-run    에이전트에 기록될 내용 보기
jlm apply              기록하기(`jlm undo <id>`용 id 출력)
jlm undo <id>          적용 되돌리기
jlm upgrade            jlm과 웹 UI, 그리고 열려 있으면 데스크톱 앱까지 최신 버전으로 업데이트(--check는 확인만)
jlm uninstall          JustLikeMe가 기록한 모든 것을 제거하고, 로그인 시 열리지 않게 하고, ~/.justlikeme 삭제
jlm uninstall --keep-data   위와 같지만 ~/.justlikeme(규칙, 플레이북, 기록)는 유지
```

`daemon`을 제외한 모든 명령은 기계가 읽을 수 있는 출력을 위한 `--json`을 지원하며, 모든 명령이 `-h` / `--help`를 지원합니다. id 없이 `jlm undo`를 실행하면 최근 적용 목록이 표시되고, `jlm uninstall`은 터미널에서 먼저 확인을 요청합니다(`--yes`로 생략, 스크립트에서는 필수).

앱이나 `jlm daemon`이 실행 중이면 `jlm apply`와 `jlm undo`는 그것을 통해 실행됩니다. `jlm uninstall`은 먼저 종료해야 합니다. 적용이 기록해 둔 모든 블록, 규칙 파일, 프로젝트 파일, 스킬 링크, 무시 항목(그리고 현재 규칙이 기록할 JustLikeMe의 모든 항목)을 제거하지만, JustLikeMe의 마커가 남아 있는 곳에서만 제거합니다. 이후 직접 관리하게 된 파일은 남겨 둔 항목으로 표시되며 건드리지 않습니다. macOS와 Linux에서는 앱의 로그인 항목을 제거하고, Windows에서는 이를 끄는 위치를 알려 줍니다. 그런 다음 제거한 것과 남긴 것을 출력하며, 앱 자체는 직접 휴지통으로 옮기면 됩니다.

## 에이전트 추가

각 에이전트는 `packages/core/src/agents/descriptors.ts`의 항목 하나입니다. 홈 위치, 전역 규칙 파일, 프로젝트 규칙이 기록되는 위치, 자체 스킬이 있는지 또는 Claude Code의 스킬을 읽는지, 경로로 한정된 규칙을 받는 방식, 세션 리더가 들어 있습니다. 세션 리더는 `packages/core/src/sources/`에 있습니다. `Source` 인터페이스(`home()`, `files(home)`, `parse(file)`, 그리고 세션이 파일 하나씩으로 되어 있지 않은 경우 `stat(file)`)를 구현하여 사용자가 입력한 메시지만 `isOriginal: true`로 반환하고(해당 메시지에는 `sources/edits.ts`를 통해 에이전트가 편집한 파일 포함), `packages/core/test/`의 기존 테스트 옆에 픽스처 기반 테스트를 추가하십시오.

## 개발

```
pnpm install
pnpm -r test                                   # 모든 테스트
pnpm --filter @justlikeme/ui dev               # 핫 리로드가 되는 UI
pnpm --filter @justlikeme/desktop tauri dev    # 데스크톱 앱(Rust 필요)
node apps/desktop/scripts/smoke.mjs            # 데스크톱 스모크 테스트
```

작업 흐름은 [CONTRIBUTING.md](CONTRIBUTING.md)를, 구성 요소가 어떻게 맞물리는지는 [ARCHITECTURE.md](ARCHITECTURE.md)를 참고하십시오. 보안 신고: [SECURITY.md](SECURITY.md).

## 라이선스

MIT © Zestworks. 앱은 English, 简体中文, 繁體中文, 日本語, 한국어, Español을 지원합니다(설정 → 일반 → 언어). 규칙은 작성한 언어 그대로 유지됩니다.

JustLikeMe는 독립 프로젝트로, Anthropic, OpenAI, Google, GitHub, Anysphere(Cursor), OpenCode 프로젝트, Kilo Code, Cline과 제휴하거나 그들의 보증을 받지 않았습니다. Claude Code, Codex, Gemini CLI, GitHub Copilot, Cursor, OpenCode, Kilo Code, Cline, Antigravity는 각 소유자의 상표이며, JustLikeMe가 함께 동작하는 도구를 알리기 위해서만 언급합니다.

빌드에는 각자의 라이선스를 따르는 서드파티 소프트웨어가 포함되어 있습니다. `scripts/notices.mjs`가 각 빌드에 그 고지 사항을 `THIRD_PARTY_NOTICES.txt`로 기록하며, 앱과 `jlm ui`의 설정 → 일반 → 오픈 소스 라이선스에서 볼 수 있습니다.
