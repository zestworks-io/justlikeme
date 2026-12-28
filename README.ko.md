<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
나처럼 일하는 에이전트.<br>코딩 에이전트에게 반복해서 말하는 기준을 학습하고, 모든 에이전트가 읽는 곳에 기록합니다.
</h3>

<p align="center">
  <a href="LICENSE"><img alt="라이선스: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="버전" src="https://img.shields.io/badge/version-0.5.0-informational"></a>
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

**개인정보 우선:** JustLikeMe 서버도, 원격 측정도 없습니다. 학습할 때는 내가 쓴 메시지의 짧은 발췌문을 비밀 정보를 제거한 뒤 내 에이전트 CLI가 쓰는 모델로만 보내며, 다른 곳으로는 보내지 않습니다. [읽는 것과 보내는 것](#개인정보-보호).

<p align="center">
  <img alt="27초로 보는 JustLikeMe: 개발자가 세 프로젝트에서 에이전트에게 테스트를 실행하라고 네 번 말합니다. 받은함이 그 네 문장을 인용해 규칙 하나를 제안하고, 수락한 뒤 diff를 확인하고 적용하면 CLAUDE.md, AGENTS.md, GEMINI.md, Copilot 지침 파일에 같은 줄이 들어갑니다." src=".github/assets/demo.gif" width="800">
<br><sub>예시용으로 만든 데이터입니다. <code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code>를 실행하면 이 데이터로 앱이 시작됩니다.</sub>
</p>

## 빠른 시작

```
npm install -g justlikeme   # 또는 Releases에서 데스크톱 앱 다운로드(설치 참고)
jlm doctor                  # 에이전트와 gh를 확인하고, 설치하거나 로그인할 것을 알려 줍니다
jlm ui                      # 앱 열기: 온보딩 후 첫 학습 실행
```

수신함(또는 터미널에서 `jlm review`)에서 제안을 검토한 다음 적용하십시오(`jlm apply --dry-run`으로 diff를 먼저 확인하고, `jlm apply`로 기록하고, `jlm undo <id>`로 되돌릴 수도 있습니다).

## 개인정보 보호

- **읽는 내용:** Claude Code 세션(`~/.claude/projects`, Claude 데스크톱 앱의 Code 탭 세션과 VS Code 확장 프로그램의 세션도 여기에 저장됨), Claude 데스크톱 앱의 Cowork 세션(`~/Library/Application Support/Claude/local-agent-mode-sessions`), CLI와 IDE 확장 프로그램의 Codex 세션(`~/.codex/sessions` 및 `archived_sessions`), Gemini CLI 세션(`~/.gemini/tmp`), Cursor 에이전트 대화 기록(`~/.cursor/projects/*/agent-transcripts`. Cursor가 이 형식을 공개 문서로 제공하지 않으므로 최선을 다해 읽습니다), GitHub Copilot 세션(`~/.copilot/session-state`에 있는 Copilot CLI와 VS Code Copilot 에이전트의 세션, VS Code 편집기 내 채팅의 `workspaceStorage/*/chatSessions`), OpenCode 세션(`~/.local/share/opencode/opencode.db`, 읽기 전용), CLI, VS Code 및 JetBrains 확장 프로그램의 Kilo Code 세션(`~/.local/share/kilo/kilo.db`, 읽기 전용), VS Code 확장 프로그램, CLI 및 JetBrains 플러그인의 Cline 세션(`~/.cline/data/sessions`, 그리고 Cline 4 이전의 작업은 VS Code의 `globalStorage/saoudrizwan.claude-dev/tasks`), Antigravity 대화(`~/.gemini/antigravity-cli/brain` 및 `~/.gemini/antigravity/brain`에 있는 `agy` CLI와 데스크톱 앱의 대화 기록. Antigravity가 이 형식을 공개 문서로 제공하지 않으므로 최선을 다해 읽습니다), GitHub에 작성한 풀 리퀘스트 리뷰 댓글(본인의 `gh` 로그인을 통해). 세션이 실행된 각 프로젝트에서는 `.git`(저장소 파악용), 파일 이름, `package.json` 같은 빌드 매니페스트(기술 스택 파악용)를 읽습니다. 소스 코드나 커밋 기록은 절대 읽지 않습니다. 에이전트 세션에서는 각 메시지 전후로 에이전트가 편집한 파일의 **경로**도 기록하므로(내용은 절대 기록하지 않음) 코드베이스의 특정 부분에 대한 규칙을 그 부분으로 한정할 수 있습니다.
- **보내는 내용과 대상:** 내가 보낸 메시지의 짧은 발췌문을 비밀 정보를 가린 채 **본인의** `claude`, `codex` 또는 `gemini` 명령줄을 통해 보냅니다. 평소 세션과 같은 방식입니다. API 키, 토큰, 개인 키, 이메일, 전화번호는 먼저 제거되며, 모델이 반환하는 내용에서도 다시 제거됩니다.
- **저장 위치:** 모든 것은 `~/.justlikeme`(Windows에서는 `%APPDATA%\JustLikeMe`)에 저장되며 본인만 읽을 수 있습니다. JustLikeMe 서버도 원격 측정도 없습니다.
- **기타 네트워크 호출:** `gh`는 GitHub API를 호출하며(리뷰 댓글 학습이 켜져 있을 때만), 데스크톱 앱은 실행 시와 하루에 한 번(끌 수 있음) GitHub Releases에서 새 버전을 확인합니다. 업데이트는 다운로드되고 검증되지만 *다시 시작하여 설치*를 선택할 때만 설치됩니다. 설정 → 정보의 *업데이트 확인*은 클릭할 때만 npm에 최신 버전 번호를 묻습니다. 전체 목록은 [PRIVACY.md](PRIVACY.md)를 참고하십시오.
- **절대 하지 않는 일:** 어디에도 게시하지 않고, 코드를 변경하지 않으며, 커밋, push, 병합을 하지 않습니다. Claude Code나 Gemini CLI를 통한 학습은 도구 없이 실행됩니다. 텍스트를 넣고 텍스트를 받을 뿐입니다. Codex는 도구를 끌 수 없어 읽기 전용 샌드박스에서 실행됩니다. 파일을 읽을 수는 있지만 쓰거나 네트워크를 사용할 수는 없습니다.

## 설치

**Claude Code**, **Codex** 또는 **Gemini CLI**가 설치되어 있고 로그인되어 있어야 합니다. 학습은 설정 → 학습에서 선택한 에이전트를 통해 실행됩니다(처음 실행할 때 작동하는 첫 번째 에이전트가 선택됩니다). Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity 세션도 읽고 규칙도 전달받지만, 학습을 실행할 수는 없습니다. GitHub CLI(`gh`)는 선택 사항이며 리뷰 댓글에서 학습할 때 사용합니다.

| 플랫폼 | 다운로드 | 참고 |
|---|---|---|
| 명령줄(모든 OS) | `npm install -g justlikeme` | Node.js 22.13 이상 필요 |
| macOS (Apple Silicon / Intel) | [Releases](https://github.com/zestworks-io/justlikeme/releases)의 `.dmg` | 아직 Apple 서명이 없습니다. 처음에는 **그래도 열기**를 선택하십시오(아래 참고) |
| Windows 10+ | Releases의 `.msi` 또는 `.exe` | 초기 빌드는 서명되지 않았습니다. SmartScreen 창에서 **추가 정보 → 실행**을 선택하십시오 |
| Linux | Releases의 `.AppImage`, `.deb` 또는 `.rpm` | |

**macOS 앱을 처음 열 때.** 아직 Apple 서명이 없어 macOS가 JustLikeMe를 *확인할 수 없다*고 표시합니다. **완료**를 클릭하고 시스템 설정 → 개인정보 보호 및 보안을 연 다음, JustLikeMe가 차단되었다는 메시지까지 스크롤하여 **그래도 열기**를 선택하고 확인하십시오. 한 번만 하면 됩니다(또는 터미널에서 `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` 실행). 서명이 없기 때문에 업데이트 후 macOS가 데스크탑, 문서 등의 폴더 접근을 다시 물을 수 있습니다. 스위치가 켜져 있는데도 폴더가 계속 차단되면 개인정보 보호 및 보안 → 파일 및 폴더에서 껐다가 다시 켜십시오.

앱은 처음 실행할 때 `claude`, `codex`, `gemini`, `gh`를 확인하고, 없는 항목을 설치하거나 로그인하는 명령을 보여 줍니다.

JustLikeMe는 Claude Code를 `--setting-sources ""`로 시작하므로 Claude Code 설정 파일(훅, 권한)은 JustLikeMe 실행에 불러오지 않습니다. 따라서 설정에서만 구성한 로그인 방식(`apiKeyHelper`, 또는 `~/.claude/settings.json`의 `env`를 통한 Amazon Bedrock / Google Vertex AI)은 JustLikeMe 실행에 사용되지 않습니다. `claude auth login`으로 로그인하거나, JustLikeMe가 시작되는 환경에 해당 환경 변수를 설정하십시오. 설정에서 이 중 하나를 사용하면 `jlm doctor`가 경고합니다.

Gemini CLI에는 설정을 건너뛰거나 채팅을 저장하지 않는 방법이 없으므로, Gemini CLI를 통한 학습은 다르게 작동합니다. 모든 호출은 JustLikeMe 전용 폴더(`~/.justlikeme/gemini/runs`)에서 MCP 도구를 포함한 모든 도구를 숨기는 Admin 등급 정책으로, 확장 프로그램이나 MCP 서버 없이 실행됩니다. Gemini CLI가 그 호출에 대해 저장한 채팅은 이후 삭제되며, JustLikeMe는 이를 사용자의 말로 다시 읽지 않습니다. Gemini CLI 훅은 여전히 실행되며, `~/.gemini/GEMINI.md`도 읽는 내용에 포함됩니다. Gemini CLI는 설정에 인증 방식이 지정되어 있거나(첫 대화형 실행 시 지정됨) `GEMINI_API_KEY`(또는 다른 인증 변수)가 설정되어 있으면 로그인된 것으로 간주됩니다.

## 작동 방식

1. **읽기:** 에이전트 세션에서 직접 입력한 메시지를(원하면 GitHub 리뷰 댓글도) 10분마다 읽습니다.
2. **추출:** 4시간마다, 반복해서 말한 내용을 규칙 제안으로 정리하며 제안마다 내가 한 말을 인용합니다. 기본적으로 4번 말하면 제안되고, 레드라인(에이전트가 절대 하면 안 되는 일)은 바로 제안됩니다.
3. **검토:** 받은함에서 하나씩 수락, 편집, 거절합니다. 거절한 규칙은 다시 제안되지 않습니다.
4. **적용:** diff를 확인한 뒤 각 에이전트 자체 파일의 표시된 구역과 스킬에 규칙을 씁니다. 내가 쓴 글은 바뀌지 않으며, 모든 적용은 되돌릴 수 있습니다.
5. **확인:** 적용한 규칙을 두 개 이상의 세션에서 다시 말하면 지켜지지 않는 규칙으로 표시되고, 더 단호한 문구가 제시됩니다.

규칙은 모든 프로젝트, 특정 플랫폼, 한 프로젝트, 특정 파일에 적용할 수 있습니다. 각 단계와 에이전트별 파일은 [자세한 작동 방식(영어)](docs/how-it-works.md)에, 앱 사용법은 [사용자 가이드(영어)](docs/user-guide.md)에 있습니다.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="JustLikeMe 수신함: 플레이북별로 묶인 제안된 규칙들. 'main에 직접 push하지 않기'가 레드라인으로 표시되어 있고, 선택한 제안에 대한 개발자의 인용과 수락, 편집, 거절 버튼이 보입니다." src=".github/assets/inbox-light.png" width="800">
</picture>
</p>

## 다른 도구와 비교

같은 문제를 다루는 다른 도구도 있고, 그중 하나가 더 잘 맞을 수도 있습니다.

| | 학습 대상 | 쓰는 곳 | 이런 경우에 |
|---|---|---|---|
| **JustLikeMe** | 아홉 가지 에이전트의 세션과 내 GitHub 리뷰 댓글 | 각 에이전트 자체의 규칙 파일과 스킬 | 에이전트를 둘 이상 쓰고, 앱에서 규칙을 검토하고, 지켜지지 않는 규칙도 알고 싶을 때 |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | Claude Code(입력하는 즉시 또는 지난 세션) | `CLAUDE.md`, `AGENTS.md`, 스킬 파일 | 주로 Claude Code를 쓰고, 세션 안에서 바로 교정을 잡아내고 싶을 때 |
| [context-autopilot](https://www.npmjs.com/package/context-autopilot) | Claude Code와 Cursor 세션 | `CLAUDE.md`, `AGENTS.md` | 마찬가지로 내 말을 인용해 주는 작은 CLI나 MCP 서버, 또는 오래된 컨텍스트 파일을 찾는 CI 검사가 필요할 때 |
| [claude-doctor](https://github.com/millionco/claude-doctor) | Claude Code 세션 | 직접 붙여 넣을 규칙을 출력 | 세션 상태를 빠르게 진단하고 싶을 때 |

<sub>각 프로젝트의 문서 기준, 2026년 12월. 틀렸거나 오래된 내용이 있으면 이슈로 알려 주세요.</sub>

## 명령줄

```
jlm ui                 브라우저에서 앱 열기(필요하면 백그라운드 서비스 시작)
jlm daemon             백그라운드 서비스를 포그라운드에서 실행
jlm status             학습한 내용과 백그라운드 서비스 실행 여부
jlm doctor             에이전트(Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity)와 GitHub CLI 확인
jlm learn              새 세션을 지금 읽고 학습(앱의 '지금 실행'처럼 에이전트를 사용)
jlm review             대기 중인 제안 검토: 수락, 편집, 나중에, 거절을 키 하나로
jlm review list        제안을 ID와 함께 나열(jlm review accept|skip|reject <id>로 하나씩 결정)
jlm rules              수락한 규칙: 열어서 편집, 보류, 보내기, 적용 범위 변경, 삭제(--here: 이 폴더의 규칙만)
jlm add "<규칙>"       직접 규칙을 추가하고 바로 수락(플레이북과 종류를 주지 않으면 물어봄)
jlm config             설정: 골라서 변경(또는 config list, get <설정>, set <설정> <값>)
jlm apply --dry-run    에이전트에 기록될 내용 보기
jlm apply              기록하기(`jlm undo <id>`용 id 출력)
jlm undo <id>          적용 되돌리기
jlm export [playbook]  플레이북을 파일로 저장해 다른 사람에게 주거나 다른 컴퓨터로 옮기기
jlm import <file>      내보낸 플레이북의 규칙을 수신함에 넣기(수락 여부는 직접 결정)
jlm upgrade            jlm과 웹 UI, 그리고 열려 있으면 데스크톱 앱까지 최신 버전으로 업데이트(--check는 확인만)
jlm uninstall          JustLikeMe가 기록한 모든 것을 제거하고, 로그인 시 열리지 않게 하고, ~/.justlikeme 삭제
jlm uninstall --keep-data   위와 같지만 ~/.justlikeme(규칙, 플레이북, 기록)는 유지
```

`daemon`을 제외한 모든 명령은 기계가 읽을 수 있는 출력을 위한 `--json`을 지원하며, 모든 명령이 `-h` / `--help`를 지원하며, 해당 명령의 형식, 옵션, 키를 보여 줍니다. id 없이 `jlm undo`를 실행하면 최근 적용 목록이 표시되고, `jlm uninstall`은 터미널에서 먼저 확인을 요청합니다(`--yes`로 생략, 스크립트에서는 필수).

앱의 플레이북 페이지에서도 할 수 있습니다. 플레이북의 **내보내기…**, 전체의 **모두 내보내기…**, 여러 파일을 한 번에 고를 수 있는 **플레이북 가져오기**입니다.

앱이나 `jlm daemon`이 실행 중이면 무언가를 바꾸는 모든 `jlm` 명령은 그것을 통해 실행됩니다. `jlm uninstall`은 먼저 종료해야 합니다. 적용이 기록해 둔 모든 블록, 규칙 파일, 프로젝트 파일, 스킬 링크, 무시 항목(그리고 현재 규칙이 기록할 JustLikeMe의 모든 항목)을 제거하지만, JustLikeMe의 마커가 남아 있는 곳에서만 제거합니다. 이후 직접 관리하게 된 파일은 남겨 둔 항목으로 표시되며 건드리지 않습니다. macOS와 Linux에서는 앱의 로그인 항목을 제거하고, Windows에서는 이를 끄는 위치를 알려 줍니다. 그런 다음 제거한 것과 남긴 것을 출력하며, 앱 자체는 직접 휴지통으로 옮기면 됩니다.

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
