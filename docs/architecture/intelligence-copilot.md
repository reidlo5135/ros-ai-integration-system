# AI 엔진, 실무 진단, ML/DL/RL 및 RAG·MCP Copilot

[문서 홈](../README.md) · [실험·벤치마크](../research/experiment-benchmark.md) · [서비스 계약](../specification/service-contracts.md) · [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)

## 역할 분리: C++ 실시간 분석 vs Python AI 엔진

| 계층 | 위치 | 담당 영역 |
| --- | --- | --- |
| **C++ 실시간 분석** | `packages/native/analytics` (v0.4+) | 저지연(수 ms) 기하·신호 처리: Scan-to-Map 정합 잔차, 실시간 Localization Trust, TF 지연/일관성 측정 (Eigen) |
| **Python AI 엔진** | `services/ai` (v0.3 CAD 변환, v0.4+ AI) | ML/DL/RL 학습 및 추론, SLAM Map 보정 분석, Nav2 Abort 원인 분류·위험 예측, 파라미터 추천, RAG 인덱싱, STEP(`.stp`)→glTF 변환 |
| **MCP & Agent** | `apps/mcp-server`, `apps/agent-host` (v0.6) | ROS 2 AI MCP 도구 서버, Multi-step Agent 오케스트레이션, Local LLM 우선(Ollama/llama.cpp) + Pluggable LLM |

## 핵심 실무 AI 파이프라인 (UC-1 ~ UC-4, UC-7)

```mermaid
flowchart LR
    Raw["실시간 텔레메트리 / MCAP / Abort 번들"] --> F["버전 고정 Feature 추출"]
    URDF["URDF / TF / 파라미터 스냅숏"] --> V["URDF/TF 정합성 검증 (v0.3)"]
    Raw --> SLAM["SLAM Map 결함·보정 엔진 (v0.4~v0.5)"]
    Raw --> Abort["Nav2 Abort 원인 분류 & 공간 인덱싱 (v0.4)"]
    F --> ML["ML: 원인 분류 · Kinematics별 파라미터 추천 (v0.5)"]
    F --> DL["DL: 시계열 위험 접근 예측 · 맵 결함 검출 (v0.5)"]
    Sim["Gazebo 격리 시뮬레이션"] <--> RL["Sim-only RL 파라미터 튜닝 (v0.5)"]
    ML & DL & RL --> Reg["Model & Parameter Registry (버전·평가 지표)"]
    Abort & Reg & Docs["ROS 2 / Nav2 문서"] --> RAG["RAG 지식 베이스 (v0.6)"]
    RAG & Reg --> Agent["AI Agent + MCP Server -> Studio ChatBot (v0.6)"]
```

### 1. URDF / TF 정합성 검증 (UC-4 · v0.3)
- **입력**: URDF/Xacro 파일, 실시간 `/tf`, `/tf_static`, 조인트 상태(`/joint_states`), 센서 헤더 `frame_id`, Kinematics 프로파일
- **검증 항목**:
  - URDF 링크/조인트 트리와 실제 브로드캐스트되는 TF 트리 간 누락·고아(orphan) 프레임 검출
  - 센서 extrinsic 회전/위치 이상(예: LiDAR 스캔이 차체 footprint 내부로 투영되거나 지면과 비정상 각도 형성)
  - TF 타임스탬프 지연(extrapolation 경고)·주파수 드롭·static/dynamic 충돌
  - 휠 반경/트랙 폭/조향 한계와 Odometry·`cmd_vel` 간 kinematics 일관성 검증
- **출력**: 오류 심각도별 리포트, 문제 링크/프레임 ID(3D 뷰어 하이라이트 연동), URDF/launch 수정 제안

### 2. SLAM Map 보정 추천 (UC-1 · v0.4 규칙/기하 → v0.5 DL 보강)
- **입력**: 2D/3D SLAM Map(Occupancy Grid / PointCloud), 주행 세션 MCAP(LaserScan, Odom, TF, Pose Graph)
- **분석 항목**:
  - Scan-to-Map 정합 잔차 분포를 통한 국소/전역 drift 및 loop closure 실패 구간 탐지
  - 동적 장애물 잔상(ghost obstacle), 벽면 이중화(double wall), 복도 각도 왜곡 감지
  - v0.5에서 CNN/U-Net 등 DL 모델로 맵 결함 마스크 및 보정 후보 자동 제안 실험
- **출력**: 결함 바운딩 박스/히트맵(Studio 오버레이), 수동 편집 가이드 또는 SLAM Toolbox/AMCL 파라미터 보정 패치 추천

