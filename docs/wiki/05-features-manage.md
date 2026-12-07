# 05 · 기능: 맡기기·앱 수정

수업 일정과 할 일을 정리하고, 정해 둔 범위에서 앱이 스스로 작업을 이어 가며, 말로 요청해 앱 자체를 고치는 기능입니다.
관련: CR-054 / PLAN-054(학습 상태), WBS-083(자동화), SPEC-005(앱 수정), SPEC-006 / PLAN-091(학습 산출물).

---

## 1. 첫 화면: 대시보드·시간표·할 일

**구현:** UI `StudyUI.tsx`(`Dashboard`), `TimetablePanel.tsx`, `schedule.ts`, `TaskSidebar.tsx`, `tasks.ts`, `hidden-todos.ts` · host `timetable.ts`

- 과목 카드를 수업 시간 순으로 정렬하고 **"지금 수업 · 다음 수업"**을 보여 줍니다(`schedule.ts`의 `nowAndNext`).
- **시간표(WBS-085):** 사용자가 입력한 시간이 우선이고, 없으면 course.md에서 찾은 수업 시간을 씁니다. 계정별 로컬 저장.
- **할 일:** 마감·학습 상태에서 할 일을 만들고, 숨긴 항목은 계정별로 기기에 저장합니다. 과제 날짜만으로 제출 여부를 추정하지 않습니다.
- 레이아웃: 아이콘 레일 → 목적별 탭, 과목 목록 hover/고정, 상단 주차 핸들, 채팅은 화면 이동 중에도 유지됩니다.

## 2. LMS 학습 상태 추적 (CR-054)

**구현:** host `learning-status.ts`, `lms-status-probe.ts` · contracts `learning.ts` · UI `LearningBadges.tsx`, `learning.ts` · 측정 근거 `spikes/lms-status`

| 채널 | 동작 |
|---|---|
| `learning.status` | LMS가 보여 주는 "완료", "출석", 마감, 제출 상태를 **읽기 전용**으로 가져와 배지로 표시 |
| `learning.watch` / `watchClosed` | 열린 온라인 강의 항목만, **공식 LMS 플레이어 창**을 띄워 사용자가 직접 시청. 앱은 아무것도 보고하지 않고 창이 닫히면 상태를 다시 읽음 |
| `learning.recordView` | 자료 열람 기록. LMS 자체 뷰어가 보내는 기록만 사용 |
| `learning.openQuiz` | 퀴즈의 LMS 페이지를 보이는 창으로 열어 사용자가 직접 응시. 앱은 답하거나 제출하지 않음 |

- **의도적으로 만들지 않은 것:** 화면을 보지 않는 백그라운드 출석, 퀴즈 대리 응시. "학습 없이 이수 기록이 쌓이는" 상황은 사고실험으로만 제시합니다.
- 실제 과제 자동 제출(WBS-058)은 LMS에 제출 기록이 남는 문제로 결정을 기다리고 있습니다.

## 3. 자동화 범위 설정 (WBS-083)

**구현:** host `automation.ts`, `preferences.ts` · UI `AutomationSettings.tsx`, `JobQueue.tsx` · 채널 `automation.status`, `app.preferences/setPreferences`

```text
강의 전사 완료 ─▶ [교정] ─▶ [정리본] ─▶ [과제·시험 안내 찾기] ─▶ [복습 노트] ─▶ [course.md 갱신(과목당 30분에 최대 1회)]
수업 시작 3시간 전 이내 ─▶ [예습 노트]
```

- 각 단계는 사용자가 켠 경우에만 실행합니다. **한 번에 한 단계씩** 실행해 구독 사용량 요청이 몰리지 않게 하고, 실패한 단계는 기록한 뒤 다음 단계로 넘어갑니다.
- 뒤 단계는 바로 앞에서 만든 교정본이 있으면 그것을 읽습니다. 최근 결과 20개를 상태로 보여 줍니다.

