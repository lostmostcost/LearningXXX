# Desktop UI — 자료 뷰어·녹음과 전사·과제·메모

## 녹음·영상·전사 UI (WBS-026)

`TranscriptPanel.tsx`는 WBS-022의 Recording/MediaAsset/Transcript/TranscriptionJob을 받는 UI다. `transcript-model.ts`는 실제 수치를 가진 진행률만 표시하고, 전사 버전을 원본별로 분리하며, 타임스탬프 구간을 재생한다. 원본 엔진 결과와 요청 보정본은 별도 버전이다. 자동 요약이나 AI 요청은 실행하지 않는다.

브라우저에서 `?mediaFixture`로 합성 예시를 연다(예: `http://localhost:4173/?mediaFixture`). 이 경로는 `window.host`가 없는 브라우저에서만 활성화된다. 생성한 10초 WAV 톤으로 원본 열기·구간 재생/정지를 확인하고, 영상/부분 복구 항목은 원본 없음 안내를 확인한다. 메타데이터는 합성이며 실제 강의 파일을 Git에 넣지 않는다. 예시 전사 상태로 대기·불확정 진행·완료·실패·취소를 바꿀 수 있다.

`TranscriptPanelProps`가 WBS-027 통합 경계다. 검증된 원본 바이트를 Blob으로 주는 `loadOriginal`, 해당 실행의 전사 job을 재시도하는 `onRetry`를 host와 연결해야 한다. 원본은 renderer가 storageKey를 파일 경로로 열지 않고 Blob URL만 재생하며, 재선택/종료 시 URL을 해제한다. CSP의 media-src는 blob:만 허용한다. 다운로드 상태는 UI 투영 타입이고 collector/job API 계약을 새로 정의하지 않는다.

검증: 모델 회귀 및 UI 타입/빌드 검사, 합성 브라우저에서 실제 WAV 구간 재생/정지·실패 재시도·원본 없음 안내. 미검증/후속: 실제 영상 코덱, 실제 녹음·다운로드·worker IPC 연결(WBS-027), 실제 Mac B 흐름 개발자 자가 테스트(WBS-028). 구간 끝 정지는 브라우저 timeupdate 간격만큼 오차가 있을 수 있다.

왼쪽 패널에 과목·주차·공지·과제를 보이고, 가운데 패널에서 선택한 자료를 연다. 근거: SPEC-003 v0.1.2(화면 원칙, 지원 형식 결정), SPEC-001(시간은 UTC 저장·서울 표시), WBS-003(A 단계는 PDF 우선).

| 모듈 | 내용 |
|---|---|
| `library.ts` | manifest를 과목 공지·주차별 목록·주차 없는 자료로 묶는다. 마감 표시(서울 시간, 48시간 이내 임박, 지남, 정보 없음). https 원문 링크만 허용 |
| `document.ts` | 자료별 화면 결정(PDF, 지원 안 함, 원본 없음, 공지, 과제)과 PDF 상태 문구 |
| `pdf.ts` | pdf.js로 PDF를 열고 선택 가능한 텍스트가 있는지 판정. 암호 문서·손상 파일 구분 |
| `pdf-browser.ts` | renderer용 pdf.js 설정(worker, 한글 CMap, 표준 글꼴, wasm 디코더 경로) |
| `LibraryPanel.tsx`, `Viewer.tsx`, `PdfView.tsx` | 화면. PDF는 쪽 이동·확대/축소 |
| `fixtures.ts`, `synthetic-pdf.ts` | 합성 과목과 합성 PDF. 실제 강의 자료는 넣지 않는다 |

