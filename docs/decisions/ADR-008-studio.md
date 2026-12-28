# ADR-008 · React/Electron Studio

[결정 인덱스](README.md) · [Studio 설계](../architecture/backend-studio.md)

- **상태** `USER_CONFIRMED` · 렌더러 선택은 `PROPOSED` · Electron은 `DEFERRED`(2026-12-28).
- **맥락** RCS의 웹/Electron 운영 경험이 있고 ROIS에는 원본과 분석을 비교하는 작업 공간이 필요하다.
- **결정** React/TypeScript/Vite로 CSR 웹 앱을 먼저 만든다. Electron은 웹 Studio 이후에 검토한다. 이전 결정은 웹과 Electron을 v0.3에 함께 제공하는 것이었다. 프레임·시간을 공유하는 Dual Canvas를 설계하고 Canvas/WebGL 구현은 워크로드를 보고 결정한다.
- **대안** Electron 동시 개발, Next.js 화면, 후속 Compose Multiplatform 클라이언트.
- **근거와 트레이드오프** renderer와 API 계약을 공유할 수 있다. Electron 패키징과 큰 화면 데이터 성능은 각각 검증해야 한다.
- **영향** 이후 Electron을 도입하면 웹과 데스크톱이 같은 재생·지표·권한 모델을 사용한다.
- **검증** map/scan/TF fixture, 두 화면의 시간·좌표 동기화.
