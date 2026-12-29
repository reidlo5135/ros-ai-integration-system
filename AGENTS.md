# RAIS AI 협업 가이드

## 프로젝트 방향

**RAIS(ROS 2 AI Integration System)**는 기존 [ros-with-ai](https://github.com/reidlo5135/ros-with-ai)와 [ros-rcs](https://github.com/reidlo5135/ros-rcs)를 통합·발전시켜, ROS 2 로봇(AGV/AMR/OHT/Fleet/Vehicle)의 **실시간 관측·SCADA 시각화·3D 디지털 트윈(URDF/STEP/SLAM/Gazebo)·실무 AI 진단(SLAM Map 보정 추천, Nav2 Abort 전수 수집/원인 분석/재발 예측, Kinematics별 ROS 2 파라미터 추천, URDF/TF 정합성 검증)·ML/DL/RL·RAG/Agent/MCP ChatBot**을 제공하는 통합 플랫폼이다([ADR-014](docs/decisions/ADR-014-rais-rebrand-and-ai-architecture.md)). 로봇의 SLAM, Localization, Navigation, Motion Control은 기존 시스템이 담당하며, 실제 로봇에는 승인 없는 자동 제어·파라미터 변경을 금지한다(격리된 시뮬레이션 Domain에서는 RL·자동 튜닝 폐루프 실험 허용).

참고 저장소 분석, 설계 명세, ADR, 로드맵, 작업 배치는 [문서 인덱스](docs/README.md)와 [PL 작업 배치표](docs/development/work-allocation.md)에서 확인한다.

- **1계층 Native Core (`packages/native`, `packages/sdk`)**: ROS 2 Jazzy, `rclcpp`, C++20, N-API(`rais.node`), TypeScript client(`@rais/sdk`). v0.1은 `rois`→`rais` 전환 후 ROS Context, Executor, Topic Discovery, Subscriber, Telemetry Queue, N-API 애드온, TypeScript client 완료를 목표로 한다.
- **2계층 Platform & Studio (`apps/server`, `apps/web`, `packages/features`)**: NestJS 서버와 REST/WebSocket, SQLite와 rosbag2/MCAP 저장소, Nav2 Abort 블랙박스 수집, 모듈러 Feature 플러그인(AGV/AMR/OHT/Fleet/Vehicle), React/Vite SCADA + 3D Digital Twin Studio + 리플레이 프로세스.
- **3계층 Python AI Engine & MCP (`services/ai`, `apps/mcp-server`, `apps/agent-host`)**: C++ 실시간 기하/Trust 분석(`packages/native/analytics`)과 분리된 Python AI/ML/DL/RL/RAG/STEP→glTF 엔진, ROS 2 AI MCP Server, Multi-step Agent Host. 기록·리플레이·AI 학습/추론은 서버 이벤트 루프 및 ROS Executor와 별도 프로세스로 격리한다.
- ROS 콜백의 수신 처리와 저장·분석 작업을 분리한다. N-API 경계에서는 메모리 소유권, 오류 전달, 스레드 및 리소스의 생성·종료를 문서화한다.

## 팀 역할과 승인 경계

- **Product Owner / Architect (사용자)**: 최종 방향·우선순위·아키텍처 확정, 커밋·푸시·원격 저장소 생성 승인, 필요 시 핵심 모듈 직접 개발 및 최종 리뷰.
- **PL (Antigravity)**: 프로젝트 전수 파악, 아키텍처·로드맵·ADR·계약 갱신, 충돌 없는 스프린트 작업 배치([PL 작업 배치표](docs/development/work-allocation.md)), 산출물 교차 리뷰 및 미결 항목(OI) 추적.
- **Main Dev (Claude Code)** · **Sub Dev (Codex)**: PL이 배치한 소유 파일 범위와 완료 기준에 따라 구현·검증·인수인계 기록을 수행한다.
- 전체 프로젝트 일괄 구현, 승인 없는 범위 외 대규모 생성, 커밋, 푸시, 원격 저장소 생성에는 사용자 승인이 필요하다. 참고 저장소는 읽기 전용으로 다룬다.

## 작업 시작과 인수인계

1. 작업을 시작하기 전에 이 파일의 최근 기록과 해당 경로의 `AGENTS.md`가 있으면 읽는다. Git 저장소라면 브랜치와 `git status --short`를 확인하고, 관련 문서·소스·테스트와 진행 중인 변경을 살핀다.
2. 변경은 요청 범위에 맞춘다. 다른 작업의 변경을 보존하고, 기존 설계를 바꿀 때는 변경 전후, 이유, 기대 효과, 트레이드오프를 남긴다. 주요 결정은 `docs/decisions/`의 ADR에, 미결 사항은 `docs/reviews/open-issues.md`에 기록한다. 해당 문서가 생기기 전에는 작업 기록에 남긴다.
3. 아키텍처 기준선 작업은 참고 저장소 조사 → 구현 격차 분석 → 설계 검토 → Markdown 작성 → 문서 간 교차 검증 → 사용자 검토 순으로 진행한다. 기존 구현을 판단할 때는 README와 함께 소스, 설정, 빌드 파일, 테스트를 확인하고 근거가 되는 저장소·브랜치 또는 리비전·파일·심볼을 남긴다.
4. 작업을 마치거나 중단할 때 아래 작업 기록을 추가한다. 실제 수행한 범위와 읽거나 변경한 파일, 검증 결과, 후속 작업을 남긴다. 다른 AI의 기록을 보존하고, 기록을 추가하기 직전에 이 파일을 다시 읽어 최신 변경을 반영한다.

참고 저장소는 관측·Localization Trust·학습 파이프라인의 [ros-with-ai](https://github.com/reidlo5135/ros-with-ai), 토픽 수집·SQLite 기록의 [ros-telemetry-server](https://github.com/reidlo5135/ros-telemetry-server), 시각화·세션·MCP 경험의 [ros-rcs](https://github.com/reidlo5135/ros-rcs)다. 이 항목들은 조사 범위로 사용한다.

## 상태와 근거

| 상태 | 의미 |
| --- | --- |
| `PROPOSED` | 검토 중인 제안 |
| `USER_CONFIRMED` | 사용자가 명시적으로 확정한 결정 |
| `VERIFIED` | 근거를 확인한 사실 또는 검토 결과 |
| `UNVERIFIED` | 직접 확인하지 못한 사항 |
| `REQUIRES_VALIDATION` | 확인할 대상과 검증 과제가 정해진 사항 |
| `IMPLEMENTED` | 소스에서 구현을 확인한 범위 |
| `TESTED` | 테스트 실행 결과를 확인한 범위 |
| `DEFERRED` | 후속 단계로 미룬 범위 |
| `SUPERSEDED` | 다른 결정으로 대체되어 더는 따르지 않는 결정 |

검증한 범위와 실행 결과를 구체적으로 적는다. 테스트를 실행하지 않았으면 그 사실과 필요한 경우 이유를 적는다. 성능 목표와 실측 결과는 구분하고, 미측정 값은 목표치 또는 TBD로 명시한다. 문서 본문은 한국어로 작성하고 기술 용어·경로·심볼은 원문을 유지한다.

## 의사결정 변경 이력

이미 확정했던 결정을 바꾼 경우에 최신 항목을 위에 추가한다. 자세한 근거는 ADR에 둔다.

| 날짜 | 변경 전 | 변경 후 | 이유 | 근거 |
| --- | --- | --- | --- | --- |
| 2026-12-29 | 프로젝트명 `ROIS`, 관측 중심 범위, C++ 단독 AI 추론, 사용자 단독 개발 | 프로젝트명 **RAIS (ROS 2 AI Integration System)**(`rais::*`, `rais.node`, `@rais/sdk`), 7대 실무 AI 유스케이스(SLAM 보정, Nav2 Abort 수집·분류·재발 예측, Kinematics별 파라미터 추천, URDF/TF 검증, AGV/AMR/OHT/Fleet/Vehicle Feature Pack, SCADA+3D Digital Twin+MCP ChatBot, RAG/Agent/ML/DL/RL), Python AI 엔진(`services/ai`) 분리, PL(Antigravity)·Main Dev(Claude Code)·Sub Dev(Codex) 협업 체제 | `ros-with-ai`와 `ros-rcs`의 통합 취지를 실무 AI 플랫폼으로 확장하고, 코드량이 작은 지금 `rais` 리브랜딩과 3계층(C++ Native · NestJS/React Studio · Python AI) 경계를 확정하기 위함. | [ADR-014](docs/decisions/ADR-014-rais-rebrand-and-ai-architecture.md) |
| 2026-12-28 | C++ 패키지 `native/rois_sdk`, target `rois_core`·`rois_runtime` | `packages/native`의 ament 패키지 `rois`, target `rois::core`·`rois::runtime`. binding은 `packages/sdk/binding` | SDK가 `native`와 `packages` 두 곳에 있는 것처럼 보였고 접두사가 반복됐다. C++를 Node 없이 쓸 수 있다는 점은 유지한다. | [ADR-011](docs/decisions/ADR-011-monorepo.md) |
| 2026-12-28 | 웹과 Electron을 v0.3에 함께 제공 | React·Vite CSR 웹 앱을 먼저 만들고 Electron은 `DEFERRED` | 서버와 화면을 분리하고 웹에 집중한다. | [ADR-008](docs/decisions/ADR-008-studio.md) |
| 2026-12-28 | Java·Spring Boot 서버, JNI·C ABI 경계, `java/rois-bridge`, `native/rois_jni` | NestJS 서버, N-API 애드온과 TypeScript client(`packages/sdk`) | 사용자가 JNI·Spring Boot를 다른 프로젝트에서 이미 구현했다. 서버와 화면이 타입을 공유하고 Native 경계가 단순해진다. | [ADR-013](docs/decisions/ADR-013-napi-nestjs.md) |
| 2026-12-28 | `Executor::cancel()` 뒤 join | `Context::shutdown()` 뒤 join | `spin()` 전에 호출한 `cancel()`은 효과가 없어 종료가 멈출 수 있다. | [ADR-002](docs/decisions/ADR-002-native-sdk.md) |

백엔드를 정하는 과정에서 Next.js 단독 구성도 검토했다. 스트리밍 중계만 한다면 가능했으나, rosbag2 관리·리플레이·AI 학습이 계획에 들어오면서 작업과 상태를 관리할 서버가 필요해져 채택하지 않았다.

## 작업 기록

날짜는 한국 시간(`Asia/Seoul`) 기준 `YYYY-MM-DD`로 적는다. 같은 날짜에는 기존 날짜 제목 아래에 항목을 추가한다. AI 서비스명에는 실제 작업한 서비스명(예: `Codex`, `Claude Code`, `Antigravity`)을 적는다. 변경 사항이나 미결 사항이 있는 작업은 아래 형식을 사용하고 해당 사항이 있는 하위 항목을 채운다.

```markdown
### [YYYY-MM-DD]

- [AI 서비스] - 작업 범위와 결과 한 줄 요약
  - 확인한 자료와 생성·수정한 파일
  - 주요 발견과 결정 또는 ADR 링크
  - 검증한 내용과 결과
  - 미결 사항과 다음 작업
```

### [2026-12-28]

- [Codex] - ROIS v0.1 설계 프롬프트를 검토하고 `AGENTS.md`에 AI별 작업 기록 및 인수인계 규칙을 정리했다.
  - 확인한 자료는 사용자 제공 설계 프롬프트이며 생성한 파일은 `AGENTS.md`다.
  - 다음 설계 단계에서 참고 저장소 3개의 소스, 빌드 설정, 테스트, 라이선스를 조사한다.

- [Codex] - 참고 저장소 3개의 실제 소스와 테스트를 조사하고 ROIS 설계 기준선 초안을 작성했다.
  - [참고 저장소 분석](docs/02-existing-repository-analysis.md), [Gap Analysis](docs/03-gap-analysis.md), [문서 인덱스](docs/README.md)와 연결된 명세·ADR·로드맵을 생성했다. [디렉터리 구조](docs/development/repository-structure.md)에 현재 문서와 버전별 소스 경로를 기록했다.
  - v0.1에 설정 가능한 typed Odometry 1개와 Java-owned direct buffer polling을 제안했다. SQLite Writer·MCAP Recorder 책임 분리안과 선택 근거는 [설계 검토](docs/reviews/design-review.md)에 있다.
  - Jazzy 환경에서 `ros-with-ai`의 대상 테스트 42개가 통과했다. `ros-rcs`의 웹 빌드는 성공했고 타입 검사는 실패했다. `ros-telemetry-server`는 소스와 설정을 검토했다. 문서 링크, 소스 경로, Mermaid 렌더링을 검증했다.
  - [미결 항목](docs/reviews/open-issues.md)에 대상 토픽 및 QoS, JDK/라이브러리 로딩, 배치 계약, 종료 및 부하 검증을 남겼다.

- [Claude Code] - C++·JNI·Spring Boot 모듈 설계를 구체화하고 인터페이스와 런타임 구조를 검토했다. 소스 코드는 만들지 않았다.
  - `docs/`의 문서 전체와 사용자의 로컬 JNI·Spring Boot 프로젝트 `ros-spring-boot`의 ADR·검증 문서를 읽었다(읽기 전용).
  - [모듈 설계](docs/architecture/module-design.md), [인터페이스·런타임 검토](docs/reviews/runtime-interface-review.md), [v0.1 실습 가이드](docs/development/v0.1-implementation-guide.md)를 생성했다. 문서 인덱스, Native SDK·JNI, Native API, 배치 스키마, 미결 항목, 로드맵에는 링크와 안내만 추가했고 기존 명세 값은 바꾸지 않았다.
  - 임시 시험 코드로 런타임 가정을 확인했다(rclcpp 28.1.23, JDK 21, CycloneDDS·Fast DDS). `spin()` 전에 호출한 `cancel()`은 효과가 없어 기존 stop 순서가 멈출 수 있다. ROS 객체를 소유한 전역 객체가 있으면 stop 없이 JVM이 끝날 때 크래시나 정지가 발생했다. 변경안 RR-01~RR-12를 `PROPOSED`로 기록했다.
  - 문서 상대 링크와 제목 앵커, 새 Mermaid 다이어그램 2개의 렌더링을 확인했다. 임시 시험은 설계 가정 확인용이며 ROIS 구현 시험(T01~T06)과 성능 측정은 실행하지 않았다.
  - 다음 작업은 사용자의 [D-01~D-06 결정](docs/reviews/runtime-interface-review.md#사용자-결정-결과)과 실습 가이드 0~1단계 직접 진행이다. 결정 후 명세와 ADR-004에 반영한다.

- [Claude Code] - 사용자가 진행 중인 실습 1단계의 CMake configure 오류를 진단했다. 사용자 소스는 수정하지 않았다.
  - `native/ros-sdk/CMakeLists.txt`에 `add_library`가 없어 `install(TARGETS rois_sdk)`가 실패했다. 임시 복사본에서 디렉터리 이름을 `rois_sdk`로 맞춰도 같은 오류가 났고, `ros-sdk` 이름 그대로 target을 추가하고 `-Wl --no-undefined`를 빼면 빌드와 설치가 성공했다.
  - [실습 가이드](docs/development/v0.1-implementation-guide.md) 1단계에 디렉터리 이름을 바꾸는 이유, target 선언 순서, 컴파일·링크 옵션 구분을 추가했다.
  - 다음 작업은 사용자의 1단계 완료다. 디렉터리 이름을 패키지 이름과 같게 할지는 사용자가 결정한다.

- [Claude Code] - 사용자 승인에 따라 패키지 디렉터리 이름을 바꾸고 D-01~D-06을 추천안대로 명세와 ADR에 반영했다.
  - `native/ros-sdk`를 `native/rois_sdk`로 옮기고 `.vscode/settings.json`의 `cmake.sourceDirectory`를 맞췄다. 패키지 안의 파일 내용은 바꾸지 않았다. `rois_jni`는 아직 없으므로 문서의 이름만 `native/rois_jni`로 정했다.
  - 주요 변경은 poll의 `timeout_ms`, 레코드 헤더 48 → 56 bytes(`received_mono_ns`), `Context::shutdown()` 기반 종료, JNI 핸들 표, `rois_last_error`, `java/rois-bridge`(`dev.rois.bridge`), 세션당 핸들 하나다. 이유와 트레이드오프는 [검토 결과](docs/reviews/runtime-interface-review.md)와 [ADR-002](docs/decisions/ADR-002-native-sdk.md), [ADR-003](docs/decisions/ADR-003-spring-boot.md), [ADR-004](docs/decisions/ADR-004-native-abi-jni.md), [ADR-011](docs/decisions/ADR-011-monorepo.md)에 있다.
  - 문서 링크와 앵커, 배치 헤더 오프셋, 변경한 시퀀스 다이어그램의 렌더링을 확인했다. ROIS 구현 시험은 실행하지 않았다.
  - `build/`의 CMake 캐시는 옛 경로를 가리킨다. 사용자가 VS Code에서 캐시를 지우고 다시 configure해야 한다. 다음 작업은 실습 1단계의 `add_library` 추가와 심볼 확인이다.

- [Claude Code] - 실습 1단계의 두 번째 CMake 오류를 진단했다. 사용자 소스와 `build/`는 수정하지 않았다.
  - `rois_sdk_core` target에 `rois.h`만 있고 `.cpp`가 없어 CMake가 링커 언어를 정하지 못하고 생성 단계가 실패한다. 캐시 삭제 뒤 옛 `build.ninja`만 남고 `CMakeFiles/rules.ninja`가 다시 만들어지지 않아 ninja 오류가 함께 표시된 것으로 판단했다.
  - 임시 복사본에서 `.cpp` 추가, `SHARED`, 가시성·링크 옵션을 적용하자 빌드와 설치가 성공했고 `nm`에 `rois_abi_version`만 보였다.
  - 다음 작업은 사용자의 `rois.h`와 `.cpp` 작성, target 수정, `nm` 확인이다.

- [Codex] - GitHub 초기 업로드용 `.gitignore`를 구성하고 문서 커밋 범위를 지정했다.
  - `docs/`와 `AGENTS.md`, `.gitignore`를 초기 커밋에 포함한다. 진행 중인 `native/` 소스는 작업 폴더에서 유지한다.
  - ROS 2·CMake·Gradle 빌드, Studio 의존성, 로컬 설정 및 텔레메트리 파일을 무시하도록 설정하고 대표 경로를 `git check-ignore`로 확인했다.

- [Claude Code] - JNI·Spring Boot를 N-API·Next.js로 바꾸는 안을 검토하고 [ADR-013](docs/decisions/ADR-013-napi-nestjs.md)을 `PROPOSED`로 작성했다. 기존 확정 문서와 사용자 소스는 바꾸지 않았다.
  - 사용자가 지정한 로컬 N-API 프로젝트의 SDK·스트림 구조를 읽었다(읽기 전용).
  - 임시 Next.js 16.5.3 앱과 rclcpp 애드온으로 SSE 수신, SIGTERM 종료, HMR을 확인했다. 결과와 한계는 ADR에 있다.
  - 전환 여부는 사용자가 결정한다. 승인되면 관련 ADR, 명세, 로드맵, 실습 가이드를 고친다.

- [Claude Code] - 사용자의 질문에 따라 [ADR-013](docs/decisions/ADR-013-napi-nestjs.md)에 백엔드 프레임워크 없는 구성과 데이터별 전송 방식을 추가했다. 상태는 `PROPOSED`다.
  - 바이너리 스트림의 처리량과 느린 클라이언트 처리는 아직 확인하지 않았다. 전환 여부는 사용자 결정을 기다린다.

- [Claude Code] - 사용자가 rosbag2 관리, 리플레이, AI 학습까지 계획에 포함해 [ADR-013](docs/decisions/ADR-013-napi-nestjs.md)의 제안을 Next.js 단독에서 N-API·NestJS 서버와 React·Vite 웹 앱 분리로 바꿨다. 파일 이름도 `ADR-013-napi-nextjs.md`에서 바꿨다.
  - 기록, 리플레이, 학습은 별도 프로세스로 두고 NestJS는 작업 상태를 관리하는 구성을 제안했다. NestJS 구성은 ROIS에서 아직 시험하지 않았다.
  - 상태는 `PROPOSED`다. 승인되면 관련 ADR, 명세, 로드맵, 실습 가이드를 고친다.

- [Claude Code] - 사용자가 N-API·NestJS·React/Vite를 확정해 전체 문서를 새 스택에 맞췄다. 사용자 소스는 바꾸지 않았다.
  - 다시 쓴 문서는 [모듈 설계](docs/architecture/module-design.md), [Native SDK·N-API](docs/architecture/native-sdk.md)(`native-sdk-jni.md`에서 이름 변경), [SDK API](docs/specification/native-api.md), [샘플 형식](docs/specification/telemetry-schema.md), [실습 가이드](docs/development/v0.1-implementation-guide.md), [ADR-013](docs/decisions/ADR-013-napi-nestjs.md)이다. 개요, 요구사항, 아키텍처, 로드맵, 검증 전략, 빌드 환경, 디렉터리 구조, 미결 항목과 관련 ADR도 고쳤다.
  - ADR-003과 ADR-004는 `SUPERSEDED`로 바꾸고 내용은 보존했다. 이전 검토 중 계속 유효한 항목은 [적용 범위 표](docs/reviews/runtime-interface-review.md#스택-변경-뒤의-적용-범위)에 정리했다.
  - 계획한 구조를 임시 코드로 만들어 빌드, WebSocket 전달, 시작·종료 100회, SIGTERM을 두 RMW에서 확인했다. 결과는 ADR-013에 있다. ROIS 구현 시험(T01~T06)은 실행하지 않았다.
  - 문서 링크와 앵커, Mermaid 렌더링을 확인했다.
  - 다음 작업은 사용자의 실습 1단계다. `rois.h`를 지우고 `rois_core`와 `rois_runtime`으로 나눈다.

- [Claude Code] - 사용자 승인에 따라 C++ 패키지를 `packages/native`로 옮기고 이름에서 `rois_` 접두사를 뺀 구조를 문서에 반영했다.
  - `native/rois_sdk`를 `packages/native`로 옮기고 `.vscode/settings.json`의 `cmake.sourceDirectory`를 맞췄다. 패키지 안의 파일 내용은 바꾸지 않았다.
  - 변경 이유와 대안은 [ADR-011](docs/decisions/ADR-011-monorepo.md), 트리와 이름 규칙은 [디렉터리 구조](docs/development/repository-structure.md)에 있다. 모듈 설계, Native SDK, 배포, 빌드 환경, 실습 가이드, ADR-002, ADR-013의 이름도 고쳤다. 애드온 파일 이름은 `rois.node`로 정했다.
  - 임시 폴더에서 같은 구조의 colcon 빌드, 폴더별 GoogleTest, 다른 CMake 프로젝트의 `find_package(rois)`, npm workspaces를 확인했다. 사용자 소스의 빌드와 ROIS 구현 시험은 실행하지 않았다.
  - 문서 링크와 앵커, Mermaid 렌더링을 확인했다. `build/`의 CMake 캐시는 옛 경로를 가리키므로 사용자가 다시 configure해야 한다.
  - 다음 작업은 사용자의 실습 1단계다. 패키지 이름을 `rois`로 바꾸고 `core`와 `runtime`으로 나눈다.

- [Claude Code] - 사용자가 다른 프로젝트에서 쓰던 VS Code 설정을 ROIS 경로에 맞춰 옮겼다. `packages/native` 소스는 바꾸지 않았다.
  - `.vscode/settings.json`과 `.vscode/extensions.json`, 설정이 참조하는 `.clang-format`, `.prettierrc.json`, `.prettierignore`, `tools/cmake-with-ros.sh`를 만들었다. `.vscode/`는 `.gitignore` 대상이라 로컬에만 있다.
  - clangd의 `--compile-commands-dir`는 뺐다. 경로를 하나만 지정할 수 있어 `packages/native`와 `packages/sdk`를 함께 지원하지 못한다. 빼면 상위 폴더의 `build/`를 자동으로 찾는다.
  - 임시 폴더에서 ROS 환경 없는 셸의 configure와 빌드, 두 위치의 clangd 분석, clang-format과 Prettier 실행을 확인했다. VS Code 화면에서의 동작은 확인하지 않았다.
  - 다음 작업은 사용자의 CMake 캐시 삭제와 실습 1단계다. 새 파일은 아직 커밋하지 않았다.

- [Claude Code] - 사용자의 지적에 따라 rclcpp와 nav_msgs의 `find_package` 위치를 최상위에서 `runtime/CMakeLists.txt`로 바꿔 안내했다. 사용자 소스는 바꾸지 않았다.
  - ROS를 아는 곳을 `runtime`으로 한정하기 위해서다. [실습 가이드](docs/development/v0.1-implementation-guide.md) 1단계와 [모듈 설계](docs/architecture/module-design.md)를 고쳤다.
  - 임시 폴더에서 이 배치의 colcon 빌드, GoogleTest, `find_package(rois)`가 통과했고, `core`가 rclcpp를 링크하면 configure가 실패하는 것을 확인했다.
  - 다음 작업은 사용자의 `runtime` include 경로·링크와 export 설정이다.

- [Claude Code] - 사용자 요청으로 실습 1~2단계의 CMake와 초기 세팅을 마쳤다. 구독, 큐, 수명주기 로직은 넣지 않았다.
  - `packages/native`에 `core`·`runtime` target, export, GoogleTest를, `packages/sdk`에 N-API binding, TypeScript client, Node 시험을 구성했다. 루트 `package.json`, `tsconfig.base.json`, `tools/with-ros.sh`도 추가했다. 함수는 버전과 RMW 이름을 돌려주는 두 개뿐이다.
  - 비어 있던 `runtime/src/string.cpp`는 `environment.cpp`로 바꿨다. `ament_lint_*` 시험 의존성은 `.clang-format`과 규칙이 겹쳐 `ament_cmake_gtest`로 바꿨다.
  - 가이드의 오류를 고쳤다. 애드온에는 `-Wl,--no-undefined`를 쓸 수 없다. `napi_*` 심볼을 Node가 실행 중에 제공하기 때문이다.
  - ROS 환경이 없는 셸에서 `build:sdk`, `test:native`(2개), `test:sdk`(3개)가 통과했고 `test:sdk`는 Fast DDS로도 통과했다. 공개 심볼은 Node-API 진입점 2개다. T01~T06은 아직 없다.
  - 다음 작업은 사용자의 3단계 `Runtime` 수명주기 구현이다. 소스와 설정은 아직 커밋하지 않았다.

- [Claude Code] - 사용자 요청으로 `.vscode/`를 `.gitignore`에서 빼고 저장소에 포함했다.
  - `settings.json`과 `extensions.json`은 `${workspaceFolder}` 기준 경로만 쓰고 개인 경로나 민감한 값이 없음을 확인했다.

- [Claude Code] - VS Code에서 `environment.cpp`의 `rmw/error_handling.h`를 찾지 못하는 표시를 진단했다. 사용자 소스와 `build/`는 바꾸지 않았다.
  - clangd가 읽는 `build/compile_commands.json`이 CMake 정리 전에 만들어져, 지금은 없는 `string.cpp`만 담고 있고 ROS include 경로가 없다. 코드와 CMake 설정의 문제는 아니다.
  - 임시 폴더에서 새로 configure한 결과로 clangd를 실행하자 오류가 4개에서 0개로 줄었다.
  - 다음 작업은 사용자가 VS Code에서 CMake configure를 다시 실행하고 clangd를 재시작하는 것이다.

- [Claude Code] - 사용자가 추가한 `ros_runtime.cpp`의 헤더를 에디터가 찾지 못하는 원인을 확인했다. 사용자 소스는 바꾸지 않았다.
  - include 경로는 이미 소스 폴더의 `runtime/include`를 가리킨다. `#include "ros_runtime.hpp"`에 하위 폴더 `rois/runtime/`이 빠진 것이 원인이며 g++에서도 같은 오류가 난다.
  - `#include "rois/runtime/ros_runtime.hpp"`로 쓰면 g++ 문법 검사가 통과한다. 다음 작업은 사용자의 include 수정과 `RosRuntime` 구현이다.

- [Claude Code] - 사용자가 작성한 3단계 `RosRuntime` 초안을 검토했다. 사용자 소스는 바꾸지 않았다.
  - 빌드와 `start`·`stop` 호출은 되지만 `spin_thread`를 만들지 않아 Executor가 돌지 않는다. T01은 아직 통과하지 않았다. 남은 항목은 스레드 생성과 예외 처리, `Context::shutdown()` 종료, 자원 해제, Domain ID 전달, 시험 작성이다.
  - 임시 코드로 비교했다. `spin()` 직전에 `cancel()`을 한 번 부르는 방식은 첫 회에 멈췄고 `Context::shutdown()`은 100회 통과했으며 스레드 수가 늘지 않았다.
  - `use_sim_time`을 켜면 `/clock`을 구독하고, `/clock`이 없을 때 `node->now()`가 0이다. 32코어에서 실행 중 스레드는 MultiThreaded 44개, SingleThreaded 13개다.

- [Claude Code] - 사용자 요청으로 `runtime_test.cpp`에 3단계 수명주기 시험 4개를 작성했다. C++ 클래스 이름은 사용자가 `Runtime`으로 확정했다. `runtime.hpp`와 `runtime.cpp`는 바꾸지 않았다.
  - 시작·종료 100회와 스레드 수, 중복 stop, 소멸자 종료, Executor의 요청 처리를 시험한다. 한 회가 10초 넘게 멈추면 시험 프로세스를 끝낸다. 시험에서 rclcpp를 쓰므로 `runtime/CMakeLists.txt`의 시험 target에 `rclcpp::rclcpp`를 링크했다.
  - 현재 구현은 `spin_thread`가 없어 `ExecutorHandlesRequests`만 실패하며 의도한 결과다. 임시 복사본에서 `cancel()` 한 번 방식은 반복 시험이 멈춤으로 끝났고, `Context::shutdown()` 방식은 CycloneDDS와 Fast DDS에서 모두 통과했다.
  - 같은 Domain에서 시험을 동시에 여러 개 실행하면 다른 프로세스의 `rois_sdk`가 대신 응답해 잘못 통과할 수 있다.
  - 실패 뒤 다시 만들기와 `FAILED` 전환은 Domain ID 옵션과 상태 조회가 생긴 뒤 추가한다. 다음 작업은 사용자의 스레드 생성과 종료 방식 구현이다.

- [Claude Code] - `runtime_test.cpp`의 `rclcpp/rclcpp.hpp`와 `std::jthread` 편집기 오류를 진단했다. 소스와 `build/`는 바꾸지 않았다.
  - 시험 target에 rclcpp를 링크한 뒤 `build/`를 다시 configure하지 않아 `build/compile_commands.json`에 ROS 경로가 없다. `std::jthread` 오류는 헤더를 찾지 못해 이어서 나온 것이다. 임시 폴더에서 새로 configure하면 코드 오류가 없다.

- [Claude Code] - 사용자가 시험 코드 작성을 맡겨 3단계(T01)의 남은 시험을 작성했다. `Runtime` 구현은 사용자가 계속 맡는다.
  - `runtime_test.cpp`에 중복 `start` 거부를 더하고, 공통 도구를 `test_support.hpp`로 옮겼다. `runtime_state_test.cpp`에는 상태 전이, Domain ID 옵션, 실패 뒤 다시 만들기, 콜백 예외와 예상 밖 종료의 `FAILED` 전환 시험 5개가 있다. 필요한 API가 아직 없어 `runtime/CMakeLists.txt`에서 주석으로 꺼 두었다.
  - 켜는 데 필요한 이름은 [실습 가이드](docs/development/v0.1-implementation-guide.md) 3단계에 적었다. [검증 전략](docs/development/test-strategy.md) T01의 "같은 핸들 재시작"은 [SDK API](docs/specification/native-api.md)와 맞지 않아 새 `Runtime`을 만드는 것으로 고쳤다.
  - 임시 구현에서는 11개가 CycloneDDS와 Fast DDS에서 모두 통과했다. Domain 전달, 예외 처리, `FAILED` 기록, 중복 시작 거부를 각각 뺀 구현은 시험이 실패하거나 프로세스가 비정상 종료했다.
  - 현재 저장소에서는 `ExecutorHandlesRequests`와 `SecondStartIsRejected`가 실패한다. 스레드와 중복 시작 거부가 아직 없기 때문이다. 다음 작업은 사용자의 구현이다.

- [Claude Code] - 사용자의 질문에 따라 `start()`와 `spin()`을 나눌지 검토했다. 소스는 바꾸지 않았다.
  - 공개 함수는 `start()` 하나로 두고, 스레드를 만드는 부분은 private 함수 `spin()`으로 나누도록 추천했다(`PROPOSED`). ROIS는 실행 중에 구독을 추가하므로 준비와 실행 사이에 호출자가 할 일이 없다. 시작 전에 등록할 것이 생기면 공개 `spin()`을 다시 검토한다.

- [Claude Code] - 사용자가 `start()`·`spin()`·`teardown()`으로 나눈 `Runtime` 구현을 검토했다. 사용자 소스는 바꾸지 않았다.
  - Executor가 도는 것은 확인했다(`ExecutorHandlesRequests` 통과). `cancel()`을 한 번만 부르는 `stop()` 때문에 시작 직후 종료하는 시험 3개가 멈추고, 중복 `start()`는 비정상 종료한다.
  - 임시 복사본에서 `stop()`을 `Context::shutdown()` → join → `teardown()`으로 바꾸고 `try` 앞에서 중복 시작을 거부하자 켜져 있는 시험 6개가 두 RMW에서 통과했다. 중복 시작 검사를 `try` 안에 두면 `catch`의 `teardown()`이 실행 중인 Executor를 해제해 비정상 종료한다.
  - 다음 작업은 사용자의 이 두 가지 수정이다.

- [Claude Code] - 사용자의 질문에 따라 `waiters`가 필요한지 검토했다. 소스는 바꾸지 않았다.
  - `stop()`에서 부를 것은 rclcpp의 `Context::shutdown()`이며 `Runtime::shutdown()`을 새로 만들 필요는 없다. `waiters`는 다른 스레드에서 Node를 쓰며 기다리는 함수(예: `wait_until_ready`)가 있을 때 필요하고, v0.1 명세에는 그런 함수가 없다. 추가하게 되면 함께 도입한다.

- [Claude Code] - 사용자가 고친 `Runtime::stop()`을 확인하고 스레드 수 시험을 고쳤다. `runtime.cpp`는 바꾸지 않았다.
  - `Context::shutdown()` 방식으로 바뀌어 종료 시험이 멈추지 않는다. 중복 `start()` 거부가 아직 없어 `SecondStartIsRejected`는 CycloneDDS에서 비정상 종료, Fast DDS에서 멈춤으로 실패한다.
  - `ThreadStartStopRepeat`이 Fast DDS에서 한 번 실패했다. join한 스레드가 `/proc`에 잠깐 남는데 바로 센 시험의 문제였다. 최대 2초 기다려 원래 수로 돌아오는지 보도록 고쳤고, 스레드를 일부러 새게 한 구현은 여전히 실패한다.
  - 임시 복사본에서 `try` 앞에 중복 시작 검사를 넣자 시험 6개가 두 RMW에서 10회 반복 모두 통과했다. 다음 작업은 사용자의 이 검사 추가다.

- [Claude Code] - 사용자 요청으로 `runtime.cpp`에 중복 `start()` 거부를 넣고 쓰지 않는 코드를 정리했다.
  - 이미 시작한 상태에서 `start()`를 부르면 `std::logic_error`를 던진다. `spin_done`, `spin()`의 바깥 `try/catch`, `<chrono>`를 뺐다.
  - 저장소에서 빌드한 뒤 시험 7개가 CycloneDDS에서, runtime 시험 6개가 Fast DDS에서도 통과했다. clang-format 검사도 통과했다.
  - `runtime_state_test.cpp`는 아직 꺼져 있다. 다음 작업은 사용자의 `RuntimeOptions`, `diagnostics()`, `runtime_impl.hpp` 구현이다. 변경은 아직 커밋하지 않았다.

- [Claude Code] - 사용자 승인에 따라 3단계 앞부분(`Runtime` 시작·종료와 시험)을 커밋하고 푸시했다.
  - `runtime_state_test.cpp`는 필요한 API가 생길 때까지 꺼진 상태로 포함했다.

- [Claude Code] - 사용자가 `Impl` 정의를 `src/runtime_impl.hpp`로 옮긴 것을 검토했다. 사용자 소스는 바꾸지 않았다.
  - 빌드와 runtime 시험 6개가 CycloneDDS와 Fast DDS에서 통과했고, `runtime_impl.hpp`는 설치되지 않는다.
  - `Impl`이 `Runtime` 안이 아니라 `rois::runtime` 네임스페이스에 선언됐다. 다른 클래스의 `Impl`과 이름이 겹칠 수 있어 `Runtime::Impl`로 되돌리도록 추천했다. 다음 작업은 이 수정과 `diagnostics()` 구현이다.

- [Claude Code] - 사용자가 `Runtime::Impl`로 되돌린 `runtime_impl.hpp`를 확인했다. 사용자 소스는 바꾸지 않았다.
  - 빌드와 runtime 시험 6개가 CycloneDDS와 Fast DDS에서 통과했다. `runtime_impl.hpp` 20번 줄의 형식 경고 하나만 남았다.
  - 다음 작업은 사용자의 `core/diagnostics.hpp`, `diagnostics()`, `FAILED` 전환 구현이다.

- [Claude Code] - 사용자가 추가한 `Diagnostics` 타입과 `Impl` 멤버를 검토했다. 사용자 소스는 바꾸지 않았다.
  - 타입, 기본값, mutex 배치는 맞다. 빌드와 runtime 시험 6개가 CycloneDDS와 Fast DDS에서 통과했다. `diagnostics()`의 정의와 상태를 바꾸는 코드는 아직 없다.
  - 사용자가 정한 위치 `rois/core/diagnostics/diagnostics.hpp`에 맞춰 `runtime_state_test.cpp`의 include와 [실습 가이드](docs/development/v0.1-implementation-guide.md)를 고쳤다.
  - 다음 작업은 사용자의 `runtime.cpp` 상태 전이 구현이다.

- [Claude Code] - 사용자 요청으로 `Runtime::Impl` 분리와 `Diagnostics` 추가를 커밋했다. 푸시는 하지 않았다.
  - 사용자가 `diagnostics()` 정의를 추가했다. 상태를 바꾸는 코드가 아직 없어 항상 `STOPPED`를 돌려준다. `npm run format:cpp`로 형식을 맞춘 뒤 빌드와 시험 7개가 통과했다.
  - 다음 작업은 3단계의 나머지다. `start`·`stop`·스레드 끝의 상태 전이와 `closing`, `RuntimeOptions`를 구현한 뒤 `runtime_state_test.cpp`를 켠다.

### [2026-12-29]

- [Claude Code] - 사용자의 상태 전이와 `RuntimeOptions` 구현을 검토하고 `runtime_state_test.cpp`를 켰다. `runtime.hpp`와 `runtime.cpp`는 바꾸지 않았다.
  - 현재 구현은 runtime 시험 11개 중 7개가 통과한다. `FAILED`로 바꾸는 코드가 없고, `closing` 값이 반대이며, 상태를 쓸 때 mutex를 잡지 않는다. 생성자가 `options`를 저장하지 않아 Domain ID와 Node 이름이 적용되지 않는다.
  - `RuntimeOptions`는 [SDK API](docs/specification/native-api.md)처럼 공개 멤버를 가진 `struct`로 두도록 추천했다. 지금의 `class`는 멤버가 `private`이고 읽는 함수가 없다. 시험은 두 형태에서 모두 컴파일된다.
  - `stop()` 뒤에도 `last_error`가 남는지 확인하는 시험을 더했다. 임시 복사본에서 위 항목을 고치자 11개가 CycloneDDS와 Fast DDS에서 5회 반복 모두 통과했다.
  - 앞으로 시험 코드는 Claude Code가, 구현은 사용자가 맡는다. 다음 작업은 사용자의 위 항목 수정이다.

- [Claude Code] - 사용자 요청으로 3단계의 남은 `Runtime` 구현을 마쳤다. 3단계(T01)가 끝났다.
  - 사용자가 `closing` 방향, `RuntimeOptions`의 `struct` 전환, `FAILED` 분기를 먼저 고쳤다. 그 위에 상태를 바꾸는 유일한 함수 `Impl::set_state()`(mutex 보호), 예외 원인 저장, 시작 실패 시 `STOPPED`, 옵션 저장과 Domain ID·Node 이름 적용, `shutdown_on_signal = false`를 넣었다.
  - 저장소에서 빌드한 뒤 `test:native`가 통과했다. runtime 시험 11개는 CycloneDDS와 Fast DDS에서 5회 반복 모두 통과했다.
  - [실습 가이드](docs/development/v0.1-implementation-guide.md) 3단계를 완료로 표시했다. 다음 작업은 4단계의 `BoundedQueue`이며 구현은 사용자, 시험은 Claude Code가 맡는다. 변경은 아직 커밋하지 않았다.

- [Antigravity] - PL 역할로 프로젝트 전수조사를 수행하고, 사용자 확정 방향에 따라 **RAIS (ROS 2 AI Integration System)** 리브랜딩·7대 실무 AI 유스케이스·로드맵 대수술 및 개발자 작업 배치를 완료했다. 소스 코드는 수정하지 않았다.
  - 확인한 자료: `AGENTS.md`, `docs/` 주요 설계·ADR·로드맵·검토 문서, `packages/native/` 및 `packages/sdk/` 소스·테스트·CMake·`package.json`, `git status`/`git log`.
  - 생성한 파일: [ADR-014](docs/decisions/ADR-014-rais-rebrand-and-ai-architecture.md), [PL 작업 배치표](docs/development/work-allocation.md).
  - 수정한 파일: `AGENTS.md`, [문서 인덱스](docs/README.md), [프로젝트 개요](docs/00-project-overview.md), [요구사항](docs/01-requirements.md), [시스템 아키텍처](docs/architecture/system-architecture.md), [백엔드·Studio](docs/architecture/backend-studio.md), [AI·분석·MCP](docs/architecture/intelligence-copilot.md), [로드맵](docs/development/roadmap.md), [디렉터리 구조](docs/development/repository-structure.md), [v0.1 구현 가이드](docs/development/v0.1-implementation-guide.md), [미결 항목](docs/reviews/open-issues.md), [ADR 인덱스](docs/decisions/README.md), [ADR-011](docs/decisions/ADR-011-monorepo.md), [ADR-012](docs/decisions/ADR-012-observer-first.md).
  - 주요 결정: ① `ROIS` → `RAIS` 조기 전환(Git 저장소·루트 디렉터리명 `ros-ai-integration-system`, 코드·패키지·네임스페이스 `rais`), ② 7대 실무 AI 유스케이스(UC-1~UC-7)를 v0.2~v0.7 로드맵에 매핑, ③ Python AI 엔진(`services/ai`) 프로세스 분리 및 모듈러 Feature 아키텍처(`packages/features`) 도입, ④ 실로봇 승인 경계 유지 + 격리 시뮬레이션 폐루프 RL 허용, ⑤ Main Dev(Claude Code) 연속 돌파 트랙(Track A)과 Sub Dev(Codex) 병렬 검증 트랙(Track B) 분리.
  - 검증 결과: 전체 Markdown 41개 파일의 상대 링크 및 앵커 정합성 스크립트 검증 완료. 빌드·코드 테스트는 소스 미수정으로 실행하지 않았다.
  - 다음 작업: Main Dev(Claude Code)에게 [PL 작업 배치표](docs/development/work-allocation.md#4-즉시-투입용-작업-지시-브리프)의 **Track A (v0.1 연속 돌파)**를, Sub Dev(Codex)에게 **Track B (TS Client·Fixture·통합 검증)**를 투입한다. GitHub 저장소명 및 로컬 디렉터리명 변경(`ros-ai-integration-system`)은 사용자 확인 하에 적용한다.

- [Claude Code] - Track A(A-0~A-4)를 연속으로 구현해 v0.1 Native Core와 N-API 바인딩을 완성했다. 커밋과 푸시는 하지 않았고 변경은 워킹 트리에 있다.
  - **기반**: 메인 체크아웃(`~/ws/src/ros-rois`)의 `main`은 이 브랜치보다 커밋 하나(`997c3f9`) 앞서 있고, 미커밋 T01 구현도 있다. 사용자가 작성한 이 구현의 `packages/` 부분을 가져와 그 위에서 작업했다. 메인 체크아웃은 바꾸지 않았으며, 그쪽 `AGENTS.md`의 12-28·12-29 기록은 이 브랜치에 없으므로 병합할 때 보존해야 한다.
  - **저장소 이름**: GitHub 저장소를 `ros-ai-integration-system`으로 바꾸고 `origin` URL을 갱신했다. 로컬 루트 디렉터리는 사용자의 미커밋 변경과 이 worktree가 연결돼 있어 옮기지 않았다. 명령은 `mv ~/ws/src/ros-rois ~/ws/src/ros-ai-integration-system && git -C ~/ws/src/ros-ai-integration-system worktree repair`이며 임시 저장소에서 확인했다.
  - **A-0**: 코드, 패키지, 네임스페이스를 `rais`로 바꿨다. `docs/`의 남은 `rois` 표기는 Track B-1 범위라 두었다.
  - **A-1·A-2**: `core`에 `types.hpp`, `diagnostics.hpp`, `bounded_queue.hpp`를, `runtime`에 `ros_mapper`, `subscription_state`, `runtime_impl.hpp`를 두고 `runtime.cpp`에 `list_topics`·`subscribe_odometry`·`unsubscribe`·`on_failure`를 구현했다. 시험은 `bounded_queue_test`, `ros_mapper_test`, `subscription_test`를 추가했고 Node 시험용 `odometry_publisher`(설치하지 않음)를 만들었다. 메인 체크아웃의 `core/diagnostics/diagnostics.hpp`는 작업 지시에 맞춰 `core/diagnostics.hpp`로 옮겼다.
  - **A-3**: `binding/`에 `runtime_wrap`과 `convert`를 추가했다. `packages/sdk/src`에는 최소 연동으로 `types.ts`, `errors.ts`, `sdk.ts`를 만들고 `native.ts`, `index.ts`를 고쳤다. Sub Dev가 이어서 고쳐도 된다.
  - **A-4에서 찾아 고친 결함**:
    - libuv 스레드(`Napi::AsyncWorker`)에서 `Runtime::stop()`을 실행하면 CycloneDDS에서 프로세스가 끝날 때마다 segfault가 났다. CycloneDDS가 호출한 스레드에 TLS destructor를 남기는데 Node가 그 전에 애드온을 내린다. 종료 전용 스레드를 만들고 완료 전에 join한다.
    - `stop` 없이 `process.exit()`를 부르거나 예외로 끝나면 CycloneDDS에서 segfault가 났다. Node가 cleanup hook을 부르지 않는 경로여서 `atexit`에서 Executor를 join한다.
    - 애드온이 `librcl`을 링크하면서 없는 `RMW_IMPLEMENTATION`이 로드 중 프로세스를 abort시켰다. `librcl`이 로드될 때 `exit()`를 부르기 때문이다. client가 먼저 확인해 `NATIVE_LOAD_FAILED`를 던진다.
  - **검증**(CycloneDDS와 Fast DDS 각각): C++ 40개(core 7, runtime 33), Node 24개가 모두 통과했다. `npm run build && npm run test`와 `format:cpp:check`가 통과했고, `nm -D`에는 `napi_register_module_v1`과 `node_api_module_get_api_version_v1`만 보인다. CPU 2개에 부하를 건 상태의 Node 시험도 통과했다.
    - ASan/UBSan: C++ 시험과 애드온을 함께 계측한 `runtime.test.mts` 21개가 두 RMW에서 보고 없이 통과했다. Node 쪽 leak 검사는 껐다.
    - TSan(CycloneDDS만, `setarch -R` 필요): 시험은 모두 통과했다. 보고는 계측되지 않은 `libddsc`·`librclcpp`가 관련된 것뿐이며 오탐으로 판단했다.
  - **명세에 반영할 내용**(Track B-1): 구독의 기본 QoS는 reliable·volatile·depth 10, `queueCapacity` 기본 1024, frame 이름 최대 256 bytes, Domain ID 0~232다. `unsubscribe`는 큐에 남은 샘플을 버린다. `onSample`의 예외는 `uncaughtException`이 되고 다음 샘플은 계속 전달된다. 이 처리는 client가 아니라 binding에 있다. `stop` 전까지 SDK가 이벤트 루프를 유지한다. `SdkDiagnostics` 필드는 `packages/sdk/src/types.ts`에 있다.
  - **알아둘 점**: CycloneDDS는 다른 participant가 있으면 종료에 약 200 ms가 걸린다(plain rclcpp도 같음). Fast DDS는 이미 떠 있는 publisher를 찾는 데 `LOCALHOST` 범위에서 2~3초가 걸렸다. 시험을 동시에 실행할 때는 `RAIS_TEST_DOMAIN_ID`로 Domain을 나눈다.
  - **미결 사항과 다음 작업**: PL 리뷰, 사용자의 커밋 승인과 `main` 병합 순서 결정, 로컬 디렉터리 이름 변경이다. Track B는 명세 정렬, `examples/node-sdk-poc`, R01~R06·OI-01~OI-05 상태 갱신이 남았다. `docs/development/repository-structure.md`의 "전환 직전" 안내도 고쳐야 한다. 처리량과 부하 상태의 지연은 측정하지 않았다(OI-04).

- [Claude Code] - Track A 체크포인트를 현재 워킹 트리에서 다시 실행하고 [PL 보고서](docs/reviews/v0.1-track-a-report.md)를 작성했다. 소스는 바꾸지 않았다.
  - A-0~A-4가 모두 완료 상태이며 구현을 막는 이슈는 없다. `npm run build`, `format:cpp:check`, 두 RMW의 `test:native`(40개)와 `test:sdk`(24개)가 통과했고 `nm -D` 심볼은 2개다.
  - 저장소를 바꾸지 않는 임시 병합으로 `main`과의 충돌 파일을 확인했다. 목록과 추천 순서는 보고서에 있다.
  - 앞 기록의 로컬 디렉터리 이름 변경 명령에 빠진 단계가 있었다. 이동한 뒤 옛 경로를 담은 빌드 결과를 지워야 한다. 전체 명령은 보고서를 따른다.
  - 다음 작업은 PL의 리뷰와 명세 차이 승인, 사용자의 커밋 승인과 병합 순서 결정이다.

- [Claude Code] - 사용자가 로컬 루트 디렉터리를 `~/ws/src/ros-ai-integration-system`으로 옮겼고, 그 뒤 터미널에서 난 `test:sdk` 실패를 고쳤다.
  - 이름 변경과는 무관하다. 터미널에서는 Node 시험 실행기가 자식 프로세스의 색상을 켜서 `console.log(true)`에 색상 코드가 붙는다. 이 브랜치의 `runtime.test.mts`도 2개가 실패했으며, 앞의 24/24는 파이프로 실행한 결과였다.
  - `runtime.test.mts`에서 `FORCE_COLOR=0`을 설정했다. `test:sdk` 24개가 두 RMW에서 터미널과 파이프 조건을 모두 통과했다.
  - 메인 체크아웃의 `addon.test.mts`는 고치지 않았다. 이 브랜치를 병합하면 해결되며 그전에는 `FORCE_COLOR=0 npm run test`로 실행한다.
  - worktree 연결과 새 경로의 CMake 캐시는 정상이다. [PL 보고서](docs/reviews/v0.1-track-a-report.md)도 갱신했다.

- [Claude Code] - PL 리뷰와 사용자 승인에 따라 T01과 Track A를 커밋하고 `main`과 병합했다. 사용자가 병합 뒤 `origin/main` 푸시까지 승인했다.
  - 승인(`USER_CONFIRMED`): `onSample` 예외의 binding 격리와 [PL 보고서](docs/reviews/v0.1-track-a-report.md)의 나머지 9개 항목. 명세 문서에는 Track B에서 반영한다.
  - 커밋: `42b54e0`(메인 체크아웃의 T01), `afdf148`(PL 문서), `4d90b6b`(Native Core), `6e435a7`(N-API, client, 보고서)와 이 기록을 담은 병합 커밋이다.
  - 병합에서 `packages/`는 이 브랜치의 내용을 그대로 썼고 옛 `rois` 헤더 경로를 지웠다. `AGENTS.md`는 양쪽 기록을 모두 남겼다. 실습 가이드의 `diagnostics.hpp` 경로는 실제 위치에 맞췄다.
  - 병합한 트리에서 `npm run build`, `format:cpp:check`, 두 RMW의 `test:native`(40개)와 `test:sdk`(24개)가 통과했고 `nm -D` 심볼은 2개다.
  - 다음 작업은 Sub Dev의 Track B와 PL의 v0.2 Track A 브리프다.

- [Codex] - `main`·`origin/main`과 동일한 `864a56c`에서 v0.1 Track B(B-1~B-3)를 마감했다. 변경은 PL 검토용 워킹 트리에 있으며 커밋·푸시는 하지 않았다.
  - [Track A 보고서](docs/reviews/v0.1-track-a-report.md)와 [작업 배치표](docs/development/work-allocation.md), `packages/sdk/src/{sdk,types,errors}.ts`, `runtime`·binding·통합 시험을 확인했다. [SDK API](docs/specification/native-api.md), [샘플 형식](docs/specification/telemetry-schema.md), [Native SDK](docs/architecture/native-sdk.md), [모듈 설계](docs/architecture/module-design.md), [디렉터리 구조](docs/development/repository-structure.md)의 `rais` 표기와 승인된 10개 계약을 정렬했다. [요구사항](docs/01-requirements.md)에 R01~R06 시험 파일·케이스를 연결했고 [미결 항목](docs/reviews/open-issues.md)의 OI-01~OI-05를 로컬 v0.1 범위에서 `VERIFIED`로 갱신했다.
  - [Node PoC](examples/node-sdk-poc/odometry.mjs)와 [README](examples/node-sdk-poc/README.md)를 추가했다. 기존 `odometry_publisher`를 50 Hz로 붙여 각 RMW에서 SIGINT와 SIGTERM으로 종료했다. 아래는 각 실행의 첫 샘플과 마지막 로그다. 네 실행에서 frame은 `odom`과 `base_link`였으며 PoC와 publisher가 모두 종료 코드 0을 반환했다.

    | RMW / 신호 | 첫 샘플 `sequence`, `position`, `latencyNs` | 마지막 로그 |
    | --- | --- | --- |
    | CycloneDDS / SIGINT | `1`, `(1, NaN, Infinity)`, `259685` | `stopped reason=SIGINT state=STOPPED received=4 rejected=0 dropped=0` |
    | CycloneDDS / SIGTERM | `1`, `(1, NaN, Infinity)`, `135463` | `stopped reason=SIGTERM state=STOPPED received=5 rejected=0 dropped=0` |
    | Fast DDS / SIGINT | `1`, `(10, NaN, Infinity)`, `353500` | `stopped reason=SIGINT state=STOPPED received=4 rejected=0 dropped=0` |
    | Fast DDS / SIGTERM | `1`, `(15, NaN, Infinity)`, `149660` | `stopped reason=SIGTERM state=STOPPED received=4 rejected=0 dropped=0` |

  - `npm run build`, `npm run format:cpp:check`, `node --check`를 통과했다. `RAIS_TEST_DOMAIN_ID=77 RMW_IMPLEMENTATION=rmw_cyclonedds_cpp npm run test`와 `RAIS_TEST_DOMAIN_ID=87 RMW_IMPLEMENTATION=rmw_fastrtps_cpp npm run test`는 각각 C++ 40/40(core 7, runtime 33), Node 24/24 통과다. 추가 확인에서 양 RMW의 `queueCapacity` 기본값·경계값과 `SdkDiagnostics` 필드 11개를 확인했다. `nm -D`에 공개 진입점 두 개가 보였다. sanitizer 결과는 Track A 보고서를 인용했다.
  - [OI-04 기준선](docs/reviews/open-issues.md#oi-04-수신-지연-기준선)은 매칭 뒤 1초 워밍업 후 조건별 10초 측정이다. 50/200 Hz에서 각각 500/2,000개를 수신했다. p50/p95(µs)는 CycloneDDS에서 50 Hz `53.630/122.299`, 200 Hz `32.351/70.963`, Fast DDS에서 50 Hz `80.531/143.928`, 200 Hz `48.560/94.807`이었다. 네 조건에서 큐 `dropped=0`, `rejected=0`, 최고 점유 1이었고 fixture 발행 순번도 연속이었다.
  - `docs/`, `AGENTS.md`, PoC README의 상대 링크와 앵커를 검사했다. 작업 범위 안의 링크는 모두 통과했다. 범위 밖 [v0.1 실습 가이드](docs/development/v0.1-implementation-guide.md)의 기존 링크 한 건은 작업 배치표 2절 앵커에 하이픈 하나가 부족하다. 올바른 대상은 [작업 배치표 2절](docs/development/work-allocation.md#2-v01-연속-작업-배치-track-a--track-b)이다. 실제 로봇의 토픽·QoS, 운영 배포, 지속 부하·다중 토픽 성능은 후속 검증 과제다.

- [Antigravity] - v0.1 Track B PL 리뷰를 통과 처리하고, 남아 있던 실습 가이드 앵커 1건을 수정하며 **v0.2(Platform Backend·SQLite/MCAP·Feature 계약·Nav2 Abort 블랙박스)** 작업 배치를 [PL 작업 배치표](docs/development/work-allocation.md#25-v02-상세-작업-배치--platform-backend-storage-feature-registry--nav2-blackbox-다음-착수)에 추가했다.
  - 리뷰 확인: [Node PoC](examples/node-sdk-poc/odometry.mjs), [SDK API](docs/specification/native-api.md), [요구사항](docs/01-requirements.md), [미결 항목](docs/reviews/open-issues.md) OI-04 지연 기준선(양 RMW 50/200 Hz p95 < 144 µs, `dropped=0`).
  - 수정한 파일: [v0.1 구현 가이드](docs/development/v0.1-implementation-guide.md) (앵커 수정 및 완료 표기), [PL 작업 배치표](docs/development/work-allocation.md) (v0.2 상세 배치 추가), `AGENTS.md`.
  - 다음 작업: 사용자 승인 후 1단계로 Sub Dev(Codex)가 v0.1 Track B 커밋·`main` 반영 및 `@rais/contracts` v0.2 선행 패키지를 작성하고, 2단계로 Main Dev(Claude Code, `apps/server`)와 Sub Dev(Codex, `packages/features`·E2E/장애복구 검증)를 병렬 투입한다.

- [Codex] - v0.1 Track B와 PL 리뷰 후속 변경을 `cd3202b`로 커밋해 `main`에 fast-forward하고 `origin/main`에 푸시했다. 별도 로컬 브랜치 `reidlo5135/v0.2-contracts`에서 v0.2 1단계 계약을 완료했다.
  - [작업 배치표 2.5절](docs/development/work-allocation.md#25-v02-상세-작업-배치--platform-backend-storage-feature-registry--nav2-blackbox-다음-착수), [모듈 설계](docs/architecture/module-design.md), [백엔드·Studio](docs/architecture/backend-studio.md), [서비스 계약](docs/specification/service-contracts.md)을 대조했다. [`@rais/contracts`](packages/contracts/src/index.ts)와 [계약 테스트](packages/contracts/test/contracts.test.mjs)를 추가하고 서비스 계약을 갱신했다. 사용자 승인에 따라 [루트 lockfile](package-lock.json)에 새 workspace와 런타임 검증 의존성 Zod를 등록했다.
  - `REST_ROUTES`는 `/api/v1` 19개 라우트의 DTO와 검증기를 정의한다. 페이지 기본값은 100, 상한은 500이다. `/ws/v1/live`는 연결당 활성 구독 하나와 네 종류 서버 메시지를 정의한다. Unix ns는 signed int64 10진 문자열로 다루며 WS에서 `receivedMonoNs`를 거부한다. SQLite 도메인 모델 8종과 Nav2 Abort 번들·Feature 매니페스트에는 누락 상태, MCAP 참조, 어댑터 ID 연결의 검증 기준을 담았다. [서비스 계약](docs/specification/service-contracts.md)
  - 실제 `main` worktree에서 병합 직후 `RAIS_TEST_DOMAIN_ID=77 RMW_IMPLEMENTATION=rmw_cyclonedds_cpp npm run test`를 실행해 C++ 40/40과 Node 24/24를 확인한 후 푸시했다. 계약 브랜치와 깨끗한 임시 체크아웃에서 `npm run build -w @rais/contracts`와 `npm test -w @rais/contracts`를 실행해 각각 29/29가 통과했다. 임시 체크아웃에서 `npm ci`, Node 24의 ESM/CommonJS 로딩, 두 모듈 방식의 TypeScript 선언 소비를 확인했다. 전체 문서의 상대 링크·앵커 검사도 통과했다.
  - `main`과 `origin/main`은 v0.1 완료 커밋 `cd3202b`를 가리킨다. v0.2 계약은 `reidlo5135/v0.2-contracts`에 로컬로 커밋하고 PL 리뷰 전 원격 반영을 보류했다. 두 2단계 트랙은 이 계약 브랜치를 공통 출발점으로 사용할 수 있다. NestJS API·SQLite FK와 마이그레이션·MCAP 실행·실제 Nav2 트리거는 2단계 구현과 통합 시험에서 확인한다.

- [Claude Code] - v0.2 Track A(`apps/server`, `@rais/server`)를 끝까지 구현했다. 변경은 `reidlo5135/v0.2-contracts`의 워킹 트리에 있으며 커밋·푸시는 하지 않았다.
  - 생성·수정한 파일: `apps/server/**`([README](apps/server/README.md)), [보고서](docs/reviews/v0.2-track-a-report.md), 루트 `package.json`의 `build:server`·`test:server`·`test:server:ros`, 의존성 추가에 따른 `package-lock.json`, 이 기록이다. `packages/**`와 `tests/**`는 바꾸지 않았다.
  - 계약의 19개 경로와 `/ws/v1/live`, 종료 훅 4단계, SQLite 마이그레이션·batch Writer, MCAP recorder와 고아 정리, Abort 블랙박스, Feature 등록을 구현했다. SQLite는 추가 의존성이 없는 Node 내장 `node:sqlite`를 쓴다.
  - **가짜 SDK 시험**: 58/58 통과(`npm run test:server`).
  - **실제 SDK 통합 시험**(`npm run test:server:ros`): CycloneDDS 5/5, Fast DDS 5/5 통과. 가짜 SDK 결과와 합치지 않는다.
  - **MCAP**: 두 RMW에서 `ros2 bag record -s mcap`으로 만든 bag을 `rosbag2_py`로 다시 읽어 메시지 수와 내용을 확인했다. 서버를 SIGKILL한 뒤 남은 recorder도 재시작 때 정리되고 bag이 보존됐다.
  - **종료**: 세션 실행 중 SIGTERM·SIGINT에서 WebSocket 1001, 종료 코드 0, 크래시 없음을 확인했다. RMW마다 9회 더 반복해도 실패가 없었다.
  - 이벤트 루프 영향: 200 Hz Odometry에서 SQLite batch 최대 11.8 ms, 루프 점유 1.9%였다. 1000 Hz에서는 각각 14.7 ms, 7.4%였다. DB가 커진 상태와 장시간 실행은 측정하지 않았다(OI-11).
  - 결정과 발견: 블랙박스 경로는 지시문의 `/blackboxes`가 아니라 계약의 `/blackbox`를 따랐다. `@rais/sdk`가 Odometry만 구독하므로 Nav2 상태와 파라미터는 읽기 전용 보조 프로세스 `apps/server/ros/nav2_monitor.py`가 읽는다. Fast DDS에서 recorder가 SDK보다 늦게 구독하는 경우가 있어 그 시간을 `loss.evidence`에 남긴다.
  - Track B 안내: 제어된 abort 트리거는 `blackbox.controlTrigger: true`에서 `POST /internal/v1/sessions/{sessionId}/nav2-abort`, 지표는 `GET /internal/v1/diagnostics`다. Feature 매니페스트는 설정의 `features`에 JSON 파일이나 `manifest`를 export하는 모듈로 등록한다.
  - 미결 사항: 인증이 없어 기본으로 `127.0.0.1`만 연다. 실제 Nav2와 로봇, 데이터 보존 기간·디스크 한도(OI-06, OI-13)는 확인하지 않았다. 다음 작업은 [PL 확인 항목 7개](docs/reviews/v0.2-track-a-report.md#pl-확인이-필요한-항목)의 검토와 사용자의 커밋 승인, Track B의 E2E 검증이다.

- [Claude Code] - PL 리뷰 통과와 승인에 따라 v0.2 Track A를 `reidlo5135/v0.2-contracts`에 로컬로 커밋했다.
  - 승인(`USER_CONFIRMED`): [보고서](docs/reviews/v0.2-track-a-report.md#pl-확인이-필요한-항목)의 확인 항목 7개 전부.
  - 커밋 직전에 가짜 SDK 시험 58/58을 다시 확인했다. 실제 SDK 시험 뒤로 코드는 바뀌지 않았다.
  - 푸시와 `main` 병합은 Track B 마감과 PL 리뷰 뒤에 v0.2 전체를 한 번에 한다. 다음 작업은 v0.3 배치 대기다.

- [Codex] - `reidlo5135/v0.2-contracts`의 `e99e5af` 위에서 v0.2 Track B를 마감했다. 변경은 PL 검토용 워킹 트리에 있으며 커밋·푸시는 하지 않았다.
  - [Track A 보고서](docs/reviews/v0.2-track-a-report.md), [서버 README](apps/server/README.md), [Feature 계약](packages/contracts/src/features.ts), 서버의 Odometry 지표 변환·블랙박스·Writer·recorder 종료 경계를 확인했다. [AMR](packages/features/amr/manifest.json), [Ackermann](packages/features/vehicle-ackermann/manifest.json), [통합 시험](tests/integration/v0.2/platform.test.mjs)을 추가했다. 루트 `package.json`과 `package-lock.json`에는 두 Feature workspace와 시험 진입점을 등록했다. [서비스 계약](docs/specification/service-contracts.md), [R07·R08](docs/01-requirements.md#v02-구현-검증), [미결 항목](docs/reviews/open-issues.md), [모듈 설계](docs/architecture/module-design.md)를 실제 구현과 결과에 맞췄다.
  - 깨끗한 체크아웃에서 `npm ci` 및 `npm run test:features`를 실행했다. AMR 3/3, Ackermann 3/3이 통과했다. Module `manifest`와 JSON은 동일 스키마를 사용한다. 예제 Localization 임계치는 Odometry 위치 경계이며 Nav2 Abort는 별도 블랙박스 규칙으로 등록했다. 현재 서버에서 알람은 메타데이터로 조회된다.
  - 실제 SDK·서버·두 Feature Pack을 등록한 통합 시험은 CycloneDDS(Domain 109) 7/7, Fast DDS(Domain 119) 7/7이 통과했다. 두 팩의 Odometry 지표를 WS와 SQLite에서 대조했고, 동시 세션 409, SIGTERM 시 WS 1001, MCAP 재읽기, 제어된 Abort 전후 스냅숏과 목록·상세 일치, 서버 SIGKILL 뒤 `FAILED` 세션과 고아 recorder의 정리, SQLite 잠금 해제 뒤 batch 재시도를 확인했다. 가짜 SDK 서버 회귀 시험 58/58과 계약 시험 29/29도 통과했다.
  - `GET /internal/v1/diagnostics`로 실제 recorder와 live 클라이언트 3개를 붙인 새 DB에서 약 10초씩 측정했다. 각 조건에서 batch 실패, Native 유실·거부, Writer 유실과 WS 유실은 0이었다. batch 최대는 서버 시작 이후 누적 값이며 평균·점유율·루프 지연은 측정 구간 값이다. [측정 방법](docs/architecture/module-design.md#이벤트-루프와-배압)

    | RMW / 발행률 | SDK 수신 / SQLite 기록 행 | batch 평균 / 누적 최대(ms) | Writer 루프 점유 | 루프 지연 p99 / 최대(ms) |
    | --- | ---: | ---: | ---: | ---: |
    | CycloneDDS / 200 Hz | 2,000 / 33,915 | 2.410 / 8.591 | 2.289% | 3.599 / 8.792 |
    | CycloneDDS / 1,000 Hz | 10,013 / 170,629 | 4.687 / 18.190 | 9.456% | 15.100 / 19.622 |
    | Fast DDS / 200 Hz | 2,000 / 33,932 | 2.546 / 10.663 | 2.419% | 4.156 / 10.414 |
    | Fast DDS / 1,000 Hz | 10,002 / 169,592 | 4.705 / 17.370 | 9.408% | 13.118 / 25.291 |

  - `docs/`와 `AGENTS.md`의 상대 링크·앵커 오류는 0건이다. 실제 Nav2·로봇, 인증·운영 권한, WAL 백업 정책, 장시간 DB 성장과 조회 비용은 검증 범위 밖이다. retention과 디스크 한도는 미구현이다. `nav2_monitor.py`는 Native SDK가 Nav2 상태 토픽과 파라미터 읽기를 지원할 때 SDK 통합 후보로 남겼다. [미결 항목](docs/reviews/open-issues.md)

- [Antigravity] - v0.2 Track B PL 리뷰를 통과 처리하고(v0.2 R07·R08 검증 종결), **v0.3(RAIS Studio: SCADA + 3D Digital Twin + 읽기 전용 Replay + STEP→glTF + URDF/TF 검증)** 작업 배치를 [PL 작업 배치표](docs/development/work-allocation.md#26-v03-상세-작업-배치--rais-studio-scada--3d-digital-twin-replay--urdftf-검증-다음-착수)에 추가했다.
  - 리뷰 확인: `@rais/feature-amr`·`@rais/feature-vehicle-ackermann`(각 3/3), 실제 서버·SDK 통합 시험 양 RMW 각 7/7, 200/1000 Hz SQLite·루프 지연 실측(손실 0), R07·R08 및 OI-06·11·13 갱신.
  - 다음 작업: 사용자 승인 후 1단계로 Sub Dev(Codex)가 v0.2 Track B 커밋·`main` 병합·푸시 후 `reidlo5135/v0.3-studio` 브랜치에서 `@rais/contracts` v0.3 계약을 선행 작성하고, 2단계로 Main Dev(Claude Code: `apps/server`+`apps/web`)와 Sub Dev(Codex: `services/ai`+`tests/integration/v0.3`)를 완전 병렬 투입한다.

- [Codex] - v0.2 Track B와 PL 작업 배치 변경을 `b22b126`으로 커밋해 `main`에 fast-forward하고 `origin/main`에 푸시했다. 이 커밋에서 `reidlo5135/v0.3-studio`를 분기해 v0.3 1단계 공유 계약을 작성했다.
  - [작업 배치표 2.6절](docs/development/work-allocation.md#26-v03-상세-작업-배치--rais-studio-scada--3d-digital-twin-replay--urdftf-검증-다음-착수), [백엔드·Studio](docs/architecture/backend-studio.md), [AI 엔진](docs/architecture/intelligence-copilot.md), [서비스 계약](docs/specification/service-contracts.md)을 대조했다. `packages/contracts`에 읽기 전용 Replay REST·WS, multipart Asset과 바이너리 응답, STEP→glTF Job 결과 연결, URDF/TF 리포트, `services/ai` 내부 HTTP 3개 경로의 타입과 Zod 스키마를 추가했다. [계약 진입점](packages/contracts/src/index.ts) · [Studio 단위 시험](packages/contracts/test/studio.test.mjs)
  - 기존 v0.2 서버는 `REST_ROUTES`의 19개 경로를 그대로 사용한다. `STUDIO_REST_ROUTES`는 기존 경로와 신규 14개를 함께 제공한다. Replay는 기록 시각과 seek epoch를 사용하며, Python CAD 변환에는 공유 staging 키, URDF/TF 검증에는 해석한 XML과 관측 데이터를 전달한다. [v0.3 계약](docs/specification/service-contracts.md#v03-replay)
  - `npm run build -w @rais/contracts`, `npm test -w @rais/contracts` 52/52, `npm run test:server` 58/58 통과. 전체 `docs/`와 `AGENTS.md` 상대 링크·앵커 오류는 0건이다.
  - `main`과 `origin/main`은 v0.2 종료 커밋 `b22b126`이다. v0.3 계약은 `reidlo5135/v0.3-studio`에 로컬 커밋하고 푸시는 보류했다. 2단계에서 Studio·서버와 Python HTTP 서비스가 이 계약을 사용하며, 실제 MCAP 재생·운영 ROS Domain 무발행·STEP 변환·URDF/TF 엔진은 통합 시험에서 검증한다.

- [Claude Code] - v0.3 Track A(`apps/server` 확장, `apps/web` 신규)를 끝까지 구현했다. 변경은 `reidlo5135/v0.3-studio`의 워킹 트리에 있으며 커밋·푸시는 하지 않았다.
  - 생성·수정한 파일: `apps/server/**`([README](apps/server/README.md)), `apps/web/**`([README](apps/web/README.md)), [보고서](docs/reviews/v0.3-track-a-report.md), 루트 `package.json`의 `build:web`·`test:web`, `package-lock.json`, 이 기록이다. `packages/**`, `services/ai/**`, `tests/integration/**`는 바꾸지 않았다.
  - 서버에 `replay`, `asset`, `ai-bridge`와 SQLite 마이그레이션 2번을 추가해 계약의 33개 경로와 `/ws/v1/replay`를 제공한다. Studio는 SCADA 대시보드, 3D/2D 뷰어(URDF·glTF·SLAM Map·SDF), 재생 타임라인, 블랙박스, URDF/TF 패널과 이슈 강조를 제공한다.
  - **가짜 구성 요소 시험**: 서버 99/99, Studio 66/66. `vite build`는 성공했고 JS는 gzip 기준 약 364 kB다.
  - **실제 ROS 시험**: `test:server:ros`가 CycloneDDS 11/11, Fast DDS 11/11 통과했다. 가짜 구성 요소 시험과 합치지 않는다.
  - **Replay 비발행**: 두 RMW에서 관찰 노드가 Live의 노드와 메시지는 봤고, 재생 중에는 노드·publisher·메시지가 모두 0이었다. 재생 중 UDP 소켓은 0개, bag의 SHA-256은 그대로였다.
  - **회귀와 통합**: contracts 52/52, Feature Pack 각 3/3, v0.2 통합 시험 두 RMW 각 7/7, 현재 트리의 Track B v0.3 통합 시험 두 RMW 각 2/2가 통과했다.
  - **브라우저**: headless Chrome에서 실제 서버·AI 엔진과 연결해 업로드, STEP 변환, 재생, 검증, 강조를 확인했다. 정지 상태에서는 다시 그리지 않고, 모델을 12번 켜고 꺼도 GPU 자원이 늘지 않았다.
  - Track B 주의: 두 서비스가 같은 `RAIS_AI_STAGING_DIR`을 써야 하고 서버가 `job-*` 폴더를 지운다. `ENDED`에서 `play`는 409, 느린 Replay 클라이언트는 1013이다. 나머지는 [연동 주의사항](docs/reviews/v0.3-track-a-report.md#track-b-연동-주의사항)에 있다.
  - 미결 사항: Live 계약에 TF와 `topicId` 조회가 없고, STEP 크기 한도가 서버(256 MiB)와 AI 엔진(32 MiB)에서 다르다. 인증이 없으며 실제 로봇, 긴 기록, 큰 모델은 확인하지 않았다. 다음 작업은 [PL 확인 항목 6개](docs/reviews/v0.3-track-a-report.md#pl-확인이-필요한-항목)의 검토와 사용자의 커밋 승인이다.

- [Antigravity] - v0.3 Track A 및 Codex가 한도 도달 직전까지 구현한 Track B(`services/ai`, `tests/integration/v0.3`, R09·R10·OI-08·12·14)를 교차 리뷰하고 통과 처리했다. **v0.4(Practical Robotics Diagnostics: UC-1 SLAM 보정 & UC-2 Nav2 Abort 원인 분석)** 작업 배치를 [PL 작업 배치표](docs/development/work-allocation.md#27-v04-상세-작업-배치--practical-robotics-diagnostics-uc-1-slam-보정--uc-2-nav2-abort-원인-분석)에 추가했다.
  - 확인 결과: Track A(서버 99/99, Studio 66/66, ROS+MCAP 양 RMW 각 11/11, Replay ROS publish 0, headless Chrome E2E·GPU 누수 0) + Track B(`services/ai` pytest 24 passed / 4 OCP-venv skipped, v0.3 통합 양 RMW 2/2, AI 계약 1/1, Studio Asset 3/3, R09·R10·OI-08·12·14 갱신 완료, 49개 Markdown·468개 링크 오류 0건).
  - PL 판정 6건: ① Live TF는 v0.4+ 이월, ② 세션 응답 `topics[]` 추가는 v0.4 계약에 반영, ③ URDF 메시 glTF/상자 fallback 유지, ④ STEP 업로드 상한은 서버에서 AI 엔진과 동일하게 32 MiB로 조기 차단, ⑤ 로컬 전용 무인증 유지, ⑥ Replay `ENDED`→`play` 409 명세 반영.
  - 다음 작업: Codex 한도 제한에 따라 Main Dev(Claude Code)가 v0.3 잔여 정리(STEP 32 MiB 정렬·`ENDED` 409 명세 반영·분할 커밋·`main` 병합·푸시)를 마무리한 뒤, 바로 `reidlo5135/v0.4-diagnostics`에서 v0.4 Track A를 연속 착수한다. Codex는 한도 복구 시 v0.4 Track B(정량 평가·오탐 벤치마크·문서 마감)로 투입한다.

- [Claude Code] - PL 판정을 반영해 v0.3을 마감하고 `main`에 병합했다. Codex의 한도 제한에 따라 Track B 산출물도 함께 커밋했다.
  - 서버는 32 MiB(`assets.maxStepBytes`)를 넘는 STEP 업로드를 400 `INVALID_ARGUMENT`로 거부한다. [서비스 계약](docs/specification/service-contracts.md)에 STEP 한도와 `ENDED`에서 `play`의 409를 적었다.
  - 커밋은 둘로 나눴다. Codex가 작성한 `services/ai`, `tests/integration/v0.3`, R09·R10, OI 갱신이 첫 번째이고 Track A와 PL 마감이 두 번째다. 사용자가 병합과 `origin/main` 푸시를 승인했다.
  - 커밋 전에 서버 100/100, Studio 66/66, `services/ai` pytest 28/28(CAD 포함), v0.3 통합 시험 두 RMW 각 2/2, 문서 링크 오류 0건을 확인했다.
  - 다음 작업은 `reidlo5135/v0.4-diagnostics`의 v0.4 Track A다.

- [Claude Code] - v0.4 Track A(SLAM 지도 결함과 Nav2 Abort 원인 진단)를 계약부터 Studio까지 구현했다. 변경은 `reidlo5135/v0.4-diagnostics`의 워킹 트리에 있으며 커밋·푸시는 하지 않았다.
  - 앞 기록의 v0.3은 `456cd99`로 `main`과 `origin/main`에 반영했다. v0.4는 이 커밋에서 분기했다.
  - 생성·수정한 파일: `packages/contracts`(`diagnostics.ts`, 세션 상세의 `topics[]`), `packages/native/analytics`, `services/ai/rais_ai/diagnostics`와 `services/ai/training`, `apps/server/src/diagnostics`와 `ros/bag_diagnostics.py`, `apps/web`의 "AI 진단" 탭, [서비스 계약](docs/specification/service-contracts.md#v04-진단), 각 README, [보고서](docs/reviews/v0.4-track-a-report.md)다. Codex가 만든 계약 시험과 `services/ai` 파일 일부도 새 계약에 맞췄다.
  - **ROS 시험**(CycloneDDS와 Fast DDS 각각): C++ 63/63, SDK 24/24, 서버 15/15(실제 MCAP과 AI 엔진을 거친 진단 포함), v0.2 통합 7/7, v0.3 통합 2/2.
  - **ROS가 필요 없는 시험**: contracts 59/59, 서버 113/113, Studio 74/74, pytest 84/84(CAD 포함), Feature Pack 각 3/3. headless Chrome에서 실제 구성으로 지도 검사, 원인 분석, 위험 구역, Replay 겹쳐 보기를 확인했다.
  - **오탐과 정확도는 모두 합성 데이터 기준이다.** 정상 지도 오탐 5/200, 결함 검출 37~40/40. Abort 원인은 정확도 88.6%, 확정한 것의 정밀도 96.0%(규칙만 쓰면 87.0%와 93.6%)이며 7.7%는 원인을 확정하지 않는다. 다섯 원인이 아닌 Abort의 6.0%에 잘못된 원인을 붙였다.
  - 파라미터 변경은 추천만 하며 로봇에 적용하는 경로는 없다. 자료가 없으면 `NO_DATA`와 이유를 남긴다.
  - 알아둘 점: `services/ai`에 NumPy, `packages/native`에 Eigen이 필요하다. C++ 빌드 형식을 지정하지 않으면 이제 `RelWithDebInfo`다. 진단하려면 `/tf`, `/tf_static`, `/scan`, `/cmd_vel`, local costmap을 함께 기록해야 한다.
  - 미결 사항: Localization Trust는 라이브러리와 DTO까지이며 `Runtime` 구독과 N-API에 연결되지 않았다. 실제 로봇과 실제 Nav2 자료로는 확인하지 않았다. 다음 작업은 [PL 확인 항목 7개](docs/reviews/v0.4-track-a-report.md#pl-확인이-필요한-항목)의 검토, 사용자의 커밋 승인, Track B의 `tests/integration/v0.4/` 평가와 R11·R12, OI-09·OI-15 갱신이다.

- [Claude Code] - PO(사용자)의 지시로, 한도가 소진된 Codex 대신 v0.4 Track B(정량 평가, 오탐 벤치마크, 문서 마감)를 수행했다. 변경은 `reidlo5135/v0.4-diagnostics`의 워킹 트리에 있으며 커밋·푸시는 하지 않았다.
  - 생성·수정한 파일: [`tests/integration/v0.4/`](tests/integration/v0.4/), [진단 평가](docs/research/experiment-benchmark.md#v04-진단-평가), [R11·R12](docs/01-requirements.md#v04-track-b-검증), [OI-09·OI-15](docs/reviews/open-issues.md), 이 기록이다. `packages/`, `services/ai/`, `apps/`는 바꾸지 않았다.
  - **시험**: CycloneDDS(Domain 175) 14/14, Fast DDS(Domain 176) 14/14. 실제 recorder, MCAP, `@rais/server`, `services/ai`를 거친 E2E를 포함한다. 엔진을 일부러 망가뜨린 6가지 경우를 시험이 모두 잡았다.
  - **UC-1(합성)**: 정상 지도 오탐 2/160. 검출은 `DRIFT` 80/80, `GHOST_OBSTACLE` 77/80, `DOUBLE_WALL` 78/80, `CORRIDOR_SKEW` 62/80이다.
  - **UC-2(합성)**: 새 주행 시뮬레이션에서 정확도 90.6%, 정밀도 97.4%. 학습 생성기의 새 seed에서 88.8%, 97.2%다.
  - **Localization Trust**: 규칙 기준선과 스캔 1,200개의 판정이 모두 같고 잔차 차이는 0.0004 m 이하다.
  - **발견한 엔진 문제**(고치지 않고 [DX-1~DX-6](docs/research/experiment-benchmark.md#발견한-문제)으로 보고): ① 위치 이탈 100건 중 12건을 costmap 문제로 분류하고 inflation을 줄이라고 추천한다. ② pose 잡음이 두 배면 정상 지도의 오탐이 39/80으로 는다. ③ 기울어진 복도의 22.5%를 놓친다. Track A 보고서의 "3.5~11.5° 모두 검출"은 잡음이 없는 지도의 결과였다. ④ 헛도는 바퀴 25건 중 14건을 놓친다.
  - 한계: 실제 로봇과 실제 Nav2의 자료는 없다. 엔진과 평가를 모두 Claude Code가 만들었으므로 독립된 평가가 아니다. 추천한 파라미터의 효과도 확인하지 않았다.
  - 다음 작업: PL의 Track A·B 리뷰와 DX-1~DX-4의 처리 시점 결정(DX-1은 커밋 전 수정을 추천), 사용자의 커밋 승인이다. 루트 `package.json`은 범위 밖이라 `test:integration:v0.4` script를 넣지 않았다.

- [Antigravity] - v0.4 Track A·Track B PL 교차 리뷰를 완료하고, **DX-1 안전 결함 커밋 전 필수 수정** 및 PL 확인 항목 7건 판정, **v0.5(ML/DL/RL Workbench)** 작업 배치를 [PL 작업 배치표](docs/development/work-allocation.md#28-v05-상세-작업-배치--ml--dl--rl-workbench-위험-예측--파라미터-추천--sim-only-rl)에 추가했다.
  - 리뷰 확인: Track A(C++ 63/63, SDK 24/24, 서버 가짜 113/113·ROS 양 RMW 15/15, Studio 74/74, pytest 84/84, contracts 59/59, Trust p95 3.2 ms·기준선 1,200/1,200 일치) + Track B(양 RMW 14/14, 변이 6종 검출, 안전 결함 DX-1 및 DX-2~DX-6 도출).
  - PL 판정: **DX-1(위치 이탈 시 `inflation_radius` 축소 추천)은 `main` 병합 전 즉시 수정 + 회귀 시험 필수**. DX-2~DX-4는 v0.5 초반 개선, Track A 확인 7건(Live Trust·사람 확정 라벨·위험 구역 `mapAssetId` 분리는 v0.5 반영, NumPy/Eigen/`RelWithDebInfo`/동기 API 120s는 v0.4 승인) 확정, 루트 `package.json`에 `test:integration:v0.4` 추가 승인.
  - 다음 작업: Main Dev(Claude Code)가 Phase 1(DX-1 수정·재검증·분할 커밋·`main` 병합·푸시) 완료 후 Phase 2(`reidlo5135/v0.5-ml-workbench` v0.5 연속 돌파)를 진행하고, Codex 한도 복구 시 v0.5 Track B(재현성·경합·E2E 평가 마감)를 투입한다.

- [Claude Code] - PL 판정에 따라 DX-1 안전 결함을 고치고 v0.4를 커밋해 `main`에 병합했다. 사용자가 병합과 `origin/main` 푸시를 승인했다.
  - `abort-rules/1.1.0`: 위치 근거가 기준을 넘으면 `COSTMAP_INFLATION`을 원인으로 세지 않는다. 기준의 절반만 넘어도 확정하지 않는다. 모든 추천은 마지막에 [`safety.py`](services/ai/rais_ai/diagnostics/safety.py)를 거쳐, 위치가 확실하지 않거나 기록되지 않은 로봇에는 `inflation_radius` 축소와 `cost_scaling_factor` 증가를 내보내지 않는다.
  - **결과(합성)**: 위치 이탈 200건의 오분류가 17건에서 0건, 위험한 추천도 0건이 됐다. 정확도는 `drive` 92.6%, `holdout` 86.6%다. 대가로 `holdout`의 `COSTMAP_INFLATION` 재현율이 98%에서 84%로 내려갔다. [진단 평가](docs/research/experiment-benchmark.md#발견한-문제)
  - 검증: v0.4 통합 시험 두 RMW 각 15/15, pytest 95/95(CAD 포함), 서버 113/113, Studio 74/74, contracts 59/59, 문서 링크 오류 0건이다. 루트 `package.json`에 `test:integration:v0.4`를 추가했다.
  - 다음 작업은 `reidlo5135/v0.5-ml-workbench`의 v0.5 Track A다.
