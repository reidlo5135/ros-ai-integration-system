# v0.1 텔레메트리 샘플

[문서 홈](../README.md) · [SDK API](native-api.md) · [텔레메트리 흐름](../architecture/telemetry-data.md)

상태 `PROPOSED`. monotonic 수신 시각을 넣는 결정은 `USER_CONFIRMED`다. 이전의 바이너리 배치 형식은 [ADR-013](../decisions/ADR-013-napi-nestjs.md)에 따라 쓰지 않는다. N-API가 C++ 값을 JS 객체로 바로 바꾼다.

## `OdometrySample`

| 필드 | C++ | TypeScript | 의미 |
| --- | --- | --- | --- |
| `subscriptionId` | `uint32_t` | `number` | SDK가 부여한 구독 ID |
| `sequence` | `uint64_t` | `number` | 구독별 수신 순번. 첫 메시지는 1 |
| `sourceTime` | `std::optional<Time>` | `{ sec: number; nanosec: number } \| null` | `header.stamp`. 0이면 `null` |
| `sourceClock` | enum | `"unknown" \| "ros" \| "system"` | 토픽 구성에서 정한 시계 |
| `receivedUnixNs` | `int64_t` | `bigint` | 수신한 UTC 시각 |
| `receivedMonoNs` | `int64_t` | `bigint` | 콜백 진입 때 읽은 `steady_clock` 값 |
| `frameId`, `childFrameId` | `std::string` | `string` | 최대 길이를 넘는 메시지는 거부하고 센다 |
| `position` | `double` 3개 | `{ x, y, z }` | m |
| `orientation` | `double` 4개 | `{ x, y, z, w }` | quaternion |
| `linearVelocity`, `angularVelocity` | `double` 3개 | `{ x, y, z }` | m/s, rad/s |

- 순번은 검증과 enqueue 전에 부여한다. 순번이 비면 로컬 손실이나 거부가 있었다는 뜻이다. DDS에서 도착하지 않은 메시지는 순번으로 알 수 없다.
- Unix ns는 JS `number`의 안전한 정수 범위를 넘으므로 `bigint`를 쓴다. `sequence`는 이 범위(2^53 - 1)에 닿지 않는 것으로 보고 `number`를 쓴다.
- `receivedMonoNs`는 `process.hrtime.bigint()`와 비교해 같은 호스트의 지연을 계산할 때만 쓴다. 재부팅하면 기준이 바뀌므로 저장하거나 다른 호스트와 비교하지 않는다.
- `NaN`과 무한대는 C++에서 JS까지 그대로 전달한다. JSON은 이 값을 표현하지 못하므로 WebSocket 경계에서 처리 방법을 정한다.
- covariance는 v0.1 범위 밖이다. v0.4 Localization Trust 전에 추가한다.

## 외부로 보낼 때

`JSON.stringify`는 `bigint`를 처리하지 못한다. REST와 WebSocket은 ns 값을 10진 문자열로 바꾸고 `receivedMonoNs`는 보내지 않는다. 외부 메시지는 SDK 타입과 별도로 버전을 관리한다. [서비스 계약](service-contracts.md)

세션이 `robotId`, `sessionId`와 구독 ID별 토픽 이름·타입을 연결한다. SDK를 다시 만들면 새 세션으로 기록한다. ROS 시간 reset은 재시작과 다르며, 리플레이와 TF 경계에서 별도 epoch로 처리한다.
