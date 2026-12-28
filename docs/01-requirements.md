# 요구사항과 범위

[문서 홈](README.md) · [검증 전략](development/test-strategy.md)

## v0.1 Native SDK

| ID | 요구사항 | 완료 증거 |
| --- | --- | --- |
| R01 | Linux/Jazzy에서 Native SDK가 전용 ROS Context와 Executor를 소유한다. | 시작·종료·재시작과 실패 시 자원 회수 로그 |
| R02 | ROS graph에서 토픽 이름과 타입 목록의 일관된 스냅숏을 조회한다. 설정된 typed 토픽을 구독·해제한다. | 테스트 publisher로 graph 조회·수신·해제 확인 |
| R03 | 토픽별 QoS와 크기가 제한된 수신 큐를 두고 과부하·불일치를 진단한다. | 호환·비호환 QoS, 큐 포화, 카운터 검증 |
| R04 | N-API 경계가 인자 검사, C++ 예외 변환, 스레드 간 전달, 종료 뒤 호출 차단을 제공한다. | 큐 단위 시험, 잘못된 입력과 종료 뒤 호출 시험 |
| R05 | Node PoC가 TypeScript client로 샘플의 값, 시각, 순번을 확인한다. | Jazzy publisher → Node 통합 시험 |
| R06 | 정상·실패 종료 경로에서 콜백, 스레드, JS로 전달 중인 호출, 애드온 객체의 수명이 맞물린다. | 반복 재시작, 수신 중 종료, sanitizer 대상 시험 |

초기 수직 경로의 제안 범위는 로컬 ROS Domain 하나, SDK 인스턴스 하나, 설정 가능한 `nav_msgs/msg/Odometry` 토픽이다. v0.1은 명시적인 typed 구독부터 검증한다. 범용 serialized subscription, 다중 로봇, 장기 저장, NestJS 서버, Studio, 온라인 추론·MCP는 각 후속 단계에서 다룬다.

## 후속 요구사항

| 단계 | 요구사항 |
| --- | --- |
| v0.2 | 로봇·세션 API, SQLite 구조화 데이터와 MCAP 원본, 기간 조회와 실시간 스트림 |
| v0.3 | 원본·분석 화면, 시간 동기화, 맵·스캔·TF 시각화, 세션 재생 |
| v0.4 | 규칙·통계 기준선, Localization Trust, 이상 감지, Blackbox 근거 비교 |
| v0.5 | 데이터셋·모델 버전, 학습/추론 분리, 등록과 배포 검증 |
| v0.6 | 로컬 LLM과 읽기 우선 MCP를 통한 근거·출처 기반 리포트 |

초기 AI에는 실제 로봇 제어와 모델 자동 활성화 권한을 부여하지 않는다. 처리량, 지연, 메모리, 복구 시간의 목표 수치는 관측 워크로드를 정의하고 기준선을 측정한 후 확정한다. [실험·벤치마크](research/experiment-benchmark.md)
