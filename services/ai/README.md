# RAIS Python AI service

Python 3.11 이상에서 실행한다. HTTP와 URDF/TF 검증은 표준 라이브러리만, SLAM 지도와 Abort 진단은 NumPy를 사용한다. STEP 변환은 선택 의존성 `cadquery-ocp-novtk`의 Open CASCADE 커널을 사용한다. NestJS와 Python은 각자 실행하며 CAD 작업에 동일한 절대 staging 경로를 넘긴다.

```sh
python3 -m venv /tmp/rais-ai-venv
/tmp/rais-ai-venv/bin/python -m pip install -e './services/ai[cad,test]'
export RAIS_AI_STAGING_DIR=/tmp/rais-ai-staging
/tmp/rais-ai-venv/bin/python -m rais_ai
```

기본 주소는 `127.0.0.1:8000`이다. `--host`, `--port`, `--staging-root` 또는 `RAIS_AI_HOST`, `RAIS_AI_PORT`, `RAIS_AI_STAGING_DIR`로 지정한다. NestJS의 `RAIS_AI_URL`은 Python 서버를, `RAIS_AI_STAGING_DIR`은 같은 staging 위치를 가리킨다. 설치 없이 진단만 실행하려면 NumPy가 있는 환경에서 `PYTHONPATH=services/ai python3 -m rais_ai`를 사용한다.

| 경로 | 처리 |
| --- | --- |
| `GET /health` | `urdf-tf`, `slam-map`, `abort` 및 가용한 CAD 기능과 백엔드 상태 |
| `POST /v1/urdf-tf/validate` | 인라인 `urdfXml`, 선택적 TF 스냅숏·지연 통계·Kinematics 프로파일에서 `status`, `summary`, `issues` 계산 |
| `POST /v1/slam-map/analyze` | 지도와 스캔에서 결함 4종의 위치, 근거, 파라미터 추천 계산 |
| `POST /v1/abort/analyze` | Abort 전후 요약에서 원인 5종의 점수, 근거, 파라미터 추천, 위험 구역 계산 |
| `POST /v1/cad/step-to-gltf` | staging의 STEP 입력을 내장 버퍼를 포함한 단일 `.gltf` 출력으로 변환 |

