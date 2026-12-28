# C++·JNI·Spring Boot 모듈 설계

[문서 홈](../README.md) · [Native SDK·JNI](native-sdk-jni.md) · [백엔드·Studio](backend-studio.md) · [검토 결과](../reviews/runtime-interface-review.md)

상태 `USER_CONFIRMED`(2026-12-28, D-01~D-06). 세부 구현은 시험 전이다. [Native SDK·JNI](native-sdk-jni.md)와 [백엔드·Studio](backend-studio.md)를 구현할 수 있는 단위로 나눈 설계다. [검토 결과](../reviews/runtime-interface-review.md)의 변경안(RR)과 결정(D)을 반영했다.

## 전체 구조와 의존 방향

```mermaid
flowchart TB
    subgraph JVM["JVM 프로세스"]
        App["Java PoC(v0.1) / Spring Boot(v0.2)"]
        Bridge["rois-bridge: Java 라이브러리"]
        subgraph Native["Native"]
            Jni["librois_jni.so: 변환, 핸들 표"]
            Abi["C ABI: rois.h"]
            Core["librois_core.so: Runtime, 구독, 큐"]
        end
    end
    Ros["rclcpp / RMW"]
    App --> Bridge --> Jni --> Abi --> Core --> Ros
```

의존은 위에서 아래로만 향한다. Core는 JNI를 모르고, JNI는 `rois.h`만 사용하며, bridge는 Spring을 모른다. 그래서 C 시험은 JVM 없이, decoder 시험은 ROS 없이, 서버 시험은 Native 없이 실행할 수 있다.

## C++ Core

| 구성 요소 | 책임 | 알지 못하는 것 |
| --- | --- | --- |
| `Runtime` | 상태 전이, Context·Node·Executor와 스레드 소유, 시작·종료 순서 | 메시지 내용, 배치 형식 |
| `SubscriptionState` | 구독 ID, 순번, gate, 매칭·QoS 카운터 | Executor, JNI |
| `RecordQueue` | 고정 개수 슬롯, drop-new, 대기와 깨우기, 최고 점유율 | ROS 타입 |
| `OdometryAdapter` | 메시지에서 필요한 값만 복사하고 frame 길이를 검사 | 큐의 내부 구조 |
| `BatchEncoder` | 레코드를 little-endian 바이트로 변환 | ROS, 스레드 |
| `c_api.cpp` | 인자 검사, 예외 → 상태 코드, 마지막 오류 기록 | 비즈니스 규칙 |

콜백은 값을 `OdometryRecord`로 복사해 큐에 넣고, 바이트 인코딩은 poll을 부른 Java 스레드에서 한다. 콜백이 짧아지고 인코더를 ROS 없이 시험할 수 있다. 첫 큐는 mutex와 조건 변수로 구현한다. lock-free 큐는 측정 결과 경합이 확인되면 검토한다.

### 상태별 허용 호출

| 호출 | `STOPPED` | `RUNNING` | `FAILED` |
| --- | --- | --- | --- |
| `start` | 실행 | `INVALID_STATE` | `INVALID_STATE` |
| `stop` | `OK` | 종료 후 `STOPPED` | 정리 후 `STOPPED` |
| `list_topics`, `subscribe`, `unsubscribe`, `poll` | `INVALID_STATE` | 실행 | `INVALID_STATE` |
| `get_diagnostics` | 마지막 값 | 현재 값 | 실패 원인 포함 |
| `destroy` | 해제 | `INVALID_STATE` | `INVALID_STATE` |

`FAILED`에서도 항상 `stop`을 거쳐 정리한다. 정리 경로가 하나로 유지된다.

### 시작과 종료 순서

