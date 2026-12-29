# 요구사항과 범위

[문서 홈](README.md) · [로드맵](development/roadmap.md) · [검증 전략](development/test-strategy.md)

## v0.1 Native SDK (`rais` 전환 포함)

`TESTED` · 2026-12-29 Track B에서 `npm run build` 후 `npm run test`를 CycloneDDS(Domain 77)와 Fast DDS(Domain 87)에서 순차 실행했다. 각 RMW에서 C++ 40/40(core 7, runtime 33), Node 24/24가 통과했다. 아래 T01~T06은 두 실행에서 통과한 대표 케이스에 연결된다. [실행 기록](../AGENTS.md#2026-12-29)

| ID | 요구사항 | 완료 증거 |
| --- | --- | --- |
| R01 | Linux/Jazzy에서 Native SDK(`rais::runtime`)가 전용 ROS Context(`shutdown_on_signal=false`, 명시적 `domain_id`)와 Executor를 소유한다. | T01 · `RuntimeTest.ExecutorHandlesRequests`, `RuntimeTest.ThreadStartStopRepeat`로 Executor 동작과 반복 종료를 확인했다. `RuntimeState.FollowsStartAndStop`, `RuntimeState.UsesDomainFromOptions`, `RuntimeState.FailedStartAllowsNewRuntime`으로 상태 전이·Domain 설정·시작 실패 후 복구를 확인했다. [runtime_test.cpp](../packages/native/runtime/test/runtime_test.cpp) · [runtime_state_test.cpp](../packages/native/runtime/test/runtime_state_test.cpp) |
| R02 | ROS graph에서 토픽 이름과 타입 목록의 스냅숏을 조회하고, 설정된 typed 토픽을 구독·해제한다. | T02 · `SubscriptionTest.ListsNameAndTypeOfDiscoveredTopic`, `SubscriptionTest.DeliversValuesInOrderFromSequenceOne`, `SubscriptionTest.NoSampleAfterUnsubscribeReturns`로 graph 조회와 수신·해제 경계를 확인했다. [subscription_test.cpp](../packages/native/runtime/test/subscription_test.cpp) |
| R03 | 토픽별 QoS와 크기가 제한된 수신 큐(`BoundedQueue`)를 두고 과부하·QoS 불일치·publisher 미기동을 분리 진단한다. | T03 · `SubscriptionTest.BestEffortAcceptsReliablePublisher`, `SubscriptionTest.IncompatibleQosIsCounted`, `SubscriptionTest.MissingPublisherMatchesNothing`, `SubscriptionTest.FullQueueCountsDropsAndLeavesAGap`과 Node의 `a blocked JS thread loses samples only where the counters say so`로 매칭·포화·카운터를 확인했다. [subscription_test.cpp](../packages/native/runtime/test/subscription_test.cpp) · [runtime.test.mts](../packages/sdk/test/runtime.test.mts) |
| R04 | N-API 경계(`rais.node`)가 인자 검사, C++ 예외→`code` 오류 변환, 스레드 간 전달, 종료 뒤 호출 차단을 제공한다. | T04 · `BoundedQueue.DrainsEverythingInOrder`, `BoundedQueue.FullQueueKeepsOldValuesAndCountsDrops`와 Node의 `rejects invalid options and still starts afterwards`, `rejects invalid subscriptions and still subscribes afterwards`, `rejects calls after stop but keeps the diagnostics`, `an exception in onSample reaches uncaughtException and delivery goes on`이 통과했다. [bounded_queue_test.cpp](../packages/native/core/test/bounded_queue_test.cpp) · [runtime.test.mts](../packages/sdk/test/runtime.test.mts) |
| R05 | Node PoC가 `@rais/sdk` client로 샘플의 값·frame·순번·수신 지연을 확인한다. | T05 · Jazzy fixture를 붙인 `delivers the published values`와 `counts messages with a long frame name as rejected`로 `bigint` 시각, `NaN`·무한대, 긴 frame 거부를 확인했다. PoC는 각 RMW에서 수신 로그를 출력하고 `SIGINT`와 `SIGTERM`으로 각각 정상 종료했다. [runtime.test.mts](../packages/sdk/test/runtime.test.mts) · [Node PoC](../examples/node-sdk-poc/README.md) |
| R06 | 정상·실패 종료 경로에서 콜백, 스레드, JS 전달 호출, 애드온 객체의 수명이 맞물린다. | T06 · `SubscriptionStop.NoSampleAfterStopReturnsWhileReceiving`와 Node의 `starts and stops 100 times without leaving threads`, `stop delivers what is queued and then stays silent`, `stop works inside onSample, repeatedly`, `stops on SIGINT`, `stops on SIGTERM`, `reports an unexpected end of the runtime once`가 통과했다. ASan/UBSan과 CPU 부하 시험 결과는 Track A 기록에 있다. [subscription_test.cpp](../packages/native/runtime/test/subscription_test.cpp) · [runtime.test.mts](../packages/sdk/test/runtime.test.mts) · [Track A 보고서](reviews/v0.1-track-a-report.md#체크포인트-실행-결과) |

v0.1의 검증 범위는 호스트 내부 ROS Domain 하나, SDK 인스턴스 하나, 한 시점에 설정 가능한 `nav_msgs/msg/Odometry` 구독 하나다. fixture는 `/rais_test/odom`을 발행한다. publisher는 `ROS_DOMAIN_ID`를, SDK는 명시적인 `domainId`를 사용한다. [SDK API](specification/native-api.md)

## v0.2 ~ v0.7 플랫폼·실무 AI 요구사항 (UC-1 ~ UC-7)

| ID | 단계 | 유스케이스 | 요구사항 |
| --- | --- | --- | --- |
| R07 | v0.2 | 기반·UC-5 | NestJS 백엔드가 로봇·세션·작업(기록/리플레이/학습) API, SQLite 구조화 저장, 별도 프로세스 rosbag2/MCAP 원본 기록, REST/WebSocket 스트리밍, 모듈러 Feature 플러그인 레지스트리를 제공한다. |
| R08 | v0.2 | UC-2 | Navigation2 abort 이벤트 발생 시 전후 시간창의 전수 데이터(Odom, Scan, TF, Costmap, Nav2 상태, 파라미터 스냅숏)를 자동 블랙박스 번들로 저장한다. |
| R09 | v0.3 | UC-6 | RAIS Studio가 SCADA 스타일 실시간 지표 그래프·알람·리플레이 타임라인과 3D/2D 뷰어(URDF, STEP `.stp`→glTF 변환 모델, 2D/3D SLAM Map, Gazebo SDF World)를 제공한다. |
| R10 | v0.3 | UC-4 | URDF/TF 정합성 검증기가 링크·조인트·센서 extrinsics·실시간 TF tree·지연·kinematics 제약 불일치를 자동 진단하고 리포트를 생성한다. |
| R11 | v0.4 | UC-1 | SLAM Map 보정 엔진이 Scan-to-Map 정합 오차, 지도 drift, ghost obstacle, 벽면 이중화를 탐지하고 보정 영역 및 SLAM/AMCL 파라미터 보정안을 추천한다. |
| R12 | v0.4 | UC-2 | Nav2 Abort 원인 분석기(규칙+ML)가 블랙박스 번들을 분석해 근본원인(localization drift, costmap inflation, planner oscillation, kinematics 한계, 센서 이상 등)을 분류하고 위험 구역을 공간 인덱싱한다. |
| R13 | v0.5 | UC-2, UC-3, UC-7 | 오프라인 학습과 온라인 추론이 분리된 ML/DL/RL Workbench가 ① 재발 위험 구역/상황 접근 사전 예측 경보, ② Vehicle Kinematics별 ROS 2 패키지 파라미터 학습·추천, ③ DL 기반 맵 결함 검출, ④ 격리 시뮬레이션 전용 RL 파라미터 튜닝을 제공한다. |
| R14 | v0.6 | UC-6, UC-7 | ROS 2 AI MCP Server, RAG 지식 베이스(ROS 2/Nav2 문서 + 과거 abort·튜닝 이력), Multi-step AI Agent Host 및 Studio 통합 AI ChatBot이 자연어 요청으로 진단·분석·보정안 diff를 출처·시간·모델 버전과 함께 제공한다. |
| R15 | v0.7 | UC-5 | AGV, AMR, OHT, Fleet, Vehicle 도메인 기능을 코어 수정 없이 Feature Pack으로 장착해 다중 로봇 관제·전용 SCADA 위젯·Kinematics 프로파일·MCP 도구를 확장한다. |

실제 로봇에 대한 자동 제어 및 무승인 파라미터 변경은 금지한다([ADR-012](decisions/ADR-012-observer-first.md), [ADR-014](decisions/ADR-014-rais-rebrand-and-ai-architecture.md)). 처리량, 지연, 메모리, 복구 시간의 목표 수치는 워크로드를 정의하고 기준선을 측정한 후 확정한다. [실험·벤치마크](research/experiment-benchmark.md)

## v0.2 구현 검증

2026-12-29 실제 `@rais/server`, `@rais/sdk`, ROS 2 Jazzy Odometry publisher, `ros2 bag record`와 두 Feature Pack으로 통합 시험을 실행했다. CycloneDDS(Domain 109)와 Fast DDS(Domain 119)에서 각각 **7/7**이 통과했다. `measures SQLite and event-loop diagnostics at 200 Hz`와 `measures SQLite and event-loop diagnostics at 1000 Hz`의 실측은 모듈 설계에 기록했다. [Track B 통합 시험](../tests/integration/v0.2/platform.test.mjs) · [SQLite 측정](architecture/module-design.md#이벤트-루프와-배압) · [작업 기록](../AGENTS.md#2026-12-29)

| ID | v0.2 완료 증거와 판정 |
| --- | --- |
| R07 | `TESTED` · `registers both Feature Packs and maps their Odometry fields into SQLite and live messages`에서 두 매니페스트 등록과 지표 값·단위의 WS/SQLite 일치를 확인했다. `collects one session through SQLite, MCAP and live WS, then closes WS with 1001`에서 두 번째 활성 세션 409, 실제 MCAP 재읽기, 종료·재시작 뒤 SQLite 기간 조회를 확인했다. `recovers a RUNNING session and its orphan MCAP recorder after server SIGKILL`과 `retries a real SQLite writer batch after the write lock is released`는 복구 경로를 검증한다. Replay와 학습 실행은 후속 버전 범위다. [Track B 통합 시험](../tests/integration/v0.2/platform.test.mjs) |
| R08 | `TESTED` · `stores a controlled Nav2 Abort bundle with pre- and post-trigger Odometry`에서 AMR 규칙의 전후 시간창, 이벤트 ID·MCAP 참조, JSONL 원본, REST 목록·상세 일치 및 미수집 소스의 `MISSING` 표기를 확인했다. Track A의 `an aborted NavigateToPose goal gives a bundle`은 Jazzy 액션 fixture의 abort·scan·파라미터 관측 경로를 검증했다. 실제 Nav2와 로봇의 운용 검증은 OI-13에 남아 있다. [Track B 통합 시험](../tests/integration/v0.2/platform.test.mjs) · [Track A ROS 시험](../apps/server/test/ros/pipeline.test.mts) |

## v0.3 Track B 검증

| ID | 실행 결과와 검증 범위 |
| --- | --- |
| R09 | [플랫폼 통합 시험](../tests/integration/v0.3/platform.test.mjs)에서 실제 NestJS·Python AI·`@rais/sdk`를 연결했다. STEP 변환 Job·glTF 다운로드와 실제 MCAP의 프레임 커서·WS 재생·seek epoch·EOF를 검증했다. Studio 프로덕션 빌드의 로봇 목록을 Chromium에서 확인했고 실제 `ReplayFeed`는 seek 뒤 TF를 재구성했다. CycloneDDS(Domain 153), Fast DDS(Domain 163)에서 각각 2/2가 통과했다. 사전 수신으로 검증한 ROS 관측기의 `/odom`, `/tf`, `/tf_static` 재생 수신과 신규 publisher 관측은 모두 0건이었다. [Studio Asset 시험](../tests/integration/v0.3/studio-assets.test.mjs) 3/3에서 URDF·GLB·지도·SDF 로더와 TF 트리 초기화를 확인했다. 장시간 Replay와 실운용 3D 부하 검증은 OI-08에 남아 있다. |
| R10 | Python [URDF/TF 시험](../services/ai/tests/test_urdf_tf.py)은 정상 모델, 순환·다중 루트·누락 링크, TF 누락·고아·고정 변환 불일치, 센서 충돌·기울기, TF 지연·주파수 저하, Diff-Drive/Ackermann 기구학 불일치를 검증했다. [플랫폼 통합 시험](../tests/integration/v0.3/platform.test.mjs)에서 잘못된 URDF의 `FAIL` 리포트 저장·조회와 Feature별 기구학 판정을 확인했다. 정상 URDF와 실제 MCAP TF는 두 RMW에서 구조 검사를 통과했다. Fast DDS에서 TF 최대 지연이 200 ms를 넘은 실행은 `WARN`을 반환했다. [진단 임계값](../services/ai/README.md#urdf와-tf-진단-기준) |

## v0.4 Track B 검증

2026-12-29 [v0.4 평가 스위트](../tests/integration/v0.4/)를 CycloneDDS(Domain 175)와 Fast DDS(Domain 176)에서 실행해 각각 **15/15**가 통과했다. 정확도와 오탐률은 모두 합성 데이터의 결과다. 방법, 신뢰구간, 발견한 문제는 [v0.4 진단 평가](research/experiment-benchmark.md#v04-진단-평가)에 있다.

| ID | 실행 결과와 검증 범위 |
| --- | --- |
| R11 | `TESTED`(합성 데이터) · [지도 평가](../tests/integration/v0.4/slam-map.test.mjs)에서 검출률은 `DRIFT` 80/80, `GHOST_OBSTACLE` 77/80, `DOUBLE_WALL` 78/80, `CORRIDOR_SKEW` 62/80이었고 정상 지도의 오탐은 2/160이었다. 영역의 위치와 파라미터 추천의 방향·범위도 확인했다. [플랫폼 시험](../tests/integration/v0.4/platform.test.mjs)은 실제 MCAP의 스캔과 지도에서 네 결함을 각각 찾고 리포트를 저장·조회했다. Scan-to-Map 잔차와 Localization Trust는 [Trust 시험](../tests/integration/v0.4/localization-trust.test.mjs)에서 규칙 기준선과 1,200/1,200 일치했다. pose 잡음이 큰 지도의 오탐(39/80)과 놓친 `CORRIDOR_SKEW`는 [DX-2·DX-3](research/experiment-benchmark.md#발견한-문제)으로 남아 있다. 추천한 파라미터의 효과와 실제 로봇의 지도는 검증하지 않았다. |
| R12 | `TESTED`(합성 데이터) · [Abort 평가](../tests/integration/v0.4/abort.test.mjs)에서 5종 분류의 정확도는 새 주행 시뮬레이션 92.6%, 학습 생성기의 새 seed 86.6%였다(규칙만 쓰면 93.2%, 88.2%). 확정한 것의 정밀도는 100%와 98.0%다. 위험 구역은 같은 장소의 Abort를 순서와 관계없이 묶었다. [플랫폼 시험](../tests/integration/v0.4/platform.test.mjs)은 블랙박스 번들과 실제 MCAP에서 다섯 원인과 원인 없는 Abort를 구분하고, 위험 구역의 누적과 재분석을 확인했다. 위치 이탈을 costmap 문제로 분류해 inflation 축소를 추천하던 [DX-1](research/experiment-benchmark.md#발견한-문제)을 고쳤고, 위치 이탈 200건에서 오분류와 위험한 추천이 0건임을 확인했다. 실제 Nav2와 로봇의 Abort는 검증하지 않았다. |
