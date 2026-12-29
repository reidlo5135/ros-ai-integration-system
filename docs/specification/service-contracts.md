# 서비스 계약

[문서 홈](../README.md) · [백엔드·Studio](../architecture/backend-studio.md) · [Copilot](../architecture/intelligence-copilot.md)

v0.2 REST·WebSocket·SQLite 모델·Feature 매니페스트는 `IMPLEMENTED` 상태의 공유 계약이다. `@rais/contracts`의 스키마와 테스트가 직렬화 및 입력 검증 기준이며, NestJS 서버가 이 계약을 사용한다. [패키지 진입점](../../packages/contracts/src/index.ts) · [계약 단위 시험](../../packages/contracts/test/contracts.test.mjs) · [서버 README](../../apps/server/README.md)

## REST와 시각 표현

기본 경로는 `/api/v1`이다. 아래 표의 경로는 이 접두사에 상대적이다. 서버는 `REST_ROUTES`의 `request`와 `response` 스키마로 데이터를 검증한다. `RestRequestInput<Route>`는 파싱 전 요청, `RestRequest<Route>`는 파싱 결과, `RestResponse<Route>`는 응답 타입이다. `createSession`은 HTTP 헤더에서 `idempotency-key`를 골라 검증한다. v0.2는 기본 loopback 바인딩과 브라우저 Origin 제한을 적용하며, 인증과 로봇·세션별 접근 제어는 후속 범위다. [라우트 스키마](../../packages/contracts/src/rest.ts) · [서버 실행 범위](../../apps/server/README.md)

| 메서드·경로 | 요청 및 결과 |
| --- | --- |
| `GET /robots` · `GET /robots/{robotId}` | 로봇 목록. 상세는 연결 상태·마지막 관측 시각·오류·지원 토픽을 포함한다. |
| `GET /sessions` · `GET /sessions/{sessionId}` | 목록의 `robotId`, `state`, 시간 구간 필터와 세션 상태·손실 요약을 제공한다. 시간 구간은 `startedAtUnixNs`에 적용한다. 상세는 v0.4부터 등록된 `topics`(ID·이름·메시지 타입·QoS·단위)를 포함한다. 목록과 생성·중지 응답에는 없다. |
| `POST /sessions` · `POST /sessions/{sessionId}/stop` | `{ robotId }`와 `Idempotency-Key`를 받아 201과 세션을 반환한다. 같은 키와 본문은 기존 세션을, 같은 키와 다른 본문은 409 `CONFLICT`를 반환한다. 프로세스당 활성 세션은 하나이며 활성 세션이 있으면 별도의 생성 요청도 409다. stop은 본문 없이 호출하며 반복 요청에도 현재 세션을 200으로 반환한다. |
| `GET /sessions/{sessionId}/telemetry` · `GET /sessions/{sessionId}/events` | `from`, `to` 필수. `topicId`와 `metric`(telemetry) 또는 `kind`(events)로 필터링한다. 표본 페이지에 `coverage`와 `dataStatus`를 추가한다. |
| `GET /sessions/{sessionId}/recordings` · `GET /recordings` · `GET /recordings/{recordingId}` | 목록 `state` 필터, 전역 목록 `sessionId` 필터, 기록 시간 구간·토픽·크기·손실 증거. `downloadRef`는 `READY`를 포함한 모든 상태에서 v0.2에 `null`이다. |
| `GET /jobs` · `GET /jobs/{jobId}` · `POST /jobs/{jobId}/cancel` | 목록 `sessionId`·`state` 필터, 상세 상태·진행률·종료 코드. 취소 요청은 본문 없이 받으며 처리 시점의 Job을 반환한다. |
| `GET /sessions/{sessionId}/blackbox` · `GET /blackbox` · `GET /blackbox/{bundleId}` | Nav2 Abort 번들 목록과 상세. 목록 `state` 필터, 전역 목록 `sessionId` 필터를 제공한다. |
| `GET /features` · `GET /features/{featureId}` | `domain`으로 목록을 필터링하고 서버에 등록된 `FeatureManifest`를 반환한다. |