HTTP 요청·응답 기준은 [공유 계약](../../docs/specification/service-contracts.md#v03-python-ai-내부-http)과 [`AI_HTTP_ROUTES`](../../packages/contracts/src/ai-http.ts)다. `/openapi.json`은 그 스키마에서 생성한 OpenAPI 문서를 제공한다. 런타임은 경로 제한과 분포 순서 등 추가 조건도 검증한다. CAD 의존성이 없으면 `/health`는 `DEGRADED`이며 변환 요청은 HTTP 503과 `code: "UNAVAILABLE"`, `message`의 `CAD_BACKEND_UNAVAILABLE` 식별자 및 설치 안내를 반환한다. URDF 진단은 같은 환경에서도 사용할 수 있다.

## URDF와 TF 진단 기준

- 링크·조인트 트리, 지원 조인트의 origin·축·범위, visual·collision·inertial, Gazebo 및 링크의 sensor 프레임을 파싱한다. XML DTD·엔티티와 외부 모델 경로는 평가하지 않는다.
- URDF·TF 순환, 여러 부모, 잘못된 링크 참조, 누락·고아 프레임과 고정 변환 불일치를 보고한다. 로봇 트리에 이어지는 `map`, `odom`, `world`는 외부 기준 프레임으로 취급한다.
- 센서 원점과 차체의 box·cylinder·sphere collision을 zero-configuration에서 비교한다. LiDAR 비광학 장착 프레임의 차체 기준 기울기 45° 초과, URDF와 고정 TF의 0.05 m 또는 15° 초과 차이는 초기 진단 임계다. 메시 충돌, 동적 조인트 자세와 센서별 허용 범위는 별도 검증이 필요하다.
- 동적 TF의 p95 지연 100 ms 초과, 최대 지연 200 ms 초과 및 5 Hz 미만을 경고한다. 제공된 통계를 검사하므로 스냅숏만 있을 때 지연·주파수를 추정하지 않는다.
- `diff_drive`·`ackermann`은 URDF의 휠 조인트와 장착 위치·기본 형상에서 트랙폭과 휠 반경을 추정하고 프로파일 범위와 대조한다. Ackermann은 조향 조인트 범위와 휠베이스를 검사하며 최소 회전반경은 조향각·휠베이스의 자전거 모델 추정치다. 메시 바퀴의 실측 반경과 주행 데이터 대조는 후속 검증 범위다.

## SLAM 지도 진단 기준

`slam-map-rules/1.0.0`은 모두 규칙이며 학습한 모델이 없다. 기준은 [`slam_map.py`](rais_ai/diagnostics/slam_map.py) 앞부분의 상수다.

| 결함 | 판정 |
| --- | --- |
| `DRIFT` | 1 m 안에서 0.20 m 또는 3° 넘게 옮긴 pose가 빔을 10%p 이상 더 맞히는 스캔이 4개 이상 이어진다. 절반이 넘으면 `scope: "global"`이다. |
| `GHOST_OBSTACLE` | 지도에 있는 장애물(4셀 이상)을 여러 스캔(중앙값 5개 이상)의 빔이 통과한다. |
| `DOUBLE_WALL` | 나란한 벽이 0.08~0.45 m 간격으로 1 m 이상 겹친다. 간격이 0.20 m보다 좁으면 2.5 m 이상이어야 한다. |
| `CORRIDOR_SKEW` | 벽의 과반이 같은 직각 방향을 따르는 지도에서 3 m 이상의 벽이 2~12° 기울었다. |

- 스캔 대부분이 지도와 맞지 않으면 장애물 판정의 근거가 없으므로 `GHOST_OBSTACLE`은 `NO_DATA`다.
- `map_saver`의 픽셀(0, 205, 254)만 있는 지도에서 205는 항상 unknown이다. `free_thresh: 0.25`로 저장한 예전 지도를 그대로 해석하면 unknown이 free가 되기 때문이다.
- 과반이 따르는 방향이 없으면 `CORRIDOR_SKEW`는 `NO_DATA`다. 방향이 틀어진 채 같은 곳을 두 번 지나면 주로 `DOUBLE_WALL`로 나온다.
- 원래 기울어진 벽과 실제로 두 겹인 벽은 지도만 보고 구분할 수 없다.

## Abort 원인 분석 기준

- [`abort_features.py`](rais_ai/diagnostics/abort_features.py)가 14개 지표(`abort-features/1`)를 계산한다. 자료가 없는 지표는 `None`이다. 마지막으로 움직인 6초와 Abort 전 10초를 본다.
- [`abort.py`](rais_ai/diagnostics/abort.py)의 규칙(`abort-rules/1.1.0`)과 softmax 모델(`abort-softmax/1.0.0`)의 점수를 반씩 섞는다. 규칙의 근거가 없는 원인은 모델이 지지해도 확정하지 않는다.
- **위치가 확실하지 않은 로봇에는 장애물과의 거리를 줄이는 변경을 추천하지 않는다.** 위치 근거가 기준을 넘으면 막힌 costmap을 원인으로 세지 않고, 기준의 절반만 넘어도 `COSTMAP_INFLATION`을 확정하지 않는다. 모든 추천은 마지막에 [`safety.py`](rais_ai/diagnostics/safety.py)를 거치며, 위치가 확실하지 않거나 기록되지 않았으면 `inflation_radius` 축소와 `cost_scaling_factor` 증가를 뺀다.
- 모델은 **합성 데이터로만** 학습했다. 가중치는 `abort_model.json`에 있고 추론에는 NumPy만 쓴다. 특징 스키마가 다르면 시작할 때 거부한다.
- [`risk_zones.py`](rais_ai/diagnostics/risk_zones.py)는 반경 1 m 안에 Abort가 가장 많은 곳부터 묶는다. 입력 순서와 무관하게 결과가 같다.

모델을 다시 학습하거나 저장된 모델이 재현되는지 확인한다. 학습 코드는 패키지에 포함하지 않는다.

```sh
cd services/ai
PYTHONPATH=. python3 -m training.abort_train           # abort_model.json을 다시 만든다
PYTHONPATH=. python3 -m training.abort_train --check   # 파일을 바꾸지 않고 비교하고 정확도를 출력한다
```

## STEP 변환 기준

Open CASCADE로 STEP root를 읽고 BRep 표면을 삼각분할한다. 입력의 단일 `mm` 또는 `m` 선언을 감지해 metre로 정규화한다. 명시적 `sourceUnit`이 STEP 선언과 다르면 형상 수치를 지정한 단위로 재해석하고 응답에 경고를 남긴다. 기본 Z-up은 `(x, y, z) → (x, z, -y)`로 회전하고 Y-up은 축을 유지한다. 곡면 기준은 OCP mm 좌표에서 선형 편차 1 mm와 각도 편차 0.2 rad이다. GLB는 동일 삼각형을 사용하는 테스트 fixture 형식이며 HTTP 변환 출력은 `.gltf`다. [Open CASCADE STEP reader](https://occt3d.com/dev/doc/refman/html/class_s_t_e_p_control___reader.html)

파일은 입력과 출력 각각 32 MiB, 메시에는 50만 정점·25만 삼각형·좌표 절댓값 10 km의 상한을 둔다. 작업은 최대 60초, Linux worker의 주소 공간은 최대 1.5 GiB다. 출력은 작업을 마친 뒤 등록하며 이미 존재하는 파일을 덮어쓰지 않는다. 재질·텍스처·조립품 의미론과 자동 LOD 생성은 후속 범위다.

## 검증

```sh
/tmp/rais-ai-venv/bin/python -m pytest -q services/ai/tests
npm run build -w @rais/contracts
node tests/integration/v0.3/ai-openapi.mjs --check
RAIS_TEST_AI_PYTHON=/tmp/rais-ai-venv/bin/python RAIS_TEST_REQUIRE_CAD=1 \
  node --test tests/integration/v0.3/ai-contract.test.mjs
```

공유 계약을 갱신했으면 TypeScript 빌드 뒤 `node tests/integration/v0.3/ai-openapi.mjs`로 문서를 재생성한다.

서버 통합 시험에는 빌드한 v0.3 NestJS와 Native SDK, ROS 2 Jazzy의 `ros2 bag record`, MCAP·TF Python 패키지가 필요하다. `RAIS_TEST_SERVER_MAIN`은 별도 체크아웃에 빌드한 `dist/main.js`의 절대 경로를 선택할 때 사용한다. 시험은 `RAIS_TEST_DOMAIN_ID`(기본 153)의 로컬 검색 범위와 임시 DB·staging을 쓴다.

```sh
RAIS_TEST_AI_PYTHON=/tmp/rais-ai-venv/bin/python \
  RAIS_TEST_STUDIO_FEED=1 \
  RMW_IMPLEMENTATION=rmw_cyclonedds_cpp RAIS_TEST_DOMAIN_ID=153 \
  tools/with-ros.sh node --experimental-transform-types --test tests/integration/v0.3/platform.test.mjs
```

`RAIS_TEST_STUDIO_FEED=1`은 실제 Studio ReplayFeed의 수신과 seek 후 TF 재구성까지 확인한다. Studio 빌드의 절대 경로를 `RAIS_WEB_DIR`로 설정하면 NestJS가 HTML과 JS 번들을 서빙하는 경로도 확인한다. `RAIS_TEST_CHROMIUM=/usr/bin/google-chrome`을 함께 설정하면 headless Chromium에서 실제 API의 로봇 목록이 렌더링되는지 확인한다. Studio 의존성을 설치한 저장소에서는 `node --test tests/integration/v0.3/studio-assets.test.mjs`로 모델과 지도의 로딩 경로를 검증할 수 있다.
