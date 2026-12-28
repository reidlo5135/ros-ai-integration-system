# Spring Boot와 ROIS Studio

[문서 홈](../README.md) · [서비스 계약](../specification/service-contracts.md) · [로드맵](../development/roadmap.md)

## Spring Boot (v0.2)

모듈러 모놀리스로 시작한다. Web 요청 스레드, Native 배치 소비, SQLite Writer, WebSocket 전송의 책임과 실행 경계를 명확히 둔다.

| 모듈 | 책임 |
| --- | --- |
| `nativebridge` | `rois-bridge` 라이브러리 초기화, 세션마다 핸들 하나를 연결, 배치 전달, 상태·오류 번역과 종료 순서 |
| `robot` / `session` | 로봇 식별, 구성, 세션 수명주기와 접근 범위 |
| `telemetry` / `streaming` | 구조화 데이터 검증·저장·조회, 클라이언트별 live stream 권한 및 큐 |
| `recording` / `replay` | Recorder 관리, MCAP 경로·상태, replay cursor와 시간 구간 |
| `analytics` / `training` / `model` / `report` | 후속 분석 잡, 모델 등록, 근거를 가진 리포트 |
| `security` / `diagnostics` | 권한 확인, readiness·상태·유실·Writer 지표 관측 |

종료 시 새 세션 요청과 스트림 등록을 막고 구독 해제, 남은 배치 소비, Java 폴러, Native Runtime을 차례로 정리한다. 수신한 구조화 데이터 Writer와 Recorder 종료 결과를 확인하고 세션 상태를 저장한 뒤 DB를 닫는다. Native 종료 실패, Writer timeout, Recorder 오류 중 어느 경로에서 발생했는지 상태로 남긴다. REST와 WebSocket을 우선한다. MQTT(RCS 읽기 연동) 및 gRPC(격리 서비스)는 use case와 장애 요구가 정해진 뒤 선택한다.

## ROIS Studio (v0.3)

- 상단에서 로봇·세션·Live/Replay를 선택한다. 왼쪽 Canvas에 map/scan/TF·현재 자세·원본 경로를 표시한다. v0.3의 오른쪽 Canvas는 선택한 기록의 경로를 비교하고, 분석 엔진이 도입되면 분석 결과·예측 경로·confidence 레이어도 제공한다.
- 두 Canvas의 시간 커서는 공유한다. 카메라 동기화는 선택 기능으로 두고, frame과 timestamp가 맞는 레이어를 비교한다. TF 부족, 수신 지연, 분석 공백은 화면의 데이터 상태로 표현한다.
- Robot Card는 연결·샘플 시점·유실·배터리·모델 버전 등을 데이터가 있는 범위에서 표시한다. 하단에는 지표 그래프, 이벤트 타임라인, Replay 조작을 배치한다. 스트림 수신과 렌더링을 분리하고 높은 빈도의 표본은 그래프/프레임 수준에서 downsample한다.
- 먼저 Live Monitoring과 Blackbox/Replay의 사용 흐름을 검증하고 Analytics Workbench, ML Workbench, AI Copilot을 후속 단계에서 연다. Replay는 ROIS 내부 읽기 경로에서 실행해 실제 로봇의 ROS Domain에 명령이나 bag 토픽을 내보내지 않는다.
- React Web Core를 Vite로 빌드하고 Electron은 같은 renderer를 사용한다. Desktop shell의 Node integration을 끄고 context isolation과 sandbox를 유지한다. IPC는 필요한 경우 목적이 고정된 좁은 계약으로 추가한다. [Electron Security](https://www.electronjs.org/docs/latest/tutorial/security)
