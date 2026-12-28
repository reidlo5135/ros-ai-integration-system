# 로드맵과 단계별 완료 기준

[문서 홈](../README.md) · [요구사항](../01-requirements.md) · [검증 전략](test-strategy.md)

| 버전 | 결과물 | 완료 증거 |
| --- | --- | --- |
| v0.1 Native SDK | Jazzy Context/Executor, topic discovery, typed subscription, bounded 큐, N-API 애드온, TypeScript client | 제어된 Jazzy publisher의 값을 Node에서 받고 시작·종료를 반복한다. QoS·과부하·오류 경로 시험을 통과한다. |
| v0.2 Telemetry Platform | NestJS, 세션·작업 API, SQLite, rosbag2 기록과 bag 목록, REST/WS | 수집→기록→조회→스트리밍이 한 세션에서 연결된다. Writer/Recorder 실패와 재시작 복구를 시험한다. |
| v0.3 Studio | React/Vite 웹 앱, Dual Canvas, Robot Card, 그래프, 리플레이 프로세스 | 제어된 live와 기록 세션에서 좌표·타임라인이 일치하고 유실 표시·seek/일시정지가 동작한다. 리플레이가 실제 ROS Domain에 publish하지 않는지 확인한다. |
| v0.4 Intelligence | Localization Trust, 통계·필터, 이상 감지, Blackbox 분석 | 지정 시나리오에서 기존 Python/규칙 기준선과 C++를 정량 비교하며 오탐과 알려진 한계를 보고한다. |
| v0.5 ML Workbench | Feature, Dataset, Offline Training, 모델 관리, Online Inference | 버전이 고정된 데이터셋으로 학습·평가·등록·추론을 재현한다. 모델 오류와 리소스 경합을 시험한다. |
| v0.6 AI Copilot | Local LLM, Agent Host, MCP 도구, 근거 리포트 | 권한 내 실제 데이터를 조회하고 출처·시간·모델 버전이 있는 리포트를 작성한다. 데이터 공백·도구 장애를 시험한다. |
| v1.0 통합 | 빌드·패키징·배포·자동화·벤치마크 | 격리된 설치 환경에서 운영·관측·저장·재생·분석·복구를 end-to-end로 검증한다. |

v0.1 개발 순서는 C++ 뼈대 → N-API 로딩 → ROS Context 및 graph → typed 구독과 큐 → Node 수신 → 종료·과부하 검증이다. 단계별로 확인한 결과와 장애 조건을 [검증 전략](test-strategy.md)의 요구사항 ID에 대응시킨다. [미결 항목](../reviews/open-issues.md)의 v0.1 결정을 먼저 검토한다. 직접 구현할 때의 단계별 순서는 [v0.1 실습 가이드](v0.1-implementation-guide.md)를 따른다.
