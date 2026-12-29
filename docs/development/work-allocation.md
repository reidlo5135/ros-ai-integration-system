# RAIS PL 작업 배치표

[문서 홈](../README.md) · [로드맵](roadmap.md) · [디렉터리 구조](repository-structure.md) · [검증 전략](test-strategy.md)

2026-12-29 기준 · [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md) 반영

## 1. 팀 구성, 네이밍 기준 및 실행 방식

| 역할 | 담당 | 핵심 책임 |
| --- | --- | --- |
| **Product Owner / Architect** | 사용자 | 최종 방향·우선순위 확정, 원격 저장소·디렉터리명 변경 및 커밋/푸시 승인, 최종 리뷰 |
| **PL (Project Lead)** | Antigravity | 전체 아키텍처·로드맵·ADR·계약 관리, 연속 실행 트랙 설계, 산출물 교차 리뷰, 미결 항목(OI) 추적 |
| **Main Dev** | **Claude Code** | **연속 돌파 트랙(Track A)**: v0.1 Native Core·Runtime·N-API 바인딩 수직 관통 구현 후, v0.2~v1.0 코어 백엔드·3D/SCADA 코어·AI/MCP 핵심 연속 구현 |
| **Sub Dev** | **Codex** | **병렬 검증·확장 트랙(Track B)**: TypeScript Client, 제어된 ROS Publisher Fixture, Node PoC, 통합/부하/양 RMW 자동화 테스트, 계약·문서·Feature Pack 확장 |

### 네이밍 기준 (`USER_CONFIRMED`)
- **Git 원격 저장소 및 로컬 루트 디렉터리**: `ros-ai-integration-system`
- **코드·패키지·네임스페이스 레벨**: `rais` (`rais::core`, `rais::runtime`, `librais_runtime.a`, `rais.node`, `@rais/sdk`, `rais_sdk`, `/rais_test/odom`)

### 연속 실행 및 충돌 방지 규칙
1. **단계별 대기 없이 연속 진행**: Main Dev(Claude Code)는 Sprint마다 멈추지 않고 **Track A 전체를 수직으로 쭉 돌파**한다. 각 체크포인트(빌드·테스트 통과)만 커밋 전 단위로 검증하며 다음 단계로 즉시 이어간다.
2. **소유 경계 분리**: Main Dev는 `packages/native/**` + `packages/sdk/CMakeLists.txt` + `packages/sdk/binding/**`를 주도하고, Sub Dev는 `packages/sdk/src/**` + `packages/sdk/test/**` + `tests/integration/**` + `examples/**` + 명세/검증 문서를 주도한다. 단, Main Dev가 `npm run build && npm run test`를 끊김 없이 통과시키기 위해 필요한 루트/SDK `package.json` 및 `native.ts`의 최소 `rais` 전환·바인딩 연결은 선반영할 수 있다(변경 내역은 [AGENTS.md](../../AGENTS.md)에 명시).
3. **완료 증거 필수**: 모든 작업은 빌드 + 테스트 실행 결과(통과/실패 수, CycloneDDS·Fast DDS 결과)를 [AGENTS.md](../../AGENTS.md)에 기록한다.

---

## 2. v0.1 연속 작업 배치 (Track A / Track B)

### Track A · Main Dev (Claude Code) — v0.1 Native + N-API 수직 관통 (무중단 연속 실행)

단계마다 멈추지 않고 아래 1 → 5를 순서대로 연속 구현·검증한다.

