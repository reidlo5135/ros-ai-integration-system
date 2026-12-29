# 저장소 디렉터리 구조

[문서 홈](../README.md) · [빌드와 개발 환경](build-environment.md) · [로드맵](roadmap.md) · [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)

## 현재 트리 (Sprint 0 전환 직전)

> **주의**: 현재 소스 코드(`packages/native`, `packages/sdk`)에는 이전 이름 `rois`가 남아 있으며, **Track A-0**에서 아래의 `rais` 네이밍 규칙으로 일괄 전환한다([PL 작업 배치표](work-allocation.md#2-v01-연속-작업-배치-track-a-track-b)).

```text
ros-ai-integration-system/ (Git 저장소 및 로컬 루트 디렉터리명)
├── AGENTS.md                   AI 협업 및 작업 기록
├── .clang-format               C++ 포맷. ROS 2 스타일
├── .prettierrc.json            TypeScript, JSON 포맷
├── package.json                npm workspaces와 빌드·시험 script
├── tsconfig.base.json          공통 TypeScript 설정
├── tools/
│   ├── with-ros.sh             ROS 환경을 불러온 뒤 명령 실행
│   └── cmake-with-ros.sh       VS Code가 쓰는 CMake
├── packages/
│   ├── native/                 ament 패키지 rais (구 rois). core와 runtime
│   └── sdk/                    @rais/sdk (구 @rois/sdk). N-API binding과 TypeScript client
└── docs/
    ├── README.md               문서 인덱스
    ├── 00-project-overview.md
    ├── 01-requirements.md
    ├── 02-existing-repository-analysis.md
    ├── 03-gap-analysis.md
    ├── architecture/           3계층 아키텍처, SCADA/3D, AI/ML/RAG/MCP
    ├── specification/          API·스키마 계약
    ├── decisions/              ADR-001 ~ ADR-014
    ├── development/            구조·환경·검증·로드맵·PL 작업 배치표
    ├── research/               실험 및 벤치마크 설계
    └── reviews/                교차 검토와 미결 항목
```

## v0.1 구현 구조 및 네이밍 규칙

```text
package.json                    npm workspaces 루트 ("name": "ros-ai-integration-system")
packages/
├── native/                     C++ 전용. ament 패키지 rais (colcon)
│   ├── package.xml             <name>rais</name>
│   ├── CMakeLists.txt          core와 runtime을 add_subdirectory
│   ├── core/                   rais::core. 값 타입, BoundedQueue, 진단. rclcpp 없음
│   │   ├── CMakeLists.txt
│   │   ├── include/rais/core/
│   │   └── test/               GoogleTest
│   └── runtime/                rais::runtime. rclcpp, 정적 라이브러리(PIC)
│       ├── CMakeLists.txt
│       ├── include/rais/runtime/
│       ├── src/
│       └── test/               GoogleTest
└── sdk/                        npm 패키지 @rais/sdk
    ├── CMakeLists.txt          cmake-js, rais.node
    ├── binding/                N-API binding, exports.map
    ├── src/                    TypeScript client와 타입
    └── test/                   Node 단위·통합 시험
examples/
└── node-sdk-poc/               수신한 샘플을 출력하는 스크립트
tests/
└── integration/                ROS publisher → Node 통합 시험과 fixture
```

이름은 다음과 같이 정한다([ADR-011](../decisions/ADR-011-monorepo.md), [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)).

| 대상 | 규칙 | 예 |
| --- | --- | --- |
| Git 저장소 / 루트 디렉터리 | 전체 영문 프로젝트명을 쓴다. | `ros-ai-integration-system` |
| 폴더 | 제품 이름을 중복해 붙이지 않는다. | `packages/native/core` |
| 헤더와 네임스페이스 | `rais/` 아래에 둔다. | `rais/core/...`, `rais::core` |
| CMake target | 안에서는 짧게 쓰고 `rais::`를 붙여 내보낸다. | `core` → `rais::core` |
| ament 패키지 | `rais` 하나다. | `find_package(rais)` |
| 설치하는 라이브러리 | 이름 충돌 방지를 위해 파일 이름에만 접두사를 붙인다. | `librais_runtime.a` |
| N-API 애드온 | `rais.node` | `packages/sdk/build/Release/rais.node` |
| npm 패키지 | `@rais/` 스코프를 쓴다. | `@rais/sdk`, `@rais/contracts`, `@rais/feature-amr` |
| 기본 노드명 / 테스트 토픽 | `rais_` 접두사를 쓴다. | `rais_sdk`, `/rais_test/odom` |

`packages/native`와 `packages/sdk`를 나눈 이유는 리플레이·실시간 분석 같은 C++ 프로그램이 Node 없이 `rais::core`와 `rais::runtime`을 쓸 수 있게 하기 위해서다. colcon은 `package.xml`이 있는 폴더 안쪽을 더 검색하지 않으므로 `packages/native` 내부에 별도 ament 패키지를 중첩하지 않는다.

## 버전별 모노레포 확장 계획

| 첫 도입 | 경로 | 소유 범위 |
| --- | --- | --- |
| **v0.2** | `apps/server/`, `packages/contracts/`, `packages/features/` | NestJS 서버(Nav2 Abort 블랙박스·Feature 레지스트리 포함), API/WS/Feature 공유 계약, 기본 Feature 계약 |
| **v0.2+** | `ros/` | 필요한 시점에만 bringup, 커스텀 메시지, 독립 rosbag2 기록 패키지 추가 |
| **v0.3** | `apps/web/`, `packages/native/replay/`, `services/ai/`(초기: STEP→glTF 변환 & URDF/TF 분석 워커) | RAIS Studio(SCADA + 3D Digital Twin: URDF/STEP/SLAM/Gazebo), 읽기 전용 MCAP 리플레이, URDF/TF 검증기 |
| **v0.4** | `packages/native/analytics/`, `services/ai/diagnostics/` | C++ 실시간 기하·Localization Trust, Python SLAM Map 보정 분석 및 Nav2 Abort 근본원인 분류·공간 인덱싱 |
| **v0.5** | `services/ai/ml/`, `services/ai/dl/`, `services/ai/rl/`, `experiments/` | 오프라인 학습·온라인 추론·Model Registry, 접근 위험 예측, Kinematics별 파라미터 추천, Gazebo Sim-only RL |
| **v0.6** | `services/ai/rag/`, `apps/mcp-server/`, `apps/agent-host/` | RAG 지식 베이스(문서+Abort/튜닝 이력), ROS 2 AI MCP Server, Multi-step Agent Host, Studio ChatBot 연동 |
| **v0.7** | `packages/features/amr/`, `agv/`, `oht/`, `fleet/`, `vehicle/` | 도메인별 Kinematics·텔레메트리·SCADA 위젯·진단 규칙 Feature Pack 확장 |
| **v1.0** | `deploy/`, `tests/benchmark/`, `tests/e2e/` | 패키징/배포, 성능 벤치마크, 전 주기 E2E 자동화 |

기능을 구현하는 시점에 해당 디렉터리를 생성한다. 생성물·로그·DB·bag·모델 체크포인트·벡터 DB 파일은 소스 경로와 분리한다. colcon은 `--base-paths packages/native`로 실행하며 `packages/sdk`, `services/ai`에는 `COLCON_IGNORE`를 두어 colcon 탐색 대상에서 제외한다.
