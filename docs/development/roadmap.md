# RAIS 로드맵과 단계별 완료 기준

[문서 홈](../README.md) · [요구사항](../01-requirements.md) · [PL 작업 배치표](work-allocation.md) · [검증 전략](test-strategy.md)

2026-12-29 [ADR-014](../decisions/ADR-014-rais-rebrand-and-ai-architecture.md)에 따라 기존 ROIS 로드맵을 **RAIS (ROS 2 AI Integration System)** 7대 실무 유스케이스 기준으로 재편했다.

## 전체 버전 로드맵 (v0.1 ~ v1.0)

| 버전 | 마일스톤 | 핵심 산출물 및 유스케이스 매핑 | 완료 증거 |
| --- | --- | --- | --- |
| **v0.1** | **Native Core & SDK Foundation** | `rois`→`rais` 리브랜딩 전환, Jazzy Context/Executor(`rais::runtime`), `rais::core`(`BoundedQueue`·진단), Topic Discovery, typed Odometry 구독, QoS 진단, N-API `rais.node`, `@rais/sdk` TS client | 제어된 Jazzy publisher 값을 Node에서 받고 시작·종료 100회 반복, QoS·과부하·SIGTERM·양 RMW(CycloneDDS/Fast DDS) 시험(T01~T06) 통과 |
| **v0.2** | **Platform Backend, Storage & Nav2 Blackbox** | NestJS(`apps/server`), 세션·작업 API, SQLite + 별도 프로세스 rosbag2/MCAP 기록, REST/WebSocket, **모듈러 Feature 레지스트리 계약(UC-5)**, **Nav2 Abort 전수 블랙박스 트리거 수집(UC-2)** | 수집→기록→조회→스트리밍 연결, Writer/Recorder 복구, 제어된 Nav2 abort 발생 시 전후 시간창(Odom·Scan·TF·Costmap·파라미터 스냅숏) 자동 번들 저장 검증 |
| **v0.3** | **RAIS Studio (SCADA + 3D Digital Twin) & URDF/TF 검증** | React/Vite 웹 앱(`apps/web`): **SCADA 대시보드**(실시간 지표 그래프, 알람, Robot Card, 리플레이 타임라인), **3D/2D 뷰어**(URDF, **STEP `.stp`→glTF 변환**, 2D/3D SLAM Map, Gazebo SDF 3D World · **UC-6**), **URDF/TF 정합성 자동 검증기(UC-4)**, 읽기 전용 Replay 프로세스 | 사용자 URDF/STEP/SLAM/Gazebo 모델 로드, live·리플레이 좌표/타임라인 일치, 의도적 URDF/TF 불일치 자동 탐지, Replay가 운영 ROS Domain에 publish하지 않음 검증 |
| **v0.4** | **Practical Robotics Diagnostics (SLAM 보정 & Abort 원인 분석)** | C++ 실시간 분석(`packages/native/analytics`) + Python AI 엔진(`services/ai`) 도입: Localization Trust, **SLAM Map 결함 탐지·보정 추천(UC-1)**, **Nav2 Abort 근본원인 분류기(규칙+ML) & 위험 구역 공간 인덱싱(UC-2)** | 지정 시나리오/시뮬레이션에서 SLAM Map drift·ghost obstacle·이중벽 탐지 및 보정안 생성, Nav2 abort 원인 분류 정확도 기준선과 오탐·한계 보고 |
| **v0.5** | **ML / DL / RL Workbench (예측 · 파라미터 추천 · Sim RL)** | 오프라인 학습·온라인 추론 분리 & Model Registry: **위험 구역/상황 재발 누적 학습 및 접근 임박 사전 예측 경보(UC-2)**, **ROS 2 패키지(Nav2/AMCL/SLAM/EKF) 파라미터 학습 & Kinematics별 추천(UC-3)**, **DL 기반 맵 결함 검출**, **Gazebo 격리 Sim-only RL 파라미터 튜닝(UC-7)** | 고정 버전 데이터셋 학습·홀드아웃 평가·등록·추론 재현, 위험 구역 재접근 시 사전 경보 동작, Kinematics별 추천 파라미터의 시뮬레이션 개선 지표 비교 |
| **v0.6** | **ROS 2 AI MCP Server, RAG & Studio ChatBot** | **ROS 2 AI MCP Server**(`apps/mcp-server`), **RAG 지식 베이스**(ROS 2/Nav2 문서 + 과거 Abort·튜닝 이력), **Multi-step AI Agent Host**(`apps/agent-host`, Local LLM 우선), **Studio 통합 AI ChatBot(UC-6, UC-7)** | ChatBot 자연어 요청 → MCP Tool + RAG 검색 → 출처·시간·모델 버전·파라미터 Diff·3D 하이라이트 포함 진단 리포트 생성, 무승인 제어 명령 차단 검증 |
| **v0.7** | **Domain Feature Packs (AGV / AMR / OHT / Fleet / Vehicle)** | Feature 플러그인 시스템을 통해 **AGV, AMR, OHT, Fleet, Vehicle** 전용 텔레메트리 어댑터·Kinematics 프로파일·SCADA 위젯·진단 규칙·다중 로봇 관제 확장 **(UC-5)** | 코어 수정 없이 신규 도메인 Feature Pack 등록만으로 Studio·파라미터 추천·MCP 도구에 연동 검증 |
| **v1.0** | **Production Integration, Packaging & Benchmark** | 통합 빌드·패키징(컨테이너/설치 스크립트, 필요 시 Electron 검토), E2E 자동화 테스트, 처리량·지연·메모리 벤치마크, 장애 복구 검증 | 격리 환경에서 수집→저장→SCADA/3D→진단→ML/DL/RL→RAG/MCP ChatBot 전 주기 E2E 검증 완료 |

## v0.1 세부 진행 순서 (현재 진행 중)

1. **Sprint 0 (전환)**: `rois` → `rais` 코드·패키지·CMake·npm 식별자 일괄 리네이밍 및 기존 테스트 통과 확인
2. **Sprint 1 (3단계 마무리 + 4단계 `core` 선행)**: `RuntimeOptions`·`diagnostics()`·`RuntimeState::FAILED`·`runtime_state_test` 활성화(T01 완료) + `core` 값 타입·`BoundedQueue` 단위 테스트(T04 큐)
3. **Sprint 2 (4단계 구독/QoS + 5단계 TS 선행)**: `list_topics`·`subscribe_odometry`·`unsubscribe` gate·QoS 진단(T02, T03) + `@rais/sdk` TS API·오류 모델·publisher fixture 준비
4. **Sprint 3 (5단계 N-API 통합)**: `ObjectWrap`·`ThreadSafeFunction`·`OdometrySample`(`BigInt`)·오류 코드 변환 및 Node 통합 시험(T04 경계, T05)
5. **Sprint 4 (6단계 동시성/부하 & 마감)**: 수신 중·콜백 내 `stop`, SIGTERM, JS 블로킹 과부하, 양 RMW·Sanitizer 검증(T06) 및 R01~R06·OI-01~05 마감

개발자별 상세 작업 배치와 즉시 실행 가능한 태스크 브리프는 [PL 작업 배치표](work-allocation.md)에서 관리한다. 직접 구현 절차는 [v0.1 실습 가이드](v0.1-implementation-guide.md), 검증 조건은 [검증 전략](test-strategy.md)을 따른다.
