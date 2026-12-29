# C++·N-API·NestJS 모듈 설계

[문서 홈](../README.md) · [Native SDK·N-API](native-sdk.md) · [백엔드·Studio](backend-studio.md) · [ADR-013](../decisions/ADR-013-napi-nestjs.md)

스택, 계층, 프로세스 경계는 `USER_CONFIRMED`(2026-12-28)다. v0.1의 C++·N-API·TypeScript와 v0.2의 NestJS·SQLite·MCAP·블랙박스 구성은 `IMPLEMENTED`다. [v0.2 검증 결과](../01-requirements.md#v02-구현-검증)

## 전체 구조와 의존 방향

```mermaid
flowchart TB
    Web["apps/web: React, Vite"]
    subgraph Server["Node 프로세스"]
        Nest["apps/server: NestJS"]
        Client["packages/sdk: TypeScript client"]
        Binding["rais.node: N-API binding"]
        Runtime["rais::runtime: rclcpp"]
    end
    Core["rais::core: 값 타입, 큐"]
    Jobs["별도 프로세스: 기록, 리플레이, 학습"]
    Web -->|REST, WebSocket| Nest
    Nest --> Client --> Binding --> Runtime --> Core
    Binding --> Core
    Nest -->|시작, 취소, 상태| Jobs
```

의존은 화살표 방향으로만 향한다. `core`는 rclcpp와 N-API를 모르고, `runtime`은 N-API를 모르며, `packages/sdk`는 NestJS를 모른다. 그래서 큐는 ROS 없이, runtime은 Node 없이, 서버는 애드온 없이 시험할 수 있다.

## C++: `packages/native`

ament 패키지 `rais` 하나에 `core`, `runtime`, `analytics`(v0.4) target을 둔다. 밖에서는 `rais::core`처럼 `rais::`를 붙여 링크한다.

| 구성 요소 | target | 책임 |
| --- | --- | --- |
| 값 타입 | `core` | `OdometrySample`, `TopicInfo`, `SubscriptionSpec`, `Diagnostics` |
| `BoundedQueue` | `core` | 고정 용량, drop-new, 한 번에 모두 꺼내기, 최고 점유와 손실 수 |
| `Runtime` | `runtime` | 상태 전이, Context·Node·Executor와 스레드, 시작·종료 순서 |
| `SubscriptionState` | `runtime` | 구독 ID, 순번, gate, 매칭·QoS 카운터 |
| `RosMapper` | `runtime` | ROS 메시지에서 필요한 값만 복사하고 문자열 길이를 검사 |
| `GridMap` | `analytics` | 점유 격자에서 가장 가까운 장애물까지의 거리와 ray casting |
| `LocalizationTrust` 계산 | `analytics` | 스캔과 지도의 잔차, 주변의 더 나은 pose, pose 점프로 점수·레벨·근거 태그 계산 |

- `core`는 CMake `INTERFACE` target이다. 여기에 rclcpp 헤더를 넣지 않는다. rclcpp와 메시지 패키지의 `find_package`는 `runtime/CMakeLists.txt`에만 둔다.
- `runtime`은 `STATIC`과 `POSITION_INDEPENDENT_CODE`로 빌드해 `rais.node`에 포함한다. rclcpp는 `PRIVATE`으로 링크하고 공개 헤더는 자체 값 타입을 사용한다.
- `analytics`는 `core`와 Eigen만 쓰며 ROS를 모른다. `Runtime`이 스캔·지도·TF를 구독하지 않으므로 아직 실시간 경로에 연결돼 있지 않다.
- 첫 큐는 mutex로 구현한다. lock-free 큐는 측정에서 경합이 확인되면 검토한다.

## N-API와 TypeScript: `packages/sdk`

binding은 변환, 스레드 전달, 오류 변환만 맡는다. 재시도, 채널 합치기, 저장은 넣지 않는다.

- `Runtime`마다 `Napi::ObjectWrap` 객체 하나를 둔다. JS 객체가 C++ 객체를 소유하므로 정수 핸들 표가 필요 없다.
- 샘플은 `BoundedQueue`에 넣고, 대기 중인 호출이 없을 때만 `NonBlockingCall`한다. JS 스레드에서는 lock을 잡고 큐를 통째로 꺼낸 뒤 lock을 놓고 콜백을 부른다. JS 콜백 안에서 구독이 해제되거나 교체될 수 있으므로 샘플마다 현재 구독 ID를 확인한다.
- `NODE_ADDON_API_CPP_EXCEPTIONS_ALL`로 C++ 예외를 JS `Error`로 바꾼다. rclcpp는 `std::runtime_error` 계열을 던진다.
- version script(`exports.map`)로 Node-API 진입점 두 개만 내보낸다. `-fvisibility=hidden`만으로는 rclcpp 헤더가 공개로 지정한 심볼을 숨기지 못한다.
- 빌드는 `cmake-js`가 맡고 `find_package(rais)`로 colcon 설치 결과를 찾는다.
- TypeScript client가 애드온 경로와 타입을 감춘다. 서버는 `.node` 파일을 직접 `require`하지 않는다.

## NestJS: `apps/server` (v0.2)

### 모듈 경계

| 모듈 | 책임 | 사용하는 것 |
| --- | --- | --- |
| `sdk` | `createSdk`를 감싼 주입 가능한 factory. 시험에서는 가짜로 교체 | `@rais/sdk` |
| `robot`, `session` | 연결 프로파일, 프로세스당 활성 세션 하나, SDK 시작·종료 순서 | `sdk`, `storage`, `feature-registry` |
| `telemetry` | 지표 저장과 기간 조회 | `storage` |
| `streaming` | WebSocket gateway, 클라이언트별 속도 제한과 gap 알림 | `session` 이벤트 |
| `recording` | recorder 프로세스, bag 목록과 상태 | `job`, `storage` |
| `blackbox` | Nav2 Abort 시간창 링버퍼, 파라미터 읽기, 스냅숏과 MCAP 참조 | `storage`, `recording`, `nav2_monitor.py` |
| `feature-registry` | 매니페스트 검증과 조회, 세션의 Odometry 지표 매핑에 Feature 제공 | `@rais/contracts` |
| `ops` | Writer batch·이벤트 루프 계측과 제어된 Abort 트리거 | `storage`, `session`, `streaming`, `blackbox` |
| `replay` (v0.3) | replay 프로세스, seek와 재생 속도 | `job`, `recording` |
| `diagnostics` (v0.4) | SLAM 지도와 Abort 원인 분석 요청의 직렬 큐, 리포트와 위험 구역 저장 | `ai-bridge`, `replay`, `blackbox`, `storage` |
| `job` | 자식 프로세스 시작·취소, 종료 코드와 진행률 | `storage` |
| `dataset`, `model` (v0.5) | 데이터셋·학습·모델 버전 | `job`, `storage` |
| `storage` | Node 내장 `node:sqlite`의 `DatabaseSync`, WAL, 번호 있는 마이그레이션, 세션·토픽 복합 FK, 단일 Writer | `node:sqlite` |

`@rais/sdk`를 import하는 모듈은 `sdk`다. 가짜 SDK를 쓴 시험과 실제 애드온을 쓴 시험은 각각의 결과를 기록한다.

### 이벤트 루프와 배압

```mermaid
flowchart LR
    Ex["ROS Executor 스레드"] -->|drop-new| Q["Native 큐"]
    Q --> JS["JS 스레드: 세션이 샘플 수신"]
    JS -->|최신값 유지| WS["클라이언트별 전송"]
    JS -->|용량 제한| W["저장 큐"] --> DB["SQLite batch"]
```

- JS 스레드는 HTTP, WebSocket, 샘플 변환을 함께 처리한다. 한 번에 오래 걸리는 계산을 넣지 않는다.
- 느린 클라이언트는 `bufferedAmount`로 확인해 최신값만 남기고 `gap`을 알린다.
- `nativeDropped`와 `nativeRejected`는 ROS 메시지 단위, `writerDropped`는 지표 행 단위, live `gap`은 클라이언트별 표본 단위다. DDS에서 SDK 콜백까지 도달하지 못한 메시지는 이 카운터의 집계 대상 밖이다.
- map과 point cloud는 채널마다 큐 정책을 정한다. 기본은 최신값 하나만 유지하는 방식이다.
- v0.2의 Writer는 같은 서버 이벤트 루프에서 동기 SQLite 트랜잭션을 실행한다. 기본 batch 크기는 지표 1,000행이고 flush 주기는 100 ms다. `GET /internal/v1/diagnostics`로 batch 시간, 큐, 이벤트 루프 지연을 관측한다.

Track B는 ROS 2 Jazzy와 Node.js 24.19.0의 로컬 호스트에서 RMW와 발행률을 바꿔 조건별로 약 10초를 측정했다. 매칭 뒤 1초 워밍업했고, 새 DB와 실제 MCAP recorder 하나 및 live 클라이언트 3개를 사용했다. AMR 기본 지표 13행과 Feature 지표 4행을 메시지마다 생성했다. batch 최댓값은 서버 프로세스 시작 후 누적이며, 평균과 루프 점유율은 측정 구간의 Writer 카운터 차이로 계산했다. 이벤트 루프 지연은 측정 직전 초기화한 히스토그램 값이다. [진단 통합 시험](../../tests/integration/v0.2/platform.test.mjs)

| RMW | 발행률 | SQLite batch 평균 / 누적 최대 (ms) | Writer 루프 점유 | 루프 지연 p99 / 최대 (ms) |
| --- | ---: | ---: | ---: | ---: |
| CycloneDDS | 200 Hz | 2.410 / 8.591 | 2.289% | 3.599 / 8.792 |
| CycloneDDS | 1,000 Hz | 4.687 / 18.190 | 9.456% | 15.100 / 19.622 |
| Fast DDS | 200 Hz | 2.546 / 10.663 | 2.419% | 4.156 / 10.414 |
| Fast DDS | 1,000 Hz | 4.705 / 17.370 | 9.408% | 13.118 / 25.291 |

네 조건 모두 측정 구간의 Writer batch 실패, Native 유실·거부, Writer 유실과 WS 유실이 0이었다. DB가 커진 상태와 장시간 운영 부하는 후속 측정 범위다. [OI-11](../reviews/open-issues.md#후속-버전-v02--v07--rais-실무-ai-유스케이스)

### 별도 프로세스

| 작업 | 실행 | 종료와 복구 |
| --- | --- | --- |
| 기록 | `ros2 bag record`, MCAP | SIGINT로 끝내고 종료를 기다린 뒤 파일을 확인 |
| 리플레이 | MCAP을 읽어 샘플을 서버로 전달. ROS Domain에 publish하지 않음 | 취소 가능, 결과를 남기지 않음 |
| 학습 | Python 또는 C++ 작업. 입력은 버전이 정해진 데이터셋 | 실패해도 서버와 기록에 영향을 주지 않음 |

작업마다 상태(`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`), PID, 시작·종료 시각, 종료 코드를 저장한다. 서버 재시작 시 레코더 PID와 명령행의 기록 ID를 대조해 고아 프로세스를 종료한다. 닫힌 MCAP을 검증해 `READY` 기록으로 보존하며 강제 종료로 인한 불완전성은 `PARTIAL`로 기록한다. 중단된 세션과 Job은 `FAILED`로 전이한다. [복구 통합 시험](../../tests/integration/v0.2/platform.test.mjs)

### 시작과 종료

`enableShutdownHooks()`를 켜면 NestJS는 아래 순서로 hook을 부른다. NestJS 12.7.6에서 확인했다.

| 순서 | Hook | 할 일 |
| --- | --- | --- |
| 1 | `onModuleDestroy` | 새 세션과 연결을 거부하고 WebSocket을 코드 1001로 닫음 |
| 2 | `beforeApplicationShutdown` | SDK `stop`, recorder 종료, 저장 큐 flush |
| 3 | 프레임워크 | HTTP 서버와 남은 연결을 닫음 |
| 4 | `onApplicationShutdown` | DB 닫기 |

- 같은 단계 안의 모듈 순서에 기대지 않는다. `session`이 2단계의 SDK → recorder → 저장 순서를 직접 호출한다.
- 직접 닫지 않은 WebSocket은 클라이언트에서 코드 1006(비정상 종료)으로 보였다.
- 부팅에 실패하면 `process.exit` 전에 시작된 SDK를 `stop`한다. `NestFactory.create`에는 `abortOnError: false`를 준다.
- SDK가 `FAILED`가 되면 세션을 실패로 바꾸고 원인을 남긴다. 자동 재시작은 v0.2 초기 범위에 넣지 않는다.

## 구현 순서

직접 구현할 순서와 단계별 통과 기준은 [v0.1 실습 가이드](../development/v0.1-implementation-guide.md)에 있다.
