# ADR-003 · Spring Boot 백엔드

[결정 인덱스](README.md) · [백엔드 설계](../architecture/backend-studio.md)

- **상태** `SUPERSEDED`(2026-12-28). [ADR-013](ADR-013-napi-nestjs.md)으로 대체했다. 아래는 당시 결정의 기록이며 구현하지 않는다.
- **맥락** 사용자는 Java/JVM Backend와 Native 연동을 직접 개발하며 학습하고자 한다.
- **결정** Spring Boot와 Gradle을 사용한다. v0.2부터 모듈러 모놀리스로 세션·API·스트리밍·저장을 제공하는 구성을 제안한다.
- **세션과 핸들** `USER_CONFIRMED`(2026-12-28). 수집 세션 하나에 Native 핸들 하나를 둔다. 세션을 시작할 때 만들고 끝낼 때 해제한다. 세션마다 discovery를 다시 하는 대신 한 세션의 재시작이 다른 세션에 영향을 주지 않는다. 이 항목은 SDK 단위로 바꿔 ADR-013이 이어받는다. 한 프로세스에서 여러 핸들을 동시에 쓰는 동작은 `REQUIRES_VALIDATION`이다.
- **대안** NestJS 서버, 분리된 수집·조회·스트리밍 서비스.
- **근거와 트레이드오프** JVM에서 JNI 경로와 서비스 수명주기를 함께 다룬다. 공통 프로세스에서 Native 장애와 부하를 공유하는 비용이 있다.
- **영향** 의존성을 `nativebridge`에 모으고 Backend 모듈 간 계약을 명시한다.
- **검증** JDK/Spring Boot/Gradle 조합, JNI 로딩, 세션 종료 때 Writer·Recorder 상태를 확인한다.
