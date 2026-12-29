# @rais/server

RAIS 플랫폼 서버다. `@rais/sdk`로 Odometry를 받아 SQLite에 저장하고, WebSocket으로 전달하며, `ros2 bag record`로 MCAP을 기록하고, Nav2 Abort 전후의 데이터를 번들로 남긴다. v0.3부터 기록을 재생하고, 모델과 지도 파일을 보관하며, `services/ai`에 STEP 변환과 URDF/TF 검증을 맡긴다. v0.4부터 SLAM 지도 결함과 Nav2 Abort 원인 분석도 맡기고 리포트와 위험 구역을 저장한다. REST와 WebSocket 형식은 [서비스 계약](../../docs/specification/service-contracts.md)을 따른다.

## 실행

```sh
npm ci
npm run build          # C++와 @rais/sdk
npm run build:server   # @rais/contracts와 서버
cp apps/server/config.example.json apps/server/config.json   # 로봇의 Domain ID와 토픽에 맞게 수정
RAIS_CONFIG=$PWD/apps/server/config.json npm start -w @rais/server
```

`npm start -w`는 `apps/server`에서 실행되므로 `RAIS_CONFIG`에는 절대 경로를 쓴다. 파일 안의 상대 경로는 그 파일의 폴더가 기준이다. 설정 항목과 기본값은 [`src/config.ts`](src/config.ts)에 있고, 환경 변수가 파일의 값보다 우선한다.

| 환경 변수 | 설정 | 기본값 |
| --- | --- | --- |
| `RAIS_HOST`, `RAIS_PORT`, `RAIS_DATA_DIR` | `host`, `port`, `dataDir` | `127.0.0.1`, `3000`, `data` |
| `RAIS_AI_URL` | `ai.url` | `http://127.0.0.1:8000` |
| `RAIS_AI_STAGING_DIR` | `ai.stagingDir` | `<dataDir>/staging` |
| `RAIS_WEB_DIR` | `webDir`. 빌드한 Studio(`apps/web/dist`) | 없음. API만 제공 |

STEP을 변환하려면 `services/ai`도 같은 `RAIS_AI_STAGING_DIR`로 실행한다. AI 엔진이 꺼져 있어도 변환, URDF/TF 검증, 진단을 뺀 나머지는 동작한다.

**인증이 아직 없다.** 기본값은 `127.0.0.1`이며, 다른 주소로 열면 그 주소에 닿는 누구나 접근할 수 있다. 브라우저 요청은 이 컴퓨터와 `allowedOrigins`의 Origin만 받는다.

## 시험

| 명령(저장소 루트) | 내용 |
| --- | --- |
| `npm run test:server` | 가짜 SDK, recorder, MCAP reader, AI 엔진. ROS가 필요 없다. |
| `npm run test:server:ros` | 실제 `@rais/sdk`, `ros2 bag record`, Nav2 액션, MCAP 재생과 비발행 확인, 실제 AI 엔진을 쓴 진단. 먼저 `npm run build`가 필요하다. |

`RAIS_TEST_DOMAIN_ID`(기본 77)로 Domain을, `RMW_IMPLEMENTATION`으로 RMW를 정한다. 동시에 실행할 때는 Domain을 나눈다.

## 데이터 폴더

| 경로 | 내용 |
| --- | --- |
| `rais.sqlite` | 모든 상태와 지표 |
| `recordings/<id>/` | 검증을 마친 bag. 기록 중에는 `recordings/.partial/<id>/` |
| `recordings/logs/<id>.log` | recorder 출력 |
| `blackbox/<id>.jsonl` | 번들의 Odometry 원본, Nav2 상태, 이벤트 |
| `assets/<id>` | 올린 파일과 변환 결과. 사용자가 준 이름은 DB에만 있다. |
| `staging/<jobId>/` | 변환 중인 STEP과 glTF. 끝나면 지운다. |
| `server.lock` | 한 폴더를 두 서버가 쓰지 못하게 하는 잠금 |

## 계약 밖의 운영 경로

`@rais/contracts`에 없으며 Studio가 의존하면 안 된다.

