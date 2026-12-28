# v0.1 텔레메트리 배치 초안

[문서 홈](../README.md) · [C ABI](native-api.md) · [텔레메트리 흐름](../architecture/telemetry-data.md)

상태 `USER_CONFIRMED`(2026-12-28). 레코드 헤더에 monotonic 수신 시각을 넣어 48에서 56 bytes로 바꿨다. 이유는 [검토 결과](../reviews/runtime-interface-review.md) RR-08에 있다. 배포한 배치가 없으므로 schema 버전은 1.0을 유지한다. golden fixture로 확인하는 일은 구현 단계에 남아 있다.

바이너리 배치의 버전은 C ABI 버전과 독립적이다. 정수와 부동소수점은 little-endian, 문자열은 종료 문자 없는 UTF-8이다. 바이트 오프셋으로 직접 인코딩하고 구조체 padding은 전송하지 않는다.

## 배치 헤더 (16 bytes)

| 오프셋 | 형식 | 필드 |
| --- | --- | --- |
| 0 | 4 bytes | ASCII magic `ROIS` |
| 4 | u16 | Schema major, 초기값 1 |
| 6 | u16 | Schema minor, 초기값 0 |
| 8 | u32 | 헤더 포함 실제 배치 바이트 수 |
| 12 | u32 | 레코드 수 |

`EMPTY`에는 배치 헤더가 없다. `OK`는 1개 이상의 완전한 레코드를 반환한다. 디코더는 헤더 길이와 버전·magic을 먼저 검사한 다음 유효 범위 내에서 레코드를 순서대로 읽는다.

## 레코드 헤더 (56 bytes)와 본문

| 오프셋 | 형식 | 필드 |
| --- | --- | --- |
| 0 | u32 | 레코드 헤더·본문을 포함한 바이트 수 |
| 4 | u32 | Native 구독 ID |
| 8 | u64 | 구독별 수신 순번, 첫 관측 메시지는 1 |
| 16 | i64 | `source_time_ns`, 유효 플래그가 0이면 값은 0 |
| 24 | i64 | 수신 Unix epoch nanoseconds |
| 32 | i64 | `received_mono_ns`. 콜백 진입 때 읽은 `steady_clock` 값. 같은 호스트에서 지연을 계산할 때만 사용 |
| 40 | u8 | Source clock. 0 unknown, 1 ROS time, 2 Unix/system. 토픽 구성이 기준 |
| 41 | u8 | Flags. bit 0은 source stamp 유효, 나머지 0 |
| 42 | u16 | Encoding. 1은 `ODOMETRY_KINEMATICS_V1` |
| 44 | u16 | `frame_id` 바이트 수 |
| 46 | u16 | `child_frame_id` 바이트 수 |
| 48 | u32 | Payload 바이트 수 |
| 52 | u32 | Reserved, 초기값 0 |

본문은 `frame_id`, `child_frame_id`, payload 순서다. 유일한 v0.1 payload는 position(x,y,z), quaternion(x,y,z,w), linear velocity(x,y,z), angular velocity(x,y,z) 순의 IEEE 754 binary64 13개(104 bytes)로 제안한다. 위치는 m, 속도는 m/s 및 rad/s다. 원본 메시지의 covariance는 이 PoC 배치 범위 밖이다. 문자열 길이에 따라 payload와 다음 레코드가 8 bytes 경계에 있지 않을 수 있으므로 포인터 캐스팅으로 읽지 않는다. `received_mono_ns`는 재부팅하면 기준이 바뀌므로 저장이나 호스트 간 비교에 쓰지 않는다.

유효 길이와 각 레코드의 길이 합이 일치해야 한다. 구독 ID가 매핑에 없거나 길이·인코딩·버전이 미지원이면 Java가 디코딩 오류를 표시한다. 최대 frame 길이는 설정에서 정하고 u16 범위를 넘기지 않는다. 큐에는 미리 정한 레코드 크기를 초과하는 입력을 넣지 않는다.

상위 Java 세션이 `robot_id`, `session_id`, 구독 ID별 `topic_name`·`message_type`과 버전을 연결한다. Native 핸들 재시작이나 ROS 시간 reset은 동일 개념이 아니다. 재시작하면 상위 세션 ID를 새로 만들고, 시간 reset은 후속 Replay·TF 경계에서 별도 epoch로 처리한다. v0.2 저장·네트워크에서 사용하는 이벤트 ID, 데이터 품질과 커서는 [서비스 계약](service-contracts.md)에 정의한다.