| 구간 | 소유 파일 | 연속 구현 내용 | 체크포인트 검증 |
| --- | --- | --- | --- |
| **A-0. `rais` 리브랜딩** | `packages/native/**`, `packages/sdk/CMakeLists.txt`, `packages/sdk/binding/**`, (필요 시 `package.json`, `packages/sdk/package.json`, `packages/sdk/src/native.ts`, `addon.test.mts`) | `rois` → `rais` 전환 (`package.xml` `<name>rais</name>`, `project(rais)`, `include/rais/`, `RAIS__*`, `rais::core`·`rais::runtime`, `librais_runtime.a`, `rais.node`, `@rais/sdk`, `rais_sdk`, 루트 `package.json` `"name": "ros-ai-integration-system"`). GitHub 원격 저장소명·로컬 폴더명 변경은 사용자 안내 또는 승인 시 수행 | `npm run build` & `npm run test` 통과, `nm -D` 심볼 2개, `format:cpp:check` 통과 |
| **A-1. `core` + T01 완료** | `packages/native/core/**`, `packages/native/runtime/**` | 1. `core/include/rais/core/`: `diagnostics.hpp`(`RuntimeState`, `Diagnostics`), `types.hpp`(`TopicInfo`, `SubscriptionSpec`, `QosProfile`, `OdometrySample`, `ErrorCode`), `bounded_queue.hpp`(고정 용량, drop-new, `drain_all`, 최고점유·손실 카운터) + `core/test/bounded_queue_test.cpp`<br>2. `runtime/src/runtime_impl.hpp` 분리, `RuntimeOptions`(`domain_id`, `node_name`), `InitOptions`(`shutdown_on_signal=false`, `set_domain_id`), `FAILED` 전이·`last_error`·`diagnostics()`<br>3. `runtime/CMakeLists.txt`에서 `runtime_state_test.cpp` 활성화 | `core_test` + `runtime_test` + `runtime_state_test` (11개+) CycloneDDS & Fast DDS 통과 (**T01 완료**) |
| **A-2. 구독·디스커버리·QoS (T02, T03)** | `packages/native/runtime/**` | 1. `list_topics()` (ROS graph 스냅숏)<br>2. `RosMapper` (`nav_msgs/msg/Odometry` → `core::OdometrySample`, `received_unix_ns`·`received_mono_ns`, 문자열 길이 초과 거부 카운트)<br>3. `SubscriptionState` (구독 ID, 순번 1~, `shared_ptr` unsubscribe gate, matched publisher 수·incompatible QoS 이벤트 → `diagnostics()`)<br>4. `subscribe_odometry()` / `unsubscribe()` + T02·T03 C++ 통합 테스트 | T02·T03 C++ 테스트 양 RMW 통과 |
| **A-3. N-API 바인딩 (T04 경계, T05 기반)** | `packages/sdk/binding/**`, `packages/sdk/CMakeLists.txt` | 1. `RuntimeWrap`(`Napi::ObjectWrap`): `createSdk`, `listTopics`, `subscribeOdometry`, `unsubscribe`, `diagnostics`, `onFailure`, `stop`<br>2. `BoundedQueue` + `Napi::ThreadSafeFunction`(구독당 대기 호출 최대 1개, JS 스레드 `drain_all`, 콜백 내 `stop` 안전 처리)<br>3. `OdometrySample` → JS 객체(`BigInt` ns, `NaN`/무한대 보존), C++ 예외 → `code` 포함 JS `Error`<br>4. `exports.map` 심볼 2개 유지 | `npm run build:sdk` 통과, `nm -D` 심볼 2개 유지 |
| **A-4. 동시성·종료 안정화 (T06)** | `packages/native/**`, `packages/sdk/binding/**` | 수신 중 `stop`, `onSample` 콜백 내 `stop`, 연속 `stop`, `SIGTERM`/Ctrl+C, JS 스레드 블로킹 과부하 안정화 + C++ Sanitizer(ASan/UBSan) 별도 빌드 확인 | segfault/abort/스레드 누수 0건, 양 RMW 통과 |

---

### Track B · Sub Dev (Codex) — TypeScript Client, Fixture, 통합/부하 검증 & 문서 마감

Track A와 파일 충돌 없이 병렬로 진행하며, A-3 완료 시점에 실제 `rais.node`와 결합해 v0.1을 최종 마감한다.

| 구간 | 소유 파일 | 작업 내용 | 완료 기준 |
| --- | --- | --- | --- |
| **B-1. 명세 문서 `rais` 정렬 & TS Client** | `docs/specification/**`, `docs/architecture/native-sdk.md`, `docs/architecture/module-design.md`, `packages/sdk/src/**`, `packages/sdk/test/**` | 1. 잔여 `rois` 표기 `rais`로 일괄 정리<br>2. [native-api.md](../specification/native-api.md)·[telemetry-schema.md](../specification/telemetry-schema.md) 기준 `RaisSdk`, `RaisSdkError`(`code`), 상태 가드(`RUNNING`/`STOPPED`/`FAILED`), `onSample` 예외 격리 구현<br>3. Mock 애드온 기반 TS 단위 테스트(상태 위반·잘못된 인자·콜백 예외 격리) | TS 빌드·mock 테스트 통과 |
| **B-2. Publisher Fixture & PoC** | `tests/integration/**`, `examples/node-sdk-poc/**` | 1. 제어된 Jazzy Odometry publisher fixture (알려진 값·순번·`NaN`·긴 문자열·QoS reliable/best-effort·고빈도 발행 모드)<br>2. `examples/node-sdk-poc/`: 수신 값·순번·`process.hrtime.bigint() - sample.receivedMonoNs` 지연 출력 스크립트 | fixture 단독 동작 및 PoC 실행 확인 |
| **B-3. T04~T06 Node 통합·부하 검증 & v0.1 마감** | `packages/sdk/test/**`, `tests/integration/**`, `docs/01-requirements.md`, `docs/reviews/open-issues.md`, `AGENTS.md` | 1. 실제 `rais.node` 연동 후 T04(경계 오류), T05(값·frame·`BigInt`·`NaN`·긴 문자열), T06(반복 종료·SIGTERM·JS 블로킹 손실 카운터 일치) 자동화 테스트 작성 및 CycloneDDS·Fast DDS 실행<br>2. R01~R06 검증 매핑 및 OI-01~OI-05 상태 갱신 | T01~T06 전 항목 양 RMW 통과, v0.1 마감 보고 |

