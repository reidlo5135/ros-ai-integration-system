# ADR-006 · SQLite와 MCAP

[결정 인덱스](README.md) · [데이터 저장](../architecture/telemetry-data.md)

- **상태** `USER_CONFIRMED` · Writer·Recorder 소유권은 `PROPOSED`.
- **맥락** 지표의 기간 쿼리와 원본 ROS 재생은 쓰기 형태와 데이터 크기가 다르다.
- **결정** SQLite로 구조화 데이터, rosbag2/MCAP으로 원본을 저장한다. v0.2 SQLite Writer는 NestJS 서버가 하나 두고, rosbag2는 별도의 DDS 구독에서 저장하는 안을 제안한다.
- **범위 확대** `USER_CONFIRMED`(2026-12-28). bag 목록과 기록·리플레이·학습 작업의 상태, 데이터셋·모델 버전도 SQLite에 저장한다. SQLite 드라이버와 동기 쓰기가 이벤트 루프에 주는 영향은 `REQUIRES_VALIDATION`이다.
- **대안** Native가 SQLite Writer를 소유하거나 지표와 원본을 단일 포맷으로 저장하는 방식.
- **근거와 트레이드오프** NestJS에서 세션과 DB write 흐름을 관리하고, live 전송의 큐 정책을 원본 기록과 독립적으로 조정한다. 복수 DDS 구독의 부하 및 DB/파일 간 비원자성을 관리해야 한다.
- **영향** 세션/Recording 상태와 Writer/MCAP 손실 출처를 각각 기록한다.
- **검증** 배치·flush·장애·재시작, 재생 및 파일/색인 불일치 시험.
