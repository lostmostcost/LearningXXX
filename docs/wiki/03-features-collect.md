# 03 · 기능: 모으기

LMS 자료, 직접 추가한 파일, 대면 강의 녹음, 온라인 강의 영상을 과목·주차별로 모으고 Mac에서 자동 전사합니다.
관련 스펙: SPEC-001(수집), SPEC-004(녹음·영상·전사), ADR-003(STT 엔진).

---

## 1. 학교 로그인과 인증 정보

**구현:** `host/src/school-login.ts`, `lms-session.ts`, `credential-store.ts`, `credential-service.ts` · UI `SignInSettings.tsx`

- **흐름:** "학교 로그인" 창(`persist:lms` partition, preload 없음)이 경희대 SSO(`e-campus.khu.ac.kr/xn-sso`)를 거쳐 LearningX로 돌아옵니다. 한 번 로그인하면 Canvas 세션과 LearningX 토큰(`xn_api_token`, 약 2시간)이 함께 설정됩니다.
- **자동 로그인:** 사용자가 저장을 택하면 학교 ID/비밀번호 또는 Canvas 액세스 토큰을 `credentials.bin`에 저장합니다. Electron `safeStorage`(키는 macOS 로그인 키체인)로 암호화합니다.
- **계정 잠금 방지:** 학교가 저장된 비밀번호를 거절하면 "거절됨" 표시를 남기고, 다시 저장하기 전까지 자동 재시도하지 않습니다.
- **보존 범위:** 학교 쿠키는 앱 종료 시 끝나며, 저장된 정보로 다시 만들어집니다. 쿠키·비밀번호는 로그와 저장소에 넣지 않습니다.

## 2. LMS 자료 수집

**구현:** `packages/collector` (`canvas-client.ts`, `learningx.ts`, `discovery.ts`, `resources.ts`, `collect-course.ts`, `manifest-store.ts`, `asset-store.ts`, `run-lock.ts`, `retry.ts`, `changes.ts`) · host `library-service.ts` · UI `LibraryPanel.tsx`, `library.ts`, `sync-status.ts`, `launch-sync.ts`

```text
collection.run ─▶ LibraryService ─▶ 과목 목록 조회(수강 과목 전체)
   └ 과목마다 collectCourse()
        ├ run-lock: 계정·과목당 실행 1개 (locks/*.lock, 6시간 넘은 잠금 회수)
        ├ discoverCourse(): Canvas module → Course / Week 정규화
        ├ collectResources(): 파일·공지·과제(+LearningX 강의계획서·일반 파일)
        │    └ 원본: tmp/*.part → sha256 → originals/<aa>/<sha256>.<ext> 원자 이동
        ├ 새 manifest가 가리키는 원본을 다시 해시 검증
        └ revisions/<n>.json 기록 → current.json 원자 교체 → sync-runs/<id>.json
collection.progress (push) ─▶ UI 상태 줄
```

- **읽기 전용:** 클라이언트는 GET만 보냅니다. 리다이렉트를 따라가지 않으며, 파일 저장소가 다른 origin이면 그 요청에는 쿠키를 보내지 않습니다.
- **ID와 멱등성:** 계정·학기·과목·LMS ID로 만든 고정 UUID. 내용이 같으면 아무것도 쓰지 않습니다. 제목만 바뀐 것은 변경이 아닙니다.
- **변경 표시:** 결과의 `changes`에 새 자료 / 내용 변경(revision 증가) / LMS에서 사라짐(tombstone)이 들어갑니다. 사라진 자료의 원본과 메모는 지우지 않습니다.
- **오류:** 연결 실패·5xx·429만 최대 3회 재시도(1s, 2s). 로그인 만료(`AUTH_REQUIRED`)는 즉시 멈추고 재로그인 안내. 일부 실패는 `partial`로 남기고 이전 정상본을 유지합니다.
- **앱 시작 시 자동 동기화:** `launch-sync.ts`가 창마다 한 번만 수집을 시작하도록 제어합니다.
- **UI 표시:** `library.ts`가 manifest를 공지 / 주차별 / 주차 없음으로 묶고, 마감을 서울 시간으로 표시(48시간 이내 임박, 지남, 시간대 추정 표시).

## 3. 내 자료 추가

**구현:** host `external-materials.ts` · UI `AddMaterials.tsx`, `FilesSection.tsx`

- 다른 곳에서 받은 유인물·논문·친구 슬라이드 같은 파일을 과목·주차에 붙입니다(`materials.choose/add/change`).
- 파일은 앱 데이터 폴더로 복사되어 LMS 자료와 같은 뷰어·채팅 입력으로 쓰입니다. LMS 원본과 출처(`manual`)가 구분됩니다.

