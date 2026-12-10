# SPEC-001 · LMS 수집·동기화·자료 모델

Source: https://app.notion.com/p/40bbd7ec20cd81b8bdefc1dfdb9ba2ed?pvs=204
Snapshot: 2026-11-01 · v0.1.1 (2026-12-05 WBS-118 Commons 자료 받기 주소) · Repository copy is authoritative since 2026-11-26 (Notion archived; source link is history).

## 목적과 범위
REQ-002. 사용자가 Mac 앱에서 실행하면 한 학기 한 과목의 주차, 강의자료/첨부, 공지, 과제 메타데이터를 수집한다. 서버와 자동·예약 수집은 없다(CR-001). 파일만 긁어오는 다운로드 도구가 아니라 과목과 주차의 관계, 출처, 변경 이력을 보존하는 학습 데이터 공급원이다.

## 제안 데이터 모델
| 엔터티 | 주요 필드 | 불변 조건 |
| --- | --- | --- |
| Course | id, termId, sourceCourseId, title | 계정+학기+학교 식별자로 중복 방지 |
| Week | id, courseId, sourceWeekId, label, order | 화면 정렬과 원본 주차 표기 분리 |
| Resource | id, courseId, weekId?, kind, sourceId, sourceUrl, title, revision, updatedAt | 파일·공지·과제를 동일 자료 목록에서 참조 |
| Asset | id, resourceId, mediaType, bytes, sha256, storageKey, originalName | 원본 불변, 동일 해시 재사용 |
| AssignmentMetadata | resourceId, dueAt?, timezone, submissionUrl? | 제출/평가 조작 없음; 불명확한 마감은 null |
| SyncRun | id, scope, cursor, startedAt, status, errors | 일부 실패를 전체 성공으로 표시하지 않음 |
| DeliveryManifest | version, courseId, revision, items, tombstones | 전달 완료 전 기존 로컬 정상본 유지 |

외부 LMS ID와 내부 UUID를 분리한다. 시간은 UTC로 저장하고 Asia/Seoul로 표시한다. 학교가 시간대를 명시하지 않으면 해석 근거를 기록한다. weekId가 없는 공지는 과목 공지로 보인다. UI 제목 변경을 동일 자료의 새로운 리소스로 오인하지 않는다.

## 처리 흐름
1. 사용자가 수집을 실행하면 인증 유효성을 검사한다. 만료면 auth_required로 중단하고 재인증 경로를 표시한다.
2. 과목·주차 목록과 각 자료 메타데이터를 수집한다. 페이지 단위 체크포인트와 원본 식별자를 보존한다.
3. 첨부 원본을 임시 파일로 받으며 크기·형식·해시를 검증한다. 완료 시 원자적으로 확정한다.
4. 새 revision manifest를 로컬에 기록한다.
5. 해시를 검증한 후 로컬 인덱스를 트랜잭션으로 갱신한다. 다운로드 중 끊기면 정상본을 유지한다.
6. 삭제/숨김 원본은 tombstone으로 기록한다. 사용자의 로컬 노트와 결과물은 자동 삭제하지 않는다.

## 로컬 수집 계약 초안
HTTP 전달 계약은 없다. 새 manifest는 schemaVersion을 포함하며 알 수 없는 버전은 명시적으로 업데이트 필요 상태가 된다. 같은 수집을 다시 실행해도 멱등이다.
오류 코드: AUTH_REQUIRED, SOURCE_CHANGED, RATE_LIMITED, DOWNLOAD_FAILED, CHECKSUM_MISMATCH, UNSUPPORTED_FORMAT. 재시도 가능 여부와 다음 시도 시각을 구분한다. 무한 로그인 재시도하지 않는다.

## 사용자 경험
마지막 성공 시각, 진행 중, 일부 실패, 재인증 필요를 구분한다. 오프라인에서는 이미 받은 자료를 읽는다. 과목과 주차 필터, 공지/과제 표시, 원문 열기를 제공한다. 수집 실행 버튼을 제공한다. 수동 업로드는 manual source로 구분하며 LMS 수집본과 출처를 혼동하지 않는다.

## 구현 경계
collector는 수집/정규화에만, host 저장 모듈은 검증/로컬 저장에만 책임을 가진다. 학교 HTML 파서 변경이 UI까지 전파되지 않도록 정규화 계약을 먼저 만든다. 학교 계정별 자료는 분리 저장한다. LMS 자격증명을 Git/Notion/로그/AI 프롬프트에 넣지 않는다.
기존 khu-ecampus-archive 코드·helper·실행파일을 앱에서 실행하지 않는다. 다만 LearningX·Commons 같은 실제 사이트 읽기 흐름은 그 코드를 참고해 확인하고 새 모듈로 구현할 수 있다(2026-11-01 소유자 결정, WBS-039). 기존 recorder 자료를 수집 구현의 우회 참고자료로 쓰지 않는다.

LearningX 강의 자료 원본(WBS-118): Commons 자료 정보에 다운로드 주소(`download_url`)가 있으면 그 주소로 받는다. 2026-11-29 이후 Commons가 이 주소를 비워 두므로, 없을 때는 학교 공식 문서 뷰어의 재생 정보(`content.php`의 `content_download_uri`)가 가리키는 원본 파일을 받는다. 이 주소는 Commons 자체 주소여야 하고, 가리키는 파일 형식은 자료 정보의 형식과 같아야 한다. 받은 내용은 기존처럼 형식 시그니처를 검사한다. 둘 다 없으면 그 자료만 `SOURCE_CHANGED`로 남고 이전 정상본은 보존된다.

## 수용 시나리오
- 동일 자료를 2회 수집해 중복이 생기지 않고, 변경 자료만 revision이 증가한다.
- 공지/첨부/과제 마감이 주차와 연결되고 원문으로 이동한다.
- 로그인 만료, 자료 하나 실패, 네트워크 중단에서 정상 자료는 보존되고 실패 원인이 드러난다.
- 수집을 실행하기 전에는 새 자료가 들어오지 않고, 다시 실행하면 놓친 변경을 가져온다.
- 시험용 원본 변경·삭제에도 로컬 사용자 메모와 기존 정상 파일이 예기치 않게 사라지지 않는다.


## WBS-135 · 수집 개발용 합성 학기

개발 세션에서 서버 계약 검증을 위해 Canvas·학교 SSO·LearningX·Commons·파일 CDN·강의계획서를 합성 데이터로 재현한다. 합성 서버는 127.0.0.1에서만 접근하고 실제 수집기가 인증 응답, 페이지 나누기, 상태별 공개, 다운로드 주소 이동과 응답 형식을 처리한다. 일반 앱 수집은 기존 학교 주소와 학생 본인 계정을 사용한다. 실행과 날짜 변경 방법은 [개발 문서](../DEVELOPMENT.md#종강-후-lms-수집-재현-wbs-135)를 따른다.
