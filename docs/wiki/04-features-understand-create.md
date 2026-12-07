# 04 · 기능: 이해하기·만들기

모은 자료를 읽고, 번역하고, AI와 대화하며, 노트와 과제 초안을 만드는 기능입니다.
관련 스펙: SPEC-002(구독 CLI·세션), SPEC-003(화면·채팅), SPEC-006(과제 초안), CR-050(native 세션).

---

## 1. 자료 뷰어와 PDF

**구현:** UI `Viewer.tsx`, `document.ts`, `PdfView.tsx`, `PdfSheet.tsx`, `pdf.ts`, `pdf-browser.ts`, `pdf-navigation.ts` · host `library.asset`

- `document.ts`가 자료별 화면을 고릅니다: PDF / 지원 안 함(원문 열기 안내) / 원본 없음(재수집 안내) / 공지 / 과제.
- PDF는 pdf.js로 쪽 단위 연속 보기, 쪽 맞춤(ResizeObserver)·폭 맞춤·확대. 한글 CMap·표준 글꼴은 로컬 파일로 로드하고, eval·wasm 없이 동작하도록 설정합니다.
- 원본은 asset ID로 요청 → host가 해시 확인 → Blob 반환. 오프라인에서도 열립니다.
- 텍스트가 없는 스캔본은 선택·번역을 쓸 수 없다고 알립니다(OCR 없음). 암호·손상 PDF는 그리지 않습니다.

## 2. 선택 문장 번역·쉬운 설명

**구현:** UI `selection.ts`, `PdfView.tsx`(pdf.js `TextLayer`), `composer.ts`

1. PDF 한 쪽 안에서 문장을 선택합니다(공백 제외 1~20,000자, 다른 패널에 걸친 선택은 무시).
2. **영어→한국어 / 한국어→영어 / 쉽게 설명**을 누르면 *그 순간 선택된 세션의 초안*에 문구·쪽·작업이 들어갑니다. 이 단계에서 AI는 실행되지 않습니다.
3. 사용자가 초안을 확인하고 보내면 선택 문구와 위치만 전달됩니다(PDF 전체 자동 첨부 없음). "원문 보기"로 해당 쪽으로 돌아갑니다.

## 3. 쪽 범위 PDF 번역본

**구현:** host `pdf-translate.ts`, `pdf-text.ts` · UI `PdfTranslation.tsx` · 실험 근거 `spikes/pdf-translation`

```text
library.translatePdf(원본, 쪽 범위, 선호 언어)
  ├ pdf-text.ts: 쪽별 텍스트·줄 위치 추출(pdf.js)
  ├ Claude Code로 줄 단위 번역
  └ pdf-lib: 각 쪽 content stream에서 텍스트 객체(BT…ET)만 제거
           → 원래 줄 위치에 번역문을 원래 글자 색으로 그림(WBS-096) → 새 PDF 저장
```

- 도형·그림·배경은 그대로입니다. 안전하게 처리할 수 없는 쪽은 원문으로 두고 이유를 보고합니다.
- 원본은 바뀌지 않습니다. 번역본은 원본·언어별로 `pdf-translations/`에 쌓이며, 다른 쪽 범위를 번역하면 기존 번역에 더해집니다. 취소 가능(`library.cancelPdfTranslation`).

## 4. 전사 보기·교정·정리본·번역

**구현:** UI `TranscriptPanel.tsx`, `transcript-model.ts`, `MediaLibrary.tsx`, `Mentions.tsx` · host `media-service.ts`, `readable-note.ts`, `week-notes.ts`