- 자원 ID는 128자 이하이며 ASCII 영숫자로 시작하고 이후 영숫자, `.`, `_`, `-`를 사용한다. 공개 DTO는 저장 경로·Recorder PID·ROS 연결 프로파일 참조를 제외한다.
- Unix ns는 부호 있는 64비트 범위의 정규 10진 문자열로 직렬화한다. `toUnixNs`로 `bigint`를 변환한다. 시간 구간은 반개구간 `[from, to)`이며 `from < to`여야 한다. telemetry와 events의 기간 검색과 정렬에는 `receivedUnixNs`를 쓰며 같은 시각의 행은 `id`로 정렬한다. ROS source stamp는 `sourceTime`과 `sourceClock`으로 표현한다.
- 목록 쿼리는 `limit` 1~500(기본 100)과 선택적 opaque `cursor`를 지원한다. 반환 형식은 `{ items, nextCursor }`이고 `null`은 마지막 페이지다. 서버는 커서를 동일한 조회 경로의 필터·범위·정렬에 바인딩한다. 세션 목록은 시작 시각과 ID, 시계열 외의 다른 목록은 ID 오름차순을 사용한다. 시계열 페이지의 `coverage`는 조회 가능한 보존 구간 또는 `null`이며 `dataStatus`는 `AVAILABLE`, `PARTIAL`, `NO_DATA` 중 하나다. `NO_DATA`는 HTTP 200, 빈 `items`, `nextCursor: null`이다.
- 세션 `loss.writerDropped`는 SQLite에 쓰이지 못한 **지표 행 수**다. `loss.nativeDropped`는 SDK 큐에서 유실된 **ROS 메시지 수**, `loss.nativeRejected`는 SDK가 거부한 **ROS 메시지 수**다. Odometry 메시지 하나에서 여러 지표 행이 생성되므로 이 값은 각 단위로 표시한다.
- 오류 본문은 `{ code, message, requestId }`다. `HTTP_STATUS_BY_ERROR`가 400 `INVALID_ARGUMENT`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `UNAVAILABLE`을 매핑한다. `requestId`는 서버 로그와 요청을 연결한다. [공통 스키마](../../packages/contracts/src/common.ts)

## WebSocket live

`/ws/v1/live`에서 Origin 검사를 통과한 연결의 클라이언트는 `{ schemaVersion: 1, type: "subscribe", requestId, sessionId, topicIds }`를 보낸다. `topicIds`는 비어 있지 않은 고유 ID 배열이다. v0.2 연결에는 활성 live 구독 하나를 둔다. 재구독은 연결을 새로 열고 필요한 과거 데이터는 REST로 조회한다.

| 서버 `type` | 공통 필드 외 본문 |
| --- | --- |
| `subscribed` | `requestId`, 서버가 등록한 `topicIds`. `streamSequence`는 0이다. |
| `telemetry` | `sample`은 `MetricObservation`이다. 토픽·metric·`reading`·단위와 두 시각, 선택적 Native 구독 ID·순번을 담는다. `reading`은 `VALID` 유한값 또는 `NON_FINITE`·`MISSING` 상태의 `null`이다. |
| `gap` | `reason: "BACKPRESSURE"`, 양의 `dropped` 개수. 해당 클라이언트에서 합쳐지거나 누락된 live 표본 수다. |
| `error` | REST와 동일한 `code`, `message`, `requestId`. 구독 생성 전에는 `subscriptionId`, `sessionId`, `streamSequence`를 모두 `null`로 둔다. |

공통 필드는 `schemaVersion`, `subscriptionId`, `sessionId`, `streamSequence`, `type`이다. `streamSequence`는 실제 전송한 메시지마다 증가하는 구독별 안전 정수다. 표본의 Native 순번은 `sample.native.sequence`에 보존한다. `receivedUnixNs`는 10진 문자열이며 `receivedMonoNs`는 전송 스키마에서 제외한다. 발신 큐가 포화되면 `gap`을 보내거나 연결을 닫는다. SQLite에 저장되지 않은 live 표본은 REST 복원 범위 밖이다. [WebSocket 스키마](../../packages/contracts/src/live.ts)

## SQLite 모델과 MCAP 참조

| 테이블 | 도메인 모델 | 주요 필드·관계 |
| --- | --- | --- |
| `robots` | `Robot` | 표시 이름, 내부 ROS 연결 프로파일, 선택적 Feature ID |
| `sessions` | `Session` | 로봇 FK, 시작·종료 시각, 상태, Native 큐와 Writer 손실 요약, 스키마 버전 |
| `topic_registry` | `TopicRegistry` | 세션 FK, 토픽 이름·타입·QoS·단위. 세션 내 이름·타입 조합 유일 |
| `metric_samples` | `MetricSample` | 세션·토픽 FK, Native 구독 ID·순번, metric 값과 품질·단위, source stamp와 수신 시각 |
| `event_logs` | `EventLog` | 세션 FK와 선택적 토픽 FK, 수신 시각, 이벤트 종류·severity, 출처, 구조화 세부 필드 |
| `jobs` | `Job` | 작업 종류, 상태, PID, 진행률, 시작·종료 시각, 종료 코드, 오류, 입력 참조 |
| `recordings` | `Recording` | 세션·작업 FK, 서비스 내부 MCAP 저장 키, 상태, 기록 구간·토픽·누락 증거 |
| `abort_blackbox_bundles` | `AbortBlackboxBundle` | 세션·트리거 이벤트 FK, 트리거 규칙·수신 시각, 요청·관측 구간, 소스별 수집 상태, 파라미터 스냅숏, MCAP recording ID |