---

## 2.5. v0.2 상세 작업 배치 — Platform Backend, Storage, Feature Registry & Nav2 Blackbox (다음 착수)

v0.1(Track A·Track B)이 완료됨에 따라 **R07(NestJS·SQLite·MCAP·Feature 계약)**과 **R08(Nav2 Abort 전수 블랙박스 수집)**을 구축한다.

### 실행 순서
1. **1단계 (선행 · Sub Dev Codex)**: v0.1 Track B 변경분 커밋·`main` 반영(사용자 승인 후) → **`packages/contracts` (`@rais/contracts`)** v0.2 공유 타입·스키마 패키지 신설 및 `docs/specification/service-contracts.md` v0.2 확정.
2. **2단계 (병렬 돌파 · Main Dev Claude Code & Sub Dev Codex 동시 진행)**:
   - **Main Dev (Claude Code) — v0.2 Track A (`apps/server/**` 수직 관통)**:
     - NestJS 서버(`apps/server`), 종료 훅 4단계(`onModuleDestroy` WS 1001 → `beforeApplicationShutdown` SDK `stop` → Recorder SIGINT → Writer flush → `onApplicationShutdown` DB close, `abortOnError: false`)
     - `sdk` 모듈(`@rais/sdk` DI factory), `robot` / `session` / `telemetry` / `streaming`(REST `/api/v1`, WebSocket `/ws/v1/live`, `bufferedAmount` 배압 + `gap`, `bigint`→10진 문자열, `receivedMonoNs` 비노출)
     - `storage` 모듈(SQLite WAL + 번호 있는 마이그레이션 + 단일 배치 Writer)
     - `job` / `recording` 모듈(별도 `ros2 bag record -s mcap` 프로세스 관리, SIGINT 정상 종료, 서버 재시작 시 `RUNNING` 행 고아 정리)
     - `blackbox` 모듈(**UC-2 Nav2 Abort 블랙박스 수집기**: 시간창 링버퍼 + Abort 트리거 시 전후 스냅숏·파라미터 스냅숏·MCAP 참조 번들 저장 및 조회 API)
     - `feature-registry` 모듈(`@rais/contracts` Feature Manifest 로드·조회 API)
     - Fake SDK 단위/API 테스트 + 실제 `@rais/sdk` 통합 테스트 분리 실행
   - **Sub Dev (Codex) — v0.2 Track B (`packages/features/**`, `tests/integration/v0.2/**`, 검증·문서 마감)**:
     - 기본 도메인 Feature Manifest 2종(`packages/features/amr`, `packages/features/vehicle-ackermann`: Kinematics 프로파일, 토픽·메트릭 매퍼, 알람/블랙박스 규칙, 계약 단위 테스트)
     - v0.2 E2E·장애 복구 테스트 스위트(수집→SQLite→MCAP→WS 단일 세션 연결, Writer/Recorder 실패 및 서버 재시작 복구, 제어된 Nav2 Abort 트리거 → 블랙박스 번들 검증)
     - OI-06, OI-11, OI-13 검증(SQLite 쓰기의 이벤트 루프 영향 측정 포함) 및 `docs/01-requirements.md`(R07~R08)·`docs/reviews/open-issues.md` 갱신

---

## 2.6. v0.3 상세 작업 배치 — RAIS Studio (SCADA + 3D Digital Twin), Replay & URDF/TF 검증 (다음 착수)

