# 설계 검토 결과

[문서 홈](../README.md) · [ADR 인덱스](../decisions/README.md) · [미결 항목](open-issues.md)

> 최초 설계에 대한 검토 기록이다. JNI·Spring Boot에 관한 내용은 [ADR-013](../decisions/ADR-013-napi-nestjs.md)으로 대체됐다.

## 근거에 따른 설계 조정

| 사용자 초안의 방향 | 이번 제안과 근거·트레이드오프 |
| --- | --- |
| 정적 및 동적 Topic Subscription, Telemetry Worker | v0.1에서 graph 목록과 설정에 따른 typed Odometry 구독·직접 큐 소비를 먼저 검증한다. 추가 Worker와 generic serializer를 미루면 JNI·수명주기 검증이 좁아지며 다른 메시지 유형의 처리량 검증도 후속으로 미뤄진다. [ADR-002](../decisions/ADR-002-native-sdk.md) |
| Native에서 SQLite 및 원본 저장 경로로 분기 | v0.2에는 Spring Boot single SQLite Writer와 별도 rosbag2 Recorder를 제안한다. 세션 상태를 한 곳에서 관리하고 live 큐 유실을 원본과 분리할 수 있다. 추가 ROS 구독 비용과 파일·DB 상태의 재시작 복구가 생긴다. [ADR-006](../decisions/ADR-006-storage.md) |
| DirectByteBuffer와 메모리 복사 최적화 검토 | Java 소유 버퍼와 pull 배치를 제안한다. Native 메모리의 외부 수명을 단순화하는 대신 인코딩 비용이 있으므로 C ABI 경로와 JNI 경로를 따로 측정한다. [ADR-004](../decisions/ADR-004-native-abi-jni.md) |
| 원본 프로젝트의 C++ observer, 배치 기록, 시뮬레이터 활용 | RWA Observer C++ 타깃 부재, RTS 레코드 단위 쓰기, RCS standalone simulator 부재를 확인했다. 구현 범위와 실험의 재사용을 분리하고 Jazzy에서 새로 검증한다. [실물 분석](../02-existing-repository-analysis.md) · [Gap Analysis](../03-gap-analysis.md) |

## 교차 검토

- [요구사항](../01-requirements.md) R01~R06의 v0.1 범위와 [검증 전략](../development/test-strategy.md) T01~T06의 증거를 연결했다. 이후 기술은 [로드맵](../development/roadmap.md)의 단계에 배치했다.
- Native SDK의 유효 핸들, 메모리 소유자와 stop 순서를 [Native 아키텍처](../architecture/native-sdk.md)와 [C ABI](../specification/native-api.md)에 일치시켰다. C 경계 버전, payload encoding, 외부 서비스 버전은 각각 용도가 다르다.
- v0.2 이후 [서비스 계약](../specification/service-contracts.md)과 [데이터 소유권](../architecture/telemetry-data.md)에서 세션과 기록 상태, Writer 소유권, live/저장 유실 정책을 맞췄다. 재생은 ROIS 읽기 경로에 한정한다.
- [분석 엔진](../architecture/intelligence-copilot.md)과 [Observer-first ADR](../decisions/ADR-012-observer-first.md)은 같은 제어 권한 경계를 사용한다. 예측·진단의 근거 결합과 저장 결과 조회를 우선한다.
- Native crash에 따른 JVM 종료, 큐·QoS 포화, 라이선스 불명확, DB/파일 복구가 주요 위험이다. 사용자 검토 및 PoC 이후 확정할 판단은 [미결 항목](open-issues.md)에 남겼다. ROIS의 구현 시험과 성능 측정은 아직 시작 전이다.
- 작성된 Markdown 34개가 [문서 인덱스](../README.md)에서 연결되는지 확인하고, 상대 링크, 고정 리비전의 소스 경로 28개, Mermaid 다이어그램 5개 렌더링을 검증했다.
