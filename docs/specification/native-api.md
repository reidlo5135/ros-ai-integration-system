# C ABI와 Java 어댑터 계약

[문서 홈](../README.md) · [실행·수명주기](../architecture/native-sdk-jni.md) · [배치 스키마](telemetry-schema.md)

상태 `USER_CONFIRMED`(2026-12-28). 대기형 poll, 마지막 오류 조회, 상태별 허용 호출을 확정했다. 근거는 [인터페이스·런타임 검토](../reviews/runtime-interface-review.md)에, C 서명 후보는 [모듈 설계](../architecture/module-design.md#c-헤더-후보)에 있다. 숫자 값과 구조체 필드는 헤더를 구현할 때 고정하며, 구현 시험은 아직 하지 않았다.

| 함수 후보 | 계약 |
| --- | --- |
| `rois_abi_version` | 핸들 없이 ABI major/minor를 조회한다. Java가 호환 major를 확인한 후 핸들을 생성한다. |
| `rois_create` | 고정 크기 필드와 `struct_size`를 가진 구성을 검증한다. 문자열은 UTF-8과 명시적 바이트 길이를 받으며 필요 값은 복사한다. ROS Domain ID는 필수 값이며 환경 변수로 대신하지 않는다. 성공 시 STOPPED opaque handle 하나를 반환한다. |
| `rois_start` / `rois_stop` | 동일 핸들에서 실행과 종료를 직렬화한다. 실행 중의 start는 `INVALID_STATE`, 이미 멈춘 상태의 stop은 `OK`다. stop은 대기 중인 poll을 깨우고 그 호출이 끝난 뒤 반환한다. |
| `rois_list_topics` | RUNNING에서 이름/타입 쌍 스냅숏을 호출자 버퍼에 반환한다. 초기 제안은 길이를 반환하는 UTF-8 JSON 배열이다. 그래프가 변할 수 있어 용량 재협상이 가능하다. |
| `rois_subscribe` / `rois_unsubscribe` | RUNNING에서 명시한 토픽, 타입, QoS를 사용해 구독 하나를 생성하고 0보다 큰 ID를 부여한다. 생성 전에 publisher가 없어도 수신 대기를 시작할 수 있다. 미등록 ID 해제는 `NOT_FOUND`다. |
| `rois_poll_telemetry` | RUNNING에서 큐를 최대 레코드 수와 출력 바이트 길이 내에서 소비한다. 큐가 비어 있으면 `timeout_ms`까지 기다리고 레코드가 들어오면 바로 반환한다. 0이면 기다리지 않는다. 시간이 지나면 `EMPTY`, 기다리는 중 stop되거나 실패하면 `INVALID_STATE`다. 성공 시 완전한 배치, 유효 길이, 레코드 수를 반환한다. 소비 스레드는 하나로 가정한다. |
| `rois_get_diagnostics` | 상태, 큐 크기·최고 점유, 미적재·입력 거부·종료 폐기, 매칭·오류 정보를 읽는다. 정지 후에도 마지막 스냅숏을 조회할 수 있다. |
| `rois_destroy` | STOPPED이고 진행 중인 접근이 없는 유효 핸들 한 개를 해제한다. JNI는 Java에 정수 id만 제공하고, 진행 중인 호출이 모두 끝난 뒤 이 함수를 부른다. |
| `rois_last_error` | 같은 스레드에서 직전에 실패한 호출의 UTF-8 오류 문장을 호출자 버퍼에 복사한다. 핸들이 없는 `rois_create` 실패에도 사용한다. |

## 상태별 허용 호출

| 호출 | `STOPPED` | `RUNNING` | `FAILED` |
| --- | --- | --- | --- |
| `start` | 실행 | `INVALID_STATE` | `INVALID_STATE` |
| `stop` | `OK` | 종료 후 `STOPPED` | 정리 후 `STOPPED` |
| `list_topics`, `subscribe`, `unsubscribe`, `poll` | `INVALID_STATE` | 실행 | `INVALID_STATE` |
| `get_diagnostics` | 마지막 값 | 현재 값 | 실패 원인 포함 |
| `destroy` | 해제 | `INVALID_STATE` | `INVALID_STATE` |

`FAILED`에서도 항상 `stop`을 거쳐 정리한다.

## ABI·오류·소유권

- 공개 C 경계는 opaque pointer와 고정 폭 정수, 길이/포인터 쌍을 사용한다. C++ STL, 클래스, 예외의 ABI 노출을 피한다. C 진입점의 C++ 예외를 status로 바꾸고 세부 오류 텍스트는 `rois_last_error`로 제공한다. 숫자 값, 예약 필드와 배포 심볼은 ABI 헤더 확정 시 고정한다.
- 상태는 `OK`, `EMPTY`, `BUFFER_TOO_SMALL`, `INVALID_ARGUMENT`, `INVALID_STATE`, `NOT_FOUND`, `UNSUPPORTED`, `INTERNAL_ERROR`를 사용한다. 빈 큐는 `EMPTY`와 길이 0이다. 첫 레코드도 맞지 않으면 `BUFFER_TOO_SMALL`과 필요한 총 바이트를 반환하고 큐를 소비하지 않는다. 일부만 들어가면 `OK`로 그 레코드까지만 내보낸다.
- 진행 중인 호출이 유효하게 사용 중인 버퍼와 핸들을 호출자에서 해제하면 안 된다. 호출로 빌린 포인터는 함수 반환 후 보존하지 않는다. Java는 direct buffer를 소유하고 poll 동안 그 주소를 전달한다. capacity, offset/length, 정수 변환을 검사하고 실제 반환 길이로 읽기 범위를 설정한다.
- Buffer 재사용 시 디코딩 완료 전 다른 poll을 호출하지 않는다. 비동기 소비자에게 전달할 때는 독립된 값 객체로 변환한다. sequence와 ns 필드, little-endian을 검증한다. [Oracle JNI Functions](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/functions.html)
- Native 코드는 예외를 C 경계 밖에 전달하지 않고, JNI가 비정상 상태를 Java 오류로 매핑한다. `EMPTY`와 버퍼 크기 협상은 예외 없이 처리할 수 있게 한다. 라이브러리 로딩 오류와 수집 런타임 오류를 구분한다.
