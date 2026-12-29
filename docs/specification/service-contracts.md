# 서비스 계약

[문서 홈](../README.md) · [백엔드·Studio](../architecture/backend-studio.md) · [Copilot](../architecture/intelligence-copilot.md)

v0.2 REST·WebSocket·SQLite 모델·Feature 매니페스트는 `IMPLEMENTED` 상태의 공유 계약이다. `@rais/contracts`의 스키마와 테스트가 직렬화 및 입력 검증 기준이다. NestJS 라우터·SQLite 마이그레이션·MCAP 관리·ROS 트리거 수집은 2단계에서 이 계약을 사용해 구현한다. [패키지 진입점](../../packages/contracts/src/index.ts) · [계약 단위 시험](../../packages/contracts/test/contracts.test.mjs)

## REST와 시각 표현

기본 경로는 `/api/v1`이다. 아래 표의 경로는 이 접두사에 상대적이다. 서버는 각 리소스에 대한 로봇·세션 권한을 확인하고 `REST_ROUTES`의 `request`와 `response` 스키마로 데이터를 검증한다. `RestRequestInput<Route>`는 파싱 전 요청, `RestRequest<Route>`는 파싱 결과, `RestResponse<Route>`는 응답 타입이다. `createSession`은 HTTP 헤더에서 `idempotency-key`를 골라 검증한다. [라우트 스키마](../../packages/contracts/src/rest.ts)

| 메서드·경로 | 요청 및 결과 |
| --- | --- |
| `GET /robots` · `GET /robots/{robotId}` | 로봇 목록. 상세는 연결 상태·마지막 관측 시각·오류·지원 토픽을 포함한다. |
| `GET /sessions` · `GET /sessions/{sessionId}` | 목록의 `robotId`, `state`, 시간 구간 필터와 세션 상태·손실 요약을 제공한다. 시간 구간은 `startedAtUnixNs`에 적용한다. |
| `POST /sessions` · `POST /sessions/{sessionId}/stop` | `{ robotId }`와 `Idempotency-Key`를 받아 201과 세션을 반환한다. 동일 권한 범위에서 같은 키와 본문은 같은 결과를, 같은 키와 다른 본문은 409를 반환한다. stop은 본문 없이 호출하며 반복 요청에도 현재 세션을 200으로 반환한다. |
| `GET /sessions/{sessionId}/telemetry` · `GET /sessions/{sessionId}/events` | `from`, `to` 필수. `topicId`와 `metric`(telemetry) 또는 `kind`(events)로 필터링한다. 표본 페이지에 `coverage`와 `dataStatus`를 추가한다. |
| `GET /sessions/{sessionId}/recordings` · `GET /recordings` · `GET /recordings/{recordingId}` | 목록 `state` 필터, 전역 목록 `sessionId` 필터, 기록 시간 구간·토픽·크기·손실 증거. 권한이 있는 `READY` 기록에 한해 opaque `downloadRef`를 반환할 수 있다. |
| `GET /jobs` · `GET /jobs/{jobId}` · `POST /jobs/{jobId}/cancel` | 목록 `sessionId`·`state` 필터, 상세 상태·진행률·종료 코드. 취소 요청은 본문 없이 받으며 처리 시점의 Job을 반환한다. |
| `GET /sessions/{sessionId}/blackbox` · `GET /blackbox` · `GET /blackbox/{bundleId}` | Nav2 Abort 번들 목록과 상세. 목록 `state` 필터, 전역 목록 `sessionId` 필터를 제공한다. |
| `GET /features` · `GET /features/{featureId}` | `domain`으로 목록을 필터링하고 서버에 등록된 `FeatureManifest`를 반환한다. |