v0.2(Track A·Track B)가 완료됨에 따라 **R09(SCADA + 3D Digital Twin + 읽기 전용 Replay + STEP→glTF)**와 **R10(UC-4 URDF/TF 정합성 검증)**을 구축하며, `services/ai` Python 엔진의 첫 기반을 연다.

### 실행 순서
1. **1단계 (선행 · Sub Dev Codex)**: v0.2 Track B 커밋 → `reidlo5135/v0.2-contracts`를 `main` 병합·푸시(사용자 승인 후, v0.2 공식 종결) → 새 브랜치 `reidlo5135/v0.3-studio`에서 **`@rais/contracts` v0.3 계약 확장** (Replay, Asset, STEP→glTF 변환 잡, URDF/TF 정합성 검증 API·리포트 DTO + `services/ai` HTTP 계약) 및 `docs/specification/service-contracts.md` 갱신 후 로컬 커밋.
2. **2단계 (완전 병렬 · 파일 충돌 0)**:
   - **Main Dev (Claude Code) — v0.3 Track A (`apps/server/**` + `apps/web/**` 수직 관통)**:
     - `apps/server`: 읽기 전용 MCAP Replay 모듈(별도 리더 프로세스, 운영 ROS Domain publish 0 보장), Asset 업로드/서빙(`urdf`, `step`, `gltf`, `slam_map`, `gazebo_sdf`), `services/ai` HTTP 브리지(`ai-bridge`)
     - `apps/web` (`@rais/web`, React + TypeScript + Vite CSR):
       1. **SCADA 대시보드**: 상단 글로벌 바(로봇·세션·Live/Replay·유실 배지), Robot Card, 고빈도 다운샘플링 시계열 그래프, Nav2 Abort 블랙박스 뷰, Replay seek/play/pause/배속 타임라인
       2. **3D/2D Digital Twin Viewport (Three.js)**: URDF 로더(실시간/리플레이 TF 구동), glTF/STEP 변환 모델 로더, 2D SLAM Occupancy Grid, Gazebo SDF 기본 월드 로더, Live/Replay 비교 뷰, URDF/TF 불일치 링크 3D 하이라이트
       3. **URDF/TF 검증 UI**: 검증 실행·심각도별 리포트·3D 포커스 연동
   - **Sub Dev (Codex) — v0.3 Track B (`services/ai/**` + `tests/integration/v0.3/**` + 문서 마감)**:
     - `services/ai/` (`COLCON_IGNORE` 포함): Python HTTP 서비스(OpenAPI/헬스체크, NestJS와 완전 프로세스 격리)
     - **UC-4 URDF/TF 정합성 검증 엔진** (`services/ai/urdf_tf/`): URDF 링크·조인트·extrinsics ↔ TF 트리·지연·주파수·Kinematics 프로파일 대조 및 의도적 오류 5종 이상 자동 탐지(pytest)
     - **STEP(`.stp`)→glTF 변환 파이프라인** (`services/ai/cad/`): 단위(mm↔m)·축 정렬·메시 검증(호스트 의존성 점검 포함)
     - `tests/integration/v0.3/`: 정상/오류 URDF·SLAM Map·Gazebo SDF·STEP 샘플 fixture, 서버↔`services/ai`↔Replay E2E(운영 ROS Domain 무발행 검증 포함) 및 R09·R10·OI-08·OI-12·OI-14 갱신

---

## 2.7. v0.4 상세 작업 배치 — Practical Robotics Diagnostics (UC-1 SLAM 보정 & UC-2 Nav2 Abort 원인 분석)

v0.3(Studio SCADA + 3D Digital Twin + 읽기 전용 Replay + STEP→glTF + URDF/TF 검증)이 완료됨에 따라 **R11(UC-1 SLAM Map 결함 탐지·보정 추천)**과 **R12(UC-2 Nav2 Abort 근본원인 분석기 & 위험 구역 공간 인덱싱)** 및 **C++ 실시간 Localization Trust**를 구축한다.

### 설계 원칙 (IEA-ARC-004 패턴 준용)
- **실시간 초저지연 기하/신호 계산**은 `packages/native/analytics` (`rais::analytics`, C++20 + Eigen, ROS/N-API 독립 테스트 가능)에 둔다.
- **오프라인·배치 진단 및 ML 분류**는 `services/ai/diagnostics` (Python 순수 판단 HTTP API, OpenAPI 계약)에 둔다.
- **실행·저장·세션·승인 경계**는 `apps/server`(NestJS)가, **시각화 오버레이(결함 히트맵·위험 구역·원인 근거·파라미터 보정안 Diff)**는 `apps/web`(RAIS Studio)가 담당한다.

