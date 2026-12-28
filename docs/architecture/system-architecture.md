# 시스템 아키텍처

[문서 홈](../README.md) · [배포 경계](deployment-architecture.md) · [요구사항](../01-requirements.md)

## 시스템 컨텍스트

```mermaid
flowchart LR
    Robot["ROS 2 로봇 / 시뮬레이터"] -->|DDS 토픽| ROIS["ROIS 관측·분석"]
    User["개발자 / 연구자"] -->|세션 조회·분석 요청| ROIS
    ROIS -->|텔레메트리·진단 근거| User
    RCS["RCS"] -->|운영·제어| Robot
```

## 컴포넌트와 단계

```mermaid
flowchart LR
    DDS["ROS 2 DDS"]
    SDK["C++ SDK / bounded queue"]
    ABI["C ABI"]
    JNI["JNI adapter"]
    Java["Java PoC / v0.1"]
    API["Spring Boot / v0.2"]
    Writer["SQLite writer"]
    Rec["rosbag2 recorder"]
    DB["SQLite"]
    Bag["MCAP"]
    Studio["React / Electron Studio / v0.3"]
    Engine["C++ 분석·추론 / v0.4+"]
    Train["별도 학습 작업 / v0.5"]
    Host["Agent Host / v0.6"]
    MCP["MCP Server"]
    LLM["Local LLM"]
    DDS --> SDK --> ABI --> JNI --> Java
    JNI --> API
    API --> Writer --> DB
    DB -->|조회| API
    DDS --> Rec --> Bag
    Bag -->|재생·학습 데이터| API
    API -->|REST / WebSocket| Studio
    SDK --> Engine --> ABI
    Bag --> Train -->|버전이 고정된 모델| Engine
    Studio <-->|채팅| Host
    Host <--> LLM
    Host <-->|MCP| MCP
    MCP -->|범위가 제한된 API| API
```

v0.1은 DDS에서 Java PoC까지의 한 경로를 구축한다. Spring Boot가 도입되면 같은 Java bridge의 배치 소비자를 서버로 교체한다. v0.2의 recording은 별도 rosbag2 구독에서 원본을 기록하므로 SDK의 live 큐 포화가 곧바로 원본 기록 누락을 뜻하지 않는다. 기록 측 유실은 독립적으로 표시한다.

| 경계 | 책임 및 의존 방향 |
| --- | --- |
| Native SDK | ROS Context, graph, QoS, typed 구독과 수신 큐. ROS 의존성은 이 계층에 모은다. |
| C ABI / JNI | C++ 라이브러리 공개 경계와 Java 어댑터. Native Core는 JVM을 참조하지 않는다. |
| Spring Boot | 세션·권한·조회·스트리밍·기록 수명주기. 한 세션 ID로 여러 저장 형태를 연결한다. |
| 데이터 계층 | SQLite는 구조화 지표·이벤트·메타데이터를, MCAP은 원본 ROS 메시지를 보존한다. |
| Studio | 제품 화면, 재생 타임라인, Dual Canvas. ROS SDK와 무관하게 API 계약만 소비한다. |
| 분석·Copilot | C++가 계산과 모델 실행을, MCP/Host가 승인된 조회와 설명을 담당한다. |

상세 흐름은 [Native SDK·JNI](native-sdk-jni.md), [텔레메트리·저장](telemetry-data.md), [백엔드·Studio](backend-studio.md), [분석·Copilot](intelligence-copilot.md)에 있다.
