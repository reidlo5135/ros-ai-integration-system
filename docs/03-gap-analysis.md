# Gap Analysis

[문서 홈](README.md) · [커밋과 소스 근거](02-existing-repository-analysis.md) · [로드맵](development/roadmap.md)

`Reuse`는 확인한 테스트 시나리오, 데이터 아이디어, 계약 지식의 재사용을 뜻한다. `Refactor`는 기존 개념을 새 경계에 맞춰 조정한다. `Rewrite`는 새 스택으로 기능을 다시 만든다. `Replace`는 책임이나 구현 방식을 바꾼다. `Deprecate`는 ROIS 통합 대상에서 제외하는 결정을 뜻한다. `New Implementation`은 조사한 세 범위에 대응 구현이 없는 경우다. 코드 반입 판단은 라이선스 확인과 별개로 진행한다.

| 우선 | 기존 근거 | 분류 | ROIS 설계 및 완료 조건 |
| --- | --- | --- | --- |
| v0.1 | RWA `rwa_observer/CMakeLists.txt`의 패키지 틀, RTS `RobotTelemetryServerNode::new`의 typed 구독 | `New Implementation` | C++20 Context/Executor와 Topic Discovery를 만든다. Java가 graph 탐색과 subscribe/unsubscribe를 확인해야 한다. |
| v0.1 | RTS `configure_qos`의 파라미터와 토픽별 QoS | `Rewrite` | Jazzy `rclcpp` 기반 정책을 작성하고 reliable/best-effort 호환성, 추후 transient-local 수신을 검증한다. |
| v0.1 | RTS `SqliteWriterHandle`의 비동기 전달, RWA `RingBuffer`의 용량 제한 | `Replace` | 수신 큐에 메모리 한도를 두고 drop-new와 손실 카운터를 검증한다. Blackbox의 시간창은 v0.4에 별도로 적용한다. |
| v0.1 | 세 기준 리비전의 바운더리 조사 | `New Implementation` | C ABI/JNI, Java 소유 direct buffer, ABI 버전, 배치 디코딩을 검증한다. |
| v0.2 | RTS `run_writer`, `CREATE_TABLES` | `Refactor` | Writer 하나와 지표·이벤트 구분을 유지하고 배치 트랜잭션, 세션 FK, 스키마 버전, 상태 전파를 정의한다. SQLite 파일 호환성은 별도 이관 대상이다. |
| v0.2–v0.4 | RWA `write_event`, `RingBuffer.cut`, Blackbox 테스트 | `Reuse` | 이벤트 전후 시간창, latched snapshot, 재생·디스크 한도 시험을 참고한다. rosbag2/MCAP 원본과 SQLite index의 일치 여부를 검증한다. |
| v0.2 | RCS `SessionTarget`과 토픽 템플릿 | `Refactor` | 세션 식별·조회 권한을 Spring Boot가 소유한다. ROS namespace, 로봇, 세션 식별자는 각자 독립적으로 모델링한다. |
| v0.3 | RCS `SceneViewport`, Web/Electron 작업 공간 | `Refactor` | UI 경계와 시각화 입력을 참고해 ROIS 고유의 Dual Canvas와 REST/WS 입력을 설계한다. 좌표·시간 기준이 동일한지 테스트한다. |
| v0.3+ | RCS 조이스틱·명령 publish와 외부 RMS에 연결된 채팅 | `Deprecate` | 로봇 제어 버튼과 MQTT 명령을 초기 ROIS 범위에서 제외한다. AI 도구는 ROIS Backend에 좁은 조회 권한으로 연동한다. |
| v0.4 | RWA `judge`, scan/map/TF evidence, `sim_trials` | `Refactor` | 동일 입력에서 Python 규칙 기준선을 재현하고 C++ 결과의 허용 오차와 오탐을 비교한다. |
| v0.5 | RWA `CsvDatasetWriter`, `DatasetBuilder`, `BaselineTrainer` | `Rewrite` | CSV·manifest 구조와 Isolation Forest 기준선은 비교에 활용한다. C++ 경로에서 학습/평가 분리와 버전 일치, 추론 검증을 추가한다. |
| v0.6 | RCS `MCPChatPanel`의 상태·이벤트 UI | `New Implementation` | 로컬 MCP 서버/Host와 읽기 도구 계약을 ROIS에 구현한다. 실제 데이터·모델 버전·분석 시간 범위로 응답을 재현한다. |

## 마이그레이션 판단

- RWA의 실행 환경은 Jazzy와 맞지만 Python 알고리즘·ROS 인터페이스를 C++ SDK에 그대로 옮길 수 없으므로 테스트 입력·결과와 실행 계약을 먼저 고정한다.
- RTS의 Humble/rclrs·ament_cargo 관측 코드는 라이브러리 단위 포팅보다 C++/ament_cmake 재구성이 적합하다. QoS와 토픽 타입·이름, 메시지 필드 단위, 종료 및 DB flush 동작을 Jazzy에서 각각 검증한다.
- RCS의 Humble 표기는 로봇 측 연동 문맥이다. 현재 웹 클라이언트는 ROS 패키징 없이 MQTT/WS를 사용하므로 UI 참조와 ROS 브리지 호환성 검증은 독립적으로 진행한다.
- Git 스냅숏에 없는 외부 런타임, 시뮬레이터, 배포 구성의 호환성은 `UNVERIFIED`다. [미결 항목](reviews/open-issues.md)