도메인 타입은 행 매퍼의 camelCase 경계다. SQLite의 Unix ns `INTEGER`는 정밀도를 보존하는 `bigint`로 읽어 `toUnixNs`로 변환한다. JSON 세부 데이터는 유한수와 일반 JSON 값으로 구성한다. 큰 정수 필드는 10진 문자열을 사용한다. 세션-토픽 불일치는 FK 또는 Writer 입력 검증으로 거부하며 SQLite 스키마 변경은 번호가 있는 마이그레이션으로 관리한다. 서비스는 recording ID로 접근 권한과 상태를 검사한 뒤 저장 키를 해석한다. v0.3 재생은 `READY` 기록의 시간 범위와 프레임 읽기를 제공하며, 원본 stamp 기준 정렬과 TF 재구성은 별도 fixture로 검증한다. [모델 스키마](../../packages/contracts/src/models.ts) · [저장 아키텍처](../architecture/telemetry-data.md)

## Nav2 Abort 블랙박스

`AbortBlackboxBundle`은 `nav2.abort` 이벤트와 트리거 규칙 ID를 참조한다. 수신 시각은 `requestedRange` 안에 있어야 한다. `observedRange`는 실제 수집 구간 또는 `null`이며, `sources`에 `odom`, `scan`, `tf`, `costmap`, `nav2_status`별 토픽 ID·표본 수·범위·완전성을 남긴다. 대상 소스를 확보하지 못하면 `MISSING`으로, 일부만 확보했으면 `PARTIAL`로 표기한다. `issues`에 누락·절단·실패의 근거를 담는다. 파라미터 스냅숏은 노드명·수집 시각·JSON 값을 담고 원본은 권한을 확인할 수 있는 recording ID로 참조한다. 번들 상태는 `CAPTURING`, `READY`, `PARTIAL`, `FAILED`다. 구체적인 Nav2 신호와 수집 정책은 OI-13에서 검증한다. [미결 항목](../reviews/open-issues.md)

## Feature 플러그인 매니페스트

`FeatureManifest`는 `schemaVersion: 1`, `id`, 표시 이름 `name`, `domain`(`amr`, `agv`, `oht`, `fleet`, `vehicle`)과 아래 선언을 담는다. 서버는 매니페스트 전체를 검증해 등록하고 `/features`는 같은 스키마로 반환한다. [Feature 스키마](../../packages/contracts/src/features.ts)

| 필드 | 등록 내용 |
| --- | --- |
| `kinematicsProfile` | 주행 모델 종류와 파라미터 이름·타입·수치 범위·단위 |
| `topicAdapters`, `metricAdapters` | ROS 토픽·메시지 타입·선택적 QoS와 토픽 어댑터 ID·값 추출 필드 경로·단위 |
| `alarmRules` | metric 어댑터 ID, 비교 연산, 임계치, severity |
| `blackboxTriggerRules` | `nav2.abort` 이벤트, 전후 시간창(ms), 링버퍼 바이트 상한 |
| `studioWidgets` | 카드·그래프·오버레이·타임라인의 제목과 metric 어댑터 ID |

각 배열의 ID와 kinematics 파라미터 이름은 해당 배열에서 유일하다. 연결된 토픽·metric 어댑터 ID는 같은 매니페스트 안에서 해석한다. v0.2 서버는 세션에 설정한 토픽과 메시지 타입이 일치하는 Odometry 어댑터의 `fieldPath`를 ROS 메시지 구조(`pose.pose.position.x`, `twist.twist.linear.x` 등)로 읽고 어댑터 ID로 지표를 저장·전송한다. Kinematics 범위·`alarmRules`·위젯은 공개 메타데이터다. AMR의 Localization 규칙은 Odometry 위치 경계 예시이며, `nav2.abort`에는 `blackboxTriggerRules`가 적용된다. 알람 평가와 차량별 제약 적용은 후속 범위다.

