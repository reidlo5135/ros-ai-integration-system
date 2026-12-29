# 미결 항목과 검증 과제

[문서 홈](../README.md) · [설계 검토](design-review.md) · [로드맵](../development/roadmap.md) · [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)

## v0.1 · Native Core & SDK 검증 과제

| ID | 상태 | 선택과 확인 기준 |
| --- | --- | --- |
| OI-01 | `PROPOSED` | 첫 스코프를 로컬 isolated ROS Domain(`ROS_DOMAIN_ID=77`), 단일 핸들, 설정 가능한 typed `nav_msgs/msg/Odometry` 토픽(기본 fixture `/rais_test/odom`)으로 고정한다. 실제 대상 로봇·시뮬레이터의 토픽·QoS는 v0.2 진입 전 확인한다. |
| OI-02 | `REQUIRES_VALIDATION` | `rois`→`rais` 리네이밍 후 colcon 설치(`install/rais`) → `cmake-js` 애드온(`rais.node`) 빌드와 OS loader 기준을 확인한다. npm script와 운영 배포에서 ROS 환경을 준비하는 방법을 정한다. |
| OI-03 | `REQUIRES_VALIDATION` | `ThreadSafeFunction`과 `BoundedQueue`를 이용한 전달, 샘플의 `bigint` 시각, 오류 `code`(`RaisSdkError`)를 구현하고 [SDK API](../specification/native-api.md)를 고정한다. |
| OI-04 | `REQUIRES_VALIDATION` | 큐 크기, 이벤트 루프 지연, 반복 수, 부하 수준의 선택에 실제 샘플과 기준선 측정이 필요하다. 단일 Executor와 drop-new로 출발하고 처리량이 부족하면 대안을 비교한다. |
| OI-05 | `REQUIRES_VALIDATION` | `Context::shutdown()`과 join, `shutdown_on_signal=false`, ROS Context 격리, 정상 stop과 예기치 않은 spin 종료(`FAILED`) 분리를 T01·T06에서 확인한다. |

OI-02, OI-03, OI-05의 일부 가정은 [인터페이스·런타임 검토](runtime-interface-review.md)와 [ADR-013](../decisions/ADR-013-napi-nestjs.md#확인한-동작)의 임시 시험으로 확인했다. RAIS 구현으로 시험하기 전까지 세 항목을 `REQUIRES_VALIDATION`으로 둔다.

## 후속 버전 (v0.2 ~ v0.7 · RAIS 실무 AI 유스케이스)

| ID | 시점 | 상태 | 검증할 내용 |
| --- | --- | --- | --- |
| OI-06 | v0.2 | `REQUIRES_VALIDATION` | SQLite Writer 위치·WAL 백업/체크포인트, MCAP/DB 상태 복구와 권한·retention을 고정한다. |
| OI-11 | v0.2 | `REQUIRES_VALIDATION` | 기록 프로세스의 시작·취소, 서버 재시작 뒤 상태 정리, SQLite 쓰기가 이벤트 루프에 주는 영향을 측정한다. |
| OI-13 | v0.2 | `REQUIRES_VALIDATION` | **Nav2 Abort 블랙박스 트리거**(UC-2): 어떤 Nav2 action/lifecycle/topic 신호를 abort 트리거로 삼을지, 전후 시간창(예: `-20s ~ +5s`) 메모리 링버퍼 상한과 ROS 2 파라미터 스냅숏 수집 방식을 확정한다. |
| OI-07 | v0.2+ | `UNVERIFIED` | `ros-telemetry-server`와 `ros-rcs`의 직접 코드 반입 전 라이선스를 확인한다. Humble 실제 로봇과의 QoS, 메시지/TF 연동 호환성을 시험한다. |
| OI-12 | v0.3 | `REQUIRES_VALIDATION` | 리플레이 프로세스의 구현 언어(`packages/native/replay` 후보), seek 방식, 서버로 샘플을 전달하는 IPC 형식을 정한다. |
| OI-08 | v0.3 | `REQUIRES_VALIDATION` | ROS clock 변경·bag seek 이후 TF 재구성, large map/scan/3D 모델 부하에 대한 Three.js 렌더러와 다운샘플링·coalescing 전략을 확인한다. |
| OI-14 | v0.3 | `REQUIRES_VALIDATION` | **CAD STEP(`.stp`)→glTF 변환 및 URDF/TF 검증**(UC-4, UC-6): `services/ai`에서 CadQuery/OCP/trimesh 기반 `.stp` 변환 시 메시 경량화(LOD)·단위(mm↔m)·좌표축 정렬 규칙과 URDF/TF 검증 허용 오차 기준을 정한다. |
| OI-15 | v0.4 | `REQUIRES_VALIDATION` | **Python AI 엔진(`services/ai`) 통신 계약**: NestJS ↔ `services/ai` 간 IPC/HTTP(FastAPI/gRPC) 프로토콜, 대용량 MCAP/맵 파일 경로 공유 규칙, 프로세스 헬스체크·재시작 정책을 확정한다. |
| OI-09 | v0.4–v0.5 | `REQUIRES_VALIDATION` | **ML/DL/RL 의존성·평가 기준**(UC-1, UC-2, UC-3, UC-7): SLAM Map 보정과 Nav2 Abort 원인 분류·위험 접근 예측, Kinematics별 파라미터 추천의 ground truth·분리 평가(holdout) 데이터셋, Gazebo Sim-only RL 보상 함수 및 안전 경계를 검증한다. |
| OI-10 | v0.6 | `REQUIRES_VALIDATION` | **RAG + AI Agent + MCP**(UC-6, UC-7): 로컬 LLM(Ollama/llama.cpp)의 tool-calling 정확도, RAG Vector Store(SQLite-vec/Chroma/Qdrant 등) 선택, MCP 도구 권한·timeout·비신뢰 ROS 로그 프롬프트 인젝션 방어를 검증한다. |
| OI-16 | v0.7 | `REQUIRES_VALIDATION` | **Feature 플러그인 계약**(UC-5): AGV/AMR/OHT/Fleet/Vehicle별 Kinematics 스키마, 다중 로봇(Fleet) ROS Domain/Namespace 격리, 동적 UI 위젯 로딩 경계를 검증한다. |

참고 프로젝트의 빌드·테스트와 확인 근거는 [실물 분석](../02-existing-repository-analysis.md), 협업 및 승인 규칙은 [AGENTS.md](../../AGENTS.md)에 있다.