### 작업 분할 (Codex 한도 복구 전까지는 Main Dev가 연속 진행 가능)
- **Track A (Main Dev · Claude Code — 계약·C++ Analytics·Python 진단 코어·서버/Studio 수직 관통)**:
  1. **`@rais/contracts` v0.4 확장** (`reidlo5135/v0.4-diagnostics` 브랜치):
     - 세션 상세 응답에 `topics[]` 포함(v0.3 PL 리뷰 반영)
     - Localization Trust 결과 DTO(`score`, `level`, `evidenceTags`, `scanMatchResidualM`, `summary`)
     - **UC-1 SLAM Map 진단 API**: `POST /api/v1/diagnostics/slam-map/analyze`, `GET /api/v1/diagnostics/slam-map/:reportId` (입력: SLAM Map asset + 세션/MCAP → 출력: `defects[]` [`DRIFT`, `GHOST_OBSTACLE`, `DOUBLE_WALL`, `CORRIDOR_SKEW`], 바운딩 박스/폴리곤, 심각도, SLAM Toolbox/AMCL 파라미터 보정 패치 Diff 추천)
     - **UC-2 Nav2 Abort 원인 분석 & 공간 위험 인덱스 API**: `POST /api/v1/diagnostics/abort/analyze`, `GET /api/v1/diagnostics/abort/:reportId`, `GET /api/v1/diagnostics/risk-zones` (입력: `bundleId` → 출력: 근본원인 분류 [`LOCALIZATION_DRIFT`, `COSTMAP_INFLATION`, `PLANNER_OSCILLATION`, `KINEMATICS_LIMIT`, `SENSOR_TF_FAULT`], 신뢰도, 근거 지표, 공간 좌표/반경 위험 구역 누적 인덱스)
     - `services/ai` 내부 HTTP 계약 (`/v1/slam-map/analyze`, `/v1/abort/analyze`)
  2. **C++ 실시간 분석 (`packages/native/analytics`)**:
     - `rais::analytics` C++20 라이브러리(Eigen 활용, `core` 의존): Scan-to-Map 정합 잔차(chamfer/nearest-occupied distance), Odometry vs Pose 점프·센서 일관성 기반 **Localization Trust** 점수·근거 태그 계산 + GoogleTest 단위 시험 (`ros-with-ai` `TrustNode` 규칙 기준선과 정량 비교 가능 구조)
  3. **Python 진단 엔진 (`services/ai/diagnostics/`)**:
     - **UC-1 SLAM Map 보정 엔진**: Occupancy Grid + Scan/Odom/TF 궤적에서 국소/전역 drift, ghost obstacle, 벽면 이중화 탐지 + 영역 좌표 및 SLAM/AMCL 파라미터 보정 Diff 추천 (`pytest`)
     - **UC-2 Nav2 Abort 원인 분석기 & Spatial Risk Index**: 규칙 기준선 + 경량 ML 분류기(scikit-learn 또는 순수 결정론적 학습/추론 모델, 특징 스키마·버전 고정)로 5대 근본원인 분류 + SQLite/인덱스 기반 위험 구역 클러스터링 (`pytest`)
  4. **NestJS & RAIS Studio 통합 (`apps/server`, `apps/web`)**:
     - 서버: SQLite 마이그레이션 3번(진단 리포트·위험 구역 테이블), `ai-bridge` 확장, 진단 API 제공
     - Studio: 3D/2D 뷰어에 **SLAM 결함 영역 오버레이**, **Nav2 Abort 위험 구역 히트맵**, **원인 분석·파라미터 보정 Diff 패널** 추가
- **Track B (Sub Dev · Codex — 한도 복구 시 투입: 벤치마크·시나리오 검증·마감)**:
  - 합성/시뮬레이션 시나리오 기반 **SLAM 결함 4종 & Nav2 Abort 5대 원인 평가 스위트** (`tests/integration/v0.4/`), 오탐률·정확도·기준선 대비 정량 비교 리포트, R11·R12 및 OI-15·OI-09 갱신

---

## 2.8. v0.5 상세 작업 배치 — ML / DL / RL Workbench (위험 예측 · 파라미터 추천 · Sim-only RL)

