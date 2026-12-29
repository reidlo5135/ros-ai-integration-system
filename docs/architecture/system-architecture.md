# 시스템 아키텍처

[문서 홈](../README.md) · [배포 경계](deployment-architecture.md) · [요구사항](../01-requirements.md) · [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)

## 시스템 컨텍스트

```mermaid
flowchart LR
    Robot["ROS 2 로봇 (AGV/AMR/OHT/Vehicle)"] -->|DDS 텔레메트리·TF·Nav2| RAIS["RAIS 통합 플랫폼"]
    Sim["Gazebo / 시뮬레이터 (격리 Domain)"] <-->|폐루프 RL·튜닝 실험| RAIS
    User["로봇 엔지니어 / 운영자"] -->|3D SCADA · AI ChatBot · 승인| RAIS
    RAIS -->|진단·예측·보정안·파라미터 Diff| User
    RCS["기존 RCS / Fleet 제어"] -->|운영·제어| Robot
```

## 3계층 컴포넌트와 버전별 구성

```mermaid
flowchart TB
    subgraph L1["1계층 · Native Core & SDK (v0.1+)"]
        DDS["ROS 2 Jazzy DDS"]
        Native["rais::core / rais::runtime (C++20)"]
        Addon["N-API rais.node / @rais/sdk"]
        CppAna["rais::analytics (C++ 실시간 기하·Trust · v0.4)"]
    end

    subgraph L2["2계층 · Platform Backend, Storage & Studio (v0.2~v0.3, v0.7)"]
        API["NestJS apps/server + Feature Registry"]
        DB["SQLite (세션·지표·Abort 인덱스·모델)"]
        Rec["rosbag2 Recorder -> MCAP (별도 프로세스)"]
        Replay["Replay 프로세스 (읽기 전용 · v0.3)"]
        Studio["RAIS Studio apps/web (SCADA + 3D Digital Twin + ChatBot)"]
    end

    subgraph L3["3계층 · Python AI Engine & MCP/RAG Agent (v0.4~v0.6)"]
        PyAI["services/ai (ML/DL/RL · CAD STEP->glTF · SLAM/Abort 분석)"]
        RAG["RAG Vector Store (ROS 2 문서 · Abort/튜닝 이력)"]
        Train["오프라인 학습 / Sim-only RL (격리 프로세스)"]
        MCP["apps/mcp-server (ROS 2 AI MCP)"]
        Host["apps/agent-host (Multi-step Agent + Local/Pluggable LLM)"]
    end

    DDS --> Native --> Addon --> API
    Native --> CppAna --> Addon
    DDS --> Rec --> Replay --> API
    API <--> DB
    API -->|시작·취소·상태| Rec
    API -->|REST / WebSocket| Studio
    API <-->|IPC/HTTP| PyAI
    PyAI <--> RAG
    Rec -->|MCAP/데이터셋| Train -->|등록된 모델| PyAI
    Studio <-->|Chat / 근거·Diff| Host
    Host <-->|MCP Tools| MCP
    MCP -->|범위 제한 API| API
    MCP -->|진단·RAG 조회| PyAI
```

v0.1은 DDS에서 Node PoC까지의 첫 수직 경로를 구축한다. v0.2의 NestJS 서버는 같은 `@rais/sdk`를 사용하며, 기록(`rosbag2`), 리플레이, AI/ML/RL 학습 및 추론(`services/ai`)은 모두 서버와 독립된 프로세스로 격리한다.

| 계층 / 경계 | 책임 및 의존 방향 |
| --- | --- |
| **Native SDK (`packages/native`)** | ROS Context, graph, QoS, typed 구독, bounded 큐, 실시간 C++ 기하/Trust 분석. ROS 의존성은 `runtime` 계층에 모은다. |
| **N-API / TS Client (`packages/sdk`)** | JS와 C++ 사이의 값 변환, 스레드 전달, 오류 코드 변환. `runtime`은 N-API를, client는 NestJS를 모른다. |
| **NestJS + Feature Registry (`apps/server`, `packages/features`)** | 세션·권한·조회·스트리밍·작업 상태·Nav2 Abort 블랙박스 오케스트레이션·도메인 Feature(AGV/AMR/OHT/Fleet/Vehicle) 확장. |
| **데이터 계층** | SQLite는 구조화 지표·이벤트·Abort/위험 구역 인덱스·파라미터/모델 메타데이터를, MCAP은 원본 ROS 메시지를 보존한다. |
| **RAIS Studio (`apps/web`)** | SCADA 텔레메트리 대시보드, 3D Digital Twin(URDF, STEP→glTF, SLAM Map, Gazebo SDF), 리플레이 타임라인, AI ChatBot UI. |
| **Python AI Engine (`services/ai`)** | SLAM Map 결함/보정 분석, Nav2 Abort 원인 분류·재발 위험 예측, Kinematics별 파라미터 추천, URDF/TF·STEP 변환, RAG/ML/DL/RL 학습·추론. |
| **MCP & Agent (`apps/mcp-server`, `apps/agent-host`)** | 자연어 질의를 검증된 MCP 도구 호출과 RAG 검색으로 변환해 근거·출처·파라미터 diff를 반환. 실로봇 무승인 제어는 차단한다. |

상세 흐름은 [Native SDK·N-API](native-sdk.md), [텔레메트리·저장](telemetry-data.md), [백엔드·Studio](backend-studio.md), [AI·분석·MCP](intelligence-copilot.md)에 있다.
