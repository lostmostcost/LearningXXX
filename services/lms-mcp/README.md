# LMS 원격 MCP (소유자 전용 실험)

소유자의 Cloudflare Worker가 경희대 LMS와 소유자 구글 드라이브를 연결하는 **온디맨드 MCP 브리지** 역할을 한다. 서버 자체의 백그라운드 크론, 자동 강의 자료 수집, 자동 제출 규칙은 두지 않고, Claude Duet·claude.ai·ChatGPT·Claude Code가 필요하거나 예약된 시점에 커스텀 커넥터(`/mcp`)로 도구를 직접 호출한다. LMS에 남는 제출은 `assignment_submit`(destructive 도구)뿐이다. 구글 드라이브를 연결하면 수집·초안·제출 결과를 소유자 드라이브의 `YOLO UNIV/서버/`에 쓴다. 결정은 [docs/decisions/lms-remote-mcp.md](../../docs/decisions/lms-remote-mcp.md), 설계는 [docs/specs/lms-remote-mcp.md](../../docs/specs/lms-remote-mcp.md)에 있다.

## 무엇이 어디에

| 파일 | 하는 일 |
|---|---|
| `src/worker.ts` | 진입점: OAuth(소유자만), `/mcp`, Durable Object `LmsMonitor` (크론·규칙 없음, 알람은 드라이브 반영 전용) |
| `src/monitor.ts` | 로그인 → 과목 읽기 → 변화 기록. 학교가 비밀번호를 거절하면 그 비밀값이 바뀔 때까지 다시 시도하지 않음 |
| `src/lms.ts`, `src/cookie-jar.ts` | 앱과 같은 학교 로그인(`apps/desktop/host/src/school-login.ts`)과 Canvas·LearningX 읽기. 요청은 `*.khu.ac.kr` https로만 |
| `src/snapshot.ts` | 과목 읽기와 변화 계산(앱의 학습 현황 계산 `packages/collector/src/learning-map.ts` 사용, 공지 메타·링크 보존 본문·영상 상세 ID 기록) |
| `src/queries.ts` | 기간별 브리핑·과목 요약(`lms_briefing`), 전체 주차학습·출석 현황(`lms_learning_status`), 공지 목록·필터·전문(`lms_announcements`) |
| `src/mcp.ts` | MCP 도구 11개: `lms_briefing`, `lms_learning_status`, `lms_announcements`, `lms_changes`, `lms_get`, `lms_collect_now`, `lms_sync_materials`, `lms_status`, `assignment_save_draft`, `assignment_drafts`, `assignment_submit` |
| `src/materials.ts` | `lms_sync_materials` 수동 호출 시 공식 Commons 경로로 강의 자료 원본(25MB까지)을 받아 앱과 같은 태그(`ya`·`yk`·`yf`)로 과목·주차 폴더에 올리고, 열람 전 PDF 자료는 뷰어와 같은 열람 보고(`forceSubmit`) 전송. 1회 기본 2개·최대 5개, 자료마다 세 번까지 |
| `src/drafts.ts` | 과제 초안 보관(텍스트, 파일: 드라이브 파일 ID 20MB까지 또는 base64 2MB까지, SQLite에 1MB 조각으로)과 제출(`assignment_submit`). 제출은 앱과 같은 `apps/desktop/host/src/assignment-submit.ts`로 하고, 같은 초안은 한 번만, LMS에 제출이 있으면 `resubmit` 없이 거절 |
| `src/owner-auth.ts` | `/authorize` 동의 화면과 구글 로그인. `OWNER_EMAIL` 계정만 연결됨 |
| `src/drive-auth.ts` | `/drive/connect`: 소유자 구글 드라이브 연결(같은 `/callback`을 씀). `OWNER_EMAIL` 계정만 저장 |
| `src/drive.ts`, `src/server-files.ts` | 수집·초안·제출 때마다 `YOLO UNIV/서버/`에 `변화 기록.jsonl`·`LMS 현황.md`·`서버 상태.json`을 쓰고 `YOLO UNIV/받은 녹음/` 폴더를 만든다. 내용이 같은 파일은 다시 보내지 않음 |

