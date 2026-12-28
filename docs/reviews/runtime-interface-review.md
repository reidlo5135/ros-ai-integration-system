# 인터페이스·런타임 아키텍처 검토

[문서 홈](../README.md) · [모듈 설계](../architecture/module-design.md) · [Native API](../specification/native-api.md) · [미결 항목](open-issues.md)

2026-12-28에 v0.1 설계 초안을 검토한 결과다. 런타임 가정은 개발 호스트에서 작은 시험 코드로 확인했다. 변경안 RR-01~RR-12와 D-01~D-06은 같은 날 사용자가 추천안대로 확정했다(`USER_CONFIRMED`). 아래 표의 '현재 초안'은 변경 전 명세를 뜻한다.

## 스택 변경 뒤의 적용 범위

이 검토는 JNI·Spring Boot를 전제로 했다. 같은 날 [ADR-013](../decisions/ADR-013-napi-nestjs.md)으로 스택이 바뀌어 아래와 같이 적용한다. 이후 절은 당시 기록이다.

| 항목 | 적용 | N-API에서의 형태 |
| --- | --- | --- |
| RR-01, RR-04, RR-05, RR-12 | 유지 | `Context::shutdown()`, 스레드 예외 처리, 구독 상태 수명, Domain ID 필수 |
| RR-03 | 유지 | 전역 ROS 객체 금지. `process.exit` 전에 `stop` 완료 |
| RR-08, D-02 | 유지 | 배치 헤더 대신 샘플의 `receivedMonoNs` 필드 |
| RR-09, RR-10 | 변경 | join 뒤 남은 샘플을 JS에 전달. 상태표는 [SDK API](../specification/native-api.md#상태별-허용-호출) |
| RR-11, D-04 | 변경 | Java bridge 대신 NestJS와 무관한 `packages/sdk` |
| D-05 | 유지 | 수집 세션 하나에 SDK 하나 |
| RR-02 | 불필요 | JS 객체가 C++ 객체를 소유하므로 핸들 표가 없음 |
| RR-06, D-01 | 불필요 | poll 대신 `ThreadSafeFunction`이 JS를 깨움 |
| RR-07 | 불필요 | C++ 예외를 JS `Error`로 변환 |
| D-03 | 불필요 | Java 패키지 대신 npm 패키지 `@rois/sdk` |

## 확인한 런타임 동작

환경은 Ubuntu 24.04.5, rclcpp 28.1.23, OpenJDK 21.0.13.1, g++ 13.3.0이다. ROS Domain을 분리하고 discovery를 LOCALHOST로 제한했다. 시험 코드는 저장소에 넣지 않았다. ROIS 구현의 시험 결과가 아니라 설계 가정의 확인 결과다.

| ID | 확인한 동작 | 결과 | 범위 |
| --- | --- | --- | --- |
| P1 | 전용 `Context::init`은 signal handler를 설치하지 않는다. | `VERIFIED` | CycloneDDS, Fast DDS |
| P2 | `InitOptions::set_domain_id`가 환경의 `ROS_DOMAIN_ID`보다 우선한다. | `VERIFIED` | 두 RMW |
| P3 | `spin()` 진입 전에 호출한 `Executor::cancel()`은 효과가 없다. 이후 `spin()`은 2초 안에 반환하지 않았다. | `VERIFIED` | 두 RMW |
| P4 | `Context::shutdown()`은 `spin()` 진입 전과 실행 중 모두 `spin()`을 반환시킨다. 시작 직후 종료 50회도 모두 끝났다. | `VERIFIED` | 두 RMW |
| P5 | 콜백 실행 중 `subscription.reset()`은 즉시 반환하고, 콜백은 그 뒤에도 계속 실행된다. | `VERIFIED` | 두 RMW |
| P6 | Subscription의 matched 및 incompatible QoS 이벤트가 전달된다. | `VERIFIED` | 두 RMW, reliability 불일치 |
| P7 | 콜백 예외는 `spin()` 밖으로 전파된다. 스레드에서 잡지 않으면 JVM이 abort(exit 134)된다. | `VERIFIED` | JVM은 CycloneDDS |
| J1 | `steady_clock`과 `System.nanoTime()`은 같은 시간축을 쓴다. | `VERIFIED` | Linux, 1,000회 비교 |
| J2 | RUNPATH에 `/opt/ros/jazzy/lib`가 있어도 `LD_LIBRARY_PATH`가 없으면 전이 의존성 `librcl_yaml_param_parser.so`를 찾지 못한다. | `VERIFIED` | `System.load` |
| J3 | ROS 객체를 소유한 전역 객체가 있고 `stop` 없이 JVM이 끝나면 CycloneDDS는 SIGSEGV(3/3), Fast DDS는 종료 정지와 SIGTERM 무시(3/3)가 발생했다. 같은 객체를 힙에 두고 전역 소멸자를 없애면 6/6 정상 종료했다. | `VERIFIED` | 두 RMW 각 3회 |
| J4 | JVM shutdown hook에서 종료와 join을 실행하면 SIGTERM에 정상 종료한다. | `VERIFIED` | CycloneDDS 1회 |
| J5 | 같은 JNI 라이브러리를 두 번째 classloader에서 로드하면 `UnsatisfiedLinkError`가 발생한다. | `VERIFIED` | JDK 21 |

## 발견 사항

`높음`은 정지, 크래시, 잘못된 메모리 접근으로 이어질 수 있는 항목이다. `중간`은 나중에 바꾸면 ABI나 스키마가 깨지는 항목이다.

| ID | 중요도 | 현재 초안과 문제 | 변경안 |
| --- | --- | --- | --- |
| RR-01 | 높음 | `stop`이 Executor를 cancel한 뒤 join한다. 시작 직후 stop하면 P3 때문에 join이 끝나지 않을 수 있다. | `Context::shutdown()`으로 `spin()`을 끝낸 뒤 join한다. |
| RR-02 | 높음 | Java가 raw handle을 숨긴다고만 정했다. 다른 스레드의 `destroy`와 겹친 호출은 해제된 메모리를 읽을 수 있다. | JNI가 `id → shared_ptr` 표를 소유하고 Java에는 정수 id만 준다. 진행 중 호출이 대상을 붙잡는다. |
| RR-03 | 높음 | 프로세스가 stop 없이 끝나는 경로가 정해지지 않았다. J3의 크래시와 정지가 가능하다. | ROS 객체를 소유하는 전역 객체를 금지한다. RR-02의 표도 힙에 두고 해제하지 않는다. 정상 경로에서는 Java가 항상 `close`한다. |
| RR-04 | 높음 | spin 예외를 `FAILED`로 기록한다고 했지만 잡을 위치가 없다. | Executor 스레드 함수 전체를 `try/catch`로 감싸고, 콜백 안에서도 메시지 단위 오류를 처리한다. |
| RR-05 | 높음 | 구독 해제는 gate로 막는다. 콜백이 SDK 객체를 `this`로 참조하면 P5 때문에 수명이 어긋날 수 있다. | 콜백은 gate와 카운터를 가진 구독 상태를 `shared_ptr`로 캡처한다. |
| RR-06 | 중간 | poll이 비차단이다. 빈 큐에서 Java가 sleep하면 그만큼 지연이 늘고, 짧게 자면 계속 깨어난다. | `timeout_ms` 인자를 추가한다. 0은 현재의 비차단 동작이다. `stop`은 대기 중인 poll을 깨운다. |
| RR-07 | 중간 | `rois_create`가 실패하면 핸들이 없어 진단 API로 원인을 읽을 수 없다. | 스레드별 마지막 오류를 돌려주는 `rois_last_error`를 추가한다. |
| RR-08 | 중간 | 배치에 monotonic 수신 시각이 없다. [벤치마크 계획](../research/experiment-benchmark.md)의 Native → Java 지연을 계산할 수 없다. | 레코드 헤더에 `received_mono_ns`(i64)를 추가한다. 헤더는 48에서 56 bytes가 된다. |
| RR-09 | 중간 | 종료할 때 큐에 남은 정상 샘플이 모두 손실로 처리된다. | 정상 종료는 unsubscribe → `EMPTY`까지 poll → stop 순서로 한다. ABI 변경은 없다. |
| RR-10 | 중간 | `FAILED`에서 허용되는 호출이 정해지지 않았다. | [상태별 허용 호출](../specification/native-api.md#상태별-허용-호출) 표를 명세에 추가한다. |
| RR-11 | 중간 | v0.2가 v0.1의 Java bridge를 이어받는다고 했지만 bridge는 `examples/` 안에 있다. | Spring에 의존하지 않는 라이브러리 `java/rois-bridge/`로 분리하고 PoC와 서버가 함께 쓴다. |
| RR-12 | 중간 | 개발 셸이 `ROS_DOMAIN_ID`를 설정해 두면 PoC가 실제 로봇의 Domain에 참여할 수 있다. | Domain ID를 필수 구성 값으로 받고 시험은 전용 Domain과 LOCALHOST를 쓴다. |

RR-02와 RR-06은 사용자의 이전 로컬 JNI·Spring Boot 프로젝트에서 채택한 방식과 같다. 그 문서에는 포인터를 `jlong`으로 넘기던 초안을 id 표로 바꾼 이유와, 조건 변수 대기 방식의 토픽 → JVM 지연 p50 0.45 ms(20 Hz, 200 프레임)가 기록돼 있다. 해당 수치는 이번에 다시 측정하지 않았고 ROIS의 성능 근거로 쓰지 않는다.

## 사용자 결정 결과

모두 추천안대로 확정했다.

| ID | 질문 | 확정한 선택 | 다른 선택의 비용 |
| --- | --- | --- | --- |
| D-01 | 대기형 poll을 처음부터 넣을 것인가? (RR-06) | `timeout_ms` 추가 | 비차단만 두면 구현은 단순하지만 나중에 함수 서명이 바뀐다. |
| D-02 | 레코드 헤더에 monotonic 시각을 넣을 것인가? (RR-08) | 지금 추가 | 레코드마다 8 bytes가 늘어난다. 나중에 넣으면 배치 major 버전이 바뀐다. |
| D-03 | Java 패키지 이름은 무엇인가? | `dev.rois.bridge` | JNI 심볼에 이름이 들어가므로 늦게 바꾸면 Native 코드도 고쳐야 한다. |
| D-04 | bridge의 위치와 빌드 도구는? (RR-11) | `java/rois-bridge/`, v0.1부터 Gradle | `javac`만 쓰면 시작은 빠르지만 decoder 단위 시험을 직접 구성해야 한다. |
| D-05 | v0.2에서 수집 세션과 Native 핸들의 관계는? | 세션 하나에 핸들 하나 | 핸들을 공유하면 discovery를 반복하지 않지만, 한 세션의 재시작이 다른 세션에 영향을 준다. |
| D-06 | RR-01~05, 07, 09, 10, 12의 변경안을 명세에 반영할 것인가? | 모두 반영 | 현재 초안대로 구현하면 위 문제가 남는다. |

당시 결과는 명세와 ADR-002, 003, 004, 011에 반영했다. 현재 유효한 내용은 위의 [적용 범위](#스택-변경-뒤의-적용-범위)를 따른다.

## 아직 확인하지 않은 것

- 한 프로세스에서 핸들 여러 개를 동시에 실행하는 경우와 ROS logging의 전역 상태
- ROS 라이브러리와 sanitizer를 함께 쓸 때의 오탐과 제약
- 고빈도 및 대형 메시지, 큐 포화 상태에서의 지연과 CPU 사용량
- Spring Boot 종료 때 열린 WebSocket이 실제로 닫히는 순서
