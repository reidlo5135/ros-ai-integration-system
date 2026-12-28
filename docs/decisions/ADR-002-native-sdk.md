# ADR-002 · C++ Native SDK

[결정 인덱스](README.md) · [Native SDK 설계](../architecture/native-sdk.md)

- **상태** `USER_CONFIRMED` · Executor와 큐 구현은 `PROPOSED`.
- **맥락** 참고 구현에는 Python 관측 노드 및 Rust collector가 있다. 서버에 ROS 수명주기와 분석 기반을 제공할 공통 경계가 필요하다.
- **결정** C++20/rclcpp SDK를 구성하고 전용 Context, Node, Executor를 SDK가 소유한다. v0.1은 단일 Executor와 typed Odometry 구독을 제안한다.
- **계층** `USER_CONFIRMED`(2026-12-28). rclcpp를 모르는 `rois::core`와 rclcpp를 쓰는 `rois::runtime`으로 나누고 N-API 애드온이 사용한다. [ADR-013](ADR-013-napi-nestjs.md)
- **대안** Python/Rust 서비스 유지, 다중 Executor, 초기부터 generic serialized subscription 구현.
- **근거와 트레이드오프** 좁은 경로부터 Node 연동을 검증할 수 있다. 단일 Executor의 처리량 및 대형 메시지 확장은 실측 이후 결정한다.
- **종료 방식** `USER_CONFIRMED`(2026-12-28). `Context::shutdown()`으로 `spin()`을 끝낸 뒤 join한다. 기존 초안의 `Executor::cancel()`은 `spin()` 진입 전에 호출되면 효과가 없어 join이 끝나지 않을 수 있다. ROS 객체를 소유하는 전역 객체는 두지 않는다. [확인 결과](../reviews/runtime-interface-review.md#확인한-런타임-동작)
- **영향** 상위 애플리케이션이 rclcpp 타입이나 Context를 직접 관리하지 않는다.
- **검증** callback 비용, bounded queue·QoS·시작/종료 및 확장 트리거를 검증한다.