서버 설정의 `features`에 `@rais/feature-amr`와 `@rais/feature-vehicle-ackermann`을 넣으면 각 모듈의 `manifest`가 로드된다. JSON을 쓰려면 설정 파일을 기준으로 매니페스트의 상대 경로 또는 절대 경로를 넣는다. 로봇의 `featureId`는 각각 `amr`, `vehicle-ackermann`이며, 예제의 Odometry 토픽은 `/odom`이다. [AMR 매니페스트](../../packages/features/amr/manifest.json) · [Ackermann 매니페스트](../../packages/features/vehicle-ackermann/manifest.json)

## 내부 운영 경로

`/internal/v1`은 운영 도구와 통합 시험용이다. Studio는 `/api/v1`과 `/ws/v1/live`의 공유 계약을 사용한다. [서버 운영 경로](../../apps/server/README.md#계약-밖의-운영-경로)

| 경로 | 동작 |
| --- | --- |
| `GET /internal/v1/diagnostics` | Writer의 batch·실패·큐 지표, 이벤트 루프 지연, WS 손실과 현재 SDK 상태를 조회한다. |
| `POST /internal/v1/diagnostics/event-loop/reset` | 서버의 이벤트 루프 지연 히스토그램을 초기화한다. |
| `POST /internal/v1/sessions/{sessionId}/nav2-abort` | `blackbox.controlTrigger: true`일 때 선택적 `{ reason }`으로 관측용 Abort 이벤트를 생성하고, 202와 `{ eventId, bundleIds }`를 반환한다. 이 경로는 로봇에 명령을 보내지 않는다. |

## v0.3 Replay

공유 스키마는 `IMPLEMENTED`다. `STUDIO_REST_ROUTES`는 v0.2의 `REST_ROUTES`, v0.3의 Studio 경로 14개, [v0.4 진단](#v04-진단) 경로 7개를 포함한다. v0.3 소비자는 `StudioRestRequestInput`, `StudioRestRequest`, `StudioRestResponse`로 타입을 가져온다. 서버 구현과 MCAP 통합 검증은 v0.3 2단계에서 이 계약을 사용한다. Replay reader는 `READY` MCAP을 별도 프로세스에서 읽어 REST·WS로 전달한다. run 생성, 제어, 삭제는 파일과 운영 ROS Domain에 쓰거나 publish하지 않는다. [Replay 스키마](../../packages/contracts/src/replay.ts) · [Studio 라우트](../../packages/contracts/src/rest.ts)

| 메서드·경로 | 요청과 응답 |
| --- | --- |
| `GET /api/v1/sessions/{sessionId}/replay/info` | `sessionId`와 `recordings`를 반환한다. 각 `READY` MCAP의 `recordingId`, `range`, `topics`(ID·이름·메시지 타입·건수), `messageCount`, `durationNs`를 제공한다. 빈 bag은 `range: null`, 건수 0, `durationNs: "0"`이다. |
| `POST /api/v1/sessions/{sessionId}/replay/runs` | `{ recordingId, startAtUnixNs?, speed? }`를 받아 201과 `ReplayRun`을 반환한다. 비어 있지 않은 해당 세션의 `READY` 기록에서 시작한다. 시작 시각 기본값은 범위 시작, 배속 기본값은 1이며 초기 상태는 `PAUSED`, `epoch`는 0이다. |
| `POST /api/v1/replay/{replayId}/control` | `{ action: "play" }`, `{ action: "pause" }`, `{ action: "seek", unixNs }`, `{ action: "speed", speed }` 중 하나를 받아 200과 갱신된 `ReplayRun`을 반환한다. `speed`는 0.25~8.0이고 seek는 기록 범위 `[from, to)` 안에서 허용한다. `ENDED`에서 `play`는 409 `CONFLICT`이므로 먼저 seek한다. `ENDED`에서 seek하면 `PAUSED`가 되고, `PLAYING`에서 seek하면 새 `epoch`로 계속 재생한다. |
| `DELETE /api/v1/replay/{replayId}` | run을 해제하고 본문 없이 204를 반환한다. MCAP은 보존한다. |
| `GET /api/v1/sessions/{sessionId}/replay/frames` | 필수 `recordingId`, `from`, `to`와 선택 `topicId`, `kind`, `limit`, `cursor`로 `[from, to)`를 읽는다. `{ recordingId, range, items, nextCursor }`를 반환한다. `range`는 이 페이지에 적용된 조회 구간이다. |

- `ReplayRun`은 `id`, `sessionId`, `recordingId`, `state`, `positionUnixNs`, `range`, `speed`, `epoch`를 담는다. 상태는 `PAUSED`, `PLAYING`, `ENDED`, `FAILED`다. 플레이헤드는 끝에 도달했을 때 `range.to`를 가리킬 수 있다. 성공한 seek마다 `epoch`가 증가한다. Studio는 이전 epoch의 프레임과 뷰어의 시계열 버퍼를 폐기한다.
- 시각은 MCAP 기록 시각인 `recordedAtUnixNs` 기준의 정확한 10진 문자열이다. `[from, to)`의 길이 `to - from`을 `durationNs` 문자열로 반환한다. 프레임은 `(recordedAtUnixNs, id)` 오름차순이며 커서는 기록·시간 범위·토픽·프레임 종류에 묶는다. `kind: "tf"`는 변환 배열을, `kind: "odometry"`는 위치·자세·선속도·각속도를 담는다. 궤적은 같은 토픽의 유효한 Odometry 위치를 기록 시각 순으로 연결한다. Odometry의 비유한 성분은 `null`로 직렬화한다. ROS source stamp는 기록 시각과 별도다.
- `/ws/v1/replay`의 클라이언트는 `{ schemaVersion: 1, type: "replay.subscribe", requestId, replayId }`를 보낸다. 제어는 REST의 `control` 경로에서 처리한다. 서버 메시지의 `streamSequence`는 연결별이며 `replay.ready`의 0부터 증가한다.

| Replay WS 서버 `type` | 본문 |
| --- | --- |
| `replay.ready` | 구독의 `requestId`와 현재 `playback` |
| `replay.frame` | `epoch`와 `frame` |
| `replay.state` | 변경된 `playback` |
| `replay.ended` | `state: "ENDED"`인 `playback`과 사유 `EOF` 또는 `DELETED` |
| `error` | `code`, `message`, `requestId`. run 구독 전 오류는 `replayId`와 `streamSequence`가 `null`이다. |

## v0.3 Asset과 CAD 변환

Asset 종류는 `urdf`, `step`, `gltf`, `slam_map_yaml`, `slam_map_image`, `gazebo_sdf`다. 메타데이터 `Asset`은 `id`, `kind`, `fileName`, `mediaType`, `sizeBytes`, `createdAtUnixNs`, `sourceAssetId`를 담는다. `fileName`은 표시 이름이며 서버 경로에는 서버가 생성한 키를 쓴다. `sourceAssetId`는 변환된 glTF가 참조하는 원본 STEP ID이며 업로드한 Asset은 `null`이다. [Asset 스키마](../../packages/contracts/src/assets.ts)

| 메서드·경로 | 요청과 응답 |
| --- | --- |
| `POST /api/v1/assets` | `multipart/form-data`의 `kind`와 `file` 파트를 받아 201과 `Asset`을 반환한다. Zod 요청 스키마는 파싱 후의 `kind`와 `file: { fileName, mediaType, sizeBytes }`를 검증한다. 파일 바이트는 multipart 파트로 전달한다. `step`은 AI 엔진의 변환 한도와 같은 32 MiB(33,554,432 bytes)까지 받는다. 이를 넘거나 서버의 일반 파일 한도를 넘으면 400 `INVALID_ARGUMENT`다. |
| `GET /api/v1/assets` · `GET /api/v1/assets/{assetId}` | 목록은 `kind`, `sourceAssetId`, 공통 페이징을 지원한다. 상세는 하나의 `Asset`이다. |
| `GET /api/v1/assets/{assetId}/content` | 200과 원본 파일 바이트를 스트리밍한다. 라우트의 응답 스키마는 HTTP `content-type`·`content-length` 헤더를 검증한다. `content-length`는 바이트 수의 10진 문자열이다. |
| `DELETE /api/v1/assets/{assetId}` | 삭제에 성공하면 본문 없이 204를 반환한다. 사용 중이라 삭제할 수 없으면 409다. |
| `POST /api/v1/assets/{assetId}/convert-gltf` | `step` Asset과 선택적 `{ options }`를 받아 202와 `kind: "CONVERSION"` Job을 반환한다. `inputRef`는 STEP ID이며 완료 전 `outputAssetId`는 `null`이다. |

변환 결과 등록이 성공하면 Job은 `SUCCEEDED`와 새 glTF `outputAssetId`를 함께 반환한다. Studio는 `GET /api/v1/jobs/{jobId}`에서 상태와 출력 ID를 조회하고 그 ID로 Asset 메타데이터와 내용을 읽는다. `options.sourceUnit`은 `auto`(기본값), `mm`, `m` 중 하나이며 `sourceUpAxis`는 `z`(기본값) 또는 `y`다. [REST 라우트 스키마](../../packages/contracts/src/rest.ts)

## v0.3 URDF와 TF 정합성 검증

`POST /api/v1/diagnostics/urdf-tf/validate`는 `urdfAssetId`를 받아 검증 리포트를 저장하고 201로 반환한다. `sessionId`를 주면 서버가 기록에서 TF 입력을 읽는다. 인라인 입력으로는 `tfSnapshot`과 `tfLatencyStats`를 사용할 수 있으며 `sessionId`와 함께 보낼 수 없다. TF 입력을 생략하면 URDF 구조를 검토한다. `featureId`로 등록된 Kinematics 프로파일을 참조하거나 `kinematicsProfile`을 인라인으로 제공할 수 있다. [URDF/TF 스키마](../../packages/contracts/src/urdf-tf.ts)

- `tfSnapshot`은 `capturedAtUnixNs`와 변환 배열을 담는다. 변환은 `parentFrameId`, `childFrameId`, `translation`(m), `rotation`(quaternion), `sourceTime`, `isStatic`을 포함한다. 지연 통계는 같은 프레임 쌍의 `sampleCount`, `p50Ms`, `p95Ms`, `maxMs`, 알려진 경우 `frequencyHz`를 담는다. 지연 분위수는 오름차순이다. 순환·중복·누락과 같은 TF 트리 불일치는 진단 엔진이 리포트에 기록한다.
- 리포트는 `id`, `urdfAssetId`, `sessionId`(선택 입력이 없으면 `null`), `status`, `summary`, `checkedAtUnixNs`, `issues`를 포함한다. 이슈는 `code`, `severity`, `linkOrFrameId`, `message`, `evidence`(JSON 객체), `suggestion`으로 구성한다. 전체 이슈에는 `linkOrFrameId: null`을 사용하고 수정 제안이 없으면 `suggestion: null`을 사용한다. 이슈의 최고 심각도가 `ERROR` 또는 `CRITICAL`이면 `FAIL`, `WARNING`이면 `WARN`, 그 외에는 `PASS`다.
- `GET /api/v1/diagnostics/urdf-tf`는 `urdfAssetId`, `sessionId`, `status` 필터와 커서 페이지를 제공한다. `GET /api/v1/diagnostics/urdf-tf/{reportId}`는 저장된 상세 리포트를 반환한다. 판정 `WARN`·`FAIL`도 요청을 성공적으로 처리한 검증 결과다.

## v0.3 Python AI 내부 HTTP

NestJS의 `ai-bridge`가 `services/ai`의 내부 리스너에 직접 연결한다. Python 서비스는 호출별로 전달된 자료를 판단하거나 변환한다. NestJS가 로봇·세션·Asset·Job·리포트의 조회와 상태 관리를 담당한다. 경로는 아래 전체 경로를 사용하며 Studio는 공개 API로 접근한다. [내부 HTTP 스키마](../../packages/contracts/src/ai-http.ts)

| 메서드·경로 | 요청과 응답 |
| --- | --- |
| `GET /health` | 200과 `{ schemaVersion: 1, status, capabilities, cadBackend }`를 반환한다. `capabilities`는 사용 가능한 `step-to-gltf`, `urdf-tf`, `slam-map`, `abort`의 목록이다(뒤의 두 개는 v0.4). CAD backend는 `AVAILABLE`과 `name` 또는 `UNAVAILABLE`과 `reason`을 보고한다. 모든 기능이 가용하면 `OK`, 일부 기능이 가용하지 않으면 `DEGRADED`다. |
| `POST /v1/cad/step-to-gltf` | `{ inputKey, outputKey, options? }`를 받아 한 번의 변환을 수행한다. 200과 `{ outputKey, format: "gltf", sizeBytes, sourceUnit, unit: "m", upAxis: "y", warnings }`를 반환한다. 공개 Job의 진행과 Asset 등록은 NestJS가 처리한다. |
| `POST /v1/urdf-tf/validate` | `{ urdfXml, tfSnapshot?, tfLatencyStats?, kinematicsProfile? }`를 받아 200과 `{ status, summary, issues }`를 반환한다. NestJS가 Asset에서 URDF XML을 읽고 세션·Feature 참조를 해석한 뒤 호출하며, 결과에 리포트 ID와 검사 시각을 붙여 저장한다. |

CAD의 `inputKey`·`outputKey`는 두 서비스가 설정한 공유 staging 루트 안의 상대 키다. 입력은 `.stp`·`.step`, 출력은 `.gltf`이며 출력은 리소스를 내장한 단일 파일이다. NestJS가 작업별 출력 키를 할당하고 응답 키가 요청과 일치한 뒤 Asset으로 등록한다. Python은 staging 루트 안에서만 파일을 열고, 입력 STEP을 읽어서 출력 glTF를 기록한다. HTTP 요청 구조가 유효하지 않거나 변환기를 사용할 수 없을 때는 공통 `{ code, message, requestId }` 오류 본문을 사용한다. 데이터의 정합성 문제는 URDF/TF 리포트의 `issues`에 남긴다.

## v0.4 진단

공유 스키마와 서버 구현은 `IMPLEMENTED`다. 진단은 기록을 읽어 원인을 설명하고 파라미터 변경을 **추천**한다. 추천을 로봇에 적용하는 경로는 없다. [진단 스키마](../../packages/contracts/src/diagnostics.ts) · [라우트 스키마](../../packages/contracts/src/rest.ts)

| 메서드·경로 | 요청과 응답 |
| --- | --- |
| `POST /api/v1/diagnostics/slam-map/analyze` | `{ mapAssetId, imageAssetId?, sessionId?, recordingId? }`를 받아 201과 저장된 `SlamMapReport`를 반환한다. `mapAssetId`는 `slam_map_yaml` Asset이다. 이미지를 생략하면 YAML의 `image`와 이름이 같은 가장 새 Asset을 쓴다. 세션을 생략하면 지도만 검사한다. 세션을 주면 `recordingId` 또는 가장 새 `READY` 기록을 쓰며, `READY` 기록이 없으면 409다. |
| `GET /api/v1/diagnostics/slam-map` · `GET /api/v1/diagnostics/slam-map/{reportId}` | 목록은 `mapAssetId`, `sessionId`, `status` 필터와 커서 페이지를 제공한다. |
| `POST /api/v1/diagnostics/abort/analyze` | `{ bundleId }`를 받아 201과 저장된 `AbortReport`를 반환한다. 위치를 알면 위험 구역도 함께 갱신한다. 수집 중(`CAPTURING`)인 번들은 409다. |
| `GET /api/v1/diagnostics/abort` · `GET /api/v1/diagnostics/abort/{reportId}` | 목록은 `sessionId`, `bundleId`, `rootCause`, `status` 필터와 커서 페이지를 제공한다. |
| `GET /api/v1/diagnostics/risk-zones` | `robotId`, `dominantCause` 필터와 커서 페이지로 `RiskZone`을 반환한다. |

분석은 요청 안에서 끝나는 동기 API다. 서버는 종류마다 한 번에 하나씩 처리하고, 기다리는 요청이 SLAM 8개, Abort 32개를 넘으면 429 `RATE_LIMITED`다. AI 엔진의 `INVALID_ARGUMENT`는 400, 그 밖의 오류와 연결 실패는 503이다.

### 공통 규칙

- 자료가 없으면 추측하지 않는다. `status: "NO_DATA"`와 `missing`에 무엇이 없었는지 적고, 200/201로 정상 처리한다.
- `ParameterPatch`는 `node`, `parameter`, `currentValue`, `recommendedValue`, `unit`, `reason`, `basis`다. `basis: "SNAPSHOT"`은 블랙박스에서 읽은 로봇의 값이고, `"UPSTREAM_DEFAULT"`는 로봇의 값을 몰라 패키지의 Jazzy 기본값을 기준으로 삼았다는 뜻이다. 스냅숏이 있는 노드에 해당 파라미터가 없으면 다른 플러그인일 수 있으므로 추천하지 않는다.
- 좌표는 m와 rad이며 `frameId`가 이름을 준 프레임의 값이다.
- 리포트에는 엔진·규칙·모델·특징 스키마의 버전이 함께 저장된다.

### SLAM Map 리포트

`checks`는 결함 종류 4개를 각각 `CHECKED` 또는 `NO_DATA`(이유 포함)로 적는다. 따라서 `status: "OK"`는 검사한 항목에서만 결함이 없다는 뜻이다. `DRIFT`와 `GHOST_OBSTACLE`에는 스캔과 TF가 있는 `READY` 기록이 필요하고, `DOUBLE_WALL`과 `CORRIDOR_SKEW`는 지도만으로 검사한다.

`defects[]`는 `kind`, `severity`, `confidence`, `region`(`boundingBox`와 3~64점 `polygon`), `message`, `evidence`, `suggestion`을 담는다. `scanMatch`는 스캔 수, 빔 수, 지도와의 잔차 p50·p95, 벽에 맞은 빔의 비율이다. 잔차는 1 m에서 자른다.

### Abort 리포트와 위험 구역

- 원인은 `LOCALIZATION_DRIFT`, `COSTMAP_INFLATION`, `PLANNER_OSCILLATION`, `KINEMATICS_LIMIT`, `SENSOR_TF_FAULT`의 5종이다.
- `CLASSIFIED`에만 `rootCause`와 `confidence`가 있다. 기준을 넘은 지표가 없거나 상위 두 원인이 비슷하면 `INCONCLUSIVE`다. 5종에 없는 원인의 Abort도 여기에 해당한다.
- `candidates`는 점수가 높은 순서다. 규칙과 모델의 의견은 `ruleCause`와 `modelCause`로 따로 볼 수 있다. `evidence`는 지표마다 값, 기준, 초과 여부, 지지하는 원인을 담는다.
- `location`은 `map` 프레임에서 로봇의 위치와 불확실성이다. TF가 없으면 `null`이고 위험 구역에 넣지 않는다.
- `RiskZone`은 로봇과 프레임별로 모든 세션의 Abort를 모은다. 번들마다 가장 새 리포트 하나만 센다. `riskScore`는 `1 - exp(-abortCount / 3)`이며 순위를 위한 값이지 확률이 아니다.

### Localization Trust DTO

`LocalizationTrustSchema`는 C++ `rais::analytics`의 결과 형식이다. `score`(1은 신뢰, 0은 불신), `level`(`OK`, `DEGRADED`, `LOST`, `UNKNOWN`), `evidenceTags`, `scanMatchResidualM`, `summary`를 담는다. `UNKNOWN`일 때만 `score`가 `null`이다. 아직 이 DTO를 보내는 REST·WebSocket 경로는 없다.

### v0.4 Python AI 내부 HTTP

| 메서드·경로 | 요청과 응답 |
| --- | --- |
| `POST /v1/slam-map/analyze` | 압축한 지도 이미지와 YAML 값, `map` 프레임의 센서 pose가 붙은 스캔(최대 500개, 스캔마다 빔 1,000개), 파라미터 스냅숏을 받아 `SlamMapAnalysis`를 반환한다. |
| `POST /v1/abort/analyze` | 스트림 통계, Odometry·명령·위치 보정·스캔 요약(각 최대 2,000개), Abort 직전 costmap, Kinematics 프로파일, 이전 Abort 위치를 받아 `{ analysis, riskZones }`를 반환한다. |

서버가 MCAP을 읽어 요청에 필요한 값만 보낸다. Python은 bag이나 DB를 열지 않는다. `/openapi.json`에 두 경로가 포함된다.

## MCP 읽기 도구

상태 `PROPOSED`. 권한 범위를 전달하는 Host/Server 구성은 v0.6에 확정한다. 시간 범위, 반환 건수, timeout은 서비스 정책으로 제한하고 도구별 상한을 측정 후 설정한다.

| 도구 | 입력 → 결과 | 권한·부작용 |
| --- | --- | --- |
| `list_robots` | 페이지 커서/limit → 허용된 로봇, 관측 가능 상태 | robot 조회 · 읽기 |
| `get_robot_status` · `list_sessions` | robot ID, 필요 시 기간 → 현재 진단/세션 메타데이터 | robot/session 조회 · 읽기 |
| `query_telemetry` | session ID, 실제 기간, metric/topic, limit → 시각·단위·표본·누락·다음 커서 | telemetry 조회 · 읽기 |
| `get_analysis_result` · `inspect_blackbox` | result/recording ID → 저장된 근거, 규칙/모델 버전, 시간 범위, 접근 가능한 참조 | analytics/recording 조회 · 읽기 |

공통 결과에는 source IDs, 요청·적용 시간 범위, 샘플 수와 데이터 상태를 포함한다. `NO_DATA`는 정상 결과로 표기하고 잘못된 범위, 권한 부족, timeout, backend 오류는 각각 구조화된 오류로 전달한다. `detect_anomalies`, `predict_motion`, `compare_trajectories`, `generate_report`처럼 계산·쓰기 가능성이 있는 도구는 실행 권한, side effect, 자원 한도를 개별 ADR 또는 도구 스펙에 기록한 뒤 추가한다. 초기 리포트는 저장된 근거를 조합한 채팅 응답으로 제공한다.
