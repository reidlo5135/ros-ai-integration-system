# 미결 항목과 검증 과제

[문서 홈](../README.md) · [설계 검토](design-review.md) · [로드맵](../development/roadmap.md)

## v0.1 · 첫 구현 전에 검토할 결정

| ID | 상태 | 선택과 확인 기준 |
| --- | --- | --- |
| OI-01 | `PROPOSED` | 첫 스코프를 단일 ROS Domain/핸들과 설정 가능한 typed Odometry 토픽으로 제한한다. 사용자 대상 로봇·시뮬레이터에서 토픽 이름·타입·QoS와 첫 재현 fixture를 확인한다. |
| OI-02 | `REQUIRES_VALIDATION` | JDK 21 후보, ament SDK→JNI 설치와 OS loader 기준을 검증한다. ROS overlay의 경로와 운영 배포 경로를 각각 확인한다. |
| OI-03 | `REQUIRES_VALIDATION` | Java-owned direct buffer polling과 56 bytes 레코드 헤더를 확정했다. C/Java golden fixture, 상황별 반환 코드, 작은 버퍼 재시도, poll timeout 및 호환 버전 표기 테스트로 구현을 확인한다. |
| OI-04 | `REQUIRES_VALIDATION` | 큐 크기, poll batch, timeout, 반복 수, 부하 수준의 선택에 실제 샘플과 기준선 측정이 필요하다. 단일 Executor와 drop-new로 출발하고 처리량이 부족하면 대안을 비교한다. |
| OI-05 | `REQUIRES_VALIDATION` | `Context::shutdown()`과 join, 디폴트 signal handler 영향, ROS Context 격리를 확인한다. 정상 stop과 예기치 않은 spin 종료를 분리하고 JVM 장애가 허용되는 경계를 정한다. |

OI-02, OI-03, OI-05의 일부 가정은 [인터페이스·런타임 검토](runtime-interface-review.md)에서 확인했다. JNI 로딩에는 ROS 환경의 `LD_LIBRARY_PATH`가 필요하고, 종료에는 `cancel()` 대신 `Context::shutdown()`을 쓴다. 설계 결정은 [D-01~D-06](runtime-interface-review.md#사용자-결정-결과)에서 확정했다. ROIS 구현으로 시험하기 전까지 세 항목을 `REQUIRES_VALIDATION`으로 둔다.

## 후속 버전

| ID | 시점 | 상태 | 검증할 내용 |
| --- | --- | --- | --- |
| OI-06 | v0.2 | `REQUIRES_VALIDATION` | SQLite Writer 위치·WAL 백업/체크포인트, MCAP/DB 상태 복구와 권한·retention을 고정한다. |
| OI-07 | v0.2+ | `UNVERIFIED` | RTS와 RCS의 직접 코드 반입 전 권한·라이선스를 확인한다. Humble 실제 로봇과의 QoS, 메시지/TF, RCS 외부 브리지와 토픽을 시험한다. |
| OI-08 | v0.3 | `REQUIRES_VALIDATION` | ROS clock 변경·bag seek 이후 TF 재구성, large map/scan 부하에 대한 렌더러와 coalescing 전략을 확인한다. |
| OI-09 | v0.4–v0.5 | `REQUIRES_VALIDATION` | 학습/추론 의존성의 라이선스·패키징·정확도, 분리 평가 데이터와 ground truth를 확보한다. |
| OI-10 | v0.6 | `REQUIRES_VALIDATION` | 로컬 LLM/transport와 tool 권한, 자원 제한, 근거 리포트와 비신뢰 이벤트 입력을 검증한다. |

참고 프로젝트의 빌드·테스트와 확인 근거는 [실물 분석](../02-existing-repository-analysis.md), ROIS의 구현 승인 범위는 [AGENTS.md](../../AGENTS.md)에 있다.
