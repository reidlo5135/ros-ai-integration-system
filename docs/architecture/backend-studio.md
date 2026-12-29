# NestJS 백엔드, Feature 플러그인 및 RAIS Studio

[문서 홈](../README.md) · [서비스 계약](../specification/service-contracts.md) · [로드맵](../development/roadmap.md)

## NestJS 백엔드 (`apps/server`, v0.2+)

모듈러 모놀리스로 시작한다. HTTP 요청, SDK 샘플 수신, SQLite Writer, WebSocket 전송이 이벤트 루프 하나를 나눠 쓰므로 무거운 계산(AI 추론, CAD 변환, 대용량 bag 재생)은 별도 프로세스로 위임한다. 내부 종료 순서는 [모듈 설계](module-design.md#nestjs-appsserver-v02)를 따른다.

| 모듈 | 책임 |
| --- | --- |
| `sdk` | `@rais/sdk`를 감싼 factory. 세션마다 SDK 하나를 만들고 시험에서는 가짜로 교체 |
| `robot` / `session` | 로봇 식별, Vehicle Kinematics 프로파일, 구성, 세션 수명주기와 접근 범위 |
| `telemetry` / `streaming` | 구조화 데이터 검증·저장·조회, 클라이언트별 live stream 권한·배압·gap 알림 |
| `recording` / `replay` | Recorder·replay 프로세스, MCAP 경로·상태, replay cursor와 시간 구간 |
| `blackbox` | **Nav2 Abort 트리거 감시**, abort 시점 전후 시간창(Odom/Scan/TF/Costmap/Nav2 상태/파라미터 스냅숏) 자동 번들링 |
| `feature-registry` | **모듈러 도메인 Feature 플러그인** 등록·조회 (AGV, AMR, OHT, Fleet, Vehicle별 토픽 매퍼·알람 규칙·위젯 메타·진단 규칙) |
| `asset` | 사용자 업로드 모델 관리 (URDF, STEP `.stp` → `services/ai` glTF 변환 잡, SLAM Map YAML/PGM, Gazebo SDF World) |
| `job` | 별도 프로세스(기록·리플레이·변환·학습·분석)의 시작·취소, 진행률, 종료 코드와 서버 재시작 뒤 상태 정리 |
| `ai-bridge` | `services/ai` 및 `apps/agent-host`와 통신해 진단 결과·위험 구역 예측·파라미터 추천 diff를 조회·저장 |
| `security` / `diagnostics` | 권한 확인, 실로봇 승인 경계 감사 로그, readiness·유실·Writer 지표 관측 |

종료 시 새 세션 요청과 스트림 등록을 막고 WebSocket 연결(코드 1001), SDK, Recorder, 저장 큐를 차례로 정리한 뒤 DB를 닫는다. REST와 WebSocket을 우선한다.

## 모듈러 Feature 아키텍처 (`packages/features/*`, v0.2 계약 · v0.7 확장)

단일 AMR에 고정되지 않고 ROS 2 생태계의 다양한 플랫폼을 수용하기 위해 Feature 플러그인 계약을 둔다.

- 각 Feature Pack(`@rais/feature-amr`, `@rais/feature-agv`, `@rais/feature-oht`, `@rais/feature-fleet`, `@rais/feature-vehicle` 등)은 선언적 매니페스트로 아래를 등록한다:
  1. **Kinematics 프로파일**: Diff-Drive, Ackermann, Omnidirectional/Mecanum, Swerve, Rail-guided(OHT) 등 제약 조건과 파라미터 스키마
  2. **토픽·메트릭 어댑터**: 도메인 특화 토픽과 SCADA 지표 정의
  3. **알람·진단 규칙**: 도메인 특화 이상 조건 및 블랙박스 트리거
  4. **Studio 위젯 & MCP 도구 확장**: 전용 카드/오버레이와 읽기 전용 조회 도구

## RAIS Studio (`apps/web`, v0.3+) — SCADA + 3D Digital Twin + AI ChatBot

React + TypeScript + Vite(CSR) 기반으로, **SCADA 관제 경험**과 **3D 로봇 디지털 트윈**, **AI ChatBot**을 한 화면에 통합한다.

### 1. SCADA 스타일 실시간 관제 대시보드
- **상단 글로벌 바**: 로봇/Fleet 선택, 세션 전환, Live / Replay 모드, 연결·유실·위험 예측 경보 배지
- **Robot Status & Alarm Cards**: 연결 상태, 샘플 지연, 유실률, Nav2 상태, Localization Trust, 배터리/센서 헬스, 활성 모델 버전
- **실시간 시계열 지표 그래프**: 속도/오차/Costmap/CPU·지연/Trust 스코어를 고빈도 다운샘플링으로 표시하며, 이벤트·Abort 마커와 동기화
- **이벤트 & 리플레이 타임라인**: Nav2 Abort 구간 점프, seek/일시정지/배속 재생 (Replay는 읽기 전용으로 운영 ROS Domain에 publish 금지)

### 2. 3D / 2D Digital Twin Viewport (Three.js / React Three Fiber)
- **로봇 모델 로드**: 사용자 URDF(링크/조인트/실시간 TF 구동) 및 **CAD STEP(`.stp`) 파일 업로드 → 서버/Python 변환 파이프라인으로 glTF/mesh 로드**
- **환경·지도 레이어**: 2D/3D SLAM Occupancy Grid, PointCloud/LaserScan, Global/Local Costmap, **Gazebo SDF 3D World**
- **진단 오버레이 (Dual Canvas 또는 레이어 비교)**:
  - URDF/TF 불일치 링크·프레임 하이라이트 (v0.3)
  - SLAM Map 결함 영역(drift, ghost obstacle) 및 보정 미리보기 (v0.4)
  - Nav2 Abort 다발 위험 구역 히트맵 및 접근 임박 사전 경보 오버레이 (v0.4~v0.5)

### 3. 통합 AI ChatBot 패널 (v0.6)
- 사용자가 Studio 안에서 3D 뷰·그래프를 보며 채팅으로 질문·분석·개선을 요청한다 (예: *"방금 3번 코너에서 발생한 Nav2 abort 원인 분석하고 파라미터 보정안 줘"*, *"이 URDF와 현재 TF 정합성 검증해줘"*, *"우리 Ackermann 차량에 맞는 Nav2 MPPI 파라미터 추천해줘"*).
- 실행 중인 MCP Tool 목록, 참조한 RAG 문서·과거 세션 출처, 3D 뷰어 자동 포커스(위험 구역/문제 링크 하이라이트), **파라미터 변경 Diff 카드(사용자 승인 버튼 포함)**를 구조화해 표시한다.
- Electron 데스크톱 래퍼는 웹 Studio 안정화 이후 검토한다([ADR-008](../decisions/ADR-008-studio.md)).
