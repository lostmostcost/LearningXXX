# 06 · 개발 방식

근거: `AGENTS.md`, `docs/specs/OPS-001.md`, `docs/DEVELOPMENT.md`, `.github/workflows/checks.yml`.

## 기록의 원본

| 무엇 | 원본 | 저장소 사본 |
|---|---|---|
| 요구·WBS 상태·결정·QA | Notion PM 페이지와 DB(spec, wbs, backlog, meeting, collab, qa) | `docs/specs/*`(버전 스냅샷), `docs/pm/wbs.json`, `docs/pm/decision-log.md`, `docs/pm/notion-map.json` |
| 코드·계약·테스트·PR | GitHub | — |

저장소 스펙은 특정 시점의 스냅샷이며, 최신 승인 상태는 Notion을 확인합니다. 변경은 CR(Change Request)로 승인받아 반영합니다.

## 문서 체계

| 종류 | 위치 | 예 |
|---|---|---|
| 제품·설계 스펙 | `docs/specs` | PRD-001(비전·MVP), ARCH-001, SPEC-001~006, OPS-001, QA-001, ROADMAP-001 |
| 결정 기록 | `docs/decisions` | ADR-002(런타임 배치: Electron·서버 없음), ADR-003(STT 엔진: Qwen3-ASR/MLX) |
| 계획 | `docs/plans` | PLAN-054(학습 상태), PLAN-061(우선순위), PLAN-091(학습 산출물) |
| 자가 테스트 | `docs/qa` | WBS-020(A 흐름), WBS-028(B 녹음·전사), WBS-029(MVP 정리) |
| 작업별 리뷰 증거 | `docs/pm/reviews/WBS-NNN.md` | 단계별 자체 리뷰·검사 결과 |
| 기능별 설명 | 각 패키지 `README.md`, `apps/desktop/host/*.md` | 흐름·데이터·한계 |
| 프로젝트 wiki | `docs/wiki` | 이 문서 묶음 (Notion PM 허브 하위에 사본) |

## 작업 흐름

```text
Ready WBS 선택(P0→P1→P2) ─▶ scripts/claim.py로 task·area claim ref 확보(create-only)
  ─▶ 브랜치 feat|fix|spike/WBS-NNN-short-name
  ─▶ 단계마다: 구현 → 실제 diff 자체 리뷰 → 수정 → 검사 → 재리뷰 (AI 자체 리뷰 의무)
  ─▶ PR (task 링크, REQ ID, 동작 설명, 검사 결과, 한계) → CI 통과 → 본인 병합
  ─▶ Notion WBS 갱신, claim 해제
```

- **커밋:** `type(scope): concrete behavior [WBS-NNN]`. main에 force push 금지.
- **영역:** WBS의 허용 경로(allowlist)만 수정. 공유 계약·루트 manifest·마이그레이션은 shared claim 필요. 예외적 영역 밖 수정은 `wbs.json`과 PR "Out-of-area changes"에 기록하고 `scripts/check_scope.py`로 확인합니다.
- **QA:** 일반 작업은 상대 승인·별도 QA 없이 검사 후 Done. 주요 체크포인트(WBS-020, 028, 031)에서만 담당 개발자가 직접 써 보고 짧게 기록합니다.

## 검사

```sh
docker compose run --rm tools
# 또는
python3 scripts/check.py && python3 -m unittest discover -s tests/tooling -v
```

- `tools` 컨테이너(`infra/dev/Dockerfile`): frozen lockfile 설치 → 각 패키지 `tsc` + `node --test` → 도구 검사. GitHub Actions `checks.yml`이 PR·main push마다 같은 명령을 실행합니다.
- `sh tests/acceptance/run.sh`: 실제 host·collector·adapter 모듈과 가짜 CLI로 A 흐름 수락 테스트.
- 컨테이너 검사는 계획·도구·단위 수준이며 **macOS GUI·마이크·키체인·구독 CLI 동작을 검증하지 않습니다.** 그런 부분은 실제 Mac에서 확인합니다.

## 지켜야 할 제약 (요약)

- 공식 Claude Code CLI + 각자의 구독 로그인만. API 키 fallback·공용 인증 서버·토큰 추출 금지.
- 저장소에 인증 정보·녹음·내려받은 강의·비공개 강의 내용 금지. 테스트는 합성 데이터만.
- LMS 접근 흐름 참고용으로 `khu-ecampus-archive`를 읽을 수는 있으나 앱에서 호출하지 않고 새 모듈로 구현.
- native 세션은 격리된다고 주장하지 않으며, 권한 대화상자를 자동 승인하지 않습니다.
