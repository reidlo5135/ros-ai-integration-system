# ROIS 설계 기준선

2026-12-28 · 사용자 검토용 초안

ROIS는 ROS 2 로봇을 관측하고, 수집한 데이터를 기록·재생·분석하는 독립 플랫폼이다. v0.1의 완료 기준은 **ROS 2 Jazzy에서 받은 텔레메트리를 Node.js가 N-API를 통해 읽고 Native SDK를 반복해서 안전하게 시작·종료하는 것**이다.

| 문서 | 내용 |
| --- | --- |
| [프로젝트 개요](00-project-overview.md) · [요구사항](01-requirements.md) | 제품 경계, v0.1 범위, 추적 가능한 요구사항 |
| [참고 저장소 분석](02-existing-repository-analysis.md) · [Gap Analysis](03-gap-analysis.md) | 세 저장소의 고정 리비전, 소스 근거, 시험 범위, 재사용 판단 |
| [시스템 아키텍처](architecture/system-architecture.md) · [배포](architecture/deployment-architecture.md) | 컴포넌트와 의존성, 프로세스 경계, 장애 영향 |
| [모듈 설계](architecture/module-design.md) | C++·N-API·NestJS의 내부 구성, 스레드, 별도 프로세스, 시작·종료 순서 |
| [Native SDK·N-API](architecture/native-sdk.md) · [텔레메트리·저장](architecture/telemetry-data.md) | 수명주기, 데이터 소유권, QoS, 큐, SQLite와 MCAP |
| [백엔드·Studio](architecture/backend-studio.md) · [분석·MCP](architecture/intelligence-copilot.md) | v0.2 이후 모듈과 인터페이스 설계 |
| [SDK API](specification/native-api.md) · [텔레메트리 스키마](specification/telemetry-schema.md) · [서비스 계약](specification/service-contracts.md) | v0.1 C++·TypeScript API와 샘플 형식, 이후 REST·WebSocket·MCP 계약 초안 |
| [디렉터리 구조](development/repository-structure.md) · [빌드와 개발 환경](development/build-environment.md) | 현재 문서 트리, 버전별 소스 트리, 빌드 경계 |
| [v0.1 실습 가이드](development/v0.1-implementation-guide.md) | 직접 설치·설정·구현하는 순서와 단계별 통과 기준 |
| [로드맵과 완료 기준](development/roadmap.md) · [검증 전략](development/test-strategy.md) · [실험·벤치마크](research/experiment-benchmark.md) | 단계별 조건, 테스트 시나리오, 측정 방법 |
| [인터페이스·런타임 검토](reviews/runtime-interface-review.md) | 확인한 런타임 동작, 설계 변경안, 사용자 결정 항목 |
| [ADR](decisions/README.md) · [설계 검토](reviews/design-review.md) · [미결 항목](reviews/open-issues.md) | 확정된 선택과 제안, 위험 및 결정 요청 |

[AGENTS.md](../AGENTS.md)의 인수인계 형식으로 후속 변경을 기록한다.
