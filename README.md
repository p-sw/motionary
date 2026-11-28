# Motionary

유튜브 영상에서 영상 기법을 뽑아 **스킬**로 만들고, 그 기법으로 새 영상을 만들고 고치는 **로컬 전용** 웹앱입니다.

- **라이브러리**: 유튜브 링크(또는 영상 파일)를 주면 장면을 나누고, AI가 장면마다 쓰인 기법(전환, 타이포, 카메라, 모션, 색, 리듬…)을 다른 에이전트가 따라 할 수 있는 Markdown 스킬로 씁니다. 기법은 추가·수정·삭제·복제할 수 있어요.
- **만들기**: 대본과 사진을 주고 라이브러리에서 기법을 고르면, AI가 [lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar)의 방식(장면을 `render(t)` 웹 페이지로 코드로 그리고, 프레임 단위로 렌더링하고, 음성·음악을 섞음)으로 클립을 만듭니다. 내장 에디터에서 영상을 보며 시간(또는 구간)과 수정 내용을 남기면 그 부분만 고쳐 새 버전을 만들어요.
- **합치기**: 클립들을 순서대로 이어(컷·페이드·크로스페이드, 자르기) 하나의 긴 영상으로 만듭니다. 합친 영상에서 남긴 수정 노트는 해당 클립의 시간으로 바뀌어 그 클립으로 전달되고, 고친 뒤 다시 합칩니다. "편집 수정"으로 표시한 노트는 AI가 순서·자르기·전환을 고칩니다.

## AI는 어떻게 붙나요