- 자원 ID는 128자 이하이며 ASCII 영숫자로 시작하고 이후 영숫자, `.`, `_`, `-`를 사용한다. 공개 DTO는 저장 경로·Recorder PID·ROS 연결 프로파일 참조를 제외한다.
- Unix ns는 부호 있는 64비트 범위의 정규 10진 문자열로 직렬화한다. `toUnixNs`로 `bigint`를 변환한다. 시간 구간은 반개구간 `[from, to)`이며 `from < to`여야 한다. telemetry와 events의 기간 검색과 정렬에는 `receivedUnixNs`를 쓰며 같은 시각의 행은 `id`로 정렬한다. ROS source stamp는 `sourceTime`과 `sourceClock`으로 표현한다.
- 목록 쿼리는 `limit` 1~500(기본 100)과 선택적 opaque `cursor`를 지원한다. 반환 형식은 `{ items, nextCursor }`이고 `null`은 마지막 페이지다. 서버는 커서를 동일한 필터·범위·정렬·접근 권한에 바인딩한다. 세션 목록은 시작 시각과 ID, 시계열 외의 다른 목록은 ID 오름차순을 사용한다. 시계열 페이지의 `coverage`는 조회 가능한 보존 구간 또는 `null`이며 `dataStatus`는 `AVAILABLE`, `PARTIAL`, `NO_DATA` 중 하나다. `NO_DATA`는 HTTP 200, 빈 `items`, `nextCursor: null`이다.
- 오류 본문은 `{ code, message, requestId }`다. `HTTP_STATUS_BY_ERROR`가 400 `INVALID_ARGUMENT`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT`, 429 `RATE_LIMITED`, 500 `INTERNAL_ERROR`, 503 `UNAVAILABLE`을 매핑한다. `requestId`는 서버 로그와 요청을 연결한다. [공통 스키마](../../packages/contracts/src/common.ts)

## WebSocket live

`/ws/v1/live`에서 연결 인증 후 클라이언트는 `{ schemaVersion: 1, type: "subscribe", requestId, sessionId, topicIds }`를 보낸다. `topicIds`는 비어 있지 않은 고유 ID 배열이다. v0.2 연결에는 활성 live 구독 하나를 둔다. 재구독은 연결을 새로 열고 필요한 과거 데이터는 REST로 조회한다.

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

각 배열의 ID와 kinematics 파라미터 이름은 해당 배열에서 유일하다. 연결된 토픽·metric 어댑터 ID는 같은 매니페스트 안에서 해석한다. 이 계약은 관측과 표시 규칙을 선언하며 실행 코드는 2단계의 명시적 등록 경로에서 연결한다.

## MCP 읽기 도구

상태 `PROPOSED`. 권한 범위를 전달하는 Host/Server 구성은 v0.6에 확정한다. 시간 범위, 반환 건수, timeout은 서비스 정책으로 제한하고 도구별 상한을 측정 후 설정한다.

| 도구 | 입력 → 결과 | 권한·부작용 |
| --- | --- | --- |
| `list_robots` | 페이지 커서/limit → 허용된 로봇, 관측 가능 상태 | robot 조회 · 읽기 |
| `get_robot_status` · `list_sessions` | robot ID, 필요 시 기간 → 현재 진단/세션 메타데이터 | robot/session 조회 · 읽기 |
| `query_telemetry` | session ID, 실제 기간, metric/topic, limit → 시각·단위·표본·누락·다음 커서 | telemetry 조회 · 읽기 |
| `get_analysis_result` · `inspect_blackbox` | result/recording ID → 저장된 근거, 규칙/모델 버전, 시간 범위, 접근 가능한 참조 | analytics/recording 조회 · 읽기 |

공통 결과에는 source IDs, 요청·적용 시간 범위, 샘플 수와 데이터 상태를 포함한다. `NO_DATA`는 정상 결과로 표기하고 잘못된 범위, 권한 부족, timeout, backend 오류는 각각 구조화된 오류로 전달한다. `detect_anomalies`, `predict_motion`, `compare_trajectories`, `generate_report`처럼 계산·쓰기 가능성이 있는 도구는 실행 권한, side effect, 자원 한도를 개별 ADR 또는 도구 스펙에 기록한 뒤 추가한다. 초기 리포트는 저장된 근거를 조합한 채팅 응답으로 제공한다.
