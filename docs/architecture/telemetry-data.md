# 텔레메트리와 데이터 저장

[문서 홈](../README.md) · [시스템 아키텍처](system-architecture.md) · [텔레메트리 스키마](../specification/telemetry-schema.md)

## v0.1 수신

- 최초 구독은 `nav_msgs/msg/Odometry`를 대상으로 하고 이름·reliability·durability·depth를 설정으로 받는다. Graph 조회에서 이름과 타입 후보를 표시한다. QoS 불일치는 publisher가 없는 상태 및 로컬 큐 유실과 독립적으로 진단한다. v0.2 이후 `/scan`, `/imu/data`, `/tf`, `/tf_static`, `/map`, 경로, costmap, `/rosout` 등을 대상 로봇에서 확인한다. [ROS 2 Jazzy QoS](https://github.com/ros2/ros2_documentation/blob/jazzy/source/Concepts/Intermediate/About-Quality-of-Service-Settings.rst)
- 큐는 레코드 수와 레코드 최대 크기로 메모리 사용을 제한한다. 포화되면 새 레코드를 버리고 카운터를 증가시킨다. 이를 통해 가장 오래된 미소비 순서가 보존된다. 소비 시점 기준 최신 화면을 원하면 v0.2 스트림 경계에서 별도의 coalescing을 적용한다.
- 구독별 순번은 콜백에서 관측한 메시지에 대해 검증·큐 적재 전에 배정한다. 로컬 포화·입력 거부가 생기면 순번의 공백과 해당 카운터를 볼 수 있다. DDS에서 애초에 도착하지 않은 메시지는 이 순번만으로 집계할 수 없다.
- 메시지 source stamp와 수신 UTC를 구분한다. `header.stamp`의 clock domain은 토픽 설정에 따라 표기하며 알 수 없으면 unknown을 유지한다. 순번은 도착 순서이고 source stamp 역전과 ROS 시계 reset을 허용한다. 처리 구간 시간 측정은 별도 monotonic clock을 쓴다.

## v0.2 저장과 v0.4 Blackbox

| 소비 경로 | 소유자 | 유실·장애 처리 |
| --- | --- | --- |
| Studio live | Spring Boot의 클라이언트별 bounded queue | 지연 클라이언트의 샘플을 합치거나 연결을 종료하고 gap 표시를 제공한다. |
| 구조화 지표·이벤트 | Spring Boot의 한 SQLite Writer | 단일 write queue, 배치 트랜잭션, 종료 시 제한 시간 내 flush를 검증한다. 과부하, DB 오류, 미반영 데이터를 세션에 기록한다. |
| 원본 기록 | 별도 rosbag2 Recorder의 DDS 구독 | QoS override, Recorder 상태와 디스크 한도 검증. 기록 결과에는 별도 누락 증거와 상태를 남긴다. |
| Blackbox | 후속 이벤트 수집기 | 이벤트 전후 윈도와 TF static 등 latched snapshot을 보존한다. 시간창·용량 제한을 동시에 적용하고 truncation을 표시한다. |

SQLite 후보 모델은 `robots → sessions → topic_registry → metric_samples`, `sessions → event_logs / recordings / analysis_results`다. `datasets → training_runs → model_versions`와 `reports`는 후속 단계에서 추가한다. 주요 조회는 `(session_id, topic_id, received_unix_ns)` 기반 기간 검색과 커서 페이지 방식이다. 구체적 스키마, WAL 사용 조건, 체크포인트·백업·retention은 [서비스 계약](../specification/service-contracts.md) 및 [ADR-006](../decisions/ADR-006-storage.md)에서 검증한다.

Recorder는 임시 경로에 기록을 완료하고 파일 검증 후 최종 경로로 이동한다. SQLite 행은 `RECORDING → FINALIZING → READY` 또는 `FAILED`로 전이한다. 파일 시스템과 DB 간 단일 트랜잭션을 전제하지 않으므로 재시작 시 임시 경로와 최종 파일을 상태 행과 대조해 복구한다. 원본 조회는 `READY`만 허용한다. [SQLite WAL](https://sqlite.org/wal.html) · [Jazzy MCAP storage plugin](https://github.com/ros2/rosbag2/blob/jazzy/rosbag2_storage_mcap/README.md)
