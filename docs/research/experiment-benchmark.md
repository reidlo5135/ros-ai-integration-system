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

실험 기록마다 목적, 데이터/토픽과 발행 주기·메시지 크기, 로봇 수, git revision, OS/ROS/RMW/Node.js/컴파일러, CPU/RAM, 실행 시간·워밍업·반복 횟수, 수집 방법과 한계를 남긴다. 단계별 지연은 동일 호스트의 monotonic 계측을 우선한다. 다른 호스트의 시각을 비교할 경우 시계 동기화 오차를 보고한다. 고정된 발생 수와 실제 수신·큐·출력 카운터를 비교해 손실 위치를 구분한다. ROIS 자체의 처리량·지연 실측과 수치 목표는 `TBD`다.

## 분석·모델 검증

- Localization Trust는 RWA의 scan/map/TF 규칙을 기준선으로 사용한다. 지도 변경, 위치 이탈, TF 지연, 센서 누락을 분리한 실험에서 정상·이상 시각과 근거 태그를 비교한다.
- 예측은 constant-velocity/이동 평균과 먼저 비교한다. Horizon별 MAE/RMSE, 이상 감지는 precision/recall/F1과 오탐률·탐지 지연을 사용한다. 시간축과 센서별 가용 ground truth를 기록한다.
- 같은 로봇·세션의 인접 창이 train/test에 흩어지지 않도록 세션·시간 순으로 나눈다. 스케일러나 통계 신호는 학습 구간에서만 적합한다. 모델과 기준선을 같은 고정 test split에서 평가한다.
- 동일 입력, feature schema, seed, model version, 평가 코드 리비전을 함께 기록한다. 일부 학습 표본에서 계산된 anomaly rate는 분리 평가로 간주하지 않는다. [RWA 분석](../02-existing-repository-analysis.md)
