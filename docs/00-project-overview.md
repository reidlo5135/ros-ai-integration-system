# 프로젝트 개요

[문서 홈](README.md) · [요구사항](01-requirements.md)

ROIS(Robot Observability & Intelligence System)는 ROS 2의 데이터 수집, 저장, 실시간 시각화, 분석 및 로컬 AI 진단을 통합하는 개인 R&D 프로젝트다. 기존 로봇의 SLAM, Localization, Navigation, Motion Control과 RCS는 각자의 운영 책임을 유지한다. ROIS의 주요 흐름은 실시간 관측 → 기록 재생 → 결과 비교 → 근거 있는 진단이다.

| 계층 | 사용자 지정 기술 방향 | 첫 검증 |
| --- | --- | --- |
| ROS / Native | ROS 2 Jazzy, C++20, rclcpp, CMake/ament_cmake/colcon, GoogleTest | v0.1 구독·수명주기·QoS |
| Native 연동 | Node-API(N-API) 애드온, node-addon-api, cmake-js, TypeScript client | v0.1 소유권·스레드 전달·Node 수신 |
| 서버·저장소 | Node.js, TypeScript, NestJS, npm workspaces, REST, WebSocket, SQLite, rosbag2/MCAP | v0.2 저장·조회·스트리밍 |
| Studio | React, TypeScript, Vite(CSR), Canvas/WebGL 후보. Electron은 이후 검토 | v0.3 관측과 재생 비교 |
| 분석·학습 | C++와 Eigen, 오프라인 학습, 온라인 추론. LibTorch/ONNX Runtime은 검증 후보 | v0.4 분석 기준선, v0.5 모델 파이프라인 |
| Copilot | MCP, 로컬 LLM 우선. Ollama/llama.cpp는 검증 후보 | v0.6 관측 데이터 기반 리포트 |

사용자가 핵심 설계 결정을 내리고 SDK, N-API, 백엔드, 분석, GUI를 직접 개발한다. 설계 문서는 그 순서와 검증 기준을 제공한다. 상세 의존성 버전과 벤치마크 목표는 환경 검증 후 확정한다. 단계별 범위는 [로드맵](development/roadmap.md), 확정 여부는 [ADR](decisions/README.md)에 있다.
