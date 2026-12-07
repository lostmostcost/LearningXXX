# YOLO UNIV 프로젝트 Wiki

> 기준: `main` @ `1ad02fd` (2026-11-05). 코드와 저장소 문서를 읽고 정리한 안내서입니다.
> 요구사항·결정의 원본은 Notion과 `docs/specs/*`이며, 이 wiki는 그 내용을 대체하지 않습니다.
> Notion 사본: [프로젝트 Wiki · 구조와 기능 구현](https://app.notion.com/p/40fbd7ec20cd81dea522d457d0df7bb3) (PM 허브 하위)

YOLO UNIV(저장소 이름 LearningXXX)는 경희대 LMS(Canvas + LearningX)의 자료·녹음·영상을 각자의 Mac에 모으고,
공식 **Claude Code**(각자의 구독 로그인)로 자료를 읽고 답하거나 학습 자료·과제 초안을 만드는 **개인용 macOS 앱**입니다.
서버가 없고, 모든 데이터는 사용자 Mac에 저장됩니다.

## 문서 목록

| 문서 | 내용 |
|---|---|
| [01 · 전체 아키텍처](01-architecture.md) | 프로세스 경계, IPC 계약, 보안 원칙, 로컬 데이터 저장 위치 |
| [02 · 저장소 구조](02-repository.md) | 디렉터리·패키지 지도, 각 파일 묶음의 역할, 빌드·검사 |
| [03 · 기능: 모으기](03-features-collect.md) | LMS 로그인·수집, 내 자료 추가, 녹음, 온라인 영상, 로컬 전사 |
| [04 · 기능: 이해하기·만들기](04-features-understand-create.md) | PDF 뷰어·번역, 전사 편집·정리본, 채팅(세션), 메모·학습 노트·course.md, 과제 작업공간 |
| [05 · 기능: 맡기기·앱 수정](05-features-manage.md) | 대시보드·시간표, 학습 상태, 자동화, 저장공간·작업 큐, 앱 코드 수정, 학습 산출물 엔진 |
| [06 · 개발 방식](06-development.md) | WBS·claim, 브랜치·PR 규칙, 검사 명령, 문서 체계 |

## 한눈에 보기

```text
 경희대 LMS (Canvas REST + LearningX + Commons 영상)
        │  사용자 Mac에서 직접 로그인·읽기 전용 수집 (서버 없음)
        ▼
 Electron 앱
  ├─ renderer (apps/desktop/ui, React)  ── window.host.invoke(채널, 요청) ──┐
  │     샌드박스, Node 접근 없음                                             │ IPC
  ├─ host (apps/desktop/host, Electron main) ◀── router가 Zod 계약으로 재검증 ┘
  │     ├─ packages/collector       LMS 수집·영상 다운로드
  │     ├─ packages/cli-adapter     공식 Claude Code CLI 실행(구조화 세션)
  │     ├─ claude-agent-sdk         native Claude Code 대화(CR-050)
  │     ├─ packages/app-modifier    요청 기반 앱 코드 수정·검증·복구
  │     └─ services/transcriber     로컬 전사 큐 → Qwen3-ASR(MLX, Python venv)
  └─ packages/contracts            UI ↔ host ↔ 모듈 공동 데이터 계약 (Zod)
```

## 기능 단계와 주요 구현 위치

| 단계 | 기능 | host | UI |
|---|---|---|---|
| 모으기 | LMS 수집 | `library-service.ts`, `packages/collector` | `LibraryPanel.tsx`, `SignInSettings.tsx` |
| 모으기 | 녹음·영상·전사 | `recording-service.ts`, `media-service.ts`, `services/transcriber` | `RecordingPanel.tsx`, `VideoLectures.tsx`, `TranscriptPanel.tsx` |
| 이해하기 | PDF 보기·번역 | `pdf-text.ts`, `pdf-translate.ts` | `PdfView.tsx`, `PdfTranslation.tsx`, `selection.ts` |
| 이해하기 | 채팅 | `conversation-service.ts`, `course-workspace.ts`, `session-service.ts` | `RichChatPanel.tsx`, `ChatPanel.tsx` |
| 이해하기 | 메모·노트 | `memos.ts`, `study-notes.ts`, `course-knowledge.ts` | `MemoPanel.tsx`, `StudyNotes.tsx`, `CourseKnowledge.tsx` |
| 만들기 | 과제 초안 | `assignment-workspaces.ts`, `assignment-printer.ts` | `AssignmentPanel.tsx` |
| 맡기기 | 대시보드·상태 | `learning-status.ts`, `timetable.ts`, `automation.ts` | `StudyUI.tsx`, `LearningBadges.tsx`, `AutomationSettings.tsx` |
| 앱 수정 | 코드 수정 | `packages/app-modifier` | `ModifyPanel.tsx` |
