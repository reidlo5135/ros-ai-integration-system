# 참고 저장소 실물 분석

[문서 홈](README.md) · [Gap Analysis](03-gap-analysis.md)

2026-12-28에 원격 기본 브랜치를 `git ls-remote --symref`로 확인했다. 아래 리비전의 추적 파일, 진입점, 매니페스트, 설정 및 테스트를 조사했다. RWA는 원격과 일치하는 로컬 리비전을 임시 복제했고, RTS 및 RCS는 원격 기본 브랜치를 임시 복제했다.

| 저장소 | 조사 리비전 | ROS·언어·빌드 | 라이선스 근거 |
| --- | --- | --- | --- |
| ros-with-ai (RWA) | `jazzy/develop/0.2.0` · [dd2b579](https://github.com/reidlo5135/ros-with-ai/tree/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c) | Jazzy, Python/rclpy와 ament_python, CMake/ament_cmake 및 rosidl, 독립 npm 데스크톱 | 루트 Apache-2.0. [LICENSE](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/LICENSE) |
| ros-telemetry-server (RTS) | `humble/develop/0.1.3` · [48cbc06](https://github.com/reidlo5135/ros-telemetry-server/tree/48cbc06d4b4b8767baefdee95347c5fa4468f06c) | Humble, Rust edition 2024, rclrs 0.7, ament_cargo, rusqlite bundled | 루트 LICENSE 파일을 찾지 못했고 매니페스트는 TODO. [Cargo.toml](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/Cargo.toml) · [package.xml](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/package.xml) |
| ros-rcs (RCS) | `humble/develop/0.1.8` · [4cbcd2e](https://github.com/reidlo5135/ros-rcs/tree/4cbcd2e13e17690363cb0790ef6022d482259800) | Humble 연동 대상, 실제 브랜치는 React/TS/Vite, Electron, npm workspaces | 루트 LICENSE 파일과 루트 패키지의 license 필드를 찾지 못함. [package.json](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/package.json) |

## ros-with-ai

| 확인한 영역 | 구현과 한계 | 근거 |
| --- | --- | --- |
| 관측 패키지 | `rwa_observer`는 C++17과 ament lint를 선언하는 단계다. 이 리비전에는 관측 노드 소스와 실행·라이브러리 타깃이 없다. Python 관측 기능은 아래 패키지에 있다. | [rwa_observer/CMakeLists.txt](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_observer/CMakeLists.txt) |
| Localization Trust | `TrustNode`는 scan/map을 구독하고 TF와 센서 값을 토대로 규칙 결과를 `/rwa/localization/trust`에 publish한다. `ConfidenceStamped`는 Header·source·score·level·evidence_tags·summary를 담는다. | [trust_node.py](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_localization_trust/rwa_localization_trust/presentation/trust_node.py) · [ConfidenceStamped.msg](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_msgs/msg/ConfidenceStamped.msg) |
| Blackbox | `RingBuffer`는 시간과 바이트 기준으로 데이터를 제한하고 latched 표본을 관리한다. `BlackboxNode`는 Nav2 상태 등으로 트리거를 구성하고 `write_event`는 CDR/MCAP bag과 이벤트 JSON을 생성한다. 원인 라벨은 규칙의 결과이며 검증된 실제 원인과 구분해야 한다. | [blackbox_node.py](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_blackbox/rwa_blackbox/presentation/blackbox_node.py) · [event_writer.py](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_blackbox/rwa_blackbox/application/event_writer.py) |
| 데이터셋·ML | `FeatureRefiner`와 `CsvDatasetWriter`는 토픽별 CSV와 manifest를 만든다. `BaselineTrainer`는 토픽별 Isolation Forest를 학습해 joblib로 저장하고 학습 행에 다시 예측을 수행한다. 이 지표를 홀드아웃 성능으로 해석할 근거는 없다. | [collector.py](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_etl_curator/rwa_etl_curator/application/collector.py) · [trainer.py](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_ml_learner/rwa_ml_learner/application/trainer.py) |
| 실행·실험 | `rwa.launch.py`는 ETL과 ML launch를 포함한다. Trust는 별도 launch다. `sim_trials`에 Gazebo 실험·map 도구 및 회귀 테스트가 있다. | [rwa.launch.py](https://github.com/reidlo5135/ros-with-ai/blob/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/rwa_bringup/launch/rwa.launch.py) · [sim_trials](https://github.com/reidlo5135/ros-with-ai/tree/dd2b579c6e7056b49584d9e7f7cf19c5a6a4339c/sim_trials) |

**실행 확인.** Ubuntu 24.04/Jazzy에서 임시 복제의 `rwa_msgs`만 colcon으로 빌드했다. Jazzy 환경과 해당 install overlay를 source한 뒤 Python pytest로 `rwa_blackbox/test`, `rwa_localization_trust/test`, `sim_trials/test_change_reference.py`, `sim_trials/test_make_world.py`를 실행해 **42개 통과**를 확인했다. 전체 workspace 빌드, Gazebo 주행, 모델 성능 재현은 미검증이다.

## ros-telemetry-server

| 확인한 영역 | 구현과 한계 | 근거 |
| --- | --- | --- |
| ROS 수집 | `main`이 Context와 basic executor를 띄우고 `RobotTelemetryServerNode::new`가 odom, IMU, scan, twist, battery, TF, rosout의 typed 구독과 QoS를 설정한다. odom 지표와 rosout 이벤트가 DB로 전달되며 나머지 구독은 해당 코드에서 로그를 남긴다. | [node.rs](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/src/rcl/node.rs) · [params.rs](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/src/rcl/params.rs) |
| 저장·설정 | Writer 스레드 하나와 `mpsc::channel`을 사용한다. 연결에 WAL을 설정하고 `metric_samples`·`event_logs`와 인덱스를 만든다. YAML의 `batch_size`, `flush_interval_ms`는 노드가 읽어 로그에 표시하지만 Writer는 레코드마다 `execute`한다. 채널 상한과 명시적인 Writer join은 이 구현에서 확인되지 않았다. | [writer.rs](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/src/db/writer.rs) · [schema.rs](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/src/db/schema.rs) · [YAML](https://github.com/reidlo5135/ros-telemetry-server/blob/48cbc06d4b4b8767baefdee95347c5fa4468f06c/config/robot_telemetry_server.yaml) |

**검증 범위.** 추적 소스에서 테스트 디렉터리와 Rust 테스트 속성을 찾지 못했다. 조사 환경은 Jazzy이며 Humble/rclrs 빌드 도구가 없어 RTS 빌드와 런타임은 미검증이다. Jazzy 적용 시 ROS 메시지 의존성, QoS, 토픽별 실제 샘플과 Native/Java 경로를 별도로 확인한다.

## ros-rcs

| 확인한 영역 | 구현과 한계 | 근거 |
| --- | --- | --- |
| 앱 구조 | npm workspaces에서 Vite 웹 앱이 공유 `DashboardShell`을 로드한다. Electron main이 개발 URL 또는 웹 빌드 파일을 연다. | [App.tsx](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/apps/web/src/app/App.tsx) · [main.mjs](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/apps/desktop/src/main.mjs) |
| 세션·시각화 | protocol에 `SessionTarget`, `RuntimeSnapshot`, MQTT 토픽 템플릿이 있다. Dashboard는 브로커 구독·명령 publish를 맡고, `SceneViewport`는 Three.js로 map, costmap, scan, path, TF를 렌더링한다. 세션 타입의 존재만으로 시뮬레이션 또는 녹화 재생 런타임을 확인할 수 없다. | [protocol](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/packages/protocol/src/index.ts) · [Dashboard](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/packages/ui/src/features/viz/pages/VizDashboardPage.tsx) · [SceneViewport](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/packages/ui/src/features/viz/components/scene/SceneViewport.tsx) |
| AI·계획 | `MCPChatPanel`은 외부 RMS 채팅 WebSocket 클라이언트다. 이 트리에는 MCP 서버와 README에 나온 standalone simulator 디렉터리가 없다. 외부 RMS, 브로커, 로봇 연결, simulator의 end-to-end 동작은 `UNVERIFIED`다. | [MCPChatPanel](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/packages/ui/src/features/viz/components/panels/MCPChatPanel.tsx) · [TODO](https://github.com/reidlo5135/ros-rcs/blob/4cbcd2e13e17690363cb0790ef6022d482259800/TODO.md) |

**실행 확인.** Node 24.19.0/npm 11.17.0에서 `npm ci --ignore-scripts`로 lockfile 의존성을 설치했다. `npm run typecheck`는 Three.js 선언 누락과 `Pose | null`/옵셔널 타입 불일치 등으로 실패했다. 별도로 실행한 `npm run build`는 chunk 크기 경고와 함께 성공했다. 루트에는 test 스크립트가 없다. 전용 Electron 패키징과 ROS 연동은 미검증이다.
