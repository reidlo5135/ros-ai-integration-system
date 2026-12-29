# @rais/server

RAIS 플랫폼 서버다. `@rais/sdk`로 Odometry를 받아 SQLite에 저장하고, WebSocket으로 전달하며, `ros2 bag record`로 MCAP을 기록하고, Nav2 Abort 전후의 데이터를 번들로 남긴다. REST와 WebSocket 형식은 [서비스 계약](../../docs/specification/service-contracts.md)을 따른다.

## 실행

```sh
npm ci
npm run build          # C++와 @rais/sdk
npm run build:server   # @rais/contracts와 서버
cp apps/server/config.example.json apps/server/config.json   # 로봇의 Domain ID와 토픽에 맞게 수정
RAIS_CONFIG=$PWD/apps/server/config.json npm start -w @rais/server
```

`npm start -w`는 `apps/server`에서 실행되므로 `RAIS_CONFIG`에는 절대 경로를 쓴다. 파일 안의 상대 경로는 그 파일의 폴더가 기준이다. 설정 항목과 기본값은 [`src/config.ts`](src/config.ts)에 있고, `RAIS_HOST`, `RAIS_PORT`, `RAIS_DATA_DIR`이 파일의 값보다 우선한다.

**인증이 아직 없다.** 기본값은 `127.0.0.1`이며, 다른 주소로 열면 그 주소에 닿는 누구나 접근할 수 있다. 브라우저 요청은 이 컴퓨터와 `allowedOrigins`의 Origin만 받는다.

## 시험

| 명령(저장소 루트) | 내용 |
| --- | --- |
| `npm run test:server` | 가짜 SDK, 가짜 recorder. ROS가 필요 없다. |
| `npm run test:server:ros` | 실제 `@rais/sdk`, `ros2 bag record`, Nav2 액션. 먼저 `npm run build`가 필요하다. |

`RAIS_TEST_DOMAIN_ID`(기본 77)로 Domain을, `RMW_IMPLEMENTATION`으로 RMW를 정한다. 동시에 실행할 때는 Domain을 나눈다.

## 데이터 폴더

| 경로 | 내용 |
| --- | --- |
| `rais.sqlite` | 모든 상태와 지표 |
| `recordings/<id>/` | 검증을 마친 bag. 기록 중에는 `recordings/.partial/<id>/` |
| `recordings/logs/<id>.log` | recorder 출력 |
| `blackbox/<id>.jsonl` | 번들의 Odometry 원본, Nav2 상태, 이벤트 |
| `server.lock` | 한 폴더를 두 서버가 쓰지 못하게 하는 잠금 |

## 계약 밖의 운영 경로

`@rais/contracts`에 없으며 Studio가 의존하면 안 된다.

- `GET /internal/v1/diagnostics`: 이벤트 루프 지연, SQLite batch 시간, 단계별 손실, SDK 상태
- `POST /internal/v1/diagnostics/event-loop/reset`: 이벤트 루프 지연을 새로 측정
- `POST /internal/v1/sessions/{sessionId}/nav2-abort`: abort가 난 것처럼 번들을 만든다. 본문은 `{ "reason": "..." }`(선택)이고 202와 `{ eventId, bundleIds }`를 돌려준다. `blackbox.controlTrigger`가 `true`일 때만 동작하며 로봇에는 아무것도 보내지 않는다.

## 동작에서 알아둘 점

- SDK가 프로세스에 하나이므로 실행 중인 세션도 하나다. 두 번째 생성 요청은 409다.
- 지표 이름은 `position.x`, `orientation.w`, `linearVelocity.x`, `angularVelocity.z` 형식이다. Feature 매니페스트가 같은 토픽에 선언한 `metricAdapters`는 그 ID를 이름으로 하여 추가된다. `fieldPath`는 `nav_msgs/Odometry`의 필드 이름을 따른다.
- `loss.writerDropped`는 지표 행 수이고 `nativeDropped`, `nativeRejected`는 메시지 수다.
- Nav2 액션 상태와 파라미터는 [`ros/nav2_monitor.py`](ros/nav2_monitor.py)가 읽는다. scan, TF, costmap은 여기서 개수와 시각만 세고 내용은 MCAP에 있다.
- recorder는 publisher를 따로 찾으므로 SDK보다 늦게 시작할 수 있다. 늦은 시간은 recording의 `loss.evidence`에 남는다.
