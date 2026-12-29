# 아키텍처 결정 기록

[문서 홈](../README.md) · [설계 검토](../reviews/design-review.md) · [미결 항목](../reviews/open-issues.md)

`USER_CONFIRMED`는 사용자 설계 프롬프트에서 확정한 기술 선택 또는 제품 정책에 적용한다. 세부 실행 방식은 각 ADR 안에서 `PROPOSED`로 기록하며 검증 결과는 별도로 추가한다. 2026-12-28에 [검토 결과](../reviews/runtime-interface-review.md)의 D-01~D-06을 추천안대로 확정했고, 같은 날 백엔드 스택을 [ADR-013](ADR-013-napi-nestjs.md)으로 바꿨다. `SUPERSEDED`인 ADR은 당시 판단을 남기기 위해 보존한다.

| ID | 결정 | 상태 |
| --- | --- | --- |
| 001 | [ROS 2 Jazzy](ADR-001-ros-2-jazzy.md) | `USER_CONFIRMED` |
| 002 | [C++ Native SDK](ADR-002-native-sdk.md) | `USER_CONFIRMED` |
| 003 | [Spring Boot 백엔드](ADR-003-spring-boot.md) | `SUPERSEDED` → 013 |
| 004 | [C ABI와 JNI](ADR-004-native-abi-jni.md) | `SUPERSEDED` → 013 |
| 005 | [Native 프로세스 경계](ADR-005-native-isolation.md) | `PROPOSED` |
| 006 | [SQLite와 MCAP 저장소](ADR-006-storage.md) | `USER_CONFIRMED` |
| 007 | [프로토콜별 책임](ADR-007-protocols.md) | `USER_CONFIRMED` |
| 008 | [React/Electron Studio](ADR-008-studio.md) | `USER_CONFIRMED` · Electron `DEFERRED` |
| 009 | [학습과 추론 분리](ADR-009-training-inference.md) | `USER_CONFIRMED` |
| 010 | [로컬 LLM과 MCP](ADR-010-local-copilot.md) | `PROPOSED` |
| 011 | [Monorepo](ADR-011-monorepo.md) | `USER_CONFIRMED` · 014로 확장 |
| 012 | [Observer-first AI](ADR-012-observer-first.md) | `USER_CONFIRMED` · 014로 보완 |
| 013 | [N-API와 NestJS 전환](ADR-013-napi-nestjs.md) | `USER_CONFIRMED` |
| 014 | [RAIS 리브랜딩과 7대 실무 AI 아키텍처](ADR-014-rais-rebrand-and-ai-architecture.md) | `USER_CONFIRMED` |

ADR의 승인·검증 상태를 변경할 때 판단 근거, 대상 리비전/실험 결과와 영향을 받는 요구사항·계약을 연결한다.
