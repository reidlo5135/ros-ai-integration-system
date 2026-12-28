# ADR-013 · N-API와 NestJS 전환

[결정 인덱스](README.md) · 대체하는 결정 [ADR-003](ADR-003-spring-boot.md), [ADR-004](ADR-004-native-abi-jni.md)

- **상태** `USER_CONFIRMED`(2026-12-28). ADR-003과 ADR-004를 대체하고 ADR-005, 006, 007, 008, 011에 반영했다.
- **맥락** 기존 결정은 Spring Boot와 JNI였다. 사용자는 이 조합을 다른 프로젝트에서 이미 구현해 봤고, 서버의 비중이 작다면 Next.js 단독이 낫다고 보았다. 이어서 rosbag2 파일 관리, 리플레이, AI 학습까지 계획에 넣으면서 오래 걸리는 작업과 상태를 관리할 서버가 필요해졌다.
- **결정**
  - C++ SDK를 N-API 애드온으로 감싸고 NestJS 서버가 TypeScript client로 사용한다.
  - 화면은 React·Vite CSR 앱으로 분리하고 REST와 WebSocket으로 통신한다.
  - 기록, 리플레이, 학습은 별도 프로세스에서 실행한다. NestJS는 시작, 취소, 상태만 관리한다.
  - bag 목록, 작업 상태, 데이터셋·모델 버전은 SQLite에 저장한다.
  - 수집 세션 하나에 SDK 하나를 둔다. ADR-003의 결정을 이어받는다.
- **구조** `core`(값 타입, 큐), `runtime`(rclcpp), `binding`(N-API), TypeScript client로 나눈다. 사용자의 기존 N-API 프로젝트에서 계층을 참고했고 코드는 복사하지 않는다. 자세한 내용은 [모듈 설계](../architecture/module-design.md)에 있다.
- **대안**

  | 안 | 채택하지 않은 이유 |
  | --- | --- |
  | JNI·Spring Boot 유지 | 이미 구현해 본 조합이다. C ABI, 바이너리 배치, 핸들 표를 추가로 만들어야 하고 화면과 타입을 공유하지 못한다. |
  | Next.js 단독 | 중계만 한다면 가능했다. 작업 관리, 수명주기, 양방향 스트림이 늘면 서버 구조를 직접 만들어야 한다. Next.js 16.5.3의 Route Handler는 WebSocket을 지원하지 않는다. |
  | NestJS와 Next.js 화면 | 실시간 대시보드는 SSR의 이득이 작고 서버가 하나 늘어난다. |

- **트레이드오프** 서버와 화면이 언어와 타입을 공유하고 Native 경계가 단순해진다. 대신 샘플 변환과 HTTP가 이벤트 루프 하나를 나눠 쓰고, Native 크래시는 서버를 끝낸다. 서버와 웹을 각각 빌드하고 API 계약을 관리해야 한다.
- **영향** v0.1 완료 기준이 "Node가 Odometry를 받고 SDK를 반복해서 안전하게 시작·종료한다"로 바뀐다. `native/rois_jni`와 `java/rois-bridge`는 만들지 않는다. Electron은 웹 Studio 이후로 미룬다.
- **검증** 아래는 임시 시험 코드의 결과다. ROIS 구현 시험이나 성능 근거가 아니다.

## 확인한 동작

2026-12-28, Node 24.19.0, NestJS 12.7.6, node-addon-api 8.9.2, cmake-js 8.0.1, rclcpp 28.1.23. 계획한 구조대로 ament 정적 라이브러리, 애드온, NestJS 서버를 작게 만들어 확인했다.

| 항목 | 결과 |
| --- | --- |
| 빌드 | colcon으로 설치한 C++ 패키지(시험 당시 이름 `rois_sdk`)를 `cmake-js`가 찾아 링크. 애드온은 Node-API 진입점 2개만 공개 |
| ROS → NestJS → WebSocket | 50 Hz Odometry를 약 6초 동안 296건 수신, Native 큐 손실 0. CycloneDDS와 Fast DDS 같음 |
| 콜백 → JS 지연 | p50 0.09 ms, p95 0.15 ms 이하. 부하가 없는 조건 |
| 반복 | 시작·종료 100회, 중복 stop, 잘못된 토픽 이름 뒤 다시 시작. 두 RMW 통과 |
| SIGTERM | `onModuleDestroy` → `beforeApplicationShutdown` → 연결 종료 → `onApplicationShutdown`. 크래시 없음 |
| WebSocket 종료 코드 | 서버가 직접 닫지 않으면 클라이언트는 1006을 받음 |

확인하지 않은 것은 고빈도·대형 메시지에서의 이벤트 루프 지연, SQLite 쓰기의 영향, 자식 프로세스의 복구, 여러 SDK의 동시 실행이다.

Next.js 단독 안도 같은 날 16.5.3으로 시험했다. SSE 수신, SIGTERM 종료, 개발 중 HMR은 동작했다. WebSocket Route Handler는 [RFC 초안](https://github.com/vercel/next.js/discussions/95514) 단계였다.
