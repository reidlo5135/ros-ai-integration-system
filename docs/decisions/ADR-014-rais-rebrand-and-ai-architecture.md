# ADR-014 · RAIS 리브랜딩, 7대 실무 AI 유스케이스 및 Python AI 엔진 분리

[결정 인덱스](README.md) · [프로젝트 개요](../00-project-overview.md) · [로드맵](../development/roadmap.md)

- **상태** `USER_CONFIRMED`(2026-12-29 방향성 확정) · 세부 모델/라이브러리 선택은 각 버전에서 `REQUIRES_VALIDATION`.
- **맥락** 기존 이름 ROIS(Robot Observability & Intelligence System)는 관측·관제에 치우친 인상을 주었다. 원래 취지인 `ros-with-ai`와 `ros-rcs`의 통합을 넘어, 실무적인 로봇 진단·보정·파라미터 추천·디지털 트윈 시각화·최신 AI/ML(RAG, Agent, ML/DL/RL)까지 아우르는 플랫폼 방향과 이름·아키텍처 재정비가 필요해졌다.
- **결정**
  1. **리브랜딩 (`ROIS` → `RAIS`)**: 프로젝트명을 **RAIS (ROS 2 AI Integration System)**로 변경한다. Git 저장소와 루트 디렉터리 이름은 **`ros-ai-integration-system`**으로 통일하고, 코드·패키지·네임스페이스·문서 식별자는 **`rais`**(`rais::core`, `rais::runtime`, `rais.node`, `@rais/sdk`)로 조기 전환한다.
  2. **7대 실무 AI·로봇 핵심 유스케이스 확정**:
     - **UC-1**: SLAM Map 결함 탐지 및 보정 추천 (scan-map 정합 오차, drift, ghost obstacle 등)
     - **UC-2**: Navigation2 abort 시 전수 데이터 번들 수집, 근본원인 분석, 공간·상황별 재발 누적 학습 및 접근 임박 시 사전 예측·개선 제안
     - **UC-3**: ROS 2 패키지(Nav2, AMCL, SLAM Toolbox, EKF 등) 파라미터 학습 및 Vehicle Kinematics 타입별(Diff-Drive, Ackermann, Omni/Mecanum, Swerve 등) 추천
     - **UC-4**: URDF / TF 정합성 자동 검증 (링크·조인트·extrinsics·TF 지연·kinematics 불일치)
     - **UC-5**: AGV / AMR / OHT / Fleet / Vehicle 도메인 기능을 코어 수정 없이 확장할 수 있는 모듈러 Feature 플러그인 구조
     - **UC-6**: ROS 2 AI MCP Server + SCADA 스타일 텔레메트리 대시보드 + 3D Digital Twin(URDF, STEP `.stp`→glTF, SLAM Map, Gazebo SDF) + 통합 GUI AI ChatBot
     - **UC-7**: RAG, Multi-step AI Agent, ML / DL / RL을 실무 문제에 단계적으로 결합
  3. **Python AI 엔진(`services/ai`) 프로세스 분리**: 기존 "C++ 추론 + 별도 학습" 구성을 확장해, 실시간 초저지연 규칙·기하·신호 계산은 C++(`packages/native/analytics`), ML/DL/RL 학습·추론·RAG·CAD 변환(STEP→glTF)은 독립 Python 서비스(`services/ai`)가 담당한다. ROS Executor 스레드와 Node 이벤트 루프는 AI 부하로부터 격리한다.
  4. **안전 경계 정교화 ([ADR-012](ADR-012-observer-first.md) 보완)**: 실제 로봇·운영 ROS Domain에서는 **관측·진단·예측·보정안 추천(Human-in-the-loop 승인 후 적용)**을 유지한다. 반면 격리된 시뮬레이션 환경(Gazebo 등)에서는 RL 및 자동 파라미터 튜닝의 폐루프(Closed-loop) 실험을 허용한다.
- **대안**
  - **ROIS 이름 및 C++ 단독 AI 유지**: 관측 중심 범위는 간결하지만, RAG/Agent/ML/DL/RL과 STEP CAD 파싱을 C++만으로 구현하면 개발 비용이 과도하고 최신 AI 생태계 활용이 어렵다.
  - **Node.js 내부에 AI/ML 통합**: 이벤트 루프 블로킹과 Python ML 생태계 미지원으로 실용성이 떨어진다.
- **근거와 트레이드오프**
  - 코드량이 작은 지금 `rois`→`rais`로 전환하면 장기적인 브랜드·패키지 일관성을 최소 비용으로 확보할 수 있다.
  - C++ Native Core + NestJS/React Studio + Python AI Engine의 3계층 구조는 각 언어의 강점(실시간 ROS/기하, 웹·관제·프로세스 관리, AI/ML/DL/RL/RAG)을 극대화하지만, 프로세스 간 IPC/HTTP 계약(`packages/contracts`)과 다중 런타임 배포 관리가 필요하다.
- **영향**
  - `packages/native`와 `packages/sdk`의 기존 코드를 Sprint 0에서 `rais`로 리네이밍한다.
  - 로드맵을 v0.1~v0.7, v1.0 체계로 재편하고, 모노레포에 `services/ai/`, `packages/features/` 경로를 추가한다([디렉터리 구조](../development/repository-structure.md)).
- **검증**
  - Sprint 0: `rais` 리네이밍 후 `build:native`, `build:sdk`, `test:native`, `test:sdk` 및 `nm -D` 심볼 2개 유지 통과.
  - 후속 버전: 각 UC-1~UC-7별 완료 증거를 [로드맵](../development/roadmap.md)과 [검증 전략](../development/test-strategy.md)에 연결한다.
