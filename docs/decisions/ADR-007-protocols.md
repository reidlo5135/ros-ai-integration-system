# ADR-007 · 프로토콜 책임

[결정 인덱스](README.md) · [서비스 계약](../specification/service-contracts.md)

- **상태** `USER_CONFIRMED`.
- **맥락** ROS 내부 통신, 앱 연동과 실시간 화면은 지연·요청 형태가 다르다.
- **결정** DDS는 ROS 통신, N-API는 프로세스 내 연동을 맡는다. REST로 설정·조회·잡 관리를, WebSocket으로 Studio live를 제공한다. MQTT와 gRPC는 구체적 RCS 연동이나 IPC 요구가 확인된 뒤 결정한다. MCP의 역할은 AI 도구 통합이다.
- **대안** 초기부터 MQTT를 전체 GUI 계약으로 사용하거나 gRPC로 스트림·조회 통합.
- **근거와 트레이드오프** 초기 API가 단순해지며 WS 재연결, gap, 호환성 정책을 별도로 설계해야 한다.
- **영향** SDK 샘플 타입을 외부 REST/WS 메시지와 분리하고 버전을 독립 관리한다.
- **검증** WS 느린 소비자·재연결, 권한 및 버전 호환, 프로토콜 중복 여부 검토.
