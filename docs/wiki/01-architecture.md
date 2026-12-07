# 01 · 전체 아키텍처

![전체 아키텍처 도식](architecture.png)

근거: `docs/specs/ARCH-001.md`, `docs/decisions/ADR-002-runtime-placement.md`, `apps/desktop/host/src/main.ts`, `router.ts`, `window-options.ts`.

## 1. 실행 위치

| 구성 | 실행 위치 | 비고 |
|---|---|---|
| 화면(renderer) | Electron 창 | React + Vite 빌드. 샌드박스·contextIsolation, Node 접근 없음 |
| host(main) | 같은 Electron 앱의 main process | 파일·네트워크·CLI·마이크·키체인 접근은 전부 여기서 |
| LMS 로그인 창 | 별도 `BrowserWindow`, `persist:lms` partition | preload 없음, 허용 URL만 이동(`window-options.ts`) |
| Claude Code | 사용자 Mac의 공식 `claude` CLI / Agent SDK | 구독 로그인만 허용, API 키 환경변수 있으면 실행 거부 |
| 전사 엔진 | 사용자 Mac의 앱 전용 Python venv (`userData/stt`) | Qwen3-ASR(MLX). 음성은 Mac 밖으로 나가지 않음 |
| 공통 검사 | Docker `tools` 서비스 / GitHub Actions | 계약·타입·단위 테스트. macOS 기능 검증은 아님 |

**서버는 없습니다(CR-001).** 수집·전사·대화 기록은 모두 `~/Library/Application Support/<앱>/` 아래 userData에 저장됩니다.

## 2. renderer ↔ host 경계

```text
UI 컴포넌트 ──invoke(channel, request)──▶ preload.cjs (window.host)
                                         │ ipcRenderer.invoke
                                         ▼
                              router.ts  ── 계약 schema로 request 재검증
                                         │
                                         ▼
                              handlers.ts / main.ts의 채널별 핸들러
                                         │ 결과를 response schema로 검증 후
                                         ▼ { ok, data } | { ok:false, error: AppError }
host → UI push: run.event, collection.progress, media 상태 등 (onHostPush)
```

- 채널 목록과 요청·응답 형식은 `packages/contracts/src/ipc.ts` 한 곳에 정의됩니다(약 120개 채널: `library.*`, `collection.*`, `media.*`, `chat.*`, `assignment.*`, `modify.*`, `learning.*`, `memo.*` 등).
- **renderer 검증은 편의일 뿐 경계가 아닙니다.** host의 `router.ts`가 모든 요청을 다시 검증합니다(ADR-002).
- renderer는 파일 경로를 직접 지정하지 않습니다. 자료는 asset ID로 요청하고, host가 해시를 확인한 뒤 바이트(Blob)로 돌려줍니다.
- CSP(`ui/index.html`): 외부 주소·`unsafe-eval` 금지. pdf.js용 `worker-src 'self'`, 미디어는 `blob:`만. `host/test/boundary.test.ts`가 고정값을 검사합니다.

## 3. host 내부 서비스 조립 (`main.ts`)

`main.ts`가 앱 시작 시 서비스를 만들고 서로 연결합니다. 주요 의존 관계:

```text
CredentialService(credentials.bin, safeStorage/Keychain)
   └─▶ LibraryService ── collector(CanvasClient, LearningXClient) ─▶ data/library
           ├─▶ ExternalMaterials (내 파일 추가)
           ├─▶ CourseWorkspaceService (과목 채팅용 읽기 전용 스냅샷)
           ├─▶ LearningStatusService (완료·출석·마감 상태)
           └─▶ MediaService ─▶ TranscriptionQueue(QwenEngine)  ◀─ RecordingService, AudioImporter
SessionService(app-state.json) ─▶ cli-adapter(startRun)          (구조화 세션)
ConversationService(native-sessions) ─▶ claude-agent-sdk query()  (native 세션, CR-050)
AssignmentWorkspaces ─▶ ConversationService + assignment-printer
CourseKnowledge · MemoService · StudyNotes · Timetable ─▶ AutomationService
AppModifier ─▶ git worktree + Docker verifier + watchdog
createRouter(createHandlers(...), 추가 채널) ─▶ ipcMain
```