v0.4(DX-1 안전 수정 및 `main` 병합 완료 후)에 이어 **R13(UC-2 재발 위험 접근 사전 예측, UC-3 Kinematics별 ROS 2 파라미터 학습·추천, UC-7 DL 맵 결함 검출 & 격리 Sim-only RL, ADR-009 학습/추론 분리·Model Registry)**을 구축한다.

### 핵심 안전·설계 원칙 ([ADR-009](../decisions/ADR-009-training-inference.md), [ADR-012](../decisions/ADR-012-observer-first.md), [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md))
- **학습·추론 완전 격리**: 오프라인 학습과 Sim-only RL은 `apps/server` `job` 모듈이 별도 프로세스로 실행한다. 실시간 수집·SQLite·WS 이벤트 루프를 막지 않는다.
- **자동 활성화 금지**: 모든 모델은 고정 버전 Dataset Manifest(세션/시간 순 holdout split, seed, feature schema)로 평가한 뒤 `STAGING`으로 등록하며, 사용자가 명시적으로 승격(`ACTIVE`)할 때만 온라인 추론에 사용한다.
- **실로봇 무제어 · Sim-only RL 격리**: 접근 사전 경보와 파라미터 추천은 제안/YAML Diff까지만 제공한다. RL 폐루프는 격리된 시뮬레이션 환경에서만 실행하며 운영 ROS Domain 접근을 원천 차단한다.

### 작업 분할
- **Track A (Main Dev · Claude Code — 계약·AI ML/DL/RL 엔진·서버·Studio Workbench 수직 관통)**:
  1. **`@rais/contracts` v0.5 확장** (`reidlo5135/v0.5-ml-workbench` 브랜치):
     - Abort 사람 확정 정답 라벨 API (`POST /api/v1/diagnostics/abort/{reportId}/label`), 위험 구역 `mapAssetId` 스코프 분리(v0.4 PL 리뷰 반영)
     - Dataset Manifest, Training Job(`abort-classifier`, `risk-predictor`, `param-recommender`, `slam-dl`, `sim-rl`), Model Registry(`GET/POST /api/v1/models`, `POST /api/v1/models/{id}/activate`) 계약
     - **UC-2 접근 임박 사전 예측 API & WS 이벤트**: `POST /api/v1/inference/risk-approach`, WS `risk.approaching`(lookahead 거리/시간, 위험 점수, 선제적 보정 제안)
     - **UC-3 Kinematics별 파라미터 추천 API**: `POST /api/v1/recommendations/parameters` (입력: `kinematicsKind`, 차량 제원, 대상 패키지 `nav2|amcl|slam_toolbox|ekf`, 선택 세션/진단 이력 → 출력: YAML Diff, 근거 KPI, 모델 버전)
  2. **Python ML/DL/RL 엔진 (`services/ai/rais_ai/ml/`, `dl/`, `rl/`, `registry/`)**:
     - v0.4 잔여 진단 개선(**DX-2** 잡음 적응 임계값, **DX-3** `find_skew` 미터 기반 폭 판정, **DX-4** `last_motion` 연속 이동·복구 이전 구간 처리)
     - **Dataset Manifest & Model Registry**: 시간/세션 순 holdout split, seed/schema 버전 고정, 스키마 불일치 추론 차단
     - **UC-2 위험 접근 사전 예측**: `mapAssetId`별 위험 구역 + 주행 상태(위치·속도·yaw·lookahead) 기반 온라인 추론 및 사전 경보 생성
     - **UC-3 Kinematics별 파라미터 학습·추천**: `diff_drive`, `ackermann`, `omni_mecanum`, `swerve` 제원·주행 KPI 기반 ML 학습·추천 및 YAML Diff 생성
     - **UC-7 DL 맵 결함 검출 & Sim-only RL**: 2D Occupancy Grid 패치 DL 분류/검출기(PyTorch 가용 시 PyTorch, 미설치 시 NumPy 기반 경량 신경망 + 선택 의존성 명확 분리) + 격리 시뮬레이션 전용 RL 파라미터 튜닝 루프(실로봇 ROS Domain 무접촉 검증)
  3. **NestJS & RAIS Studio (`apps/server`, `apps/web`)**:
     - `apps/server`: SQLite 마이그레이션 4번(라벨·데이터셋·모델 레지스트리·위험 구역 `mapAssetId`), 별도 프로세스 학습 잡 실행·취소·상태 관리, 온라인 추론·파라미터 추천 API
     - `apps/web`: **ML Workbench 탭**(데이터셋/학습 잡/모델 평가 지표·수동 승격, Kinematics별 파라미터 추천 YAML Diff) + **Live/Replay 위험 구역 접근 임박 실시간 경보 배너 & 3D Lookahead 오버레이**
