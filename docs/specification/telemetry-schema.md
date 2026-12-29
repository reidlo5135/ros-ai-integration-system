# v0.1 텔레메트리 샘플

[문서 홈](../README.md) · [SDK API](native-api.md) · [텔레메트리 흐름](../architecture/telemetry-data.md)

상태 `IMPLEMENTED`. `rais::core::OdometrySample`의 값을 `rais.node`가 JS 객체로 변환한다. 양 RMW에서 frame·시각·순번·비유한값 전달 및 길이 초과 거부를 확인했다(`VERIFIED`). 외부 형식의 배경과 테스트 근거는 [ADR-013](../decisions/ADR-013-napi-nestjs.md)과 [R05](../01-requirements.md#v01-native-sdk-rais-전환-포함)에 있다.

## `OdometrySample`

| 필드 | C++ | TypeScript | 의미 |
| --- | --- | --- | --- |
| `subscriptionId` | `uint32_t` | `number` | SDK가 부여한 구독 ID |
| `sequence` | `uint64_t` | `number` | 구독별 수신 순번. 첫 메시지는 1 |
| `sourceTime` | `std::optional<Time>` | `{ sec: number; nanosec: number } \| null` | `header.stamp`. 0이면 `null` |
| `sourceClock` | enum | `"unknown" \| "ros" \| "system"` | 토픽 구성에서 정한 시계 |
| `receivedUnixNs` | `int64_t` | `bigint` | 수신한 UTC 시각 |
| `receivedMonoNs` | `int64_t` | `bigint` | 콜백 진입 때 읽은 `steady_clock` 값 |
| `frameId`, `childFrameId` | `std::string` | `string` | `header.frame_id`, `child_frame_id`. 각각 최대 256 bytes |
| `position` | `double` 3개 | `{ x, y, z }` | m |
| `orientation` | `double` 4개 | `{ x, y, z, w }` | quaternion |
| `linearVelocity`, `angularVelocity` | `double` 3개 | `{ x, y, z }` | m/s, rad/s |

- 순번은 검증과 enqueue 전에 부여한다. 두 frame 중 하나라도 256 bytes를 초과하면 메시지 전체를 거부하고 `SdkDiagnostics.rejected`를 늘린다. 큐 포화 시 새 샘플을 버리고 `dropped`를 늘린다. 이 두 경우는 수신 순번에 빈 구간을 만든다. DDS에서 도착하지 않은 메시지는 SDK 순번의 집계 범위 밖이다.
- Unix ns는 JS `number`의 안전한 정수 범위를 넘으므로 `bigint`를 쓴다. `sequence`는 이 범위(2^53 - 1)에 닿지 않는 것으로 보고 `number`를 쓴다.
- `process.hrtime.bigint() - sample.receivedMonoNs`는 같은 호스트에서 ROS 콜백 진입부터 JS 콜백이 시각을 읽을 때까지의 지연(ns)이다. 재부팅하면 기준이 바뀌므로 `receivedMonoNs`는 저장하거나 다른 호스트와 비교하지 않는다.
- `NaN`과 무한대는 C++에서 JS까지 그대로 전달한다. JSON은 이 값을 표현하지 못하므로 WebSocket 경계에서 처리 방법을 정한다.
- covariance는 v0.1 범위 밖이다. v0.4 Localization Trust 전에 추가한다.

## 외부로 보낼 때

`JSON.stringify`는 `bigint`를 처리하지 못한다. REST와 WebSocket은 ns 값을 10진 문자열로 바꾸고 `receivedMonoNs`는 보내지 않는다. 외부 메시지는 SDK 타입과 별도로 버전을 관리한다. [서비스 계약](service-contracts.md)

세션이 `robotId`, `sessionId`와 구독 ID별 토픽 이름·타입을 연결한다. SDK를 다시 만들면 새 세션으로 기록한다. ROS 시간 reset은 재시작과 다르며, 리플레이와 TF 경계에서 별도 epoch로 처리한다.
