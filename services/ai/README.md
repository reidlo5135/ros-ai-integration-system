# RAIS Python AI service

Python 3.11 이상에서 실행한다. HTTP와 URDF/TF 검증은 Python 표준 라이브러리만 사용한다. STEP 변환은 선택 의존성 `cadquery-ocp-novtk`의 Open CASCADE 커널을 사용한다. NestJS와 Python은 각자 실행하며 CAD 작업에 동일한 절대 staging 경로를 넘긴다.

```sh
python3 -m venv /tmp/rais-ai-venv
/tmp/rais-ai-venv/bin/python -m pip install -e './services/ai[cad,test]'
export RAIS_AI_STAGING_DIR=/tmp/rais-ai-staging
/tmp/rais-ai-venv/bin/python -m rais_ai
```

기본 주소는 `127.0.0.1:8000`이다. `--host`, `--port`, `--staging-root` 또는 `RAIS_AI_HOST`, `RAIS_AI_PORT`, `RAIS_AI_STAGING_DIR`로 지정한다. NestJS의 `RAIS_AI_URL`은 Python 서버를, `RAIS_AI_STAGING_DIR`은 같은 staging 위치를 가리킨다. 설치 없이 진단만 실행하려면 `PYTHONPATH=services/ai python3 -m rais_ai`를 사용한다.

| 경로 | 처리 |
| --- | --- |
| `GET /health` | `urdf-tf` 및 가용한 CAD 기능과 백엔드 상태 |
| `POST /v1/urdf-tf/validate` | 인라인 `urdfXml`, 선택적 TF 스냅숏·지연 통계·Kinematics 프로파일에서 `status`, `summary`, `issues` 계산 |
| `POST /v1/cad/step-to-gltf` | staging의 STEP 입력을 내장 버퍼를 포함한 단일 `.gltf` 출력으로 변환 |

HTTP 요청·응답 기준은 [공유 계약](../../docs/specification/service-contracts.md#v03-python-ai-내부-http)과 [`AI_HTTP_ROUTES`](../../packages/contracts/src/ai-http.ts)다. `/openapi.json`은 그 스키마에서 생성한 OpenAPI 문서를 제공한다. 런타임은 경로 제한과 분포 순서 등 추가 조건도 검증한다. CAD 의존성이 없으면 `/health`는 `DEGRADED`이며 변환 요청은 HTTP 503과 `code: "UNAVAILABLE"`, `message`의 `CAD_BACKEND_UNAVAILABLE` 식별자 및 설치 안내를 반환한다. URDF 진단은 같은 환경에서도 사용할 수 있다.

## URDF와 TF 진단 기준

- 링크·조인트 트리, 지원 조인트의 origin·축·범위, visual·collision·inertial, Gazebo 및 링크의 sensor 프레임을 파싱한다. XML DTD·엔티티와 외부 모델 경로는 평가하지 않는다.
- URDF·TF 순환, 여러 부모, 잘못된 링크 참조, 누락·고아 프레임과 고정 변환 불일치를 보고한다. 로봇 트리에 이어지는 `map`, `odom`, `world`는 외부 기준 프레임으로 취급한다.
- 센서 원점과 차체의 box·cylinder·sphere collision을 zero-configuration에서 비교한다. LiDAR 비광학 장착 프레임의 차체 기준 기울기 45° 초과, URDF와 고정 TF의 0.05 m 또는 15° 초과 차이는 초기 진단 임계다. 메시 충돌, 동적 조인트 자세와 센서별 허용 범위는 별도 검증이 필요하다.
- 동적 TF의 p95 지연 100 ms 초과, 최대 지연 200 ms 초과 및 5 Hz 미만을 경고한다. 제공된 통계를 검사하므로 스냅숏만 있을 때 지연·주파수를 추정하지 않는다.
- `diff_drive`·`ackermann`은 URDF의 휠 조인트와 장착 위치·기본 형상에서 트랙폭과 휠 반경을 추정하고 프로파일 범위와 대조한다. Ackermann은 조향 조인트 범위와 휠베이스를 검사하며 최소 회전반경은 조향각·휠베이스의 자전거 모델 추정치다. 메시 바퀴의 실측 반경과 주행 데이터 대조는 후속 검증 범위다.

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
