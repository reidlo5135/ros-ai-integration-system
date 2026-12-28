# ADR-001 · ROS 2 Jazzy

[결정 인덱스](README.md) · [참고 저장소 분석](../02-existing-repository-analysis.md)

- **상태** `USER_CONFIRMED`.
- **맥락** RWA는 Jazzy, RTS와 RCS는 Humble 연동을 전제로 한다. ROIS의 Native 빌드 기반을 하나로 정해야 한다.
- **결정** Jazzy를 사용한다. Ubuntu 24.04 개발 환경을 초기 지원 대상으로 제안한다.
- **대안** Humble을 공통 기준으로 맞추거나 두 배포판을 함께 지원할 수 있다.
- **근거와 트레이드오프** RWA 실험 및 Jazzy의 Linux 기준과 정렬된다. Humble 로봇 측과 연동하려면 메시지·QoS·DDS와 브리지 환경의 조합을 검증해야 한다.
- **영향** v0.1 빌드와 통합 시험의 ROS 배포판은 Jazzy다. Humble 지원은 보장 범위를 별도 정의한다.
- **검증** SDK 빌드, Topic Discovery·QoS 및 필요 시 Humble-Jazzy 연동 fixture. [Jazzy 공식 플랫폼](https://github.com/ros2/ros2_documentation/blob/jazzy/source/Releases/Release-Jazzy-Jalisco.rst)
