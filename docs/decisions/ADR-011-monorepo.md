# ADR-011 · Monorepo

[결정 인덱스](README.md) · [디렉터리 구조](../development/repository-structure.md)

- **상태** `PROPOSED` · 사용자 초안의 신규 Monorepo를 기준으로 한다.
- **맥락** C++/ROS, N-API 애드온, Node 서버, 웹 앱과 계약이 다른 빌드 도구를 공유하는 프로젝트다.
- **결정** 한 저장소에 packages, apps, docs를 단계별로 배치하고 빌드 루트를 분리한다.
- **이름과 구성** `USER_CONFIRMED`(2026-12-28). C++ 전용 코드는 ament 패키지 `rois`로 `packages/native`에 두고 `core`와 `runtime` 폴더로 나눈다. 애드온(`binding/`)과 TypeScript client는 `packages/sdk`, 서버는 `apps/server`, 웹은 `apps/web`에 둔다. 폴더, 네임스페이스, target에는 `rois_` 접두사를 쓰지 않는다([이름 규칙](../development/repository-structure.md#v01-구현-시작-시-추가할-구조)). 앞서 정한 `native/rois_jni`와 `java/rois-bridge`는 [ADR-013](ADR-013-napi-nestjs.md)에 따라 만들지 않는다.
- **변경** 같은 날 정했던 `native/rois_sdk`를 `packages/native`로 바꿨다. `native/rois_sdk`와 `packages/sdk`가 따로 있어 SDK가 두 개로 보였고 접두사가 반복됐다.
- **대안** C++까지 `packages/sdk/native`에 넣으면 `cmake-js` 한 번으로 빌드가 끝난다. 그러나 Node를 쓰지 않는 C++ 프로그램이 npm 패키지 안의 코드에 의존하게 되어 채택하지 않았다. 스택별 독립 저장소, 모든 모듈을 묶는 단일 빌드 오케스트레이터.
- **근거와 트레이드오프** 의존 변경과 계약을 함께 검토할 수 있다. colcon discovery와 npm 설치·캐시 경계, 두 도구의 빌드 순서를 꾸준히 관리해야 한다.
- **영향** v0.1에는 `packages/native`, `packages/sdk`와 PoC만 소스 구조에 들어간다. 나머지는 기능이 생길 때 추가한다.
- **검증** colcon `list` 결과, 패키지 사이 build order, 별도 npm 빌드와 CI 타깃.