- `GET /internal/v1/diagnostics`: 이벤트 루프 지연, SQLite batch 시간, 단계별 손실, SDK 상태, 재생 중인 run과 reader 수
- `POST /internal/v1/diagnostics/event-loop/reset`: 이벤트 루프 지연을 새로 측정
- `POST /internal/v1/sessions/{sessionId}/nav2-abort`: abort가 난 것처럼 번들을 만든다. 본문은 `{ "reason": "..." }`(선택)이고 202와 `{ eventId, bundleIds }`를 돌려준다. `blackbox.controlTrigger`가 `true`일 때만 동작하며 로봇에는 아무것도 보내지 않는다.

## 동작에서 알아둘 점

- SDK가 프로세스에 하나이므로 실행 중인 세션도 하나다. 두 번째 생성 요청은 409다.
- 지표 이름은 `position.x`, `orientation.w`, `linearVelocity.x`, `angularVelocity.z` 형식이다. Feature 매니페스트가 같은 토픽에 선언한 `metricAdapters`는 그 ID를 이름으로 하여 추가된다. `fieldPath`는 `nav_msgs/Odometry`의 필드 이름을 따른다.
- `loss.writerDropped`는 지표 행 수이고 `nativeDropped`, `nativeRejected`는 메시지 수다.
- Nav2 액션 상태와 파라미터는 [`ros/nav2_monitor.py`](ros/nav2_monitor.py)가 읽는다. scan, TF, costmap은 여기서 개수와 시각만 세고 내용은 MCAP에 있다.
- recorder는 publisher를 따로 찾으므로 SDK보다 늦게 시작할 수 있다. 늦은 시간은 recording의 `loss.evidence`에 남는다.

### Replay

- [`ros/mcap_reader.py`](ros/mcap_reader.py)는 bag을 읽기만 한다. ROS 노드도 context도 만들지 않으므로 어떤 Domain에도 나타나지 않는다. 서버가 죽으면 stdin이 닫혀 함께 끝난다.
- `ENDED`에서 `play`는 409다. 먼저 seek해야 하고 그 뒤 상태는 `PAUSED`다. 재생 중 seek하면 새 `epoch`로 계속 재생한다.
- reader가 늦으면 재생 시계가 기다린다. 프레임을 건너뛰지 않는다. 받는 쪽이 느려 4 MiB가 밀리면 그 연결만 1013으로 끊는다.
- 보거나 제어하는 사람이 없는 run은 10분 뒤 지운다. run은 8개까지이며 넘으면 429다.
- TF에서 비유한 값과 빈 프레임 이름은 뺀다.

### Asset과 AI 엔진

- 변환은 한 번에 하나씩 한다. AI 엔진이 꺼져 있으면 요청은 202로 받고 Job이 `FAILED`가 된다.
- 변환을 기다리거나 변환 중인 STEP은 지울 수 없다(409).
- 파일 하나의 한도는 256 MiB다(`assets.maxFileBytes`). STEP은 AI 엔진과 같은 32 MiB(`assets.maxStepBytes`)이며 넘으면 업로드가 400으로 거부된다.
- URDF/TF 검증에서 AI 엔진의 `INVALID_ARGUMENT`는 400, 그 밖의 오류와 연결 실패는 503이다.
- `sessionId`로 검증하려면 `READY` 기록이 있어야 한다(없으면 409). 지연 통계에서 기록 시각과 1시간 넘게 차이 나는 stamp는 뺀다.

### 진단

- 스캔, TF, `cmd_vel`, costmap은 MCAP에서 읽는다. 진단하려면 `nav2`의 토픽이나 `recordTopics`에 `/tf`, `/tf_static`, `/scan`, `/cmd_vel`, local costmap을 넣어 기록한다. 없는 자료는 리포트의 `missing`에 적힌다.
- 기록을 읽는 프로세스는 재생용과 따로 띄우고 분석이 끝나면 끝낸다. 재생과 같은 [`ros/mcap_reader.py`](ros/mcap_reader.py)이며 ROS에 연결하지 않는다.
- Abort는 번들의 시간창과 관계없이 최소 앞 20초, 뒤 1초를 읽는다. `READY` 기록이 없으면 번들의 Odometry만으로 분석하고 `recordingId`는 `null`이다.
- 지도 프레임의 이름은 `map`으로 고정돼 있다.
- 리포트와 위험 구역은 한 트랜잭션에서 바꾼다. 같은 번들을 다시 분석하면 새 리포트가 생기고 위험 구역에는 가장 새 것만 센다.
- 기록을 읽는 시간은 `replay.analysisTimeoutMs`, AI 엔진을 기다리는 시간은 `ai.diagnosticsTimeoutMs`로 제한한다.
