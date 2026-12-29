# Native SDK와 N-API

[문서 홈](../README.md) · [SDK API](../specification/native-api.md) · [모듈 설계](module-design.md) · [ADR-013](../decisions/ADR-013-napi-nestjs.md)

스택과 계층은 `USER_CONFIRMED`(2026-12-28)다. `rais::runtime`, `rais.node`, `@rais/sdk`의 v0.1 공개 API는 `IMPLEMENTED` 상태다. 양 RMW에서 검증한 범위는 [v0.1 요구사항](../01-requirements.md#v01-native-sdk-rais-전환-포함)에 있다.

| 계층 | 위치 | 소유권과 책임 |
| --- | --- | --- |
| core | `packages/native/core` | 값 타입, 큐, 오류 종류. rclcpp와 N-API를 모르는 헤더 |
| runtime | `packages/native/runtime` | ROS Context, Node, 단일 Executor와 스레드, graph 조회, typed 구독, QoS, 진단 |
| binding | `packages/sdk/binding` | `rais.node`. JS 값과 C++ 값 변환, Executor 스레드에서 JS 스레드로 전달, 오류 변환과 JS 콜백 예외 격리 |
| TypeScript client | `packages/sdk/src` | `@rais/sdk`. 애드온 로딩, 공개 타입과 `RaisSdkError` 변환 |

## 실행 흐름

```mermaid
sequenceDiagram
    participant T as Node / TS client
    participant B as N-API binding
    participant E as ROS Executor 스레드
    participant Q as Bounded queue
    T->>B: createSdk(domainId)
    B->>E: Context와 Node 초기화 후 spin
    T->>B: listTopics, subscribeOdometry
    E->>Q: 순번을 붙여 enqueue
    E->>B: 대기 중인 호출이 없을 때만 JS 호출 예약
    B->>Q: JS 스레드에서 모두 꺼냄
    B-->>T: 샘플마다 콜백 실행
    T->>B: stop
    B->>E: gate 닫기, Context shutdown, join
    B->>Q: 남은 샘플을 JS에 전달
    B-->>T: 자원 해제 후 완료
```

## 상태 및 동시성

1. `createSdk`는 구성을 검증하고 Context·Node·Executor를 준비해 `RUNNING`으로 만든다. 중간에 실패하면 만든 순서의 반대로 정리하고 예외를 던진다. 정리된 뒤에는 새로 만들 수 있다.
2. ROS 콜백은 필요한 값만 복사하고 enqueue를 시도한다. DB, 네트워크, JS 호출, 긴 계산은 콜백에서 하지 않는다. Executor 스레드는 JS 값을 만지지 않는다.
3. 큐가 가득 차면 새 샘플을 버리고 카운터를 늘린다. `ThreadSafeFunction` 호출은 구독마다 최대 하나만 대기시킨다. 메시지마다 호출을 쌓으면 큐의 용량 제한이 의미가 없어진다.
4. `unsubscribe`는 구독별 gate를 닫아 새 enqueue를 막고 실행 중인 샘플 처리의 완료를 기다린다. 콜백은 gate와 카운터를 가진 구독 상태를 `shared_ptr`로 캡처한다. binding은 해당 구독의 미전달 샘플과 JS 콜백 참조를 폐기한다.
5. Executor 스레드 함수는 전체를 `try/catch`로 감싼다. 예외가 나거나 요청 없이 `spin()`이 끝나면 `FAILED`로 바꾸고 진단에 원인을 남긴다. 잡지 않은 예외는 Node 프로세스 전체를 끝낸다.
6. `stop`은 종료 전용 스레드에서 gate를 닫고 `Context::shutdown()`으로 `spin()`을 끝낸 뒤 join하고 ROS 객체를 해제한다. JS 스레드가 남은 샘플을 전달하고 종료 스레드를 join한 뒤 `ThreadSafeFunction`을 해제하므로 그때까지 Node 이벤트 루프가 유지된다. 여러 번 호출해도 같은 종료 작업을 기다린다.
7. ROS 객체를 소유하는 전역 객체를 두지 않는다. `process.exit()`는 진행 중인 정리를 기다리지 않으므로 호출 전에 반드시 `stop`을 끝낸다.

근거가 된 시험 결과는 [인터페이스·런타임 검토](../reviews/runtime-interface-review.md)와 [ADR-013](../decisions/ADR-013-napi-nestjs.md#확인한-동작)에 있다. [Node-API](https://nodejs.org/api/n-api.html) · [ROS 2 Jazzy Executors](https://github.com/ros2/ros2_documentation/blob/jazzy/source/Concepts/Intermediate/About-Executors.rst)