- **Track B (Sub Dev · Codex 한도 복구 시, 또는 Claude Code 검증 패스)**:
  - `tests/integration/v0.5/`: 고정 seed 재현성, holdout 누수 0 검증, 스키마 불일치 추론 거부, 학습 중 실시간 수집(200Hz) 리소스 경합·드롭 0 측정, 위험 구역 재접근 사전 경보 E2E, Sim-only RL의 ROS Domain 무접촉 검증, R13 및 OI-09 갱신

---

## 3. 중장기 마일스톤별 작업 배치 (v0.2 ~ v1.0)

| 버전 | 목표 (유스케이스) | Main Dev (Claude Code) | Sub Dev (Codex) |
| --- | --- | --- | --- |
| **v0.2** | NestJS 서버, SQLite/MCAP, Feature 계약, Nav2 Abort 블랙박스 (**UC-2 수집, UC-5 계약**) | `apps/server` NestJS 코어(`sdk`, `session`, `streaming`, `job`, 종료 훅), `rosbag2` MCAP Recorder 프로세스 관리, **Nav2 Abort 트리거 감시 및 전후 시간창 번들러** | `packages/contracts`(REST/WS/SQLite/Feature 플러그인 스키마), `storage` SQLite 마이그레이션·단일 Writer, Nav2 abort 재현 테스트 fixture 및 통합 시험 |
| **v0.3** | RAIS Studio (SCADA + 3D Digital Twin) & URDF/TF 검증 (**UC-4, UC-6**) | `apps/web` React/Vite 3D Digital Twin 코어(Three.js/R3F: URDF·glTF·SLAM Map·Gazebo SDF 로드), `packages/native/replay` 읽기 전용 리플레이, `services/ai` STEP(`.stp`)→glTF 변환 파이프라인 | `apps/web` SCADA 대시보드(실시간 지표 그래프, 알람, Robot Card, 리플레이 타임라인), **URDF/TF 정합성 검증 엔진** 및 의도적 오류(프레임 누락·extrinsic 오차·지연) 테스트 스위트 |
| **v0.4** | SLAM Map 보정 & Nav2 Abort 원인 분석 (**UC-1, UC-2 분석**) | `packages/native/analytics` C++ 실시간 Scan-to-Map 정합·Localization Trust(Eigen), `services/ai/diagnostics` **SLAM Map 결함(drift/ghost/이중벽) 탐지·보정 추천** | `services/ai/diagnostics` **Nav2 Abort 근본원인 분류기(규칙+ML)** & 위험 구역 Spatial Risk Index, Gazebo 평가 시나리오 및 오탐 벤치마크 리포트 |
| **v0.5** | ML / DL / RL Workbench (**UC-2 예측, UC-3, UC-7**) | `services/ai/dl`·`rl`: **위험 구역/상황 접근 임박 사전 예측 모델**, DL 맵 결함 모델, **Gazebo 격리 Sim-only RL 파라미터 튜닝 루프**, 온라인 추론 연동 | `services/ai/ml`: **ROS 2 패키지(Nav2/AMCL/SLAM/EKF) 파라미터 학습 & Kinematics별 추천 엔진**, Dataset Manifest·Holdout 평가·Model Registry 자동화 |
| **v0.6** | ROS 2 AI MCP Server, RAG & Studio ChatBot (**UC-6, UC-7**) | `apps/mcp-server`(ROS 2 AI MCP 도구 서버), `apps/agent-host`(Multi-step AI Agent + Local/Pluggable LLM), 권한·보안 경계 구현 | `services/ai/rag`(ROS 2/Nav2 문서 + 과거 Abort·튜닝 이력 Vector Store 인덱싱/검색), `apps/web` Studio AI ChatBot UI(도구 상태·출처·파라미터 Diff·3D 하이라이트), 권한 차단·`NO_DATA` 테스트 |
| **v0.7** | Domain Feature Packs (**UC-5**) | 다중 로봇(Fleet) 관제 백엔드·3D 멀티 에이전트 뷰 및 Feature 플러그인 런타임 안정화 | `packages/features/` 도메인 팩 구현(**AMR, AGV, OHT, Fleet, Vehicle**별 Kinematics 프로파일·토픽 어댑터·SCADA 위젯·진단 규칙) 및 플러그인 호환 테스트 |
| **v1.0** | 통합 패키징 & 벤치마크 | 배포 패키징(Docker/설치 스크립트, 필요 시 Electron 검토), 장애 복구·성능 병목 최적화 | 전 주기 E2E 자동화 테스트(`tests/e2e`), 처리량·지연·메모리 벤치마크(`tests/benchmark`) 및 최종 릴리스 문서화 |

