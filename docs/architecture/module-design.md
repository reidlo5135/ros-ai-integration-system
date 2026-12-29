# C++·N-API·NestJS 모듈 설계

[문서 홈](../README.md) · [Native SDK·N-API](native-sdk.md) · [백엔드·Studio](backend-studio.md) · [ADR-013](../decisions/ADR-013-napi-nestjs.md)

스택, 계층, 프로세스 경계는 `USER_CONFIRMED`(2026-12-28)다. v0.1의 C++·N-API·TypeScript 구성은 `IMPLEMENTED`이며 v0.2 NestJS 모듈은 `PROPOSED`다.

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

ament 패키지 `rais` 하나에 `core`와 `runtime` target을 둔다. 밖에서는 `rais::core`, `rais::runtime`으로 링크한다.

| 구성 요소 | target | 책임 |
| --- | --- | --- |
| 값 타입 | `core` | `OdometrySample`, `TopicInfo`, `SubscriptionSpec`, `Diagnostics` |
| `BoundedQueue` | `core` | 고정 용량, drop-new, 한 번에 모두 꺼내기, 최고 점유와 손실 수 |
| `Runtime` | `runtime` | 상태 전이, Context·Node·Executor와 스레드, 시작·종료 순서 |
| `SubscriptionState` | `runtime` | 구독 ID, 순번, gate, 매칭·QoS 카운터 |
| `RosMapper` | `runtime` | ROS 메시지에서 필요한 값만 복사하고 문자열 길이를 검사 |

- `core`는 CMake `INTERFACE` target이다. 여기에 rclcpp 헤더를 넣지 않는다. rclcpp와 메시지 패키지의 `find_package`는 `runtime/CMakeLists.txt`에만 둔다.
- `runtime`은 `STATIC`과 `POSITION_INDEPENDENT_CODE`로 빌드해 `rais.node`에 포함한다. rclcpp는 `PRIVATE`으로 링크하고 공개 헤더는 자체 값 타입을 사용한다.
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
| `session` | 세션 상태, 세션마다 SDK 하나, 시작·종료 순서 | `sdk`, `storage` |
| `telemetry` | 지표 저장과 기간 조회 | `storage` |
| `streaming` | WebSocket gateway, 클라이언트별 속도 제한과 gap 알림 | `session` 이벤트 |
| `recording` | recorder 프로세스, bag 목록과 상태 | `job`, `storage` |
| `replay` (v0.3) | replay 프로세스, seek와 재생 속도 | `job`, `recording` |
| `job` | 자식 프로세스 시작·취소, 종료 코드와 진행률 | `storage` |
| `dataset`, `model` (v0.5) | 데이터셋·학습·모델 버전 | `job`, `storage` |
| `storage` | SQLite 연결, 마이그레이션, 단일 Writer | SQLite |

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
- 손실은 DDS, Native 큐, 저장 큐, 클라이언트 전송 네 곳에서 따로 센다. 합치면 원인을 찾을 수 없다.
- map과 point cloud는 채널마다 큐 정책을 정한다. 기본은 최신값 하나만 유지하는 방식이다.
- SQLite 쓰기가 이벤트 루프를 막는지 측정하고, 막으면 worker thread로 옮긴다(`REQUIRES_VALIDATION`).

### 별도 프로세스

| 작업 | 실행 | 종료와 복구 |
| --- | --- | --- |
| 기록 | `ros2 bag record`, MCAP | SIGINT로 끝내고 종료를 기다린 뒤 파일을 확인 |
| 리플레이 | MCAP을 읽어 샘플을 서버로 전달. ROS Domain에 publish하지 않음 | 취소 가능, 결과를 남기지 않음 |
| 학습 | Python 또는 C++ 작업. 입력은 버전이 정해진 데이터셋 | 실패해도 서버와 기록에 영향을 주지 않음 |

작업마다 상태(`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`), PID, 시작·종료 시각, 종료 코드를 저장한다. 서버가 다시 시작하면 `RUNNING`인 행을 실제 프로세스와 비교해 정리한다. 서버가 죽어도 기록이 계속되는지는 구현 뒤 시험한다.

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