## 화면별 동작
- **PDF:** 쪽 단위로 그린다. 텍스트가 하나도 없으면(스캔본) 텍스트 선택·번역을 쓸 수 없다고 알린다.
- **암호 PDF, 손상 파일:** 그리지 않고 원문 열기를 안내한다.
- **PDF 외 형식(PPTX 등):** 지원 형식(PDF)을 알리고 원문 열기를 안내한다. 변환·OCR은 하지 않는다.
- **원본 파일 없음:** 수집을 다시 실행하거나 원문 열기를 안내한다.
- **공지:** 계약에 본문이 없어 원문 열기로 LMS에서 확인한다.
- **과제:** 마감을 서울 시간으로 보인다. LMS가 시간대를 주지 않아 서울로 해석한 경우 그 사실을 함께 보인다. 제출 기능은 없고 제출 페이지 링크만 둔다.
- **원문 열기:** `https://` 링크만 `target="_blank"`로 연다. host가 기본 브라우저로 넘기고 앱 창은 이동하지 않는다. 직접 추가한 자료는 원문 링크가 없다.

## 데이터 (WBS-012)
앱 안에서는 host의 로컬 라이브러리를 읽는다: `library.courses`로 수집한 과목을 찾고 `library.manifest`로 목록을, `library.asset`으로 원본을 받는다. 원본은 manifest의 asset id로만 요청하므로 renderer가 파일 경로를 지정할 수 없고, host가 해시를 다시 확인한 뒤 돌려준다. 모두 로컬 디스크에서 읽어 오프라인에서도 열린다.
위쪽 `수집 실행` 버튼은 `collection.run`을 부르고, host가 보내는 `collection.progress`로 상태 줄을 바꾼다(`sync-status.ts`: 일부 실패는 성공으로 표시하지 않음, 로그인 만료 시 로그인 창 안내). 앱 밖(브라우저)에서는 수집 버튼이 없고, `?fixture`를 붙인 경우에만 합성 과목을 보인다.

## 보안 설정
`index.html` CSP에 pdf.js용으로 `worker-src 'self'`, `connect-src 'self'`(CMap·글꼴·이미지 디코더 파일), `img-src blob:`를 더했다. 외부 주소와 `unsafe-eval`(wasm 포함)은 여전히 허용하지 않는다. pdf.js 6에는 `eval`이 없고, WebAssembly 대신 JS 이미지 디코더(`useWasm: false`)를 쓴다. host의 boundary 테스트가 이 CSP를 검사한다.

## 직접 확인
```sh
pnpm install
pnpm --filter @learningxxx/desktop-ui build
pnpm --filter @learningxxx/desktop-ui exec vite preview
```
브라우저에서 `http://localhost:4173/?fixture`를 연다. Node가 없는 Mac이라면 컨테이너에서 빌드한 `dist`를 `python3 -m http.server`로 열어도 된다.

## 미검증
- Electron 앱(file://)에서 pdf.js worker와 CMap 파일 로딩. 브라우저(http)에서만 확인했다.
- 실제 강의 PDF 18개(한글 글꼴·CMap 포함) 표시. 합성 PDF는 영문 Helvetica만 쓴다.

## 합성 host와 예전 대화
- `fake-host.ts`는 `?fixture` 브라우저 전용 가짜 host다. 프로그램을 실행하거나 파일을 건드리지 않고 메모리에서 답한다.
- 앱 안에는 AI가 없다. `OldChats.tsx`는 예전 버전의 앱에서 하던 대화와 그때 만든 파일을 읽기만 한다. 대화가 없는 학생에게는 아무것도 보이지 않는다.

## WBS-047 study shell
Start on the real-course dashboard; assignment dates do not imply submission status. Personal tasks are device-local and keyed by the unique account keys. The icon rail opens purpose tabs; hover/focus or click opens courses, and the pin keeps them visible. The top week handle supports pointer, focus and click with an Other materials fallback. PDF defaults to page-fit using ResizeObserver content bounds, with width-fit/manual zoom. Existing explicit attachment and independent-session checks are unchanged. Design references: user sketch IMG_1270, Apple Preview's page/thumbnail navigation (https://support.apple.com/guide/preview/get-started-prvw846b61d3/mac), Claude desktop navigation (https://academy.claude.com/tutorials/navigating-the-claude-desktop-app). No third-party images or logos are bundled.