1. 시작: 구성 검사 → Context 초기화(signal 처리 끔, Domain ID 지정) → Node → Executor → 스레드. 중간에 실패하면 만든 순서의 반대로 정리하고 `STOPPED`로 돌아간다.
2. 종료: 새 호출 차단 → 큐를 닫고 대기 중인 poll을 깨움 → `Context::shutdown()` → 스레드 join → 진행 중인 poll이 나갈 때까지 대기 → 구독·Executor·Node·Context 해제 → 남은 레코드 집계 → `STOPPED`.
3. Executor 스레드 함수는 전체를 `try/catch`로 감싼다. 예외가 나거나 요청 없이 `spin()`이 끝나면 `FAILED`로 바꾸고 대기 중인 poll을 깨운다.
4. ROS 객체를 소유하는 전역 변수나 `static` 변수를 두지 않는다. 이유는 [J3](../reviews/runtime-interface-review.md#확인한-런타임-동작)에 있다.

### C 헤더 후보

함수와 의미는 확정했고, 구조체 필드와 숫자 값은 구현할 때 고정한다.

```c
typedef struct rois_handle rois_handle_t;   /* opaque */
typedef int32_t rois_status_t;

uint32_t      rois_abi_version(void);        /* major << 16 | minor */
rois_status_t rois_create(const rois_config_t *config, rois_handle_t **out_handle);
rois_status_t rois_start(rois_handle_t *handle);
rois_status_t rois_list_topics(rois_handle_t *handle, uint8_t *buf, size_t cap, size_t *out_len);
rois_status_t rois_subscribe(rois_handle_t *handle, const rois_subscription_t *spec, uint32_t *out_id);
rois_status_t rois_unsubscribe(rois_handle_t *handle, uint32_t id);
rois_status_t rois_poll_telemetry(rois_handle_t *handle, uint32_t timeout_ms, uint32_t max_records,
                                  uint8_t *buf, size_t cap, size_t *out_len, uint32_t *out_count);
rois_status_t rois_get_diagnostics(rois_handle_t *handle, rois_diagnostics_t *out);
rois_status_t rois_stop(rois_handle_t *handle);
rois_status_t rois_destroy(rois_handle_t *handle);
/* 같은 스레드에서 직전에 실패한 호출의 오류 문장 */
rois_status_t rois_last_error(uint8_t *buf, size_t cap, size_t *out_len);
```

- 구조체의 첫 필드는 `uint32_t struct_size`다. 호출자가 크기를 채우고 Core는 그 범위만 읽거나 쓴다. 새 필드는 뒤에만 추가한다.
- `BUFFER_TOO_SMALL`이면 `out_len`에 필요한 크기를 넣는다. `rois_list_topics`는 재호출 사이에 graph가 커질 수 있으므로 호출자가 여유를 더해 정해진 횟수만 재시도한다.
- 공개 함수만 심볼로 내보내고 나머지는 `-fvisibility=hidden`으로 감춘다. 누락된 심볼은 `-Wl,--no-undefined`로 링크할 때 찾는다.

## JNI

JNI는 변환, 핸들 표, 오류 번역만 맡는다. 재시도, 스레드 생성, 디코딩은 넣지 않는다.

- **핸들 표**: `id(jlong) → shared_ptr<Entry>`를 mutex로 보호한다. 호출마다 `shared_ptr` 사본을 잡은 뒤 mutex를 놓고 C ABI를 부른다. 해제는 표에서 지우기만 하며, 실제 `rois_destroy`는 마지막 호출이 끝날 때 실행한다. 표 자체는 힙에 만들고 해제하지 않는다.
- **버퍼**: `GetDirectBufferAddress`와 `GetDirectBufferCapacity`로 확인한다. direct buffer가 아니면 `IllegalArgumentException`이다. 주소는 호출이 끝나면 보관하지 않는다.
- **결과**: 상태 코드는 반환값으로, 길이와 개수는 Java가 준비한 `int[]`로 전달한다. `EMPTY`와 `BUFFER_TOO_SMALL`은 예외로 만들지 않는다.
- **오류**: 그 밖의 실패는 같은 호출 안에서 `rois_last_error`를 읽어 Java 예외로 바꾼다. 예외를 등록한 뒤에는 다른 JNI 함수를 부르지 않고 반환한다.
- **이름**: `javac -h`가 생성한 헤더를 포함해 Java 선언과 C++ 정의의 불일치를 컴파일할 때 찾는다.

## Java bridge

`java/rois-bridge/`의 Gradle 라이브러리이며 패키지는 `dev.rois.bridge`다. v0.1 PoC와 v0.2 서버가 함께 사용한다.

| 클래스 | 책임 |
| --- | --- |
| `NativeLibraryLoader` | 절대 경로 설정 또는 `java.library.path`에서 한 번 로드하고 ABI major를 검사 |
| `RoisNative` | `native` 메서드 선언. 패키지 밖에 공개하지 않음 |
| `RoisRuntime` | `AutoCloseable` 공개 API. id를 숨기고 `close`를 한 번만 실행 |
| `BatchDecoder` | 버퍼를 검사하고 불변 `TelemetryRecord`로 변환. Native에 의존하지 않음 |
| `TelemetryPoller` | 스레드 하나와 버퍼 하나를 소유. 디코딩한 배치를 소비자에게 전달 |

폴러는 Native 안에서 대기하므로 가상 스레드가 아닌 플랫폼 스레드를 쓴다. JDK 21에서는 가상 스레드가 Native 호출 중 carrier 스레드를 점유한다.

정상 종료는 unsubscribe → 폴러가 `EMPTY`까지 소비 → 폴러 종료와 join → stop → 해제 순서다. 전체 제한 시간을 넘기면 남은 샘플을 포기하고 stop한다. 이때 stop이 폴러를 깨우며, 버린 수는 진단에 남는다. 폴러를 join하는 동안 폴러가 쓰는 lock을 잡지 않는다.

## Spring Boot (v0.2)

### 모듈 경계

| 모듈 | 공개하는 것 | 의존 |
| --- | --- | --- |
| `nativebridge` | `TelemetrySource`(시작·종료·진단), `TelemetrySink`(배치 수신) | `rois-bridge` |
| `session` | 세션 명령·조회, 상태 이벤트 | `TelemetrySource`, `robot` |
| `telemetry` | 저장 sink, 기간 조회 | `TelemetrySink`, SQLite |
| `streaming` | 실시간 sink, WebSocket | `TelemetrySink`, 세션 조회 |
| `recording` | Recorder 상태 | `session` 이벤트 |

`dev.rois.bridge`를 import하는 모듈은 `nativebridge`뿐이다. 다른 모듈의 시험은 가짜 `TelemetrySource`로 실행하고 Native 시험은 별도 Gradle 작업으로 나눈다. 두 결과의 수를 합쳐서 보고하지 않는다.

### 스레드와 배압

```mermaid
flowchart LR
    Ex["ROS Executor 스레드"] -->|drop-new| Q["Native 큐"]
    Q --> P["폴러 스레드: decode"]
    P -->|offer| W["저장 큐"] --> DBW["SQLite Writer 스레드"]
    P -->|offer| S["클라이언트별 큐"] --> WS["WebSocket 전송"]
```

폴러는 어떤 sink도 기다리지 않는다. sink 큐가 차면 그 sink의 손실만 늘리고 다음으로 넘어간다. 손실은 DDS, Native 큐, 저장 큐, 스트림 네 곳에서 따로 집계한다. 합치면 원인을 찾을 수 없다. HTTP 스레드는 poll을 직접 호출하지 않는다.

### 시작과 종료

Spring은 phase가 낮은 `SmartLifecycle`을 먼저 시작하고 나중에 멈춘다. 다음 값은 후보다. 웹 서버 값은 Spring Boot 4.2.0의 `WebServerApplicationContext` 상수에서 확인했다.

| Phase | 대상 | 종료 때 하는 일 |
| --- | --- | --- |
| 100 | SQLite Writer | 큐를 비우고 마지막 batch를 commit |
| 200 | Recorder 관리 | 기록을 마치고 파일 상태 확정 |
| 300 | Native 수집 | unsubscribe, 소비, stop, 해제 |
| 400 | WebSocket hub | 클라이언트에 종료를 알리고 연결 닫기 |
| `Integer.MAX_VALUE - 2048` | 웹 서버 | 새 연결 차단. graceful shutdown은 `MAX_VALUE - 1024` |

종료는 표의 아래에서 위로 진행한다. 수집이 끝난 뒤 Writer가 멈추므로 이미 받은 데이터가 저장된다. phase마다 제한 시간이 있으므로 Native 종료의 제한 시간은 그보다 짧게 잡는다.

- 부팅할 때 라이브러리 로드와 ABI를 검사해 실패하면 서버를 시작하지 않는다. 핸들은 세션을 시작할 때 만든다(D-05).
- Native가 `FAILED`가 되면 세션을 실패로 바꾸고 원인을 남긴다. 자동 재시작은 v0.2 초기 범위에 넣지 않는다.
- JNI 라이브러리는 classloader 하나에서만 로드된다(J5). DevTools 자동 재시작을 쓰려면 bridge가 재시작 classloader에 들어가지 않게 해야 한다.
- Spring Framework 7의 `SmartLifecycle`에는 `isPauseable()`이 있고 기본값이 `true`다. 시험 중 context 일시 정지가 Native를 재시작하지 않는지 확인한다(`REQUIRES_VALIDATION`).

## 구현 순서

직접 구현할 순서와 단계별 통과 기준은 [v0.1 실습 가이드](../development/v0.1-implementation-guide.md)에 있다.
