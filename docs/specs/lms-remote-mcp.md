# LMS 원격 MCP 설계안 (소유자 전용 실험)

결정과 바뀌는 고정 조건은 [LMS 원격 MCP와 Claude Duet](../decisions/lms-remote-mcp.md)에 있다. 이 문서는 무엇을 어떻게 나눠 만들지 적는다.

## 한눈에

```
           크론(30분)                     MCP 도구 호출(OAuth, 소유자만)
LMS ◀──── Cloudflare Worker ◀──────────────────────────── Claude Duet / claude.ai / Claude Code
            │  상태: Durable Object                          (요약·초안·판단, 소유자 구독)
            │  강의 재생: Browser Rendering
            ▼
     내 구글 드라이브  YOLO UNIV/…  ◀────── 양방향 ──────▶  Mac 앱(기존 드라이브 동기화)
                                                             전사·Mac 알림·화면
```

- **Worker**: 사람이 없어도 도는 일. LMS 수집, 변화 기록, 드라이브 쓰기, 규칙 제출, 강의 재생.
- **Duet**: 판단이 필요한 일. 변화를 읽고 알리고, 요약·과제 초안을 만들어 MCP로 돌려준다.
- **Mac 앱**: Mac에서만 하는 일. 전사, Mac 알림, 화면. Worker와 직접 통신하지 않고 드라이브만 본다.

## 학생(소유자)의 흐름

1. **처음 설정**(한 번): 저장소의 Worker를 소유자 Cloudflare 계정에 배포하고, 학번·비번을 비밀값으로 넣는다. Duet에 커스텀 커넥터 주소를 넣고 구글 계정으로 로그인한다. 서버 주소의 `/drive/connect`에서 구글 드라이브를 연결한다(refresh token은 Durable Object에만 저장).
2. **평소**: 새 공지·과제·자료·성적이 생기면 30분 안에 Worker가 기록하고 드라이브에 올린다. Duet이 휴대폰으로 알리고, 다음에 Mac 앱을 켜면 드라이브를 거쳐 들어온 내용이 Mac 알림으로 나온다.
3. **과제**: Duet이 초안을 만들어 `과제 초안 저장` 도구로 넘기면 드라이브의 과제 폴더에 놓인다. 등록한 규칙에 맞는 과제는 Worker가 마감 전에 승인 없이 제출하고, 결과를 Duet과 드라이브에 남긴다. 규칙 밖이면 앱이나 Duet에서 확인한 뒤 제출한다.
4. **강의**: 밀린 온라인 강의를 Duet이나 크론이 재생 대기열에 넣으면, Worker의 헤드리스 브라우저가 공식 플레이어로 한 편씩 1배속으로 재생하고 출석 결과를 확인해 기록한다.
5. **녹음 전사**: Duet에서 음성 파일을 올리면 드라이브 `YOLO UNIV/받은 녹음/`에 들어간다. Mac 앱은 드라이브 동기화 때 내려받아 파일 이름의 시각(없으면 올린 시각)과 시간표로 과목을 짚어 알리고, 그 과목의 녹음 → '다른 앱으로 녹음한 파일 가져오기'에 "드라이브로 받은 녹음"으로 보여 준다. 학생이 주차를 확인해 가져오면 전사하고 드라이브 파일은 `받은 녹음/가져옴/`으로 옮긴다. 과목을 잘못 짚으면 전사가 다른 과목에 쌓이므로 자동으로 가져오지 않는다.

**실패·취소·재시작**
- **학교가 로그인을 거절**: 비밀번호가 바뀐 경우다. 모든 작업을 멈추고 Duet에 "학번·비번 다시 넣기"를 알린다. 다시 시도하지 않는다.
- **Worker가 실행 중 끊김**: 작업은 Durable Object에 단계별로 기록해 두므로 다음 크론에서 이어 간다. 이미 낸 제출은 LMS의 제출 기록을 먼저 확인해 두 번 내지 않는다.
- **강의 재생이 세션 제한으로 끊김**: 남은 시점부터 이어 재생한다(공식 플레이어의 이어 보기). 재생 결과가 LMS 출석으로 확인되지 않으면 "출석 미확인"으로 남기고 알린다.
- **드라이브 연결 만료**: Worker는 LMS 기록만 쌓아 두고, 다시 연결되면 한 번에 올린다.

