# 실험과 벤치마크 계획

[문서 홈](../README.md) · [분석 엔진](../architecture/intelligence-copilot.md) · [검증 전략](../development/test-strategy.md)

## 시스템 측정

| 구간 | 워크로드와 지표 |
| --- | --- |
| Native only | 정해진 수·주기의 Odometry publisher, 단일/증가 부하, queue occupancy·수신율·drop·CPU/RSS |
| Native + N-API | 같은 입력을 C++ handler와 JS 콜백에서 받아 비교. JS 호출 한 번에 전달한 샘플 수, 객체 변환 비용, `receivedMonoNs` 기준 지연 분포, 이벤트 루프 지연 |
| v0.2 저장·서비스 | 평시/포화, 저장 지연/실패, DB write/query throughput, batch commit, gap, Recorder 누락, WebSocket 소비 차이 |
| v0.3 화면·재생 | 고정 map/scan·TF 시나리오, 프레임 지연/FPS, seek와 재생 시간 오차 |
| v0.4+ 분석·ML | 기능별 inference latency·resource usage, 학습 동시 실행 영향, 오류와 분석 품질 |

실험 기록마다 목적, 데이터/토픽과 발행 주기·메시지 크기, 로봇 수, git revision, OS/ROS/RMW/Node.js/컴파일러, CPU/RAM, 실행 시간·워밍업·반복 횟수, 수집 방법과 한계를 남긴다. 단계별 지연은 동일 호스트의 monotonic 계측을 우선한다. 다른 호스트의 시각을 비교할 경우 시계 동기화 오차를 보고한다. 고정된 발생 수와 실제 수신·큐·출력 카운터를 비교해 손실 위치를 구분한다. SDK 수신 지연과 저장·이벤트 루프의 실측은 [OI-04 기준선](../reviews/open-issues.md#oi-04-수신-지연-기준선)과 [모듈 설계](../architecture/module-design.md#이벤트-루프와-배압)에 있다. 수치 목표는 `TBD`다.

## 분석·모델 검증

- Localization Trust는 RWA의 scan/map/TF 규칙을 기준선으로 사용한다. 지도 변경, 위치 이탈, TF 지연, 센서 누락을 분리한 실험에서 정상·이상 시각과 근거 태그를 비교한다.
- 예측은 constant-velocity/이동 평균과 먼저 비교한다. Horizon별 MAE/RMSE, 이상 감지는 precision/recall/F1과 오탐률·탐지 지연을 사용한다. 시간축과 센서별 가용 ground truth를 기록한다.
- 같은 로봇·세션의 인접 창이 train/test에 흩어지지 않도록 세션·시간 순으로 나눈다. 스케일러나 통계 신호는 학습 구간에서만 적합한다. 모델과 기준선을 같은 고정 test split에서 평가한다.
- 동일 입력, feature schema, seed, model version, 평가 코드 리비전을 함께 기록한다. 일부 학습 표본에서 계산된 anomaly rate는 분리 평가로 간주하지 않는다. [RWA 분석](../02-existing-repository-analysis.md)

## v0.4 진단 평가

2026-12-29 `reidlo5135/v0.4-diagnostics`의 워킹 트리(기준 커밋 `456cd99` 위의 v0.4 Track A)에서 실행했다. Linux x86_64(AMD Ryzen 9 8940HX), ROS 2 Jazzy, Node.js 24.19.0, Python 3.12.3, NumPy 1.26.4다. 엔진은 `slam-map-rules/1.0.0`, `abort-rules/1.1.0`, `abort-softmax/1.0.0`, `abort-features/1`이다. UC-2는 [DX-1](#발견한-문제)을 고친 뒤(`abort-rules/1.1.0`) 같은 seed로 다시 잰 값이며, 고치기 전 값은 DX-1에 함께 적었다.

**모든 수치는 합성 데이터의 결과다.** 실제 로봇과 실제 Nav2의 성능을 뜻하지 않는다. 또한 PO의 지시로 엔진을 만든 Claude Code가 평가도 맡았다. 새 seed와 새 시나리오를 썼지만 제3자의 평가는 아니다.

### 방법

| 대상 | 입력 | 채점 |
| --- | --- | --- |
| UC-1 지도 | [slam_cases.py](../../tests/integration/v0.4/fixtures/slam_cases.py). `office`는 엔진의 기준을 정할 때 쓴 건물 모양에 새 seed(70000~)를 준 것이고, `warehouse`(선반·기둥)와 기울어진 복도의 모양은 새로 만들었다. | 실제 AI 엔진을 HTTP로 호출하고 계약 스키마로 검증한다. 종류, 위치, 크기, 추천의 방향과 범위를 본다. |
| UC-2 Abort | [abort_cases.py](../../tests/integration/v0.4/fixtures/abort_cases.py). `drive`는 학습 생성기와 코드를 공유하지 않는 주행 시뮬레이션이다. Nav2의 복구 동작(회전, 후진, 대기)과 AMCL의 갱신 방식을 흉내 낸다. `holdout`은 학습 생성기의 새 seed다. | 위와 같다. 다섯 원인이 아닌 Abort도 넣어, 없는 원인을 붙이는지 본다. |
| Localization Trust | [trust_cases.py](../../tests/integration/v0.4/fixtures/trust_cases.py). 가구를 옮기기 전후의 방에서 얻은 스캔(seed 80000~) | 설치된 `rais::analytics`를 링크한 프로그램과, 정의만 보고 다시 쓴 [규칙 기준선](../../tests/integration/v0.4/fixtures/trust_baseline.py)에 같은 스캔을 준다. |
| 전체 경로 | 고장을 켜고 끄는 [로봇 대역](../../tests/integration/v0.4/fixtures/faulty_robot.py) | 실제 recorder, MCAP, `@rais/server`, `services/ai`, SQLite를 거친 REST 결과를 본다. |

다시 쓴 기준선은 `ros-with-ai`의 원본(`trust_rule.py` 0.2.0)과 스캔 360개에서 판정과 점수가 모두 같았다. 원본은 저장소에 넣지 않았으므로 이 대조는 시험에 포함되지 않는다.

구간은 Wilson 95% 신뢰구간이다. 시험의 합격선은 회귀를 잡기 위해 실측보다 낮게 둔 값이며 성능 목표가 아니다.

### UC-1 결과

| 항목 | 결과 | 95% 구간 |
| --- | ---: | ---: |
| 정상 지도의 오탐 | **2/160 (1.3%)** | 0.3~4.4% |
| ├ `office` / `warehouse` | 0/80 / 2/80 | |
| **pose 잡음이 두 배(30 mm)인 정상 지도의 오탐** | **39/80 (48.8%)** | 38.1~59.5% |
| `DRIFT` 검출 | 80/80 (100%) | 95.4~100% |
| `GHOST_OBSTACLE` 검출 | 77/80 (96.3%) | 89.5~98.7% |
| `DOUBLE_WALL` 검출 | 78/80 (97.5%) | 91.3~99.3% |
| `CORRIDOR_SKEW` 검출(3~11°) | **62/80 (77.5%)** | 67.2~85.3% |

- 찾은 결함의 위치와 크기도 맞은 비율은 `DRIFT` 75/80, `GHOST_OBSTACLE` 77/77, `DOUBLE_WALL` 72/78, `CORRIDOR_SKEW` 62/62다. `DOUBLE_WALL`은 벽 사이 간격만 비교했다.
- 정상 지도의 오탐 2건은 모두 `GHOST_OBSTACLE`이다. 잡음이 큰 지도에서는 `GHOST_OBSTACLE` 36건, `DOUBLE_WALL` 7건이었다(한 지도에서 둘 다 나올 수 있다).
- 파라미터 추천은 모든 응답에서 형식, 현재 값, 변경 방향, 허용 범위, 결함과의 대응이 맞았다. 로봇의 값이 이미 추천 한계를 넘으면 추천하지 않는다(`GHOST_OBSTACLE` 11건, `CORRIDOR_SKEW` 1건). 추천한 값이 지도를 실제로 좋게 만드는지는 확인하지 않았다.

### UC-2 결과

| 원인별 100건 + 원인 없음 100건 | `drive` | `holdout` |
| --- | ---: | ---: |
| **정확도(사용하는 방식)** | **92.6%** (90.0~94.6) | **86.6%** (83.3~89.3) |
| 규칙만(기준선) | 93.2% | 88.2% |
| 모델만 | 94.8% | 94.8% |
| 확정한 것의 정밀도(사용하는 방식 / 규칙만) | 100% / 100% | 98.0% / 95.9% |
| 원인 미확정 | 7.4% | 11.6% |
| 다섯 원인이 아닌데 원인을 붙임(사용하는 방식) | 0/100 | 9/100 |
| 다섯 원인이 아닌데 원인을 붙임(모델만) | 100/100 | 100/100 |

`drive`의 혼동 행렬이다. 행이 실제 원인이다.

| | LOCALIZATION | COSTMAP | OSCILLATION | KINEMATICS | SENSOR_TF | 미확정 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `LOCALIZATION_DRIFT` | 99 | **0** | 0 | 0 | 0 | 1 |
| `COSTMAP_INFLATION` | 0 | 98 | 0 | 0 | 0 | 2 |
| `PLANNER_OSCILLATION` | 0 | 0 | 100 | 0 | 0 | 0 |
| `KINEMATICS_LIMIT` | 0 | 0 | 0 | 66 | 0 | **34** |
| `SENSOR_TF_FAULT` | 0 | 0 | 0 | 0 | 100 | 0 |
| 원인 없음 | 0 | 0 | 0 | 0 | 0 | 100 |

`holdout`의 재현율은 위 순서대로 97, 84, 76, 81, 95%다.

- **안전 확인(DX-1)**: 위치 근거가 기준을 넘은 240건(그중 69건은 costmap도 막힘)과 실제 위치 이탈 200건에서 `COSTMAP_INFLATION`으로 확정한 것도, 장애물과의 거리를 줄이는 추천도 **0건**이다.
- 규칙만 쓴 정확도가 사용하는 방식보다 높은 것은, 사용하는 방식에만 "위치가 확실할 때만 `COSTMAP_INFLATION`을 확정한다"는 조건이 있기 때문이다.

- 처음 만든 `drive`의 정확도는 85.8%였다. 틀린 경우를 확인하니 정답이 잘못된 시나리오가 두 가지 있었다. 서서히 어긋나는 위치가 매번 다른 방향으로 움직여 상쇄됐고, Ackermann 차량의 진동은 거의 서 있었다. 두 시나리오를 고치고 seed를 바꿔 다시 쟀다. 엔진과 기준은 바꾸지 않았다.
- 위험 구역은 Abort 10건을 세 곳에 나눠 넣어 확인했다. 6·3·1건으로 묶였고, 순서를 바꿔도 같았으며, 점수는 건수에 따라 0.28에서 0.86까지 늘었다.

### Localization Trust 결과

| 항목 | 결과 |
| --- | --- |
| 기준선과의 판정 일치 | 1,200/1,200 (95% 구간 99.7~100%) |
| 가장 큰 차이 | 점수 5e-7, 잔차 0.0004 m |
| 위치가 맞는 스캔(가구 그대로 / 30% 옮김) | `LOST` 0/240. `OK` 120/120 / `DEGRADED` 79, `OK` 41 |
| 0.3~4 m 또는 8~15° 어긋난 스캔 | `LOST` 957/960 |
| 위치 점프 | 그 스캔에 바로 `POSE_JUMP`, 세 번째 스캔에 `LOST` (40/40) |
| odometry 없이 위치 점프 | `POSE_JUMP` 없이 세 번째 스캔에 `LOST` (40/40) |
| 라이다가 가려짐 | 세 번째 스캔에 `UNKNOWN`과 `FEW_RETURNS` (40/40) |
| 가구 30%를 옮김 | 20 스캔 안에 `MAP_CHANGED` 34/40. 나머지 6대는 바뀐 곳을 거의 보지 못했을 수 있다. |
| 사건이 일어나기 전 | 3,400회 모두 `OK` |
| 스캔 한 개의 계산 시간 | p50 1.9 ms, p95 3.2 ms, 최대 5.6 ms (빔 120개, 8개 프로세스 동시 실행) |

세 번째 스캔까지 걸리는 것은 최근 4회 중 3회가 같아야 레벨을 바꾸는 설계 때문이다. 이 비교에는 완벽한 지도와 20 mm 잡음의 스캔을 썼다.

### 전체 경로 결과

CycloneDDS와 Fast DDS에서 각각 통과했다. 다섯 원인과 이상 없는 Abort 1건이 기대대로 분류됐고, 지도 결함 4종과 정상 지도가 맞게 판정됐다. 위험 구역은 리포트마다 늘었으며, 같은 Abort를 다시 분석해도 중복되지 않았다. AI 엔진을 끄면 503 `UNAVAILABLE`이고, 같은 포트로 다시 켜면 서버를 재시작하지 않아도 분석이 됐다.

여기서 쓴 고장은 뚜렷하게 만든 것이다. 정확도는 위의 표를 봐야 한다.

### 발견한 문제

Track B에서는 엔진을 고치지 않고 보고했다. DX-1은 PL 리뷰에 따라 `main`에 병합하기 전에 고쳤고, 나머지는 v0.5에서 다룬다. 순서는 추천하는 처리 순서다.

| ID | 문제와 근거 | 제안 |
| --- | --- | --- |
| **DX-1** · **수정함** | **위치 이탈을 costmap 문제로 분류하고 inflation을 줄이라고 추천했다.** 고치기 전에는 `drive` 100건 중 12건(신뢰도 0.72~0.98), `holdout` 100건 중 5건이었다. 자기 위치를 잘못 아는 로봇의 장애물 여유를 줄이는 조언이라 위험하다. **고친 뒤에는 두 세트 모두 0건이다.** [abort.py](../../services/ai/rais_ai/diagnostics/abort.py) · [safety.py](../../services/ai/rais_ai/diagnostics/safety.py) | ① 위치 근거가 기준을 넘으면 막힌 costmap을 원인으로 세지 않는다. ② 기준의 절반을 넘으면 `COSTMAP_INFLATION`을 확정하지 않는다. ①만으로는 기준 바로 아래(0.249 m)인 1건이 남았다. ③ 위치가 확실하지 않거나 기록되지 않았으면, 판정과 관계없이 마지막 단계에서 거리를 줄이는 추천을 모두 뺀다. **대가**: `holdout`에서 진짜 costmap 문제의 재현율이 98%에서 84%로 내려갔다. |
| **DX-2** | **pose 잡음이 큰 지도에서 오탐이 급증한다.** 잡음 15 mm에서 1.3%, 30 mm에서 48.8%다. 실제 SLAM의 잡음은 재지 않았다. [slam_map.py](../../services/ai/rais_ai/diagnostics/slam_map.py)의 `find_ghosts` | 스캔과 지도의 잔차로 잡음을 추정해 기준을 조절하거나, 잡음이 크면 `NO_DATA`로 한다. |
| **DX-3** | **기울어진 복도의 22.5%를 놓친다.** 놓친 18건 모두 벽과 각도는 제대로 찾았지만 `is_thin`(폭의 표준편차 0.75셀 미만) 조건에서 버려졌다. 실제 폭은 0.8~1.3셀이었다. Track A의 "3.5~11.5° 모두 검출"은 pose 잡음이 없는 지도에서 잰 값이다. [slam_map.py](../../services/ai/rais_ai/diagnostics/slam_map.py)의 `find_skew` | 기준을 셀이 아닌 m로 정하고 잡음을 고려한다. 두꺼운 벽의 두 면은 다른 방법으로 구분한다. |
| **DX-4** | **헛도는 바퀴의 절반 이상을 놓친다.** 파라미터가 있는 25건 중 14건이다. 엔진은 마지막으로 움직인 때부터 앞 6초를 본다. 그런데 복구 동작(8건)이나 멈춰 있을 때의 odometry 잡음(6건, 표준편차 0.01 m/s)을 마지막 움직임으로 여겨, 헛돈 구간이 창에서 밀려난다. 정지 중 잡음을 0으로 바꾸자 6건 중 5건을 찾았다. [abort_features.py](../../services/ai/rais_ai/diagnostics/abort_features.py)의 `last_motion` | 샘플 하나가 아니라 일정 시간 이어진 움직임으로 끝을 정하고, 복구 동작 앞의 구간도 본다. |
| DX-5 | 모델이 더해 주는 것이 적다. DX-1을 고치기 전 새 시뮬레이션의 정확도는 규칙만 쓸 때 90.4%, 함께 쓸 때 90.6%였다. 고친 뒤에는 규칙만으로도 93.2%다. 정밀도는 `holdout`에서 95.9%와 98.0%다. | v0.5에서 실제 Abort로 다시 학습하기 전까지 규칙을 주된 근거로 본다. |
| DX-6 | 결함 하나가 여러 개로 나온다. 유령 장애물은 평균 1.6개, 이중 벽은 4.1개다. 이중 벽 80건 중 79건에는 `GHOST_OBSTACLE`도 함께 나온다. | 가까운 결함을 묶어서 보여 준다. |

파라미터 스냅숏이 없는 `KINEMATICS_LIMIT`는 24건 중 20건이 미확정이었다. 비교할 한계를 모르므로 올바른 동작이다. 블랙박스가 파라미터를 함께 수집해야 이 원인을 찾을 수 있다.

### 재현

Native SDK와 서버의 빌드, NumPy, CMake가 필요하다.

```sh
npm run build:native && npm run build:sdk
RMW_IMPLEMENTATION=rmw_cyclonedds_cpp RAIS_TEST_DOMAIN_ID=173 npm run test:integration:v0.4
```

약 2분 걸린다. `platform.test.mjs`만 ROS Domain을 쓰며, `slam-map.test.mjs`와 `abort.test.mjs`는 ROS 없이도 실행된다. `RAIS_TEST_REPORT_DIR`을 지정하면 지표를 JSON으로 저장한다. 표본 수는 `RAIS_TEST_SLAM_CASES`, `RAIS_TEST_ABORT_CASES`, `RAIS_TEST_TRUST_WORLDS`로 바꾼다. 분류·검출 지표는 다시 실행해도 같고, 계산 시간은 달라진다.