## 4. Claude Code 실행 방식 두 가지

| 구분 | 구조화 세션(legacy) | native 세션(CR-050, 현재 기본) |
|---|---|---|
| 구현 | `session-service.ts` → `packages/cli-adapter` | `conversation-service.ts` → `@anthropic-ai/claude-agent-sdk` `query()` |
| 실행 | `claude -p --output-format stream-json` 1회 실행 | SDK 스트리밍 입력으로 대화 유지 |
| 도구·격리 | 모드별 고정 플래그(`--restricted`, `--tools Read,Glob,Grep[,Write,Edit]`), 범위 밖 접근 시 중단 | 일반 Claude Code 환경, `settingSources: user/project/local`, 권한 대화상자는 사용자가 직접 응답(`chat.answer`) |
| 격리 주장 | G0 격리 증거 유지 | **격리된다고 주장하지 않음.** 시작 폴더만 분리 |
| 공통 | 구독 로그인만(`apiKeySource: none` 확인), API 키 fallback 없음 | 동일 |

## 5. 로컬 데이터 저장 위치

`userData/data/` (= `dataRoot`) 아래:

| 경로 | 내용 | 담당 |
|---|---|---|
| `library/` | 과목별 manifest(`current.json`, `revisions/`), sync-run 기록, 해시 이름 원본(`originals/`) | collector, `library-service.ts` |
| `external-materials/` | 사용자가 직접 추가한 자료 | `external-materials.ts` |
| `media/` | 녹음 원본·복구 정보, 계정별 `catalog.json`, `video-originals/`, `transcription/` | `recording-service.ts`, `media-service.ts` |
| `app-state.json`, `transcripts/`, `history/` | 구조화 세션 기록, 표시용 대화, 실행 전후 파일 비교 | `session-store.ts`, `transcript-store.ts`, `run-history.ts` |
| `native-sessions/` | native 대화의 시작 폴더(대화가 만든 파일 포함) | `conversation-service.ts` |
| `course-workspaces/` | 과목별 읽기 전용 자료 스냅샷 | `course-workspace.ts` |
| `assignment-workspaces/` | 과제별 초안 판·PDF | `assignment-workspaces.ts` |
| `course-knowledge/`, `memos/`, `study-notes/`, `timetable/` | course.md, 메모, 복습·예습 노트, 수업 시간 | 각 서비스 |
| `pdf-translations/`, `readable-runs/` | PDF 번역본, 정리본·번역 실행 기록 | `pdf-translate.ts`, `readable-note.ts` |
| `learning-status/` | LMS 학습 상태 캐시 | `learning-status.ts` |
| `app-modifier/` | 앱 수정 작업 기록·백업 | `packages/app-modifier` |
| `preferences.json` | 선호 언어, 자동화 설정 | `preferences.ts` |

그 밖에 `userData/credentials.bin`(학교 로그인 정보·Canvas 토큰, safeStorage 암호화), `userData/stt/`(전사 venv·모델 캐시).

## 6. 공통 설계 원칙

- **계정 경계:** 대부분의 저장소가 `accountKey`(학교 계정)로 나뉘며, 계정이 바뀌면 진행 중인 다운로드·전사·생성을 중단하고 다른 계정 데이터를 거부합니다.
- **원자적 쓰기와 해시:** 다운로드는 임시 파일 → 해시 검증 → `rename`. 원본은 SHA-256 이름으로 한 번만 저장하고 덮어쓰지 않습니다.
- **원본 보존:** 전사·번역·정리본·교정본은 원본과 따로 버전으로 저장. 파일 삭제는 macOS 휴지통으로만(영구 삭제 없음).
- **자동 재실행 없음:** 실패·중단된 AI 요청(구독 사용량 소모)은 자동으로 다시 보내지 않고, 사용자가 다시 요청합니다.
- **경로 범위:** `path-scope.ts`가 symlink를 해석해 데이터 폴더 밖 접근을 막습니다.
- **로그 위생:** 프롬프트 원문, 쿠키, 인증 정보, 음성 원본은 로그에 남기지 않습니다.