저장: Durable Object SQLite에 과목별 마지막 읽기, 변화 기록(180일), 학교 세션 쿠키, 드라이브 refresh token, 과제 초안(최근 50개), 제출 기록(200건). 초안과 제출 기록은 드라이브 `서버/과제 초안.md`·`서버/제출 기록.md`에도 쓴다. 학번·비밀번호는 Worker 비밀값에만 있고 저장소·로그·도구 결과에 나오지 않는다.

## 소유자 설정 (한 번)

1. **구글 OAuth 클라이언트**(커넥터 로그인용): Google Cloud Console → 사용자 인증 정보 → OAuth 클라이언트 ID → **웹 애플리케이션**. 승인된 리디렉션 URI에 `https://<Worker 주소>/callback`. 범위는 `openid email`뿐이다. 드라이브 동기화용 데스크톱 클라이언트와는 별개다.
2. **비밀값**: 이 폴더에서 아래를 차례로 실행하고, 물으면 값을 입력한다(화면과 기록에 남지 않음).

   ```sh
   wrangler secret put KHU_ID
   wrangler secret put KHU_PASSWORD
   wrangler secret put OWNER_EMAIL
   wrangler secret put GOOGLE_CLIENT_ID
   wrangler secret put GOOGLE_CLIENT_SECRET
   ```

3. **연결**: Claude Duet(또는 claude.ai 설정 → 커넥터 → 커스텀 커넥터 추가)에 `https://<Worker 주소>/mcp`를 넣는다. 동의 화면에서 허락하고 `OWNER_EMAIL`의 구글 계정으로 로그인한다.

**권장: `CANVAS_TOKEN`**. 요청만으로 하는 학교 로그인은 Canvas 웹 세션을 확실히 만들지 못해서, 토큰이 없으면 Canvas API를 로그인으로 받은 LearningX 토큰으로 읽어 본다. 2026-12-11 Cloudflare에서 이것이 401로 거절된 적이 있으니(로그 `canvas /api/v#/... 401`, 결과 `login_failed`) Canvas → 계정 → 설정 → 승인된 통합 → "새 액세스 토큰"으로 토큰을 만들어 `wrangler secret put CANVAS_TOKEN`으로 넣는다.

**구글 드라이브(2단계)**: 
1. 1번의 웹 클라이언트가 있는 구글 클라우드 프로젝트에서 **Google Drive API를 사용 설정**한다.
2. 같은 프로젝트의 OAuth 동의 화면 → 데이터 액세스에 `https://www.googleapis.com/auth/drive` 범위를 더한다. 테스트 모드면 소유자 계정이 테스트 사용자여야 한다.
3. 브라우저로 `https://<Worker 주소>/drive/connect`를 열어 "구글로 연결"을 누르고, 앱의 드라이브 동기화와 같은 구글 계정으로 로그인한다. 연결되면 바로 한 번 쓴다.

테스트 모드에서는 구글이 7일마다 연결을 끊는다. 그러면 `lms_status`의 `drive.expired`가 true가 되고 쓰기를 멈추므로, 3번을 다시 하면 된다.

비밀번호를 바꾸면 `wrangler secret put KHU_PASSWORD`만 다시 하면 된다. 학교가 거절해 멈춰 있던 감시도 새 비밀값으로 다시 시작한다.

## 배포와 확인

```sh
wrangler kv namespace create OAUTH_KV   # 처음 한 번, 나온 id를 wrangler.jsonc에
wrangler deploy
wrangler tail                           # 크론 실행 결과(로그인 단계·HTTP 상태만, 비밀값 없음)
```

무료 요금제는 실행당 CPU 10ms 제한이 있어 과목이 많으면 크론이 중간에 멈출 수 있다. 로그에 CPU 초과가 보이면 Workers Paid로 바꾼다.

## 검사

`pnpm --filter @learningxxx/lms-mcp run check`(저장소의 `docker compose run --rm tools`에 포함). 가짜 학교 로그인으로 앱의 실제 `schoolLogin` 흐름, 쿠키, 변화 감지, 로그인 거절 시 멈춤, MCP 응답, 소유자 외 거부를, 가짜 구글 드라이브로 폴더 찾기·만들기, 바뀐 파일만 쓰기, 지운 파일 다시 쓰기, 연결 만료 시 멈춤을 확인한다. 실제 학교 로그인은 배포 후 `wrangler tail`로 확인한다.
