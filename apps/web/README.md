# @rais/web

RAIS Studio다. 로봇의 상태와 지표를 보여 주는 대시보드, 3D·2D 디지털 트윈, 기록 재생, URDF/TF 검증, SLAM 지도와 Nav2 Abort 진단 화면을 제공한다. React와 Vite로 만든 클라이언트 전용 앱이며 `@rais/contracts`의 REST와 WebSocket만 쓴다. 로봇을 제어하는 기능은 없다.

## 실행

```sh
npm ci
npm run build:web                      # apps/web/dist
RAIS_WEB_DIR=$PWD/apps/web/dist npm start -w @rais/server   # http://127.0.0.1:3000
```

개발할 때는 서버를 켜 두고 `npm run dev -w @rais/web`을 쓴다. 서버 주소가 다르면 `RAIS_SERVER_URL`로 알려 준다. 서버 설정은 [서버 README](../server/README.md)에 있다.

## 시험

`npm run test:web`은 타입 검사와 vitest를 실행한다. ROS, 서버, GPU가 필요 없다. 가짜 서버는 요청을 계약의 스키마로 검사한다. fixture는 `tests/integration/v0.3/fixtures`를 함께 쓴다.

## 구조

| 폴더 | 내용 |
| --- | --- |
| `src/api` | 계약의 경로로 호출하고 응답을 검증하는 클라이언트 |
| `src/feeds` | `/ws/v1/live`와 `/ws/v1/replay` 연결. React와 독립적이다. |
| `src/data` | 시계열 버퍼, 다운샘플링, 궤적, TF 트리, 지도·SDF·URDF 파서 |
| `src/scene` | three.js 장면. React와 독립적이다. |
| `src/components`, `src/app.tsx` | 화면 |

초당 수백 건의 샘플은 React 상태에 넣지 않는다. `TelemetryStore`에 쌓고, 차트는 100 ms, 3D는 50 ms마다 바뀐 것이 있을 때만 다시 그린다.

## 알아둘 점

- **기준 프레임**: Live 샘플에는 TF가 없다. Replay에서 두 궤적을 비교하려면 뷰어의 "기준"을 `odom`으로 바꾼다. 그러면 지도가 움직이고 두 odom이 겹친다. 두 세션 사이에 odom이 초기화됐다면 원점은 다르다.
- **Live의 URDF**: odometry로 base만 움직인다. 바퀴 같은 조인트는 TF가 있는 Replay에서만 움직인다.
- **메시**: URDF의 메시 파일은 이름이 같은 glTF Asset으로 보여 준다(`meshes/plate.stl` → `plate.gltf`). 없으면 상자로 표시하고 목록에 적는다.
- **잘못된 URDF**: 순환하거나 끊긴 조인트를 빼고 보여 주며 무엇을 뺐는지 적는다. 원본 파일은 바뀌지 않는다.
- **glTF**: 리소스를 내장한 단일 파일만 연다. 외부 주소는 읽지 않는다.
- **SDF**: 기본 도형만 보여 준다. 메시, `include`, `relative_to`는 목록에 적는다.
- **지도 이미지**: YAML의 `image`와 이름이 같은 Asset을 먼저 쓴다. 지도 검사는 항상 이 이미지를 쓴다.
- **AI 진단**: 결함과 위험 구역은 `map` 프레임에 그린다. 영역을 누르면 목록의 항목이 열리고, 목록을 누르면 카메라가 그 영역으로 간다. 파라미터는 추천만 보여 주며 적용하는 버튼은 없다.
- **위험 구역 색**: 진할수록 점수가 높다. 흰 원은 선택한 Abort에서 로봇이 있던 위치와 그 불확실성이다. TF가 없는 Live에서는 로봇과 지도 위 영역의 위치가 맞지 않을 수 있다.
