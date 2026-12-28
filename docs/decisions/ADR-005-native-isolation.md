# ADR-005 · Native 프로세스 경계

[결정 인덱스](README.md) · [배포와 장애 범위](../architecture/deployment-architecture.md)

- **상태** `PROPOSED`.
- **맥락** JNI는 JVM 내부에서 실행되므로 치명적인 Native 오류가 JVM까지 종료시킬 수 있다.
- **결정** v0.1은 in-process JNI PoC로 시작한다. API 지속성이 요구되거나 C++ 장애의 재발로 JVM 격리가 필요하면 별도 Native Service를 검토한다.
- **대안** 별도 Native 프로세스와 gRPC/로컬 IPC.
- **근거와 트레이드오프** 초기 경로에서 IPC와 운영 복잡도를 줄이고 JNI를 직접 검증한다. 장애 격리와 독립 재시작은 별도 프로세스에서 유리하다.
- **영향** Java는 C ABI wrapper로 접근한다. 운영 배포 이전에 재시작, 종료 원인 수집 및 세션 회복 요구를 정의한다.
- **검증** 통제된 PoC 프로세스에서 시작 실패·Executor 예외·비정상 종료 관측, IPC 전환 판단의 목표치 합의.
