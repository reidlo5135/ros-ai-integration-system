# 프로젝트 개요

[문서 홈](README.md) · [요구사항](01-requirements.md) · [ADR-014](decisions/ADR-014-rais-rebrand-and-ai-architecture.md)

**RAIS(ROS 2 AI Integration System)**는 기존 [ros-with-ai](https://github.com/reidlo5135/ros-with-ai)와 [ros-rcs](https://github.com/reidlo5135/ros-rcs)를 하나의 시스템으로 통합하고, 실무적인 ROS 2 로봇 관제·3D 디지털 트윈·진단·예측·파라미터 추천·최신 AI(RAG, Agent, ML/DL/RL, MCP)를 결합하는 통합 플랫폼이다. 기존 로봇의 SLAM, Localization, Navigation, Motion Control은 각자의 실행 책임을 유지하며, RAIS는 그 위에서 **실시간 관측 → SCADA/3D 시각화 → 블랙박스 수집·재생 → 실무 진단·학습·예측 → 채팅 기반 분석·개선 제안**의 폐쇄적 선순환을 제공한다.

## 7대 핵심 실무 유스케이스

| ID | 유스케이스 | 실무 목표 및 AI 적용 방향 |
| --- | --- | --- |
| **UC-1** | **SLAM Map 보정 추천** | Scan-to-Map 정합 오차, 지도 drift, ghost obstacle, 벽면 이중화 등을 감지하고 보정 영역·SLAM/AMCL 파라미터 패치를 추천한다. |
| **UC-2** | **Nav2 Abort 전수 수집·원인 분석·재발 예측** | Navigation2 abort 발생 시점 전후의 전수 데이터(Odom, Scan, TF, Costmap, Nav2 상태, 파라미터)를 자동 번들 수집해 원인을 분류하고, 유사 위치·상황·환경에서 재발할수록 누적 학습해 접근 임박 시 사전 경보와 회피/보정안을 제안한다. |
| **UC-3** | **ROS 2 패키지 파라미터 학습 & Kinematics별 추천** | Nav2, AMCL, SLAM Toolbox, EKF 등의 주행 로그·성능 지표를 학습해 Vehicle Kinematics 타입별(Diff-Drive, Ackermann, Omni/Mecanum, Swerve 등) 최적 추천 파라미터를 제공한다. |
| **UC-4** | **URDF / TF 정합성 자동 검증** | URDF 링크·조인트·관성·센서 extrinsics와 실시간 TF tree, static/dynamic 지연, kinematics 제약 간의 불일치를 자동 탐지하고 수정안을 제시한다. |
| **UC-5** | **AGV/AMR/OHT/Fleet/Vehicle 확장 Feature 아키텍처** | 코어 수정 없이 도메인별 텔레메트리 어댑터·알람·SCADA 위젯·Kinematics 프로파일·진단 규칙을 모듈러 Feature 플러그인으로 추가할 수 있다. |
| **UC-6** | **ROS 2 AI MCP Server + SCADA & 3D Digital Twin ChatBot** | 사용자가 본인 로봇 모델(URDF, `.stp`/STEP CAD), SLAM Map, 3D World(Gazebo SDF)를 GUI에 띄우고 SCADA 스타일 지표 그래프를 보며, AI ChatBot(MCP)으로 분석·진단·보정을 수행한다. |
| **UC-7** | **RAG · AI Agent · ML / DL / RL 실전 통합** | RAG(ROS 2/Nav2 지식 + 과거 abort·튜닝 이력), Multi-step AI Agent, ML(원인 분류·파라미터 추천), DL(시계열 위험 예측·맵 결함 검출), RL(격리 시뮬레이션 파라미터 튜닝)을 단계적으로 적용한다. |

## 3계층 기술 스택

| 계층 | 기술 방향 | 첫 검증 |
| --- | --- | --- |
| **1. ROS / Native Core** | ROS 2 Jazzy, C++20, `rclcpp`, CMake/`ament_cmake`/colcon, GoogleTest, Eigen(`v0.4+`) | v0.1 구독·수명주기·QoS·진단 |
| **1. Native 연동** | Node-API(N-API) 애드온(`rais.node`), `node-addon-api`, `cmake-js`, `@rais/sdk` TS client | v0.1 소유권·스레드 전달·Node 수신 |
| **2. Platform Backend & Storage** | Node.js, TypeScript, NestJS, npm workspaces, REST, WebSocket, SQLite, rosbag2/MCAP, Feature Plugin | v0.2 저장·조회·스트리밍·Nav2 블랙박스 |
| **2. RAIS Studio (SCADA + 3D)** | React, TypeScript, Vite(CSR), Three.js / React Three Fiber(URDF·STEP→glTF·SLAM·Gazebo), 시계열 차트, AI ChatBot | v0.3 SCADA/3D 뷰어·리플레이·URDF/TF 검증 |
| **3. Python AI Engine (`services/ai`)** | Python, scikit-learn/XGBoost(ML), PyTorch(DL), Gymnasium+Gazebo(Sim-only RL), Vector Store(RAG), CadQuery/trimesh(STEP→glTF) | v0.4 SLAM/Abort 진단, v0.5 ML/DL/RL |
| **3. MCP & Agent** | ROS 2 AI MCP Server, Multi-step Agent Host, Local LLM 우선(Ollama/llama.cpp) + Pluggable LLM | v0.6 RAG·Agent·ChatBot 통합 |

## 안전 경계 ([ADR-012](decisions/ADR-012-observer-first.md), [ADR-014](decisions/ADR-014-rais-rebrand-and-ai-architecture.md))

- **실제 로봇 / 운영 ROS Domain**: AI는 관측·진단·예측·보정안/파라미터 diff 추천까지만 수행한다. 실제 적용은 사용자의 명시적 승인을 거치며, 리플레이는 운영 Domain에 publish하지 않는다.
- **격리된 시뮬레이션 Domain(Gazebo 등)**: RL 및 자동 파라미터 튜닝의 폐루프(Closed-loop) 학습·검증을 허용한다.

단계별 범위는 [로드맵](development/roadmap.md), 팀별 작업 배치는 [PL 작업 배치표](development/work-allocation.md), 결정 근거는 [ADR](decisions/README.md)에 있다.