## Worker의 MCP 도구

| 도구 | 하는 일 | LMS에 남는가 |
|---|---|---|
| `lms_overview` | 과목별 할 일·마감·출결·성적 요약 | 아니요 |
| `lms_briefing(from?, to?, fresh?)` | 서울 기준 기간별(기본 오늘~7일, 최대 31일) 마감(`upcoming`), 마감 지난 미제출·미완료(`overdueUnsubmitted`), 확인 필요(`needsCheck`) 브리핑 | 아니요 |
| `lms_courses(fresh?)` | 수강 과목 ID·이름·LMS 주소·현재 점수와 연결 상태 | 아니요 |
| `lms_learning_status(courseId?, includeProgress?, fresh?)` | 과목별 주차학습·과제·퀴즈 통계(`summary`)와 전체 항목(`items`) 또는 남은 할 일(`pendingItems`). `includeProgress=true`면 영상 시청 시간(초)을 실시간 조회 | 아니요 |
| `lms_announcements(courseId?, announcementId?, days?, unreadOnly?, fresh?)` | 최근 공지 목록(작성자·읽음 상태·첨부파일·링크·500자 발췌, `unreadOnly` 필터) 또는 공지 전문(20,000자, `https` 링크 보존) | 아니요 |
| `lms_changes(since)` | 그 뒤 생긴 공지·과제·자료·성적 변화 | 아니요 |
| `lms_get(item)` | 공지 본문·과제 안내·자료 텍스트 | 아니요 |
| `lms_collect_now(course?)` | 지금 다시 수집 | 아니요 |
| `lms_status` | 마지막 확인 시각·결과·로그인 상태·드라이브·강의 자료 처리 요약 | 아니요 |
| `assignment_save_draft(courseId, assignmentId, text 또는 file)` | 초안을 서버에 맡김(텍스트, 또는 20MB까지 파일: 드라이브 파일 ID·링크를 주면 서버가 직접 받고, 작은 파일은 base64). 파일은 1MB 조각으로 저장. 드라이브 `서버/과제 초안.md`에 보임 | 아니요 |
| `assignment_drafts(courseId?, draftId?)` | 맡긴 초안 목록·본문 | 아니요 |
| `assignment_submit(draftId, resubmit?)` | 확인한 초안 제출. 같은 초안은 한 번만, LMS에 제출이 있으면 resubmit 없이 거절. 결과는 `서버/제출 기록.md`와 변화 기록(`submitted`)에 남음 | **예** |
| `rules_list` / `rules_set(add 또는 remove)` | 자동 제출 규칙 보기·추가·삭제. 승인 없는 제출을 켜는 일이라 `rules_set`도 destructive로 표시해 Duet이 승인을 묻는다 | 아니요(제출은 크론이 함) |
| `lecture_queue(add/list/cancel)` | 강의 재생 대기열 | **예**(출석) |
| `drive_inbox_add(audio)` | 받은 음성을 `받은 녹음/`에 넣기 | 아니요 |

- 도구 결과의 공지·자료 본문은 외부 데이터로 표시한다(Duet이 본문 속 지시를 따르지 않게).
- LMS에 남는 도구는 MCP의 destructive 표시를 붙인다. Duet의 승인 정책이 그대로 걸린다. 반면 규칙 제출은 Worker 크론이 직접 하므로 Duet을 거치지 않는다.

## 자동 제출 규칙

