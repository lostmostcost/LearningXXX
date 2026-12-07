# 02 · 저장소 구조

pnpm 워크스페이스(`pnpm-workspace.yaml`) 모노레포입니다. 고정 버전: Node 24.22.2, pnpm 12.14.0 (`infra/dev/toolchain.json`).

```text
LearningXXX/
├─ apps/desktop/
│  ├─ host/            Electron main process (@learningxxx/desktop-host)
│  │  ├─ src/          서비스 모듈 ~57개 (아래 표)
│  │  ├─ test/         node:test 단위·통합 테스트
│  │  ├─ scripts/      실제 CLI canary, 브랜드 런처 빌드(build-brand-app.mjs)
│  │  └─ *.md          기능별 설명(ASSIGNMENTS, ATTACHMENTS, BRANDING, MEDIA)
│  └─ ui/              React renderer (@learningxxx/desktop-ui), Vite 빌드
├─ packages/
│  ├─ contracts/       Zod 계약: IPC 채널, LMS 모델, 세션·이벤트, 미디어, 오류
│  ├─ collector/       Canvas/LearningX 수집, 원본 저장, 실행 잠금, 영상 다운로드
│  ├─ cli-adapter/     공식 Claude Code CLI 실행·이벤트 정규화·범위 감시
│  ├─ app-modifier/    요청 기반 앱 코드 수정 → Docker 검증 → 적용·롤백
│  └─ learning-artifacts/  설명 영상·과제 PDF/PPTX 생성 엔진(앱 미연결)
├─ services/transcriber/   전사 큐(TS) + Qwen3-ASR Python 스크립트 + setup.sh
├─ tests/
│  ├─ fixtures/contracts/  합성 계약 fixture (normal/expired/interrupted/...)
│  ├─ acceptance/          A 흐름 수락 테스트(실제 host 모듈 + 가짜 CLI)
│  └─ tooling/             scripts/*.py 검사 테스트
├─ spikes/              결정 전 실험(cli 격리, interactive-cli, stt, pdf-translation, lms-status)
├─ docs/                specs, decisions(ADR), plans, qa, pm(wbs.json·리뷰), templates, wiki
├─ infra/dev/           공통 검사용 Dockerfile·toolchain
├─ scripts/             check.py, check_scope.py, claim.py, host_check.py
├─ assets/branding/     로고·아이콘 원본
└─ compose.yaml         `docker compose run --rm tools`
```

## apps/desktop/host/src 모듈 지도

| 묶음 | 파일 | 역할 |
|---|---|---|
| 진입·경계 | `main.ts` | 앱 시작, 창 생성, 모든 서비스 조립, 단일 실행 잠금, 커스텀 프로토콜(`assignment-preview:`) |
| | `preload.cjs`, `router.ts`, `handlers.ts` | `window.host` 노출, 계약 재검증 라우터, 채널별 핸들러 |
| | `window-options.ts`, `path-scope.ts`, `build-info.ts` | 창 보안 옵션, 경로 범위 검사, 빌드 출처 표시 |
| 로그인·수집 | `credential-store.ts`, `credential-service.ts` | safeStorage 암호화 저장, 자동 로그인, 잠금 방지 |
| | `school-login.ts`, `lms-session.ts` | 경희대 SSO → LearningX 토큰·Canvas 세션 |
| | `library-service.ts`, `course-materials.ts`, `external-materials.ts` | 수집 실행·상태, 과목 자료 폴더 투영, 내 파일 추가 |
| AI 대화 | `conversation-service.ts` | native Claude Code 대화(SDK), 권한 응답, rewind, 정보 조회 |
| | `session-service.ts`, `session-store.ts`, `transcript-store.ts`, `cli-runner.ts` | 구조화 세션·실행 기록 |
| | `course-workspace.ts`, `course-context.ts` | 과목 채팅용 읽기 전용 자료 스냅샷과 시작 안내 |
| | `attachment-service.ts`, `native-capture.ts` | 명시 첨부, 화면 캡처(`screencapture -i`) |
| | `chat-outputs.ts`, `file-service.ts`, `run-history.ts` | 대화가 만든 파일 목록·열기, 변경 비교·되돌리기·휴지통 |
| 미디어 | `recording-service.ts`, `audio-import.ts` | 녹음(PCM 청크 → WAV, 복구), 외부 녹음 파일 가져오기 |
| | `media-service.ts`, `stt-runtime.ts`, `transcript-store.ts` | 계정별 미디어 카탈로그, 다운로드, 전사 큐, 엔진 설치 상태 |
| | `readable-note.ts`, `week-notes.ts` | 전사 정리본·번역, 주차별 텍스트 묶음 |
| PDF | `pdf-text.ts`, `pdf-translate.ts` | 쪽별 텍스트 추출, 쪽 범위 번역본 PDF |
| 학습 자료 | `memos.ts`, `study-notes.ts`, `course-knowledge.ts`, `timetable.ts` | 메모·AI 정리, 복습/예습 노트, course.md, 시간표 |
| 과제 | `assignment-workspaces.ts`, `assignment-sources.ts`, `assignment-printer.ts` | 과제 작업공간·초안 판·PDF 출력 |
| 상태·자동화 | `learning-status.ts`, `automation.ts`, `preferences.ts` | LMS 학습 상태, 자동 단계 실행, 설정 |
| 진단 | `lms-probe.ts`, `lms-status-probe.ts`, `gui-cli-probe.ts`, `ui-smoke.ts` | 수동 측정·자가 점검 모드(명령행 플래그로만 실행) |

