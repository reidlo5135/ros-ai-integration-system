# ROIS AI 협업 가이드

## 프로젝트 방향

ROIS(Robot Observability & Intelligence System)는 기존 ROS 2 로봇 시스템에서 텔레메트리를 수집하고, 기록·재생·분석·예측·진단을 제공하는 관측 및 분석 계층이다. 로봇의 SLAM, Localization, Navigation, Motion Control은 기존 시스템이 담당한다. 초기 AI는 관측, 진단, 보정 제안 역할을 맡으며 실제 로봇 제어값 자동 변경은 초기 범위에서 제외한다.

참고 저장소 분석, 설계 명세, ADR, 검증 계획은 [문서 인덱스](docs/README.md)에서 확인한다.

- Native Core는 ROS 2 Jazzy, `rclcpp`, C++20을 사용한다. v0.1은 ROS Context, Executor, Topic Discovery, Subscriber, Telemetry Queue, C ABI, JNI PoC를 목표로 한다. 완료 기준은 Java 애플리케이션이 ROS 2 Jazzy 텔레메트리를 수신하고 Native SDK를 안정적으로 시작·종료하는 것이다.
- 이후 단계에서는 Spring Boot 기반 API와 REST/WebSocket, SQLite와 rosbag2/MCAP 저장소, React/TypeScript와 Electron 기반 ROIS Studio, C++ 분석·학습·추론, 로컬 LLM과 MCP를 순차적으로 검토한다. 상세 버전, 인터페이스 및 배포 구조는 설계 및 검증 결과를 바탕으로 확정한다.
- ROS 콜백의 수신 처리와 저장·분석 작업을 분리한다. C ABI/JNI 경계에서는 메모리 소유권, 오류 전달, 스레드 및 리소스의 생성·종료를 문서화한다.

## 사용자와 AI의 역할

- 사용자가 핵심 아키텍처 결정을 내리고 C++ Native SDK, JNI, 백엔드, 텔레메트리, 분석 알고리즘, GUI를 직접 개발하는 것을 우선한다.
- AI는 참고 프로젝트 조사, 요구사항·인터페이스 설계, 기술 검토, ADR, 완료 기준 및 검증 계획 작성을 지원한다. 코드 리뷰와 범위가 정해진 구현 지원은 사용자가 요청할 때 진행한다.
- 전체 프로젝트 구현, 대규모 코드나 보일러플레이트 생성, 커밋, 푸시, 원격 저장소 생성에는 사용자 승인이 필요하다. 참고 저장소는 읽기 전용으로 다룬다.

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

검증한 범위와 실행 결과를 구체적으로 적는다. 테스트를 실행하지 않았으면 그 사실과 필요한 경우 이유를 적는다. 성능 목표와 실측 결과는 구분하고, 미측정 값은 목표치 또는 TBD로 명시한다. 문서 본문은 한국어로 작성하고 기술 용어·경로·심볼은 원문을 유지한다.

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