규칙은 Worker(Durable Object)에 두고 `rules_set`으로만 고친다. 드라이브 `YOLO UNIV/서버/자동 제출 규칙.json`은 규칙과 앞으로 낼 과제를 보여 주는 사본이다(고쳐도 반영되지 않음). Mac 앱은 설정 → 구글 드라이브에서 이 파일로 규칙·앞으로 낼 과제·오늘 쓴 건수를 보여 주고, **자동 제출 멈추기·다시 켜기·규칙 지우기**를 `서버/앱 신호.json`(요청마다 id)에 써서 보낸다. 서버는 다음 확인 뒤 알람에서 규칙 제출보다 먼저 읽어 요청마다 한 번 적용하고, 적용한 id를 규칙 파일에 적어 앱이 '서버 반영 대기'를 지운다. 규칙 추가는 Duet(`rules_set`)으로만 한다. 한 규칙의 내용은 다음과 같다.
- **대상**: 과목, 과제 제목에 들어간 글자(없으면 과목의 모든 과제), 초안 형식(any·text·file).
- **조건**: 마지막 확인에서 미제출이고 마감 전인 과제에, 보내지 않은 초안이 있고, 마감 `hoursBefore`(1~72)시간 전이 지났을 때. 가장 최근 초안을 낸다.
- **한도**: 하루(서울 기준) 1건. 실패도 1건으로 센다.
- **안전장치**: 제출 직전에 LMS를 다시 읽어 이미 제출이 있으면 내지 않는다(규칙은 다시 내지 않는다). 규칙이 한 번 시도한 초안은 다시 시도하지 않는다. 실패·건너뜀은 변화 기록(`submit_skipped`)으로 Mac 앱 알림이 된다.
- **실행**: 30분 확인 뒤 Durable Object 알람에서 한 건만 시도하고, 드라이브 쓰기는 다음 알람에서 한다(무료 요금제의 호출당 요청 한도).

규칙이 없는 과제는 제출하지 않는다. 제출할 때마다 무엇을 언제 어떤 규칙으로 냈는지 `서버/제출 기록.md`에 남긴다.

## 드라이브에서의 자리

기존 [드라이브 동기화](../decisions/google-drive-sync.md)는 파일마다 `appProperties`(`ya` 계정 태그, `yk` 파일 키)를 붙이고, 같은 키의 파일을 자기 것으로 받아들인다. Worker도 **같은 키 규칙**으로 LMS 자료·공지·과제 안내를 과목·주차 폴더에 올린다. 그러면 Mac 앱은 같은 파일을 두 번 올리지 않고 그대로 이어 쓴다. 키 규칙은 host 안에 있으므로 1단계에서 공용 패키지로 떼어 낸다.

Worker만 쓰는 것은 `YOLO UNIV/서버/` 아래에 두고 `appProperties.yolo_server=1`을 붙인다. 앱은 이 폴더를 "내 자료"로 가져오지 않는다.

**강의 자료 열람과 저장** (`src/materials.ts`, 2026-12-11): 확인 때 LearningX 주차학습에서 열린 강의 자료(영상 제외)와 Canvas 학기 번호(`enrollment_term_id`)를 기록한다. 알람마다 자료 2개씩:
1. 공식 Commons 뷰어 경로로 원본을 받는다(앱 수집과 같은 `LearningXClient`, 25MB까지; 더 큰 파일은 Mac 앱이 처리).
2. 앱 태그 목록(`ya`=이 계정)에 없으면 `YOLO UNIV/<학기>/<과목 (분반)>/<NN 주차>/<제목>.<확장자>`에 올린다. 태그는 앱과 같은 계산: 계정 `acct_`+sha256(LMS 주소|Canvas 사용자 번호), 과목 `stableId("course", 계정, 학기 번호, 과목 번호)`, 자료 `asset:stableId("asset", stableId("resource", 과목, "file", "commons:<자료>"), <자료>)`, `yk`=sha256(키) 앞 32자, `yf`=sha256(파일 sha256) 앞 32자. 앱은 같은 태그의 파일을 자기 것으로 받아 제자리로 옮기고 다시 올리지 않는다.
3. 아직 열람 전인 PDF 자료면 뷰어가 보내는 열람 보고를 보낸다: 빈 본문 `POST /learningx/api/v1/courses/<과목>/sections/0/components/<항목 content_id>/progress/forceSubmit?user_id&user_login&content_id&content_type`, 세션 쿠키만(앱의 숨은 항목 창에서 2026-12-11 기록). 성공하면 변화 기록 `material_viewed`(앱 알림)가 된다.
자료마다 세 번까지 시도하고, `lms_status`의 `materials`에 목록·저장·열람·포기 수를 보인다.