---

## 4. 즉시 투입용 작업 지시 브리프

### [Main Dev · Claude Code] v0.1 연속 돌파 브리프 (Track A 전체)
- **사전 안내 (저장소·디렉터리명)**: Git 원격 저장소명과 로컬 루트 디렉터리명은 **`ros-ai-integration-system`**으로 변경할 예정이며(원격/폴더 변경 자체는 사용자 승인/환경에 맞춰 진행), 코드·패키지·네임스페이스 레벨은 전부 **`rais`**로 통일한다.
- **목표**: 단계마다 멈추지 말고 **Track A (A-0 → A-1 → A-2 → A-3 → A-4)**를 연속으로 구현·검증해 v0.1 C++ Native Core + N-API 바인딩을 완주한다.
- **상세 순서**:
  1. **A-0 (`rois` → `rais` 전환)**: 루트 `package.json` `"name": "ros-ai-integration-system"`, `packages/native` (`rais`, `rais::core`, `rais::runtime`, `include/rais/`, `RAIS__*`, `librais_runtime.a`, `rais_sdk`), `packages/sdk` (`@rais/sdk`, `rais.node`, `NODE_API_MODULE(rais, init)`). 빌드·테스트·`nm -D` 심볼 2개·`format:cpp:check` 통과 확인.
  2. **A-1 (`core` + T01 완료)**: `core/include/rais/core/`에 `diagnostics.hpp`, `types.hpp`, `bounded_queue.hpp` 및 `bounded_queue_test.cpp` 추가. `runtime/src/runtime_impl.hpp` 분리, `RuntimeOptions`(`domain_id`, `node_name`), `InitOptions`(`shutdown_on_signal=false`, `set_domain_id`), `FAILED` 전이·`diagnostics()` 구현 후 `runtime_state_test.cpp` 활성화 → CycloneDDS & Fast DDS 통과.
  3. **A-2 (T02, T03)**: `list_topics()`, `RosMapper`(Odometry 매핑·문자열 길이 제한 거부 카운트), `SubscriptionState`(순번 1~, `shared_ptr` unsubscribe gate, matched/incompatible QoS 이벤트) 및 `subscribe_odometry()`/`unsubscribe()` 구현 + C++ 통합 테스트 양 RMW 통과.
  4. **A-3 (N-API 바인딩)**: `packages/sdk/binding`에 `RuntimeWrap`(`Napi::ObjectWrap`), `BoundedQueue` + `Napi::ThreadSafeFunction`(구독당 최대 1개 대기, JS 스레드 `drain_all`), `OdometrySample`(`BigInt` ns, `NaN` 보존), `code` 포함 JS 오류 변환, `onFailure`, `stop` 구현 + `exports.map` 심볼 2개 유지.
  5. **A-4 (T06 안정화)**: 수신 중·콜백 내 `stop`, 연속 `stop`, `SIGTERM`, JS 블로킹 과부하 결함 제거 및 ASan/UBSan 빌드 점검.
- **완료 보고**: 각 구간 검증 결과(통과 수, RMW 2종, `nm -D`, 남은 이슈)를 `AGENTS.md`에 기록하고 PL 리뷰 요청.

### [Sub Dev · Codex] v0.1 병렬 트랙 브리프 (Track B)
- **목표**: Claude Code(Track A)와 충돌 없이 **Track B (B-1 → B-2 → B-3)**를 병렬 구현해 TypeScript client, fixture, Node 통합·부하 검증 및 v0.1 문서 마감을 담당한다.
- **소유 범위**: `docs/specification/**`, `docs/architecture/native-sdk.md`, `docs/architecture/module-design.md`, `packages/sdk/src/**`, `packages/sdk/test/**`, `tests/integration/**`, `examples/node-sdk-poc/**`, `docs/01-requirements.md`, `docs/reviews/open-issues.md`
- **완료 보고**: Mock 테스트 및 실제 `rais.node` 연동 T04~T06 양 RMW 실행 결과를 `AGENTS.md`에 기록.
