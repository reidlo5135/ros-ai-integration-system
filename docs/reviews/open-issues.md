# 미결 항목과 검증 과제

[문서 홈](../README.md) · [설계 검토](design-review.md) · [로드맵](../development/roadmap.md) · [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)

## v0.1 · Native Core & SDK 검증 과제

| ID | 상태 | 검증 결과 및 후속 범위 |
| --- | --- | --- |
| OI-01 | `VERIFIED` | 로컬 Domain에서 SDK 하나와 설정 가능한 `nav_msgs/msg/Odometry` 구독 하나를 양 RMW에서 확인했다. PoC는 `/rais_test/odom`을 수신했다. 실제 로봇·시뮬레이터의 토픽과 QoS 확인은 v0.2 진입 과제다. [Node PoC](../../examples/node-sdk-poc/README.md) |
| OI-02 | `VERIFIED` | Linux/Jazzy에서 `npm run build`가 colcon 설치(`install/rais`)를 거쳐 `cmake-js`로 `rais.node`를 빌드했다. `tools/with-ros.sh`를 통한 실행, ROS 환경 미설정 및 잘못된 RMW의 `NATIVE_LOAD_FAILED` 처리가 양 RMW 시험에서 통과했다. 운영 배포 환경과 패키징은 후속 과제다. [빌드 환경](../development/build-environment.md) |
| OI-03 | `VERIFIED` | T03~T05로 `ThreadSafeFunction`과 `BoundedQueue`의 전달·포화 손실, `bigint` 수신 시각, `RaisSdkError.code`를 양 RMW에서 검증했다. 승인된 동작을 v0.1 API와 샘플 계약에 반영했다. [SDK API](../specification/native-api.md) · [샘플 형식](../specification/telemetry-schema.md) |
| OI-04 | `VERIFIED` | 단일 publisher의 50 Hz·200 Hz 기준선에서 SDK 큐 손실은 0건이었다. JS 스레드를 의도적으로 막는 통합 시험에서도 카운터 정합성을 확인했다. 지속 부하·다중 토픽의 배포 목표는 후속 측정으로 정한다. [기준선](#oi-04-수신-지연-기준선) |
| OI-05 | `VERIFIED` | T01·T06에서 명시적 Domain 설정, `Context::shutdown()`과 join, 수신·콜백 중 stop, 반복 시작·종료, SIGINT/SIGTERM, 예기치 않은 `FAILED` 전환과 실패 알림을 양 RMW에서 확인했다. [요구사항과 시험](../01-requirements.md#v01-native-sdk-rais-전환-포함) |

### OI-04 수신 지연 기준선

2026-12-29 Linux x86_64(AMD Ryzen 9 8940HX), ROS 2 Jazzy, Node.js 24.19.0에서 측정했다. `LOCALHOST` 검색 범위, Domain 109, `odometry_publisher` 하나(reliable), `@rais/sdk` 기본 QoS와 큐 용량 1024를 사용했다. 첫 수신과 publisher 매칭 뒤 1초를 기다리고 조건별로 10초씩 한 번 측정했다. 샘플별 콘솔 출력 없이 JS 콜백의 `process.hrtime.bigint() - sample.receivedMonoNs`를 모아 nearest-rank p50·p95를 계산했다.

| RMW | 발행률 | 표본 수 | p50 (µs) | p95 (µs) | 큐 손실 `dropped` | 큐 최고 점유 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| CycloneDDS | 50 Hz | 500 | 53.630 | 122.299 | 0 | 1 |
| CycloneDDS | 200 Hz | 2,000 | 32.351 | 70.963 | 0 | 1 |
| Fast DDS | 50 Hz | 500 | 80.531 | 143.928 | 0 | 1 |
| Fast DDS | 200 Hz | 2,000 | 48.560 | 94.807 | 0 | 1 |

측정 구간마다 fixture의 발행 순번(`position.x`)에 빈 구간이 없었다. `stop()` 뒤 `rejected`와 `queueSize` 모두 0이고, 전체 전달 건수는 `received`와 일치했다. 지연은 ROS 수신 콜백에서 JS 콜백까지의 구간이며, 표의 수치는 해당 호스트와 워크로드의 실측치다.

## 후속 버전 (v0.2 ~ v0.7 · RAIS 실무 AI 유스케이스)

| ID | 시점 | 상태 | 검증할 내용 |
| --- | --- | --- | --- |
| OI-06 | v0.2 | `REQUIRES_VALIDATION` | 로컬 WAL·단일 batch Writer, SQLite 잠금 해제 후 재시도, 서버 SIGKILL 후 DB 상태 복구와 MCAP 재읽기는 두 RMW에서 `VERIFIED`다. WAL 백업·체크포인트 정책, 인증·운영 권한 검증이 남아 있으며 retention과 디스크 한도는 미구현이다. [통합 시험](../../tests/integration/v0.2/platform.test.mjs) |
| OI-11 | v0.2 | `VERIFIED` | v0.2 로컬 기준선에서 recorder 시작·종료와 재시작 뒤 고아 정리를 두 RMW로 검증했다. 별도 Track A 단위 시험에서 작업 취소를 확인했다. 200/1000 Hz에서 SQLite batch 지연과 루프 점유를 실측했다. 장시간 DB 비대화·누적 데이터의 조회 비용은 미측정이다. [Track A 보고서](v0.2-track-a-report.md#검증) · [SQLite 측정](../architecture/module-design.md#이벤트-루프와-배압) |
| OI-13 | v0.2 | `REQUIRES_VALIDATION` | 제어 트리거로 `-20 s ~ +5 s`의 Odometry·이벤트·MCAP 참조를 두 RMW에서 자동 저장·조회했다(`VERIFIED`). Track A의 NavigateToPose 액션 fixture는 abort와 파라미터 수집 경로를 검증했다. 실제 Nav2·로봇과 도메인별 토픽 구성은 미검증이다. 읽기 전용 `nav2_monitor.py`는 SDK가 Nav2 상태·파라미터 수신을 지원할 때 통합 후보로 검토한다. [블랙박스 계약](../specification/service-contracts.md#nav2-abort-블랙박스) · [Track A ROS 시험](../../apps/server/test/ros/pipeline.test.mts) |
| OI-07 | v0.2+ | `UNVERIFIED` | `ros-telemetry-server`와 `ros-rcs`의 직접 코드 반입 전 라이선스를 확인한다. Humble 실제 로봇과의 QoS, 메시지/TF 연동 호환성을 시험한다. |
| OI-12 | v0.3 | `VERIFIED` | 별도 Python rosbag2 MCAP reader와 JSON Lines IPC에서 시간 구간 조회·커서·seek epoch·WS EOF를 확인했다. CycloneDDS·Fast DDS의 격리 Domain에서 Replay 도중 `/odom`, `/tf`, `/tf_static` 수신과 신규 publisher 관측은 모두 0건이었다. [MCAP reader](../../apps/server/ros/mcap_reader.py) · [통합 시험](../../tests/integration/v0.3/platform.test.mjs) |
| OI-08 | v0.3 | `REQUIRES_VALIDATION` | 실제 MCAP의 seek epoch와 Studio `ReplayFeed`의 TF 재구성, Chromium의 프로덕션 Studio 진입과 로봇 목록, fixture의 지도·URDF·GLB·SDF 로딩을 확인했다. ROS clock 변경이 있는 실제 기록, 대형 map·scan·3D 모델의 렌더링과 다운샘플링·coalescing 성능은 후속 검증 범위다. [플랫폼 통합 시험](../../tests/integration/v0.3/platform.test.mjs) · [Studio Asset 시험](../../tests/integration/v0.3/studio-assets.test.mjs) |
| OI-14 | v0.3 | `REQUIRES_VALIDATION` | 합성 STEP에서 실제 Open CASCADE 변환, mm/m→metre, Z-up→Y-up, 삼각형·정점·크기 제한, NestJS glTF Asset 등록을 확인했다. CAD 없는 Python에서는 `503 UNAVAILABLE`의 메시지에 `CAD_BACKEND_UNAVAILABLE`과 설치 방법을 제공한다. URDF/TF 기준값은 의도적 결함과 정상 fixture에서 검증했다. 실제 로봇 캘리브레이션에 대한 임계값 검증, 큰 STEP 조립품, 자동 LOD·재질 보존은 후속 범위다. [Python 서비스](../../services/ai/README.md) · [CAD 시험](../../services/ai/tests/test_cad.py) |
| OI-15 | v0.4 | `REQUIRES_VALIDATION` | **Python AI 엔진(`services/ai`) 통신 계약**: 동기 HTTP/JSON과 [공유 스키마](../../packages/contracts/src/ai-http.ts)로 정했다. 지도와 스캔은 요청 본문에 압축해 넣고, STEP만 공유 staging 폴더를 쓴다. MCAP은 서버가 읽으므로 AI 엔진에 전달하지 않는다. 1,760개 요청·응답의 스키마 일치, 엔진 중단 때 503, 같은 포트로 다시 켠 뒤의 자동 복구를 확인했다(`VERIFIED`). 엔진을 감시하고 다시 켜는 주체와 운영 배포 방식은 정하지 않았고, 요청 본문 상한 8 MiB에 가까운 큰 지도와 긴 기록은 재지 않았다. [플랫폼 시험](../../tests/integration/v0.4/platform.test.mjs) · [서비스 계약](../specification/service-contracts.md#v04-진단) |
| OI-09 | v0.4–v0.5 | `REQUIRES_VALIDATION` | **ML/DL/RL 의존성·평가 기준**(UC-1, UC-2, UC-3, UC-7): v0.4의 의존성은 NumPy와 Eigen이다. 학습에 쓰지 않은 합성 데이터의 평가와 규칙 기준선 비교를 [v0.4 진단 평가](../research/experiment-benchmark.md#v04-진단-평가)에 고정했다. **실제 로봇의 정답 데이터는 없다.** 위치 이탈에 inflation 축소를 추천하던 안전 결함(DX-1)은 고쳤다. 남은 한계는 ① pose 잡음이 두 배인 정상 지도의 오탐 48.8%, ② 기울어진 복도의 22.5% 미검출, ③ 헛도는 바퀴 25건 중 14건 미검출, ④ 규칙 대비 모델의 이득이 적다는 점이다([DX-1~DX-6](../research/experiment-benchmark.md#발견한-문제)). 실제 Abort의 정답 수집, 추천한 파라미터의 효과, 위험 접근 예측, Kinematics별 추천, Gazebo Sim-only RL의 보상 함수와 안전 경계가 남아 있다. |
| OI-10 | v0.6 | `REQUIRES_VALIDATION` | **RAG + AI Agent + MCP**(UC-6, UC-7): 로컬 LLM(Ollama/llama.cpp)의 tool-calling 정확도, RAG Vector Store(SQLite-vec/Chroma/Qdrant 등) 선택, MCP 도구 권한·timeout·비신뢰 ROS 로그 프롬프트 인젝션 방어를 검증한다. |
| OI-16 | v0.7 | `REQUIRES_VALIDATION` | **Feature 플러그인 계약**(UC-5): AGV/AMR/OHT/Fleet/Vehicle별 Kinematics 스키마, 다중 로봇(Fleet) ROS Domain/Namespace 격리, 동적 UI 위젯 로딩 경계를 검증한다. |

참고 프로젝트의 빌드·테스트와 확인 근거는 [실물 분석](../02-existing-repository-analysis.md), 협업 및 승인 규칙은 [AGENTS.md](../../AGENTS.md)에 있다.
