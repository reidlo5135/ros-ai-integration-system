# 저장소 디렉터리 구조

[문서 홈](../README.md) · [빌드와 개발 환경](build-environment.md) · [로드맵](roadmap.md)

## 현재 트리

```text
ros-rois/
├── AGENTS.md                   AI 협업 및 작업 기록
├── native/
│   └── rois_sdk/               ament 패키지. 사용자가 구현 중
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

```text
native/
├── rois_sdk/                   ament 패키지 rois_sdk
│   ├── package.xml
│   ├── CMakeLists.txt
│   ├── include/rois/           공개 C ABI 헤더
│   ├── src/                    SDK·큐·C ABI, librois_core.so
│   └── test/                   GoogleTest, C ABI smoke
└── rois_jni/                   ament 패키지 rois_jni
    ├── package.xml
    ├── CMakeLists.txt
    └── src/                    JNI 어댑터, librois_jni.so
java/
└── rois-bridge/                Gradle 라이브러리, 패키지 dev.rois.bridge
    └── src/                    JNI 선언, 수명주기 API, decoder, 폴러와 시험
examples/
└── java-sdk-poc/               rois-bridge를 사용하는 수신 PoC
tests/
└── integration/                ROS publisher → JVM 통합 시험과 fixture
```

ament 패키지의 디렉터리 이름은 `package.xml`의 패키지 이름과 같게 한다. 빌드에 필수는 아니지만 ROS 관례와 맞고 찾기 쉽다. 아래 후속 버전의 `native/` 후보 이름도 패키지를 만들 때 이 규칙에 맞춘다.

첫 수직 경로에서는 큐를 `rois_sdk` 내부에 둔다. `telemetry-core`는 정규화·다중 소비자 경계가 실제로 필요한 v0.2 이후에 패키지 분리를 검토한다. 각 ament 패키지에는 독립적인 매니페스트와 의존성을 둔다.

## 버전별 확장

| 첫 도입 | 경로 | 소유 범위 |
| --- | --- | --- |
| v0.2 | `services/api-server/`, `contracts/`, `native/telemetry-core/` 후보 | Spring Boot/Gradle, API·스키마 계약, 수집 파이프라인 |
| v0.2+ | `ros/` | 필요한 시점에만 bringup, 메시지, 독립 rosbag2 기록 패키지 추가 |
| v0.3 | `apps/studio-web/`, `apps/studio-desktop/`, `packages/` | npm workspaces, Web/Electron 진입점, API Client·UI·Canvas·Charts의 실제 공유 코드 |
| v0.4–v0.5 | `native/analytics-core/`, `native/ml-core/`, `native/inference-core/`, `experiments/` | 분석·학습·추론과 재현 가능한 실험 |
| v0.6 | `services/mcp-server/`, `services/agent-host/` | MCP 도구와 로컬 모델 세션 |
| v1.0 이전 | `deploy/`, `tests/benchmark/`, `tests/e2e/` | 실행 사용자와 배포 요구가 정해지면 추가 |

기능을 구현할 때 해당 디렉터리를 만든다. 생성물·로그·DB·bag·모델 데이터는 소스 경로와 분리한다. ROS 패키지 discovery와 JVM/npm의 빌드 진입점은 분리하고, 계약 스키마는 `contracts/`에서 버전으로 관리한다. [ADR-011](../decisions/ADR-011-monorepo.md)
