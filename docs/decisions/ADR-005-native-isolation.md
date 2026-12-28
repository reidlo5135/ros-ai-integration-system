# ADR-005 · Native 프로세스 경계

[결정 인덱스](README.md) · [배포와 장애 범위](../architecture/deployment-architecture.md)

- **상태** `PROPOSED`. 기록·리플레이·학습을 별도 프로세스로 두는 부분은 [ADR-013](ADR-013-napi-nestjs.md)에서 `USER_CONFIRMED`다.
- **맥락** N-API 애드온은 Node 프로세스 안에서 실행되므로 치명적인 Native 오류가 서버까지 종료시킬 수 있다.
- **결정** 실시간 관측 SDK는 서버와 같은 프로세스에서 시작한다. 서버 지속성이 요구되거나 C++ 장애가 반복되면 SDK를 별도 Node 또는 Native 프로세스로 옮긴다.
- **대안** 별도 Native 프로세스와 gRPC/로컬 IPC.
- **근거와 트레이드오프** 초기 경로에서 IPC와 운영 복잡도를 줄인다. 장애 격리와 독립 재시작은 별도 프로세스에서 유리하다.
- **영향** 서버는 TypeScript client로만 접근하므로 나중에 구현을 IPC로 바꿀 수 있다. 운영 배포 이전에 재시작, 종료 원인 수집 및 세션 회복 요구를 정의한다.
- **검증** 통제된 PoC 프로세스에서 시작 실패·Executor 예외·비정상 종료 관측, IPC 전환 판단의 목표치 합의.