## 4. 대면 강의 녹음

**구현:** host `recording-service.ts`, `audio-import.ts` · UI `RecordingPanel.tsx`, `recorder.ts`, `pcm-worklet.js`, `RecordingPlace.tsx`, `recording-weeks.ts`, `ImportPanel.tsx`

```text
마이크 ─▶ AudioWorklet(pcm-worklet.js) 16kHz mono 16-bit PCM
       ─▶ recording.chunk (IPC) ─▶ RecordingService: 청크를 디스크에 이어 쓰기
recording.stop ─▶ WAV 헤더로 확정(data/media/originals/) ─▶ MediaService 카탈로그 등록 ─▶ 전사 큐
```

- **일시정지·재개**, 주차 지정(`recording.assign`)을 지원합니다.
- **강제 종료 복구:** 청크를 계속 기록하므로 앱이 죽어도 다음 시작 때 중단된 녹음을 복구하고, 확정됐지만 큐 등록 전에 종료된 원본도 등록합니다.
- **디스크 여유 확인:** 시작에 필요한 여유 공간이 없으면 시작하지 않고, 녹음 중 하한 아래로 떨어지면 멈춥니다.
- **외부 녹음 가져오기(WBS-077):** 휴대폰 음성 메모 등 macOS가 디코딩할 수 있는 오디오 파일을 가져와 같은 경로로 전사합니다. 전사·노트가 함께 있는 파일(WBS-066)은 다시 전사하지 않습니다.

## 5. 온라인 강의 원본 받기

**구현:** collector `video-source.ts`(Commons 메타데이터), `video-download.ts` · host `media-service.ts` · UI `VideoLectures.tsx`, `video-lectures.ts`

- "온라인 강의 확인" → 접근 가능한 강의 선택 → "원본 다운로드". 학교 계정에 제공되는 **Commons 직접 MP4만** 지원합니다.
- `video-tmp/<uuid>.part`에 스트리밍하며 크기(기본 20 GiB 한도), MP4 box 구조·샘플 표·chunk offset을 검사하고, SHA-256이 맞으면 `video-originals/<aa>/<sha>.mp4`로 확정합니다.
- 서명 만료(401/403)·5xx·연결 중단은 새 메타데이터로 처음부터 최대 3회. HLS/DASH·DRM·다른 origin·리다이렉트는 우회하지 않고 오류로 표시합니다.
- URL·서명·쿠키는 저장하지 않습니다. 완료 원본은 카탈로그에 기록한 뒤 자동 전사 큐로 들어갑니다.

## 6. 로컬 자동 전사

**구현:** `services/transcriber` (`queue.ts`, `engine.ts`, `segments.ts`, `python/transcribe.py`, `python/runtime.py`, `setup.sh`) · host `media-service.ts`, `stt-runtime.ts` · UI `TranscriptPanel.tsx`, `JobQueue.tsx`

```text
확정된 원본 ─▶ TranscriptionQueue.enqueue(원본 hash + 엔진명·버전·파라미터 hash = 멱등 키)
   └ 한 번에 하나 실행 ─▶ QwenEngine ─▶ userData/stt/.venv/bin/python transcribe.py (mlx-qwen3-asr)
        └ 결과: transcription/transcripts/<id>.json (타임스탬프 구간)
```

- **엔진 설치:** `services/transcriber/setup.sh`가 앱 전용 venv에 설치하고 메모리에 맞는 모델(1.7B, 8GB 이하면 0.6B)을 받습니다. 시스템 Python에는 설치하지 않습니다. 엔진 준비가 끝나면(`SttRuntimeService.onReady`) "엔진 없음"으로 실패한 작업을 다시 시도합니다.
- **상태 관리:** `jobs.json`에 영속. 일시정지·재개·취소·재시도(`media.pauseTranscription` 등). 재시작 시 만료된 실행 lease를 복구합니다.
- **엔진 변경:** 다른 엔진/설정으로 시작하면 이전 대기 작업은 `ENGINE_UNAVAILABLE`로 표시하고, 현재 설정으로 별도 버전 작업을 만듭니다. 완료된 전사는 바뀌지 않습니다.
- **원본은 절대 수정·삭제하지 않습니다.** 자동 요약도 하지 않습니다(요약·정리는 자동화 설정을 켠 경우 별도 단계, 05 문서 참고).
- **원본 지우기(WBS-087/095):** 저장공간 확보를 위해 원본만 지우면 "원본 지움 · 전사 보존"으로 표시하고, 필요하면 다시 받을 수 있습니다.
