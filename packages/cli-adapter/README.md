# @learningxxx/cli-adapter

학생의 공식 Claude Code가 이 Mac에 있고 구독으로 로그인되어 있는지 확인하는 host 내부 모듈. 설정과 시작 안내의 상태 표시(`apps/desktop/host/src/claude-readiness.ts`)가 쓴다. 앱은 Claude에 질문이나 자료를 보내지 않는다. AI와의 대화는 학생의 Claude Code에서 하고, 앱은 로컬 MCP로 자료와 기능만 연다([결정 문서](../../docs/decisions/local-mcp-and-drive.md)).

| 모듈 | 내용 |
|---|---|
| `locate.ts` | Finder로 연 앱에서도 `claude`의 절대 경로를 찾고(`locateCli`), `--version`과 `auth status`만 실행해 상태를 읽는다(`probeCli`) |
| `policy.ts` | 구독 로그인이 아닌 경로를 켜는 환경변수 이름, 자식 프로세스에 넘기지 않는 변수 |
| `messages.ts` | 상태별 안내 문구 |

- `auth status`의 이메일과 조직 정보는 버린다. 금지 변수는 이름만 보고한다.
- 테스트는 가짜 CLI(`test/fake-claude.mjs`)로 한다: `pnpm test`.
