# 서비스 계약 초안

[문서 홈](../README.md) · [백엔드·Studio](../architecture/backend-studio.md) · [Copilot](../architecture/intelligence-copilot.md)

상태 `PROPOSED`. REST·WS 및 SQLite 계약은 v0.2, Replay의 UI 계약은 v0.3, MCP 계약은 v0.6의 검토 시작점이다. 각 버전에 fixture와 오류 계약을 고정한다.

## REST와 시각 표현

기본 경로 후보는 `/api/v1`이다. 리소스 접근마다 로봇·세션 권한을 검사한다. nanos를 포함한 큰 정수는 JSON 문자열로 직렬화한다. 초기 샘플·이벤트 기간 검색은 UTC 수신 시각의 반개구간 `[from, to)`와 최대 limit, opaque cursor를 사용한다. 요청 커서를 기존 필터에 바인딩하고, 정렬은 `received_unix_ns`와 안정적인 행 ID로 맞춘다. source/receive clock과 표본 손실을 구분한다.

| 메서드·경로 후보 | 목적과 주요 결과 |
| --- | --- |
| `GET /robots` · `GET /robots/{robotId}` | 목록·상태·지원 토픽·현 시각과 연결 진단 |
| `GET /sessions` · `GET /sessions/{sessionId}` | 로봇·기간에 따른 세션 및 저장소 상태 |
| `POST /sessions` · `POST /sessions/{sessionId}/stop` | 등록된 로봇 수집 세션 생성·정지. 생성 요청은 같은 멱등 키와 같은 body를 동일 결과로 처리하고, 반복 stop은 현재 상태를 반환 |
| `GET /sessions/{sessionId}/telemetry` · `/events` | topic/metric 및 기간 필터, 보존 범위·표본·누락 상태, 다음 커서 |
| `GET /sessions/{sessionId}/recordings` | recording 상태, 조회 가능한 범위와 권한이 있는 다운로드 참조 |
| `GET /recordings` · `GET /recordings/{recordingId}` | bag 목록, 크기, 시간 범위, 토픽, 상태 |
| `GET /jobs/{jobId}` · `POST /jobs/{jobId}/cancel` | 기록·리플레이·학습 작업의 상태, 진행률, 종료 코드와 취소 |
| `GET /sessions/{sessionId}/replay` | v0.3에서 READY 기록의 시간 범위와 프레임 단위 읽기 |

오류에는 `code`, `message`, `requestId`를 포함한다. 잘못된 필터·버전은 400, 인증·권한은 401/403, 없는 리소스는 404, 상태/멱등 키 충돌은 409, 한도는 429, 일시 사용 불가는 503을 후보로 둔다. 유효한 쿼리에 데이터가 없는 경우에는 빈 결과와 상태를 정상 응답으로 제공한다.

## WebSocket live

`/ws/v1/live`에서 연결 인증 후 세션과 구독 토픽을 요청한다. 서버는 `subscribed`, `telemetry`, `gap`, `error` 메시지를 제안한다. 공통 필드는 `schemaVersion`, `subscriptionId`, `sessionId`, `streamSequence`, `type`이다. `streamSequence`는 WS 논리 구독별이며 Native 구독 순번을 대신하지 않는다. 과부하는 `gap` 메시지 또는 재연결을 유도하는 종료 상태로 표시한다. 재연결 시 새 live 구독을 열고, 필요한 과거 데이터는 REST로 다시 조회한다. SQLite에 보존되지 않은 live 표본은 복원할 수 없는 상태를 명시한다.

## SQLite 모델과 MCAP 참조

| 테이블 후보 | 주요 필드·관계 |
| --- | --- |
| `robots` | `id`, 표시 이름, ROS 연결 설정 참조 |
| `sessions` | `id`, `robot_id` FK, 시작·종료 시각, 상태, 손실 요약, schema version |
| `topic_registry` | `id`, `session_id` FK, 토픽 이름·타입·QoS·단위. 세션 내 토픽 이름과 메시지 타입 조합을 유일하게 관리 |
| `metric_samples` | `id`, 세션·토픽 참조, Native 구독 ID/순번(있는 경우), metric 이름과 값·단위, 두 시각, 품질 |
| `event_logs` | `id`, 세션·선택 토픽, 시각, 종류·severity, 출처, 구조화 세부 필드 |
| `jobs` | `id`, 종류, 상태, PID, 시작·종료 시각, 종료 코드, 오류, 입력 참조 |
| `recordings` | `id`, 세션 참조, storage format, 서비스 관리 경로, 상태, 기록 범위, 누락 증거 |

세션-토픽 불일치는 FK 또는 Writer 입력 검증으로 거부한다. SQLite 스키마 변경은 번호가 있는 마이그레이션으로 관리한다. MCAP recording ID와 DB 상태로 원본을 찾아가며 외부 입력을 임의 파일 경로로 해석하지 않는다. v0.3은 읽기 전용 재생에서 원본 stamp 기준 정렬 불일치와 TF 재구성 규칙을 별도 fixture로 고정한다. [저장 아키텍처](../architecture/telemetry-data.md)

## MCP 읽기 도구

권한 범위를 전달하는 Host/Server 구성은 v0.6에 확정한다. 시간 범위, 반환 건수, timeout은 서비스 정책으로 제한하고 도구별 상한을 측정 후 설정한다.

| 도구 | 입력 → 결과 | 권한·부작용 |
| --- | --- | --- |
| `list_robots` | 페이지 커서/limit → 허용된 로봇, 관측 가능 상태 | robot 조회 · 읽기 |
| `get_robot_status` · `list_sessions` | robot ID, 필요 시 기간 → 현재 진단/세션 메타데이터 | robot/session 조회 · 읽기 |
| `query_telemetry` | session ID, 실제 기간, metric/topic, limit → 시각·단위·표본·누락·다음 커서 | telemetry 조회 · 읽기 |
| `get_analysis_result` · `inspect_blackbox` | result/recording ID → 저장된 근거, 규칙/모델 버전, 시간 범위, 접근 가능한 참조 | analytics/recording 조회 · 읽기 |

공통 결과에는 source IDs, 요청·적용 시간 범위, 샘플 수와 데이터 상태를 포함한다. `NO_DATA`는 정상 결과로 표기하고 잘못된 범위, 권한 부족, timeout, backend 오류는 각각 구조화된 오류로 전달한다. `detect_anomalies`, `predict_motion`, `compare_trajectories`, `generate_report`처럼 계산·쓰기 가능성이 있는 도구는 실행 권한, side effect, 자원 한도를 개별 ADR 또는 도구 스펙에 기록한 뒤 추가한다. 초기 리포트는 저장된 근거를 조합한 채팅 응답으로 제공한다.
