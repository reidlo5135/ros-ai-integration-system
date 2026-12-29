# RAIS 설계 기준선

2026-12-29 · [ADR-014](decisions/ADR-014-rais-rebrand-and-ai-architecture.md) 반영 (구 ROIS에서 리브랜딩 및 7대 실무 AI 유스케이스 확장)

**RAIS(ROS 2 AI Integration System)**는 `ros-with-ai`와 `ros-rcs`의 통합 취지를 발전시켜, ROS 2 로봇(AGV/AMR/OHT/Fleet/Vehicle)의 **실시간 관측·SCADA 시각화·3D 디지털 트윈·실무 진단(SLAM Map 보정, Nav2 Abort 분석/예측, Kinematics별 파라미터 추천, URDF/TF 검증)·ML/DL/RL 학습·RAG/Agent/MCP ChatBot**을 하나의 통합 플랫폼으로 구축하는 프로젝트다.

v0.1의 완료 기준은 **식별자를 `rais`로 전환하고, ROS 2 Jazzy에서 받은 텔레메트리를 Node.js가 N-API를 통해 읽으며 Native SDK를 반복해서 안전하게 시작·종료하는 것**이다.

| 문서 | 내용 |
| --- | --- |
| [프로젝트 개요](00-project-overview.md) · [요구사항](01-requirements.md) | RAIS 비전, 7대 실무 AI 유스케이스, v0.1~v0.7 추적 요구사항 |
| [참고 저장소 분석](02-existing-repository-analysis.md) · [Gap Analysis](03-gap-analysis.md) | 세 저장소(`ros-with-ai`, `ros-telemetry-server`, `ros-rcs`)의 고정 리비전, 소스 근거, 재사용 판단 |
| [시스템 아키텍처](architecture/system-architecture.md) · [배포](architecture/deployment-architecture.md) | 3계층(Native Core · Platform/Studio · Python AI/MCP) 구조, 프로세스 경계, 장애 영향 |
| [모듈 설계](architecture/module-design.md) | C++·N-API·NestJS 내부 구성, 스레드, 별도 프로세스, 시작·종료 순서 |
| [Native SDK·N-API](architecture/native-sdk.md) · [텔레메트리·저장](architecture/telemetry-data.md) | 수명주기, 데이터 소유권, QoS, 큐, SQLite와 MCAP |
| [백엔드·Studio](architecture/backend-studio.md) · [AI·분석·MCP](architecture/intelligence-copilot.md) | SCADA/3D 디지털 트윈(URDF·STEP·SLAM·Gazebo), Feature 플러그인, ML/DL/RL·RAG·Agent·MCP |
| [SDK API](specification/native-api.md) · [텔레메트리 스키마](specification/telemetry-schema.md) · [서비스 계약](specification/service-contracts.md) | v0.1 C++·TypeScript API와 샘플 형식, REST·WebSocket·MCP 계약 초안 |
| [디렉터리 구조](development/repository-structure.md) · [빌드와 개발 환경](development/build-environment.md) | `rais` 네이밍 규칙, 모노레포 트리(`packages/`, `apps/`, `services/`), 빌드 경계 |
| [로드맵과 완료 기준](development/roadmap.md) · [PL 작업 배치표](development/work-allocation.md) | v0.1~v1.0 마일스톤, Main Dev(Claude Code)·Sub Dev(Codex) 스프린트별 작업 배치 |
| [v0.1 실습 가이드](development/v0.1-implementation-guide.md) · [검증 전략](development/test-strategy.md) · [실험·벤치마크](research/experiment-benchmark.md) | 단계별 통과 기준, T01~T06 테스트 시나리오, 측정 방법 |
| [v0.1 Track A 완료 보고서](reviews/v0.1-track-a-report.md) | 구간별 현황, 검증 결과, 명세 차이, 저장소 이름 변경 명령 |
| [v0.4 Track A 보고서](reviews/v0.4-track-a-report.md) | SLAM 지도·Abort 진단의 검증 결과, 오탐과 한계, PL 확인 항목 |
| [인터페이스·런타임 검토](reviews/runtime-interface-review.md) | 확인한 런타임 동작, 설계 변경안, 사용자 결정 항목 |
| [ADR](decisions/README.md) · [설계 검토](reviews/design-review.md) · [미결 항목](reviews/open-issues.md) | 확정된 결정(ADR-001~014), 위험 및 검증 과제 |

[AGENTS.md](../AGENTS.md)의 인수인계 형식으로 후속 변경을 기록한다.
