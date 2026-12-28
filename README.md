<p align="center">
  <img src="assets/branding/yolo-univ-logo.png" alt="YOLO UNIV" width="320">
</p>

<h1 align="center">YOLO UNIV — 졸업까지 자동사냥</h1>

<p align="center">
  경희대 LMS와 AI 에이전트를 연결해 공부의 편의를 높이고, ‘배운다는 것’의 의미를 묻는 macOS 앱<br>
  <sub>2026 AI·SW페스티벌 출품작 · 팀 LearningXXX</sub>
</p>

---

## 처음 사용하는 분께

현재 배포본은 [v1.0.0](docs/releases/v1.0.0.md)입니다. Apple Silicon Mac과 macOS 13 이상, 경희대 LMS 계정과 Claude Code 구독 로그인이 필요합니다. 학교 공식 서비스가 아니며 현재 설치 파일은 공증되지 않았습니다.

[설치 파일](https://github.com/lostmostcost/LearningXXX/releases/tag/v1.0.0) · [오류 신고·개선 제안](https://github.com/lostmostcost/LearningXXX/issues/new/choose) · [개인정보·보안 신고](SECURITY.md) · [개발판 변경 기록](CHANGELOG.md)

공개 신고에는 실제 강의 자료나 개인정보를 올리지 마세요. 제출과 출석 결과는 공식 LMS에서 확인하세요.

## 작품 소개

강의 자료를 내려받고, 녹음을 다시 듣고, 모르는 문장을 번역하고, 과제에 필요한 내용을 찾아 정리하는 일.
YOLO UNIV는 이 과정을 하나의 앱으로 연결합니다. 경희대 LMS의 자료와 강의 녹음·영상을 과목·주차별로 모으고,
**Claude Code**가 그 자료를 읽고 질문에 답하거나 학습 자료와 과제 초안을 만듭니다.

편리함을 끝까지 밀어붙이면 질문이 남습니다.
**“AI가 전문 지식으로 좋은 평가를 받는 결과물까지 만든다면, 인간은 무엇을 배워야 할까?”**
‘졸업까지 자동사냥’은 이 질문을 대학의 한 학기로 압축해 보여 주는 장치입니다.

같은 기능을 두 방식으로 쓸 수 있습니다.

| 선비(Prude) 모드 | YOLO 모드 |
|---|---|
| 자료 정리·설명·번역·복습으로 학생이 **직접 공부**하도록 돕습니다. | AI로 과제 초안을 만들고 학생이 결과를 검토합니다. |

## 주요 기능

앱은 **모으기 → 이해하기 → 만들기 → 맡기기** 순서로 이어집니다.

| 단계 | 할 수 있는 일 |
|---|---|
| **1. 모으기** | LMS 로그인 후 수강 과목 전체의 자료·공지·과제·강의계획서 자동 동기화, 주차별 정리, 내 파일 추가 · 대면 강의 녹음(일시정지·강제 종료 복구) · 온라인 강의 원본 받기 · Mac 안에서 자동 전사 |
| **2. 이해하기** | PDF 연속 보기와 선택 문장 번역·쉬운 설명 · 전사문 직접 고치기 · 과목·주차 자료를 근거로 답하는 채팅(파일 첨부·화면 캡처) · 과목·주차별 메모 · 내 Claude Code에 연결해 복습 노트와 시험 대비 |
| **3. 만들기** | 과제 안내와 전 주차 자료를 읽는 과제 전용 채팅 · AI 과제 초안 미리보기 · 대화가 만든 파일을 앱 안에서 보기·되돌리기 |
| **4. 맡기기** | 시간표와 “지금·다음 수업” 첫 화면 · 할 일·진행 상태 정리와 자동화 범위 설정 · 공식 플레이어 시청·출석 상태 추적 · 퀴즈 상태 확인 · 전사·다운로드 작업 큐 |
| **화면** | 상단 바에서 라이트·다크 테마를 한 번에 전환, 설정에서 시스템 설정 따르기 선택(재시작 후에도 유지) |

### 배포본과 개발판의 차이

- **진행 중:** 주차 설명 영상·과제 PDF/PPT 생성 엔진은 들어왔지만, 앱 화면과의 연결은 검토 중입니다. v1.0.0에는 과제 제출 기능이 없습니다. [개발판](docs/ROADMAP.md)에서는 학생 확인 또는 학생이 등록한 규칙에 따라 제출할 수 있습니다.
- **만들지 않음:** 화면을 보지 않는 백그라운드 출석과 퀴즈 대리 응시는 구현하지 않았습니다. 학습 없이 이수 기록이 쌓이는 상황을 경고하는 **사고실험**으로만 제시합니다.

## 동작 방식

```text
 경희대 LMS (Canvas)
        │  각 학생이 자기 Mac에서 직접 로그인 · 수집 (서버 없음)
        ▼
 macOS 앱 (Electron)
  ├─ UI (React)     자료 뷰어 · 녹음/영상 · 전사 · 채팅 · 과제 · 메모
  ├─ Host (Node)    수집기 · 로컬 파일 저장 · 권한 · IPC 검증
  ├─ 전사           Qwen3-ASR(MLX) — Mac에서 전사
  └─ AI 실행        공식 Claude Code — 각자의 구독 로그인 사용
```

- **Mac에 저장합니다.** 학생용 앱은 LMS에 직접 연결합니다. AI에 제공한 내용은 Claude가 처리합니다. 개발판에서 선택한 Google Drive 동기화는 자료를 내 드라이브로 전송하며 녹음·영상 원본은 별도로 켠 경우에 포함됩니다.
- **구독을 그대로 씁니다.** 각 사용자의 공식 Claude Code 구독 로그인과 플랜 사용량 한도로 동작하며, API 키나 공용 인증 서버를 쓰지 않습니다.
- **음성은 로컬에서 전사합니다.** 녹음이 끝나거나 영상을 받으면 Mac에서 바로 전사하고, 원본과 생성 결과를 나눠 보관합니다. 실패하면 원본을 그대로 둔 채 다시 시도합니다.
- **renderer는 샌드박스에서 실행됩니다.** 화면은 계약에 정의된 채널만 호출할 수 있고, host가 모든 요청을 다시 검증합니다.

## 기술 스택

| 영역 | 사용 기술 |
|---|---|
| 앱 | Electron, TypeScript, React, Vite |
| 데이터·계약 | Zod 기반 공동 계약 패키지, 로컬 파일(JSON) 저장 |
| AI | Claude Code (Claude Agent SDK, 구독 로그인) |
| 전사 | Qwen3-ASR (`mlx-qwen3-asr`, Apple Silicon) |
| PDF | pdf.js |
| 개발 환경 | pnpm 워크스페이스, Docker 공통 검사, GitHub Actions |

## 내려받아 실행하기 (v1.0.0)

[Releases](https://github.com/lostmostcost/LearningXXX/releases/tag/v1.0.0)에서 `YOLO-UNIV-1.0.0-arm64.dmg`를 받아 `YOLO UNIV`를 `Applications`로 옮기면 됩니다.
Apple Silicon Mac, macOS 13 이상, 로그인된 Claude Code가 필요합니다. 공증되지 않은 앱이라 처음 열 때
**시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**가 필요합니다. 설치·데이터 위치·백업·한계는
[v1.0.0 릴리스 문서](docs/releases/v1.0.0.md)에 있습니다.

### 처음 연결하기 (다음 배포부터)

앱을 열면 '오늘' 화면의 **시작하기** 카드가 차례를 안내합니다.

1. `YOLO UNIV`를 `Applications`로 옮기고 거기서 엽니다.
2. **과목 가져오기**를 누르고 학교 로그인 창에서 로그인합니다.
3. **구글 계정으로 연결**을 누르고 브라우저에서 허용합니다. 앱은 자기가 만든 파일만 볼 수 있습니다.
4. **Claude Code에 연결**을 누릅니다. Claude Code가 없으면 설치부터 안내합니다.
5. **터미널에서 물어보기**를 누르거나, Claude 앱의 Code 탭에서 새 대화를 열고 "나 오늘 뭐부터 해야 해?"라고 묻습니다.

| 이럴 때 | 이렇게 |
|---|---|
| Claude Code가 YOLO UNIV를 모른다고 함 | 이미 열려 있던 대화입니다. 새 대화를 엽니다. |
| "앱이 아직 설치되지 않았습니다" | 설치 창(DMG) 안에서 연 앱입니다. `Applications`로 옮긴 앱을 엽니다. |
| "앱에 연결하지 못했습니다" | 앱을 직접 열고 다시 묻습니다. 앱을 다른 폴더로 옮겼으면 한 번 열면 고쳐집니다. |
| "버전이 다릅니다" | 앱을 업데이트한 뒤입니다. 앱을 완전히 종료했다 열고 Claude Code도 새로 엽니다. |
| 구글이 로그인을 끝냈다고 함 | 카드나 설정에서 **구글 계정 다시 연결**을 누릅니다. |
| 그만 쓰고 싶음 | 설정 → Claude Code → **연결 해제**를 누른 뒤 앱을 지웁니다. |

### 업데이트 전 확인

[공개 배포 페이지](https://github.com/lostmostcost/LearningXXX/releases/tag/v1.0.0)의 파일과 SHA256SUMS.txt를 함께 받으세요. 같은 이름의 개발용 설치 파일도 내용이 다를 수 있습니다. DMG와 체크섬 파일을 받은 폴더에서 아래 명령을 실행하면 DMG만 확인합니다.

```sh
grep '  YOLO-UNIV-1.0.0-arm64.dmg$' SHA256SUMS.txt | shasum -a 256 -c -
```

`YOLO-UNIV-1.0.0-arm64.dmg: OK`가 나오지 않으면 설치를 멈추세요. 실행 중인 앱은 완전히 종료하고 [기존 데이터 백업](docs/releases/v1.0.0.md#데이터-위치-백업과-복구)을 먼저 하세요. 백업에는 로그인 정보가 포함될 수 있어 공유하지 마세요.

## 직접 실행하기

**필요한 것:** Apple Silicon Mac, Node 24.22.2, pnpm 12.14.0, 로그인된 [Claude Code](https://claude.com/claude-code) 구독, 경희대 LMS 계정.

```sh
git clone https://github.com/lostmostcost/LearningXXX.git
cd LearningXXX
pnpm install
node apps/desktop/host/node_modules/electron/install.js
pnpm --filter @learningxxx/desktop-ui build
pnpm --filter @learningxxx/desktop-host start
```

자동 전사를 쓰려면 전사 엔진을 한 번 설치합니다. 시스템 Python이 아니라 앱 전용 가상환경에 설치되며, Mac 메모리에 맞는 모델(1.7B, 8GB 이하면 0.6B)을 받습니다.

```sh
services/transcriber/setup.sh
```

앱을 켠 뒤 “학교 로그인” 창에서 LMS에 로그인하면 수강 과목이 동기화됩니다.
LMS 계정은 반드시 본인 Mac에서 직접 입력하세요.

## 저장소 구조

```text
apps/desktop/ui/        # 화면 (React, renderer)
apps/desktop/host/      # Mac 권한 · IPC · 로컬 데이터 (Electron main)
packages/collector/     # LMS 수집
packages/cli-adapter/   # 공식 Claude Code 실행 · 세션
packages/contracts/     # UI ↔ host 공동 데이터 계약
services/transcriber/   # 로컬 자동 전사 큐 · 엔진 설치
assets/branding/        # 로고 · 앱 아이콘
docs/                   # 기획 · 설계 · QA 기록
tests/                  # 합성 fixture · 도구 검사
```

## 개발 방식

AI 에이전트(Claude Code)가 소유자의 방향 아래 개발을 이끕니다. 학생이 한 학기에 PC로 하는 일을 기준으로 [로드맵](docs/ROADMAP.md)에서 다음 일을 고르고,
별도 브랜치에서 만들고 → 스스로 검토하고 → 실제 앱에서 돌려 본 뒤 → PR·CI를 거쳐 병합합니다. 학생이 체감하는 변화는 [CHANGELOG](CHANGELOG.md)에 남깁니다.

- [서비스 운영](docs/OPERATIONS.md) · [작업 방식 (AGENTS.md)](AGENTS.md) · [개발 환경](docs/DEVELOPMENT.md) · [요구사항 (PRD-001)](docs/specs/PRD-001.md) · [아키텍처 (ARCH-001)](docs/specs/ARCH-001.md)
- 2026-12-10 이전의 WBS·리뷰·QA 기록은 [docs/archive](docs/archive/)에 이력으로 남아 있습니다.

공통 검사:

```sh
docker compose run --rm tools
```

## 개인정보와 한계

- 강의 원본, 녹음, 쿠키, 계정 정보, Claude 인증 정보는 저장소에 넣지 않습니다. 테스트는 합성 자료만 사용합니다.
- 경희대 LMS 한 곳과 macOS(Apple Silicon)만 지원합니다.
- 전사 정확도와 8GB Mac에서의 속도는 아직 측정하지 않았습니다. 알려진 문제는 [MVP 정리(보관)](docs/archive/qa/WBS-029-mvp-summary.md)에 있습니다.
- 개인 학습용 작품이며 경희대학교의 공식 서비스가 아닙니다.

## 팀

**LearningXXX** — 이문찬 ([@lostmostcost](https://github.com/lostmostcost))

개발 과정에서 안상현([@Kishibae](https://github.com/Kishibae))이 일부 기능 개발에 참여했습니다(공모전 참가자는 아님).
