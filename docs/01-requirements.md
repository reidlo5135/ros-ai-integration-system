# 요구사항과 범위

[문서 홈](README.md) · [로드맵](development/roadmap.md) · [검증 전략](development/test-strategy.md)

## v0.1 Native SDK (`rais` 전환 포함)

| ID | 요구사항 | 완료 증거 |
| --- | --- | --- |
| R01 | Linux/Jazzy에서 Native SDK(`rais::runtime`)가 전용 ROS Context(`shutdown_on_signal=false`, 명시적 `domain_id`)와 Executor를 소유한다. | 시작·종료·재시작(`RuntimeState` 전이)과 실패 시 자원 회수 로그 (T01) |
| R02 | ROS graph에서 토픽 이름과 타입 목록의 일관된 스냅숏을 조회하고, 설정된 typed 토픽을 구독·해제한다. | 테스트 publisher로 graph 조회·수신·해제 gate 확인 (T02) |
| R03 | 토픽별 QoS와 크기가 제한된 수신 큐(`BoundedQueue`)를 두고 과부하·QoS 불일치·publisher 미기동을 분리 진단한다. | 호환·비호환 QoS, 큐 포화, 카운터 검증 (T03) |
| R04 | N-API 경계(`rais.node`)가 인자 검사, C++ 예외→`code` 오류 변환, 스레드 간 전달, 종료 뒤 호출 차단을 제공한다. | 큐 단위 시험, 잘못된 입력과 종료 뒤 호출 시험 (T04) |
| R05 | Node PoC가 `@rais/sdk` TypeScript client로 샘플의 값, `BigInt` 시각, 순번을 확인한다. | Jazzy publisher → Node 통합 시험 (T05) |
| R06 | 정상·실패 종료 경로에서 콜백, 스레드, JS 전달 호출, 애드온 객체의 수명이 맞물린다. | 반복 재시작, 수신 중·콜백 내 종료, SIGTERM, 양 RMW·sanitizer 시험 (T06) |

v0.1의 첫 수직 경로 범위는 로컬 isolated ROS Domain 하나(`ROS_DOMAIN_ID=77`), SDK 인스턴스 하나, 설정 가능한 `nav_msgs/msg/Odometry` 토픽이다. 단, 네이밍과 패키지는 Sprint 0에서 `rois`→`rais`로 일괄 전환한다.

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