## 4. 저장공간·작업 큐

**구현:** UI `StoragePanel.tsx`, `storage.ts`, `JobQueue.tsx`, `job-queue.ts` · 채널 `media.storage`, `media.queue`, `media.removeOriginals`

- 녹음·영상 원본이 차지하는 용량을 보여 주고, 원본만 지워도 전사·노트는 남깁니다("원본 지움 · 전사 보존", 다시 받기 가능).
- 전사·다운로드 작업 큐의 대기·실행·실패 상태와 일시정지·재시도를 한곳에서 다룹니다.

## 5. 요청 기반 앱 코드 수정 (WBS-031)

**구현:** `packages/app-modifier` (`modifier.ts`, `verify.ts`, `watchdog.ts`, `git.ts`) · host `main.ts`(AppModifier 조립) · UI `ModifyPanel.tsx`, `modify.ts` · 채널 `modify.*`

```text
modify.chooseSource  실행 중인 앱의 저장소 폴더만 허용
modify.start         host 확인 대화상자 → 깨끗한 HEAD에서 별도 git worktree
                     → 공식 CLI `app_modify` 모드(Bash 없음, 삭제 불가)로 요청 문장만 전달
                     → diff 생성(삭제·비일반 파일·ignore 파일·.git 변경이 있으면 중단)
modify.verify        Docker 검증: 시작 commit의 Dockerfile로 이미지, 소스 스냅샷+빈 출력 폴더만 마운트
modify.apply         다시 확인 → 현재 빌드 백업 → 소스 fast-forward → 빌드 교체
watchdog             앱 밖에서 새 앱 시작 → 새 renderer가 제한 시간 안에 응답 없으면
                     이전 빌드·소스로 되돌리고 이전 앱 재시작 (modify.rollback 수동도 가능)
```

- 적용 commit은 사용자의 현재 브랜치에 로컬로만 생깁니다(push 없음).
- 한계: 검증 통과가 안전을 보증하지 않음(검사 코드도 AI가 고칠 수 있음), 삭제가 필요한 요청 불가, 소스 실행 앱 전제.

## 6. 학습 산출물 엔진 (WBS-091, 앱 미연결)

**구현:** `packages/learning-artifacts` (`workflow.mjs`, `model.mjs`, `documents.mjs`, `video.mjs`, `heygen.mjs`, `runtime.mjs`, `diagrams.mjs`)

- 주차 설명 영상과 과제 PDF/PPTX를 만드는 독립 Node ESM 모듈입니다. 외부 JS 의존성이 없습니다.
- `ArtifactWorkflow.prepare()` → 구독 runner로 계획·대본 생성 → 사용자 검토 → `export()`: 영상은 HeyGen TTS + FFprobe 측정 + HyperFrames 로컬 MP4, 문서는 Chrome headless PDF, 발표는 OOXML PPTX → LibreOffice PDF.
- 실행별 새 폴더에 `sources.json`·`plan.json`·`status.json`·`result.json` 보존. 재시작 후 비종료 작업은 interrupted로 읽고 유료 호출을 재개하지 않습니다.
- **현재 상태:** 엔진만 main에 있고 앱 버튼·IPC 연결(WBS-092)은 검토 중입니다.

## 7. 진단·자가 점검 모드

| 플래그 / 스크립트 | 용도 |
|---|---|
| `--lms-probe=<file>` (`lms-probe.ts`) | 실제 LMS에서 수집기가 동작하는지 필드 이름·결과만 기록 |
| `--lms-status-probe` (`lms-status-probe.ts`) | 학습 상태 필드 측정(WBS-054) |
| `--ui-smoke=<dir>` (`ui-smoke.ts`) | 실제 창에서 CSP·샌드박스·F6·레이아웃 자가 점검 |
| `host/scripts/*-canary.*` | 실제 구독 CLI로 세션·첨부·파일 범위 검사(구독 사용량 소모) |