- **보기:** 타임스탬프 구간 클릭 재생(256 MiB 이하는 앱 안 Blob 재생, 더 크면 시스템 플레이어). 원본별 전사 버전을 분리해 표시합니다.
- **교정(WBS-069):** 사용자가 고친 전사는 엔진 결과와 별개 버전으로 저장(`media.saveCorrection`). 자동 교정(Claude Code)도 별도 엔진 이름으로 저장됩니다.
- **정리본(`media.makeReadable`):** 전사문을 프롬프트(stdin)로 넘겨 읽기 좋은 강의 노트를 만듭니다. 전사 파일을 CLI가 수정할 수 있는 형태로 넘기지 않습니다. 실행 시간 제한이 있습니다.
- **번역(`media.translate`, WBS-071):** 선호 언어로 문장 단위 번역한 버전을 만듭니다.
- **과제·시험 안내 찾기(`media.findMentions`):** 강의 전사에서 "과제/시험" 언급 후보를 찾아 사용자가 확인한 것만 주차에 남깁니다.
- **채팅 연결:** 선택한 전사 구간을 복사해 채팅에 붙여넣는 수동 방식입니다. 자동 전송·자동 요약 없음.
- **주차 텍스트 묶음(`week-notes.ts`):** 전사·정리본·과제·공지 텍스트를 주차별로 모아 과목 채팅이 PDF 옆에서 읽게 합니다.

## 5. AI 채팅

### 5-1. native 대화 (현재 기본, CR-050)

**구현:** host `conversation-service.ts`, `course-workspace.ts`, `course-context.ts`, `chat-outputs.ts` · UI `RichChatPanel.tsx`, `ChatOutputs.tsx`, `MarkdownAnswer.tsx`, `commands.ts`

```text
chat.open(appSessionId)
  └ ConversationService: 세션별 시작 폴더(native-sessions/<id>)에서
       claude-agent-sdk query({ cwd, settingSources:[user,project,local],
                                permissionMode:'default', enableFileCheckpointing:true })
       └ init 메시지의 apiKeySource !== 'none'이면 즉시 연결 종료(구독 로그인만)
chat.send(text, viewing) ─▶ 스트리밍 입력에 push (+ "[지금 화면] 보고 있는 주차/자료/쪽" 한 줄)
SDK 권한 요청 ─▶ UI 권한 카드 ─▶ chat.answer(allow/deny)   ※ 자동 승인 없음
chat.interrupt / chat.rewind(파일 되돌리기 미리보기·실행) / chat.info(context·cost·usage·mcp·skills)
```

- **과목 대화:** `CourseWorkspaceService`가 과목별 **읽기 전용 스냅샷**을 만듭니다: `materials/<주차>/…`(수집 원본 + 전사·메모·공지 텍스트), `catalog.json`(허용 필드만), `INDEX.md`, `BOOTSTRAP.md`, `COURSE.md`. 파일은 0444로 봉인되며, manifest·노트 지문이 바뀔 때만 새 스냅샷을 만듭니다. 대화 시작 시 이 폴더 위치와 과목 안내(`course-context.ts`)를 알려 줍니다.
- **일반 대화:** 과목 자료 없이 시작 폴더만 분리합니다. **격리됐다고 주장하지 않습니다**(전역 설정·메모리·스킬·권한 사용, CR-050에서 소유자 승인).
- **대화가 만든 파일(WBS-081):** 시작 폴더 안 파일과 Write/Edit로 쓴 파일을 목록으로 보여 주고, ID로만 열기·Finder 보기 합니다(`chat.outputs/readOutput/showOutput`).
- **앱 명령어:** `/help`, `/clear`, `/resume`, `/rename`, `/status`는 앱이 처리. `/compact`, `/model` 등 일부는 안내만 합니다.

### 5-2. 구조화 세션 (legacy)

**구현:** host `session-service.ts`, `session-store.ts`, `transcript-store.ts`, `cli-runner.ts`, `run-history.ts`, `file-service.ts` → `packages/cli-adapter` · UI `ChatPanel.tsx`, `chat.ts`, `composer.ts`

- `claude -p --output-format stream-json`을 셸 없이 인자 배열로 1회 실행, 프롬프트는 stdin. 모드별 고정 플래그(독립: `--restricted --safe-mode … --tools Read,Glob,Grep`, 과목: `+Write,Edit`, Bash 없음).
- init 이벤트 검사(apiKeySource none, 도구 목록 일치, MCP 0개, session ID) → 계약 이벤트(`run.started`, `text.delta`, `tool.requested`, `artifact.created`, `run.completed/failed/cancelled`)로 변환.
- 작업 폴더·첨부 폴더 밖 접근이 성공하면 `SCOPE_VIOLATION`/`ISOLATION_VIOLATION`으로 중단. 취소는 SIGTERM → 3초 뒤 SIGKILL.
- **실행 전후 파일 비교(`run-history.ts`):** 작업 폴더를 스냅샷(200MB 한도)해 바뀐 파일을 보여 주고 되돌리기(`files.restore`)·휴지통 이동(`files.trash`, 영구 삭제 없음)을 제공합니다.
- 오발송 방지: 초안은 세션별, 보내는 순간 대상 세션·내용 고정(`composer.freeze`). 이 경로의 격리 증거(G0)는 legacy 세션에만 유지됩니다.

