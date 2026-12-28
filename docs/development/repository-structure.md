# 저장소 디렉터리 구조

[문서 홈](../README.md) · [빌드와 개발 환경](build-environment.md) · [로드맵](roadmap.md)

## 현재 트리

```text
ros-rois/
├── AGENTS.md                   AI 협업 및 작업 기록
├── .clang-format               C++ 포맷. ROS 2 스타일
├── .prettierrc.json            TypeScript, JSON 포맷
├── package.json                npm workspaces와 빌드·시험 script
├── tsconfig.base.json          공통 TypeScript 설정
├── tools/
│   ├── with-ros.sh             ROS 환경을 불러온 뒤 명령 실행
│   └── cmake-with-ros.sh       VS Code가 쓰는 CMake
├── packages/
│   ├── native/                 ament 패키지 rois. core와 runtime 뼈대
│   └── sdk/                    @rois/sdk. N-API binding과 TypeScript client 뼈대
└── docs/
    ├── README.md               문서 인덱스
    ├── 00-project-overview.md
    ├── 01-requirements.md
    ├── 02-existing-repository-analysis.md
    ├── 03-gap-analysis.md
    ├── architecture/           런타임 경계와 데이터 흐름
    ├── specification/          API·스키마 계약
    ├── decisions/              ADR과 결정 상태
    ├── development/            구조·환경·검증·로드맵
    ├── research/               실험 및 벤치마크 설계
    └── reviews/                교차 검토와 미결 항목
```

## v0.1 구현 시작 시 추가할 구조

`examples/`와 `tests/`를 뺀 나머지는 만들어져 있다.

```text
package.json                    npm workspaces 루트
packages/
├── native/                     C++ 전용. ament 패키지 rois (colcon)
│   ├── package.xml
│   ├── CMakeLists.txt          core와 runtime을 add_subdirectory
│   ├── core/                   rois::core. 값 타입, 큐. rclcpp 없음
│   │   ├── CMakeLists.txt
│   │   ├── include/rois/core/
│   │   └── test/               GoogleTest
│   └── runtime/                rois::runtime. rclcpp, 정적 라이브러리
│       ├── CMakeLists.txt
│       ├── include/rois/runtime/
│       ├── src/
│       └── test/               GoogleTest
└── sdk/                        npm 패키지 @rois/sdk
    ├── CMakeLists.txt          cmake-js, rois.node
    ├── binding/                N-API binding, exports.map
    ├── src/                    TypeScript client와 타입
    └── test/                   Node 단위·통합 시험
examples/
└── node-sdk-poc/               수신한 샘플을 출력하는 스크립트
tests/
└── integration/                ROS publisher → Node 통합 시험과 fixture
```

이름은 다음과 같이 정한다.

| 대상 | 규칙 | 예 |
| --- | --- | --- |
| 폴더 | 제품 이름을 붙이지 않는다. | `packages/native/core` |
| 헤더와 네임스페이스 | `rois/` 아래에 둔다. | `rois/core/...`, `rois::core` |
| CMake target | 안에서는 짧게 쓰고 `rois::`를 붙여 내보낸다. | `core` → `rois::core` |
| ament 패키지 | `rois` 하나다. 패키지 이름에 `/`를 쓸 수 없고, `core` 같은 이름은 다른 패키지와 겹칠 수 있다. | `find_package(rois)` |
| 설치하는 라이브러리 | 겹치지 않게 파일 이름에만 접두사를 붙인다. | `librois_runtime.a` |
| npm 패키지 | `@rois/` 아래에 둔다. | `@rois/sdk` |

`packages/native`와 `packages/sdk`를 나눈 이유는 리플레이, 분석 같은 C++ 프로그램이 Node 없이 `rois::core`와 `rois::runtime`을 쓸 수 있게 하기 위해서다. 첫 수직 경로에서는 큐를 `core`에 둔다. 정규화·다중 소비자 경계는 실제로 필요한 v0.2 이후에 분리를 검토한다. 새 C++ 기능은 `packages/native` 아래에 폴더로 추가한다. colcon은 `package.xml`이 있는 폴더의 안쪽을 더 검색하지 않으므로 그 안에 다른 ament 패키지를 넣지 않는다.

## 버전별 확장

| 첫 도입 | 경로 | 소유 범위 |
| --- | --- | --- |
| v0.2 | `apps/server/`, `packages/contracts/` | NestJS 서버, 생성한 API 타입과 WebSocket 스키마 |
| v0.2+ | `ros/` | 필요한 시점에만 bringup, 메시지, 독립 rosbag2 기록 패키지 추가 |
| v0.3 | `apps/web/`, `packages/native/replay/` 후보, 필요한 `packages/` | React·Vite 웹 앱, MCAP 리플레이 프로세스, 실제로 공유하는 UI 코드. Electron 진입점은 이후 검토 |
| v0.4–v0.5 | `packages/native/` 아래 `analytics/`, `ml/`, `inference/`, `workers/training/`, `experiments/` | 분석·추론, 별도 학습 작업과 재현 가능한 실험 |
| v0.6 | `apps/mcp-server/`, `apps/agent-host/` | MCP 도구와 로컬 모델 세션 |
| v1.0 이전 | `deploy/`, `tests/benchmark/`, `tests/e2e/` | 실행 사용자와 배포 요구가 정해지면 추가 |

기능을 구현할 때 해당 디렉터리를 만든다. 생성물·로그·DB·bag·모델 데이터는 소스 경로와 분리한다. colcon은 `--base-paths packages/native`로 실행한다. `packages/sdk`에는 `COLCON_IGNORE`를 두어 상위 폴더에서 검색해도 빌드 대상이 되지 않게 한다. npm workspaces는 `packages/*`와 `apps/*`를 쓰며, `package.json`이 없는 `packages/native`는 무시한다. 계약 스키마는 `packages/contracts/`에서 버전으로 관리한다. [ADR-011](../decisions/ADR-011-monorepo.md)