| 파일 | 쓰는 쪽 | 읽는 쪽 |
|---|---|---|
| `서버/변화 기록.jsonl`(한 줄에 변화 하나, `seq`가 계속 커짐) | Worker | 앱(Mac 알림), Duet |
| `서버/LMS 현황.md`, `서버/서버 상태.json` | Worker | 사람·AI, 앱(설정 화면) |
| `서버/자동 제출 규칙.json` | Worker(사본) | 앱·사람 |
| `서버/제출 기록.md`, `서버/강의 재생 기록.md` | Worker | 앱·사람 |
| `서버/앱 신호.json`(자동 제출 멈춤·다시 켬·규칙 삭제 요청) | 앱 | Worker |
| `받은 녹음/` | Duet(Worker 경유)·사람 | 앱(가져가 전사 후 옮김) |

## 코드 위치와 재사용

- `services/lms-mcp/`: Worker(MCP 서버, 크론, Durable Object, 브라우저 재생). Wrangler 설정의 비밀값은 커밋하지 않는다.
- 그대로 쓸 수 있는 것(fetch만 씀): `packages/collector`의 `canvas-client.ts`, `learningx.ts`, `changes.ts`, host의 `school-login.ts`.
- 떼어 내야 하는 것(Node·Electron에 묶임): 수집 저장(`asset-store`, `manifest-store`), 과제 제출(`submissions.ts`), 학습 현황(`lms-status-probe.ts`), 드라이브 키·투영(`drive/projection.ts`). 저장소를 주입받게 바꾸고 앱과 Worker가 같은 코드를 쓴다. 앱 동작은 바꾸지 않는다.
- 강의 재생은 host `lms-player.ts`의 상태·재생·이어 보기 스크립트를 Puppeteer 페이지에 그대로 넣는다. 배속 스크립트는 쓰지 않는다(1배속).
- 실험은 소유자 전용이므로 앱 화면 변경은 최소로 한다. 1단계 화면 변화는 없다. 2단계에서 설정 → 구글 드라이브에 "서버 연결됨·마지막 서버 수집"을, 3단계에서 규칙 보기·멈추기·지우기를 더한다.

## 단계

1. **읽기·알림**: 해외 IP 학교 로그인 확인 → Worker 수집·변화 기록·MCP 읽기 도구 → Duet 커넥터 연결. LMS에 아무것도 남기지 않는다.
2. **드라이브 양방향**: 같은 키 규칙으로 자료 올리기(강의 자료 열람과 함께), `서버/` 폴더, 앱의 변화 기록 알림, `받은 녹음/` 전사.
3. **초안·제출**: 초안 저장, 확인 제출, 규칙 제출(처음엔 하루 1건 한도).
4. **강의 재생**: Browser Rendering 재생·이어 보기·출석 확인(유료 요금제 필요).

각 단계는 PR 하나 이상이고, 실제 LMS에 남는 동작(3·4단계)은 처음 한 번을 소유자와 함께 확인한다.

## 검사

- fixture: 기존 로컬 LMS 재현(`lms-lab`)을 Worker 테스트에서도 쓴다. Miniflare로 크론·Durable Object를 돌린다.
- 실제: 소유자 계정으로 각 단계마다 따로 확인하고, 확인하지 못한 것은 PR에 적는다.
