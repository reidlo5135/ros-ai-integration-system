# Native SDK와 JNI

[문서 홈](../README.md) · [Native API](../specification/native-api.md) · [ADR-004](../decisions/ADR-004-native-abi-jni.md)

상태 `USER_CONFIRMED`(2026-12-28). 종료 순서, 핸들 수명, `FAILED` 처리는 [인터페이스·런타임 검토](../reviews/runtime-interface-review.md)의 변경안을 반영했다. 내부 구성은 [모듈 설계](module-design.md)에 있다. v0.1 PoC에서 C++20 SDK의 graph, typed 구독, 수명주기와 C ABI·JNI 배치 전달을 검증한다.

| 모듈 | 소유권과 책임 |
| --- | --- |
| Context / Executor | SDK 핸들에 귀속된 ROS Context, Node, 단일 Executor 및 spin thread. JVM의 signal/shutdown을 Java가 소유하도록 전용 Context 설정을 검증한다. |
| Discovery / Subscriber / QoS | 토픽 이름·타입 스냅숏, typed subscription과 구독 ID, 토픽별 QoS 검증. v0.1은 한 시점에 Odometry 구독 하나를 제안한다. |
| Queue / Diagnostics | bounded 큐와 순번, 손실·매칭·점유율, 종료 당시 남은 샘플을 관리한다. |
| ABI / JNI | C ABI가 핸들과 호출자 버퍼를 검증하고 예외를 상태 코드로 바꾼다. JNI는 실제 direct buffer 주소·용량을 검사한 뒤 같은 계약을 호출한다. |
| 후속 모듈 | TF 변환, CDR serializer, session 단위 수집, 허용된 분석 결과 publish는 로드맵에 맞춰 추가한다. |

## 실행 흐름

```mermaid
sequenceDiagram
    participant J as Java bridge
    participant C as JNI / C ABI
    participant E as ROS Executor
    participant Q as Bounded queue
    J->>C: create, start
    C->>E: Context와 Node 초기화 후 spin
    J->>C: list topics, subscribe
    E->>Q: 유효한 Odometry를 순번과 함께 enqueue
    J->>C: poll(timeout) into Java direct buffer
    C->>Q: 들어갈 수 있는 레코드만 consume
    C-->>J: 상태와 유효 바이트 수
    J->>J: 디코딩
    J->>C: unsubscribe
    J->>C: EMPTY까지 poll
    J->>J: 폴러 종료와 join
    J->>C: stop
    C->>E: Context shutdown, join
    C->>Q: 잔여 샘플 집계 및 해제
    J->>C: destroy
```

## 상태 및 동시성

1. 핸들을 생성하면 `STOPPED`다. `start`는 구성을 검증하고 Context·Node·Executor를 준비해 `RUNNING`으로 전환한다. 시작과 종료 중인 내부 상태는 외부 호출과 직렬화한다. Executor 진입 전에 들어온 종료 요청도 보존해 즉시 stop이 무기한 join으로 이어지지 않게 한다. 시작 실패 후 정리된 핸들은 `STOPPED` 상태에서 재시도할 수 있다.
2. 콜백은 고정 상한의 메타데이터와 필요한 값만 복사하고 enqueue를 시도한다. DB, JNI upcall, 네트워크, 장기 계산은 콜백 외부에서 실행한다. 수신 큐는 Executor 한 생산자와 Java poller 한 소비자를 가정한다. 제어 경로가 큐를 초기화하는 시점은 둘이 모두 멈춘 후다.
3. `unsubscribe`와 콜백 enqueue 경쟁은 구독별 gate에서 정리한다. 반환 전에 해당 ID의 새 enqueue를 막는다. 구독을 해제해도 실행 중인 콜백은 계속되므로, 콜백은 gate와 카운터를 가진 구독 상태를 `shared_ptr`로 캡처한다. 이미 큐에 들어간 레코드는 구독 ID와 함께 전달되고, Java는 세션 동안 해제한 구독의 매핑도 유지한다.
4. 예상치 못한 spin 종료는 `FAILED` 상태와 진단에 기록한다. Executor 스레드 함수는 전체를 `try/catch`로 감싸 콜백 예외가 JVM을 종료시키지 않게 한다. `stop`은 새 호출을 차단하고 대기 중인 poll을 깨운 뒤 `Context::shutdown()`으로 `spin()`을 끝내고 join한다. `spin()` 진입 전의 `Executor::cancel()`은 효과가 없으므로 종료 신호로 쓰지 않는다. 이후 구독·Node·Context를 정리하고 잔여 큐를 손실 카운터에 반영한다. 동일 핸들 재시작 시 런타임 카운터와 큐를 초기화하고 상위 Java는 새 세션 ID를 지정한다.
5. JNI가 `id → shared_ptr` 핸들 표를 소유하고 Java에는 정수 id만 준다. 진행 중인 호출이 대상을 붙잡으므로 해제와 겹쳐도 해제된 메모리를 읽지 않는다. ROS 객체를 소유하는 전역 객체는 두지 않으며, 핸들 표도 힙에 만들고 해제하지 않는다. Java는 `AutoCloseable` bridge가 id를 숨기고 `close`를 한 번만 완료하도록 동기화한다. 폴러를 멈추고 join할 때 폴러가 필요로 하는 Java lock을 보유하지 않는다. C 소비자가 직접 호출할 경우 `destroy` 전에 호출자 측에서 모든 접근을 정리해야 한다.

JNI 호출은 Java 스레드에서만 시작하므로 v0.1에는 Native 스레드의 JVM attach/detach 및 Java 객체 global reference가 필요 없다. 향후 upcall을 검토할 때는 `JNIEnv`의 스레드 귀속과 attach/detach, 참조·예외 수명을 검증한다. Direct buffer는 Java가 할당하고 JNI 호출 중에만 빌린다. [Oracle JNI Invocation API](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/invocation.html) · [Oracle JNI Functions](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/functions.html) · [ROS 2 Jazzy Executors](https://github.com/ros2/ros2_documentation/blob/jazzy/source/Concepts/Intermediate/About-Executors.rst)
