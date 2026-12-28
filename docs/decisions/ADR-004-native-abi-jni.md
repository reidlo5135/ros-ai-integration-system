# ADR-004 · C ABI와 JNI

[결정 인덱스](README.md) · [Native API](../specification/native-api.md)

- **상태** `SUPERSEDED`(2026-12-28). [ADR-013](ADR-013-napi-nestjs.md)으로 대체했다. 아래는 당시 결정의 기록이며 구현하지 않는다.
- **맥락** C++·ROS 타입의 소유권을 Java에 노출하면 객체 수명과 ABI가 혼재한다.
- **결정** Native Core는 C ABI와 opaque handle을 제공하고 JNI가 이를 사용한다. Java가 할당한 direct buffer에 polling으로 인코딩한다.
- **세부 결정** 근거는 [인터페이스·런타임 검토](../reviews/runtime-interface-review.md)에 있다.
  - poll은 `timeout_ms`를 받는다. 이전 초안은 비차단이었고, 빈 큐에서 Java가 sleep하는 만큼 지연이 늘 수 있었다. (D-01)
  - 레코드 헤더에 `received_mono_ns`를 넣어 48에서 56 bytes로 바꾼다. 레코드마다 8 bytes를 더 쓰는 대신 Native → Java 지연을 계산할 수 있다. (D-02)
  - JNI가 핸들 표를 소유하고 Java에는 정수 id만 준다. 호출마다 표를 조회하는 대신 해제와 겹친 호출이 안전하다. (RR-02)
  - 오류 문장은 스레드별 `rois_last_error`로 읽는다. 핸들이 없는 생성 실패도 설명할 수 있다. (RR-07)
  - Java 패키지는 `dev.rois.bridge`다. JNI 심볼에 들어가므로 바꾸면 Native 코드도 고친다. (D-03)
- **대안** JNI에서 Java 객체를 매번 생성, Native 영역을 가리키는 direct buffer 대여, JNI upcall.
- **근거와 트레이드오프** 단순한 명시 소유권과 배치 비용 측정이 가능하다. 데이터 포맷, Java 디코더, 인코딩 복사 비용을 관리해야 한다.
- **영향** ABI 버전과 배치 스키마를 독립적으로 정의한다.
- **검증** C에서 ABI 호출, Java fixture decode, 용량 부족 재시도, poll 대기 중 종료, 종료와 동시 호출을 시험한다.