### 3. Nav2 Abort 전수 수집 → 원인 분석 → 재발 누적 학습 & 사전 예측 (UC-2 · v0.2 → v0.4 → v0.5)
- **수집 (v0.2)**: Nav2 action 결과(`ABORTED`/`CANCELED`), recovery behavior 발동, planner/controller 실패 로그 감지 시 전후 시간창(예: `-20s ~ +5s`)의 Odom, Scan, TF, Global/Local Costmap, `cmd_vel`, Nav2 상태, 활성 ROS 2 파라미터 스냅숏을 하나의 **Abort 블랙박스 번들**로 자동 저장.
- **원인 분석 (v0.4)**: 규칙 기준선 + ML 분류기(LightGBM/XGBoost 등)로 근본원인 라벨링 — ① Localization drift/jump, ② Costmap inflation/동적 장애물 막힘, ③ Local planner oscillation/회전 고착, ④ Kinematics 제약 초과(회전반경/가감속 한계), ⑤ 센서 드롭/TF 지연.
- **재발 누적 학습 & 접근 임박 사전 예측 (v0.5)**:
  - Abort 발생 좌표·맵 컨텍스트(좁은 통로, 교차로, 반사면 등)·환경 조건을 공간 인덱스(Spatial Risk Map)와 시계열 데이터셋에 누적.
  - 동일·유사 위치/상황에서 재발할수록 위험도와 원인 신뢰도를 갱신(오프라인 재학습 + 평가 후 모델 승격).
  - 실시간 주행 중 로봇이 학습된 위험 구역/상황에 접근 임박(예: lookahead 거리/시간 이내) 시 **사전 예측 경보**와 함께 선제적 개선안(속도 제한, inflation/costmap·controller 파라미터 조정안, 우회 권장)을 Studio 및 ChatBot에 제시.

### 4. ROS 2 패키지 파라미터 학습 & Kinematics별 추천 (UC-3 · v0.5)
- **대상 패키지**: Nav2(Planner/Controller/Costmap/Behavior), AMCL, SLAM Toolbox, `robot_localization`(EKF) 등
- **Vehicle Kinematics 분류**: `diff_drive`, `ackermann`, `omni_mecanum`, `swerve`, `rail_oht` 등 기구학 제원과 차량 크기·질량·최대 속도·최소 회전반경 메타데이터를 입력 feature로 포함.
- **학습 및 추천**:
  - 축적된 주행 세션의 (파라미터 세트 + Kinematics 제원 + 환경 특성) → 주행 KPI(abort율, 경로 추종 오차, 진동/oscillation, 도착 시간, localization trust) 매핑을 ML 회귀/랭킹 및 베이지안 최적화·시뮬레이션 RL로 학습.
  - 신규 로봇 또는 문제 세션에 대해 **근거 지표 + 기존 대비 YAML 파라미터 Diff** 형태로 추천안 출력.

### 5. ML / DL / RL 실험 규율 (UC-7 · [ADR-009](../decisions/ADR-009-training-inference.md))
- **학습·추론 완전 분리**: 학습 잡은 실시간 수집·스트리밍과 격리 실행. Dataset manifest, 세션/시간 기준 holdout split, seed, feature schema, 평가 지표, 모델 버전을 레지스트리에 고정 기록한다.
- **RL 안전 경계**: 강화학습(Gymnasium + Gazebo 격리 Domain)은 시뮬레이션 내부에서만 폐루프 파라미터 튜닝/회피 정책을 학습하며, 실로봇에는 검증된 추천안으로만 전달한다.

## RAG + Multi-step AI Agent + ROS 2 AI MCP Server (UC-6, UC-7 · v0.6)

| 컴포넌트 | 책임 |
| --- | --- |
| **Studio ChatBot** | 자연어 질의, 분석 범위(로봇/세션/시간/모델) 지정, MCP 도구 실행 상태, 출처·파라미터 Diff·3D 하이라이트 표시 |
| **Agent Host (`apps/agent-host`)** | Multi-step 추론 루프, MCP Client, RAG 검색 결합, 도구 호출 검증, timeout/예산 관리 |
| **RAG Knowledge Base (`services/ai/rag`)** | ROS 2/Nav2/SLAM 공식 문서, Kinematics 튜닝 가이드, 축적된 과거 Abort 분석 리포트·파라미터 변경 이력을 임베딩·검색 |
| **Local / Pluggable LLM** | Local LLM 우선(Ollama / llama.cpp), 필요 시 외부 API 어댑터 선택 가능 |
| **ROS 2 AI MCP Server (`apps/mcp-server`)** | 좁은 입력 스키마·권한·timeout으로 RAIS Backend 및 Python AI 엔진에 접근하는 표준 MCP 도구 제공 |

### 보안 및 근거 원칙
- ROS 로그·토픽 문자열·모델 출력은 **비신뢰 데이터**로 취급하며, 입력 텍스트로 도구 권한을 상승시키지 않는다.
- 임의 SQL·Shell 실행, 무승인 로봇 제어 명령(`cmd_vel` publish 등), 무승인 모델 자동 활성화는 MCP 도구에서 제외한다.
- 모든 응답은 **출처(세션/블랙박스 ID, RAG 문서), 시간 범위, 분석/모델 버전, 표본 수·누락 여부**를 명시한다. 데이터가 부족하면 추측 대신 `NO_DATA`와 부족 항목을 보고한다. [MCP Specification](https://modelcontextprotocol.io/specification/2025-11-25)