### 5-3. 첨부와 화면 캡처

**구현:** host `attachment-service.ts`, `native-capture.ts` · UI `capture-preview.ts`

- 과목 PDF 또는 로컬 파일(PDF, txt/md/csv/json, PNG/JPEG/WebP, 파일당 20MB·전송당 8개)을 고르고 "첨부 확인"을 눌러야 보낼 수 있습니다.
- 준비 사본은 `attachments/staged/<id>/`에 해시·계정·세션과 함께 보관하고, 전송마다 읽기 전용 실행 사본을 만들어 CLI에 `--add-dir`로 그 폴더만 추가합니다.
- 화면 캡처는 macOS `screencapture -i` 영역 선택 → 미리보기 → "캡처 확인". 화면 기록 권한이 없으면 설정 위치를 안내합니다.

## 6. 메모·학습 노트·과목 요약

| 기능 | 구현 | 동작 |
|---|---|---|
| 메모(WBS-086) | `memos.ts` · `MemoPanel.tsx`, `memo.ts` | 과목·주차별 개인 메모. "AI로 정리"는 정리본을 따로 만들고, 사용자가 고를 때만 교체하며 교체 전 내용을 한 번 되돌릴 수 있게 보관 |
| 복습·예습 노트(WBS-083) | `study-notes.ts` · `StudyNotes.tsx` | 주차 자료로 강의 후 복습(요점·확인 질문)과 수업 전 예습("이번 수업 따라가기")을 생성. 요청 시 또는 자동화로 |
| course.md(WBS-082) | `course-knowledge.ts` · `CourseKnowledge.tsx` | 강의계획서·평가·일정·주차별 내용을 한 Markdown으로 요약. 과목 채팅이 먼저 읽고, 찾은 수업 시간은 시간표로 전달 |

모두 공식 Claude Code(구독)로 실행하며, 원문을 덮어쓰지 않고 계정별로 저장합니다.

## 7. 과제 작업공간 (WBS-097)

**구현:** host `assignment-workspaces.ts`, `assignment-sources.ts`, `assignment-printer.ts`, `main.ts`의 `assignment-preview:` 프로토콜 · UI `AssignmentPanel.tsx`, `GuidedPreview.tsx` · 상세 `apps/desktop/host/ASSIGNMENTS.md`

```text
assignment.open ─▶ 과제별 기록(account·course·assignment·session·versions)
   ├ 가운데: 과제 안내 / AI 초안 미리보기     오른쪽: 과제 전용 · 전체 주차 채팅(native 세션)
   ├ assignment-sources: 모든 주차 자료·전사·메모·공지를 잘라내지 않고 나눠 제공(누락 명시)
   ├ assignment.generate: 구조화 초안 생성 → 검증 → outputs/assignment-draft.html
   ├ 채팅이 초안 파일을 고치면 안정된 내용을 새 판(hash)으로 보존 → "최신 판 · 실시간" 미리보기
   └ assignment.export(판 ID): 그 판으로 고정해 PDF 출력 → 열기 / Finder 보기
```

- 전체 입력이 50만 자를 넘으면 자료를 직접 골라야 하며, 누락·제외가 있으면 "부분 생성" 확인이 필요합니다.
- 미리보기는 별도 origin의 sandbox iframe(스크립트·외부 자원·폼 금지). PDF는 JS·네트워크·권한이 막힌 일회성 Electron session에서 출력합니다.
- 판은 최대 2,000개, 생성마다 `.generation.json`에 입력 hash·출처 ID·누락 범위만 남깁니다. 자동 재실행 없음.
- **실제 LMS 제출은 하지 않습니다**(별도 WBS-058, 결정 대기). 퀴즈는 대상이 아닙니다.
