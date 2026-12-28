# ADR-011 · Monorepo

[결정 인덱스](README.md) · [디렉터리 구조](../development/repository-structure.md)

- **상태** `PROPOSED` · 사용자 초안의 신규 Monorepo를 기준으로 한다.
- **맥락** C++/ROS, JNI, JVM 서비스, Studio와 계약이 다른 빌드 도구를 공유하는 프로젝트다.
- **결정** 한 저장소에 native, services, apps, contracts, docs를 단계별로 배치하고 빌드 루트를 분리한다.
- **이름과 Java bridge** `USER_CONFIRMED`(2026-12-28). ament 패키지 디렉터리는 패키지 이름과 같게 하여 `native/rois_sdk`, `native/rois_jni`로 둔다. Java bridge는 Spring과 무관한 Gradle 라이브러리 `java/rois-bridge`로 분리해 v0.1 PoC와 v0.2 서버가 함께 쓴다.
- **대안** 스택별 독립 저장소, 모든 모듈을 묶는 단일 빌드 오케스트레이터.
- **근거와 트레이드오프** 의존 변경과 계약을 함께 검토할 수 있다. colcon discovery와 Gradle/npm 설치·캐시 경계를 꾸준히 관리해야 한다.
- **영향** v0.1에는 Native SDK/바인딩, Java bridge와 PoC만 소스 구조에 들어간다. 나머지는 기능이 생길 때 추가한다.
- **검증** colcon `list` 결과, 패키지 사이 build order, 별도 Gradle/npm 빌드와 CI 타깃.