## apps/desktop/ui/src 모듈 지도

| 묶음 | 파일 |
|---|---|
| 셸 | `App.tsx`(전체 레이아웃·상태), `StudyUI.tsx`(대시보드·아이콘), `TaskSidebar.tsx`, `layout.ts`(F6 패널 이동, 900px 미만 전환), `styles.css` |
| 자료 | `LibraryPanel.tsx`, `library.ts`, `Viewer.tsx`, `document.ts`, `PdfView.tsx`, `PdfSheet.tsx`, `pdf*.ts`, `AddMaterials.tsx`, `FilesSection.tsx` |
| 채팅 | `RichChatPanel.tsx`(native), `ChatPanel.tsx`(구조화), `chat.ts`, `composer.ts`, `commands.ts`, `ChatOutputs.tsx`, `MarkdownAnswer.tsx`, `rich-text.ts` |
| 미디어 | `RecordingPanel.tsx`, `recorder.ts`, `pcm-worklet.js`, `RecordingPlace.tsx`, `recording-weeks.ts`, `VideoLectures.tsx`, `MediaLibrary.tsx`, `TranscriptPanel.tsx`, `transcript-model.ts`, `ImportPanel.tsx`, `Mentions.tsx` |
| 학습·과제 | `MemoPanel.tsx`, `StudyNotes.tsx`, `CourseKnowledge.tsx`, `AssignmentPanel.tsx`, `GuidedPreview.tsx` |
| 상태·설정 | `LearningBadges.tsx`, `learning.ts`, `tasks.ts`, `hidden-todos.ts`, `TimetablePanel.tsx`, `schedule.ts`, `AutomationSettings.tsx`, `SignInSettings.tsx`, `StoragePanel.tsx`, `JobQueue.tsx`, `ModifyPanel.tsx` |
| 개발용 | `fake-host.ts`, `fixtures.ts`, `synthetic-pdf.ts`, `transcript-fixtures.ts` — 브라우저 `?fixture`, `?mediaFixture` 합성 모드 |

## 빌드·실행·검사

```sh
pnpm install
node apps/desktop/host/node_modules/electron/install.js
pnpm --filter @learningxxx/desktop-ui build
pnpm --filter @learningxxx/desktop-host start
services/transcriber/setup.sh          # 전사 엔진(앱 전용 venv)
node apps/desktop/host/scripts/build-brand-app.mjs   # Finder용 YOLO UNIV.app 개발 런처
docker compose run --rm tools          # 공통 검사(frozen lockfile, tsc, node --test, 도구 검사)
```

`packages/learning-artifacts` 테스트는 아직 루트 `pnpm -r check`에 포함되지 않아 `node --test packages/learning-artifacts/test/*.test.mjs`로 따로 실행합니다.
