# SDK API

[문서 홈](../README.md) · [실행·수명주기](../architecture/native-sdk.md) · [샘플 형식](telemetry-schema.md)

상태 `IMPLEMENTED`. 아래 v0.1 공개 계약은 `rais::runtime`과 `@rais/sdk`에 구현되어 있다. Track A의 계약 차이 10건은 사용자 승인 후 반영했으며, 양 RMW에서 실행한 검증 범위는 `VERIFIED`로 기록했다. [Track A 승인 내역](../reviews/v0.1-track-a-report.md#2-명세와-다르거나-명세에-없는-동작) · [v0.1 검증 결과](../01-requirements.md#v01-native-sdk-rais-전환-포함)

## C++ runtime

```cpp
namespace rais::runtime
{
struct RuntimeOptions
{
  std::size_t domain_id;   // 0~232. 호출자가 지정한다
  std::string node_name;
  std::function<void(const std::string & reason)> on_failure{};
};

class Runtime
{
public:
  using OdometryHandler = std::function<void(core::OdometrySample)>;  // Executor 스레드에서 호출

  explicit Runtime(const RuntimeOptions & options);
  ~Runtime();              // stop()을 호출한다
  Runtime(const Runtime &) = delete;
  Runtime & operator=(const Runtime &) = delete;
  void start();
  void stop() noexcept;    // 여러 번 호출해도 안전하다
  std::vector<core::TopicInfo> list_topics() const;
  std::uint32_t subscribe_odometry(const core::SubscriptionSpec & spec, OdometryHandler handler);
  void unsubscribe(std::uint32_t id);
  core::Diagnostics diagnostics() const;
};
}  // namespace rais::runtime
```

ROS 객체는 `Impl`이 소유한다. Domain은 `RuntimeOptions::domain_id`를 사용하며 `ROS_DOMAIN_ID`는 읽지 않는다. `RuntimeOptions::on_failure`는 요청 없이 Executor가 끝나면 상태를 `FAILED`로 기록한 뒤 Executor 스레드에서 원인 문자열과 함께 한 번 호출된다. `on_failure`와 `OdometryHandler`에서는 `Runtime` 메서드를 호출하지 않는다. `OdometryHandler`의 예외가 스레드 함수까지 전파되면 `FAILED`로 전환된다.

## TypeScript (`@rais/sdk`)

```ts
export interface RaisSdk {
    readonly state: "RUNNING" | "STOPPED" | "FAILED";
    listTopics(): TopicInfo[];
    subscribeOdometry(spec: SubscriptionSpec, onSample: (sample: OdometrySample) => void): number;
    unsubscribe(id: number): void;
    diagnostics(): SdkDiagnostics;
    onFailure(listener: (error: RaisSdkError) => void): void;
    stop(): Promise<void>;
}

export function createSdk(options: SdkOptions): RaisSdk;
```

| 함수 | 계약 |
| --- | --- |
| `createSdk` | runtime을 만들고 시작한다. `domainId`는 0~232의 필수 정수이며 `ROS_DOMAIN_ID`는 읽지 않는다. `queueCapacity`는 1~1,000,000의 정수이며 기본값은 1024다. 가득 찬 큐는 새 샘플을 버린다. 시작에 실패하면 정리 후 예외를 던진다. 한 프로세스에서 SDK 하나를 실행한다. |
| `listTopics` | 현재 graph의 이름과 타입 목록. discovery 직후에는 비어 있을 수 있다. |
| `subscribeOdometry` | 토픽을 구독하고 0보다 큰 ID를 반환한다. `qos` 객체는 필수이며 생략한 필드는 `reliable`, `volatile`, `KEEP_LAST` depth 10을 적용한다. `depth`는 1~2,147,483,647의 정수다. `sourceClock` 기본값은 `unknown`이다. publisher가 없어도 성공하며 한 시점에 구독 하나를 지원한다. |
| `unsubscribe` | 구독의 새 enqueue를 막고 아직 전달하지 않은 샘플을 폐기한다. 반환 이후 해당 구독의 `onSample`은 호출되지 않는다. 폐기한 샘플은 큐 포화 `dropped`에 합산하지 않는다. |
| `diagnostics` | 아래 `SdkDiagnostics` 스냅숏을 반환한다. 종료 뒤에도 읽을 수 있다. |
| `onFailure` | runtime이 예기치 않게 멈추면 등록한 리스너에 `INTERNAL_ERROR`를 한 번 전달한다. 실패 이후 등록한 리스너에도 전달한다. 새 등록은 대기 중인 리스너를 교체한다. |
| `stop` | 남은 샘플을 전달하고 자원을 해제한다. 완료된 뒤에는 콜백이 호출되지 않는다. SDK가 `stop()` 완료까지 Node 이벤트 루프를 유지하므로 호스트가 종료 신호를 받아 `await sdk.stop()`을 호출해야 한다. |

### `SdkDiagnostics`

구독과 큐 값은 마지막 구독의 스냅숏이다. `unsubscribe`와 `stop` 이후에도 조회할 수 있으며 새 구독이 시작되면 해당 구독을 기준으로 읽는다.

| 필드 | 타입 | 의미 |
| --- | --- | --- |
| `state` | `RuntimeState` | `RUNNING`, `FAILED`, `STOPPED` |
| `lastError` | `string \| null` | 마지막 runtime 오류. 오류가 없으면 `null` |
| `subscriptionId` | `number` | 마지막 구독 ID. 구독한 적이 없으면 0 |
| `received` | `number` | DDS에서 콜백으로 도착한 메시지 수. 마지막으로 부여한 순번과 같다 |
| `rejected` | `number` | frame 길이 초과로 거부한 메시지 수 |
| `dropped` | `number` | 큐가 가득 차 버린 새 샘플 수 |
| `queueSize`, `queueCapacity`, `queueHighWaterMark` | `number` | 큐의 현재 점유, 최대 용량, 실제 최고 점유 |
| `matchedPublishers` | `number` | 매칭된 publisher 수의 마지막 관측값 |
| `incompatibleQos` | `number` | DDS에서 보고한 QoS 불일치 누계 |

## 상태별 허용 호출

| 호출 | `RUNNING` | `FAILED` | `STOPPED` |
| --- | --- | --- | --- |
| `listTopics`, `subscribeOdometry`, `unsubscribe` | 실행 | `INVALID_STATE` | `INVALID_STATE` |
| `diagnostics` | 현재 값 | 실패 원인 포함 | 마지막 값 |
| `onFailure` | 등록 | 등록 후 실패 알림 | `INVALID_STATE` |
| `stop` | 종료 시작 | 정리 시작 | 기존 종료 완료 Promise 반환 |

`stop()` 요청 시점부터 상태는 `STOPPED`로 표시된다. 새 `createSdk`는 기존 SDK의 `stop()` 완료 후 호출한다.

## 오류와 스레드

- 오류는 `code`를 가진 `RaisSdkError`다. 코드는 `INVALID_ARGUMENT`, `INVALID_STATE`, `NOT_FOUND`, `NATIVE_LOAD_FAILED`, `INTERNAL_ERROR`다. 원래 C++ 메시지를 함께 남긴다.
- 유효하지 않은 토픽·노드 이름에 대해 rclcpp가 던진 `std::invalid_argument`는 C++ 호출자에게 그대로 전파된다. JS 경계에서는 `INVALID_ARGUMENT`로 매핑한다. 빈 토픽 이름은 SDK가 먼저 거부한다. Node 이름은 binding이 `rais_sdk`로 지정한다.
- 애드온 로드 실패와 실행 중 실패를 구분한다. 로드 실패는 대부분 ROS 환경을 source하지 않은 경우다.
- 공개 함수와 `onSample`은 JS 스레드에서 실행된다. binding은 `onSample`에서 던진 예외를 잡아 `napi_fatal_exception`으로 Node에 넘긴다. Node가 `uncaughtException` 이후 실행을 계속하면 다음 샘플도 전달된다. 처리하는 리스너가 없으면 Node 기본 정책에 따라 프로세스가 종료된다.
- worker thread에서의 애드온 사용은 지원 범위 밖이다.
