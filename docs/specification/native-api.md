# SDK API

[문서 홈](../README.md) · [실행·수명주기](../architecture/native-sdk.md) · [샘플 형식](telemetry-schema.md)

상태 `PROPOSED`. 계층과 수명주기 규칙은 확정했고, 아래 이름과 서명은 v0.1에서 구현하면서 고정한다. C ABI와 바이너리 배치는 [ADR-013](../decisions/ADR-013-napi-nestjs.md)으로 대체했다.

## C++ runtime 후보

```cpp
namespace rois::runtime
{
struct RuntimeOptions
{
  std::size_t domain_id;   // 필수. ROS_DOMAIN_ID로 대신하지 않는다
  std::string node_name;
};

class Runtime
{
public:
  using OdometryHandler = std::function<void(core::OdometrySample)>;  // Executor 스레드에서 호출

  explicit Runtime(RuntimeOptions options);
  ~Runtime();              // stop()을 호출한다
  void start();
  void stop() noexcept;    // 여러 번 호출해도 안전하다
  std::vector<core::TopicInfo> list_topics() const;
  uint32_t subscribe_odometry(const core::SubscriptionSpec & spec, OdometryHandler handler);
  void unsubscribe(uint32_t id);
  core::Diagnostics diagnostics() const;
};
}  // namespace rois::runtime
```

공개 헤더에는 rclcpp 타입을 넣지 않는다. 구현은 `Impl` 뒤에 숨긴다.

## TypeScript 후보

```ts
export interface RoisSdk {
    readonly state: "RUNNING" | "STOPPED" | "FAILED";
    listTopics(): TopicInfo[];
    subscribeOdometry(spec: SubscriptionSpec, onSample: (sample: OdometrySample) => void): number;
    unsubscribe(id: number): void;
    diagnostics(): SdkDiagnostics;
    onFailure(listener: (error: RoisSdkError) => void): void;
    stop(): Promise<void>;
}

export function createSdk(options: { domainId: number; queueCapacity?: number }): RoisSdk;
```

| 함수 | 계약 |
| --- | --- |
| `createSdk` | runtime을 만들고 시작한다. 실패하면 정리한 뒤 예외를 던진다. v0.1은 프로세스에 하나만 실행한다. |
| `listTopics` | 현재 graph의 이름과 타입 목록. discovery 직후에는 비어 있을 수 있다. |
| `subscribeOdometry` | 토픽과 QoS를 명시해 구독하고 0보다 큰 ID를 반환한다. publisher가 없어도 성공한다. v0.1은 한 시점에 구독 하나를 지원한다. |
| `unsubscribe` | 반환한 뒤에는 그 구독의 새 샘플을 큐에 넣지 않는다. 이미 큐에 있던 샘플은 전달될 수 있다. |
| `diagnostics` | 상태, 큐 크기와 최고 점유, 손실·거부 수, 매칭된 publisher 수, QoS 불일치 수, 마지막 오류. 종료 뒤에도 읽을 수 있다. |
| `onFailure` | runtime이 예기치 않게 멈추면 한 번 호출한다. |
| `stop` | 남은 샘플을 전달하고 자원을 해제한다. 완료된 뒤에는 콜백이 호출되지 않는다. |

## 상태별 허용 호출

| 호출 | `RUNNING` | `FAILED` | `STOPPED` |
| --- | --- | --- | --- |
| `listTopics`, `subscribeOdometry`, `unsubscribe` | 실행 | `INVALID_STATE` | `INVALID_STATE` |
| `diagnostics` | 현재 값 | 실패 원인 포함 | 마지막 값 |
| `stop` | 종료 | 정리 | 아무 일도 하지 않음 |

종료한 객체는 다시 시작하지 않고 `createSdk`로 새로 만든다.

## 오류와 스레드

- 오류는 `code`를 가진 `RoisSdkError`다. 후보는 `INVALID_ARGUMENT`, `INVALID_STATE`, `NOT_FOUND`, `NATIVE_LOAD_FAILED`, `INTERNAL_ERROR`다. 원래 C++ 메시지를 함께 남긴다.
- 애드온 로드 실패와 실행 중 실패를 구분한다. 로드 실패는 대부분 ROS 환경을 source하지 않은 경우다.
- 공개 함수는 모두 JS 스레드에서 호출한다. `onSample`도 JS 스레드에서 실행된다. 콜백에서 던진 예외가 Native까지 전파되지 않게 client가 처리한다.
- worker thread에서의 애드온 사용은 지원 범위 밖이다.