API 키를 쓰지 않습니다. 이 컴퓨터에 **로그인된 CLI**를 [Agent Client Protocol(ACP)](https://agentclientprotocol.com)로 실행해서, 이미 쓰고 있는 구독 사용량으로 처리합니다.

| 에이전트 | 실행 명령 (기본값) | 로그인 |
|---|---|---|
| Claude Code | `npx -y @agentclientprotocol/claude-agent-acp@latest` | 터미널에서 `claude` 실행 후 로그인 |
| Codex | `npx -y @agentclientprotocol/codex-acp@latest` | `codex login` (ChatGPT 계정) |
| Antigravity | `agy acp --dangerously-skip-permissions` | `agy` 실행 후 로그인 (또는 `agy acp --login`) |

명령과 인자는 **설정** 페이지에서 바꿀 수 있고, "연결 확인"으로 로그인 상태를 바로 볼 수 있어요. 작업마다 어떤 에이전트를 쓸지 고를 수 있습니다. 에이전트별 **모델**도 설정에서 고를 수 있어요: "연결 확인"을 누르면 에이전트가 ACP로 알려주는 모델 목록을 받아오고(세션 설정 옵션 `session/set_config_option`, 예전 방식인 `session/set_model`도 지원), "CLI 기본값"으로 두면 각 CLI가 원래 쓰는 모델을 씁니다. 고른 모델로 바꾸지 못하면 기본 모델로 계속하고 작업 로그에 이유를 남깁니다. 에이전트는 작업 폴더 안에서 자기 파일·셸 도구로 일하고, 권한 요청은 자동으로 승인됩니다(로컬 전용이라서).

### Claude Code에서 "Authentication required"가 날 때

`claude-agent-acp`는 자기 안에 들어 있는 Claude CLI로 일하고, 그 CLI가 로그인 정보를 못 찾으면 이 오류를 냅니다. Motionary는 이렇게 대응합니다.

- Motionary를 띄운 환경의 `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`(구독 로그인보다 우선하고, 오래된 키면 로그인 오류가 남)과 Claude Code 세션 안에서 띄웠을 때 생기는 `CLAUDECODE` 계열 변수는 에이전트에 넘기지 않습니다. API 키를 일부러 쓰려면 설정의 에이전트 `env`에 직접 넣으세요.
- 그래도 인증 오류가 나면, PATH(와 `~/.claude/local`, `~/.local/bin`, `/opt/homebrew/bin`)에서 설치된 `claude`를 찾아 `claude auth status`로 로그인을 확인하고, 로그인되어 있으면 `CLAUDE_CODE_EXECUTABLE`로 그 CLI를 쓰게 해서 한 번 다시 시도합니다. 성공하면 서버가 켜져 있는 동안 계속 그 CLI를 씁니다.
- 작업 로그에 에이전트가 보고한 인증 상태와 설치된 CLI의 로그인 상태가 남습니다. 둘 다 안 되면 터미널에서 `claude auth status`를 확인하고 `claude` → `/login`으로 구독 계정에 로그인하세요.

## 준비물

- Node 20+
- ffmpeg / ffprobe (lemo-opuscar 렌더링에는 **ffmpeg 7 이상**)
- Python 3.11+ (또는 uv): lemo-opuscar의 음성·음악 도구용
- 내레이션: [edge-tts](https://github.com/rany2/edge-tts) (설치하기에서 "음성(TTS) 도구 포함"을 고르면 lemo-opuscar 안에 깔려요, 또는 `pipx install edge-tts`). Mac이면 인터넷이 안 될 때 내장 `say`로 대신 읽어요. ElevenLabs는 설정에 API 키를 넣으면 쓸 수 있어요.
- git
- [yt-dlp](https://github.com/yt-dlp/yt-dlp): 유튜브 분석용 (`brew install yt-dlp` 또는 `pipx install yt-dlp`)
- 위 표의 CLI 중 하나 이상, 로그인된 상태

## 실행

```sh
npm install
npm run build      # 웹 화면 빌드
npm start          # http://127.0.0.1:5317
```

개발할 때는 `npm run dev` (백엔드 5317 + Vite 5173, http://127.0.0.1:5173 으로 접속).

처음 실행하면 **설정 → lemo-opuscar 라이브러리 → 설치하기**를 눌러 주세요. `~/lemo-opuscar`에 라이브러리를 받고 렌더링 도구(npm 패키지, 헤드리스 브라우저, Python venv, 선택 시 TTS·음악 도구)를 설치합니다. Claude Code 플러그인으로 이미 받아 둔 `~/lemo-opuscar`가 있으면 그대로 씁니다.

데이터(기법, 클립, 버전 영상, 작업 기록)는 `./data`에 저장됩니다. 다른 곳을 쓰려면 `MOTIONARY_DATA=/경로 npm start`.

서버는 기본으로 `127.0.0.1`에만 열리고, 다른 호스트 이름으로 들어온 요청은 거절합니다. 인증이 없으니 외부에 공개하지 마세요.

## 사용 흐름

1. **라이브러리**에서 유튜브 링크를 붙여 넣고 "분석해서 기법 만들기". 장면 나누기(ffmpeg) → 장면별 프레임·미리보기 → AI 분석 순서로 진행되고, 진행 상황은 오른쪽 위 "작업"과 각 카드의 "기록"에서 실시간으로 볼 수 있어요.
2. **만들기 → 새 클립**: 장면을 한 줄씩 채웁니다. 한 줄은 **[사진] [대본(여러 줄)] [추출 선택]**이에요. 사진은 클릭해서 고르거나, 복사한 이미지를 붙여넣거나(Ctrl/⌘+V), 끌어다 놓으면 되고 여러 장도 돼요(다른 장면으로 끌어 옮길 수도 있어요). "추출 선택"으로 그 장면에 쓸 기법을 라이브러리에서 고릅니다. 장면은 위아래로 옮기거나 지울 수 있고, 각 장면이 내레이션의 `[장면 N]`이 돼요. 아래에서 바탕 스타일(선택), 비율·내레이션·자막·음악을 정하고 "영상 만들기". 영상 하나에 보통 30~60분 걸립니다.
   - **길이는 내레이션이 정해요.** Motionary가 먼저 대본을 문장 단위로 TTS로 읽고(`[장면 N]`은 조금 더 쉬고, 다른 `[...]`·`(...)` 메모는 읽지 않아요), 읽는 시간이 그대로 클립 길이가 됩니다. 문장별 시간은 에이전트에게 전달돼 자막과 장면을 맞추고, 에이전트는 그림과 음악만 렌더링합니다. 그 위에 Motionary가 내레이션과 효과음을 입혀요.
   - **효과음**: 내레이션 칸에서 문장마다 "+ 효과음"으로 붙이고(문장 시작 기준 몇 초 뒤, 크기), 기본 효과음 9종(휙, 뿅, 띵, 셔터, 쿵 등, ffmpeg로 합성) 또는 직접 올린 파일을 고릅니다. 대본을 고쳐도 효과음은 그 문장을 따라 움직여요. 영상을 만든 뒤 효과음·목소리만 바꿨다면 "소리만 새 버전에 반영"으로 AI 없이 몇 초 만에 새 버전이 나옵니다.
3. 결과를 보며 고칠 곳에서 **N**(또는 "+ 수정 추가"). **< / >**(또는 "뒤로/앞으로")는 "간격"에 적은 초만큼 움직이고, **←/→**는 프레임 단위, **I/O**로 구간을 잡을 수 있어요. 타임라인의 장면 블록을 클릭하면 그 구간이 선택되고, 그 상태로 "+ 이 구간 수정"을 누르면 그 구간 전체에 대한 수정사항이 생겨요. 수정사항마다 **추출변경**으로 그 구간에 쓸 기법을 라이브러리에서 바꿀 수 있어요. 다 쓰면 "수정사항 적용" → 새 버전. 이전 버전은 그대로 남아 비교할 수 있어요. "코드 미리보기" 탭은 AI가 만든 `index.html`을 플레이어 시간에 맞춰 바로 그려 줍니다.
4. **합치기 → 새 합치기**: 완성된 클립을 추가하고 순서·버전·자르기·전환을 정한 뒤 "합치기". 합친 영상에서도 같은 방식으로 수정 노트를 남기면, 노트마다 어느 클립의 몇 초로 전달되는지 표시됩니다.

## 구조

```
server/   Express + TypeScript (tsx로 실행)
  src/acp/       ACP 클라이언트 (stdio JSON-RPC), 에이전트 세션 관리
  src/pipelines/ analyze (유튜브 → 기법), clip (생성·수정), sequence (합치기·수정)
  src/media/     ffmpeg (장면 감지, 프레임, 정규화, 크로스페이드 결합), yt-dlp, tts (Edge / say / ElevenLabs), sfx (기본 효과음)
  src/pipelines/narration.ts  대본 녹음, 효과음 믹스, 렌더 위에 소리 입히기
  src/prompts.ts 에이전트에게 주는 지시문과 프로젝트 파일 (MOTIONARY.md, BRIEF.md, 기법 스킬)
web/      React + Vite (라이브러리, 만들기 에디터, 합치기 에디터, 설정)
shared/   공용 타입, 타임라인 계산 (합친 영상 시간 ↔ 클립 시간)
```

클립 하나는 `data/clips/<id>/project/`가 에이전트의 작업 폴더입니다. 거기에 `MOTIONARY.md`(지시), `BRIEF.md`(대본·사진·기법·형식), `techniques/*.md`(고른 기법 스킬과 참고 이미지), `assets/`(사진)가 들어가고, 에이전트가 `index.html`, `build.sh`, `timeline.json`, `out/clip.mp4`를 만듭니다. 수정 라운드마다 `revisions/rNN/`에 노트와 해당 시점 스틸이 남습니다.

## 테스트

```sh
npm test           # 빠른 단위 테스트 (타임라인 계산, 파서, 모의 에이전트와 ACP 통신)
npm run test:e2e   # 로컬 전용: 실제 서버 + ffmpeg + 모의 ACP 에이전트로 분석 → 생성 → 수정 → 합치기 → 수정 전체 흐름
```

CLI 없이 화면을 둘러보려면 모의 에이전트로 띄울 수 있어요: `MOTIONARY_MOCK_AGENT=server/test/fixtures/mock-agent.mjs npm start`. 인터넷 없이 내레이션 흐름만 보려면 `MOTIONARY_TTS_FAKE=1`을 함께 주면 TTS 대신 길이만 맞춘 음을 씁니다.
