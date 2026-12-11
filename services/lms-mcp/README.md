# LMS 원격 MCP (소유자 전용 실험, 1단계)

소유자의 Cloudflare Worker가 30분마다 경희대 LMS를 읽어 변화를 기록하고, Claude Duet·claude.ai·Claude Code가 커스텀 커넥터(`/mcp`)로 그 기록을 읽는다. 1단계는 **읽기 전용**이라 LMS에 아무것도 남기지 않는다. 결정은 [docs/decisions/lms-remote-mcp.md](../../docs/decisions/lms-remote-mcp.md), 설계는 [docs/specs/lms-remote-mcp.md](../../docs/specs/lms-remote-mcp.md)에 있다.

## 무엇이 어디에

| 파일 | 하는 일 |
|---|---|
| `src/worker.ts` | 진입점: OAuth(소유자만), `/mcp`, 30분 크론, Durable Object `LmsMonitor` |
| `src/monitor.ts` | 로그인 → 과목 읽기 → 변화 기록. 학교가 비밀번호를 거절하면 그 비밀값이 바뀔 때까지 다시 시도하지 않음 |
| `src/lms.ts`, `src/cookie-jar.ts` | 앱과 같은 학교 로그인(`apps/desktop/host/src/school-login.ts`)과 Canvas·LearningX 읽기. 요청은 `*.khu.ac.kr` https로만 |
| `src/snapshot.ts` | 과목 읽기와 변화 계산(앱의 학습 현황 계산 `packages/collector/src/learning-map.ts` 사용) |
| `src/mcp.ts` | MCP 도구: `lms_overview`, `lms_changes`, `lms_get`, `lms_collect_now`, `lms_status` |
| `src/owner-auth.ts` | `/authorize` 동의 화면과 구글 로그인. `OWNER_EMAIL` 계정만 연결됨 |

저장: Durable Object SQLite에 과목별 마지막 읽기, 변화 기록(180일), 학교 세션 쿠키. 학번·비밀번호는 Worker 비밀값에만 있고 저장소·로그·도구 결과에 나오지 않는다.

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

비밀번호를 바꾸면 `wrangler secret put KHU_PASSWORD`만 다시 하면 된다. 학교가 거절해 멈춰 있던 감시도 새 비밀값으로 다시 시작한다.

## 배포와 확인

```sh
wrangler kv namespace create OAUTH_KV   # 처음 한 번, 나온 id를 wrangler.jsonc에
wrangler deploy
wrangler tail                           # 크론 실행 결과(로그인 단계·HTTP 상태만, 비밀값 없음)
```

무료 요금제는 실행당 CPU 10ms 제한이 있어 과목이 많으면 크론이 중간에 멈출 수 있다. 로그에 CPU 초과가 보이면 Workers Paid로 바꾼다.

## 검사

`pnpm --filter @learningxxx/lms-mcp run check`(저장소의 `docker compose run --rm tools`에 포함). 가짜 학교 로그인으로 앱의 실제 `schoolLogin` 흐름, 쿠키, 변화 감지, 로그인 거절 시 멈춤, MCP 응답, 소유자 외 거부를 확인한다. 실제 학교 로그인은 배포 후 `wrangler tail`로 확인한다.
