# 개발 검증 전략

[문서 홈](../README.md) · [요구사항](../01-requirements.md) · [실험·벤치마크](../research/experiment-benchmark.md)

아래는 ROIS 구현 후 실행할 acceptance 계획이다. 참고 저장소에 대해 실행한 결과는 [실물 분석](../02-existing-repository-analysis.md)에 있다.

| ID / 요구 | 수준 | 시나리오 및 확인 |
| --- | --- | --- |
| T01 / R01, R06 | Native 통합 | 시작·정지·중복 정지·같은 핸들 재시작과 시작 실패 후 재시도를 실행한다. Thread join, 기존 큐 격리, 정상 종료를 확인한다. |
| T02 / R02 | ROS 통합 | 로컬 isolated Domain에서 알려진 Odometry publisher를 띄운다. discovery에 이름과 타입이 나타나고, 구독 해제의 반환 이후 새 enqueue가 중단되는지 확인한다. |
| T03 / R03 | ROS·단위 | reliable/best-effort 호환과 불일치, publisher 미기동, 큐 용량 초과를 분리한다. 위치·순번·포화 카운터·최대 점유가 기대와 일치한다. |
| T04 / R04 | C ABI 시험 | C 컴파일러로 공개 헤더를 사용한다. null, 잘못된 인자와 상태, 미지원 버전, 포화, empty, poll timeout, 작은 버퍼와 생성 실패 뒤의 `rois_last_error`를 시험한다. 소비하지 않는 조건과 partial batch를 확인한다. |
| T05 / R05 | JNI·Java 통합 | 동일 golden fixture로 Native writer와 Java decoder를 검증한다. 짧은 헤더, 잘못된 길이·버전, 비직접 버퍼와 payload/시각/순번 전달을 확인한다. |
| T06 / R06 | 동시성 통합 | start 직후 stop, 수신 중 stop, 대기 중인 poll과 stop, 해제와 겹친 호출, 실패한 start 이후 cleanup, CPU 부하에서 종료, 폴러 중복 호출을 시험한다. 별도 sanitizer 빌드로 SDK 래퍼와 큐의 누수/경쟁을 확인한다. |

재현 시험은 알려진 값과 순번을 가진 publisher fixture를 사용한다. discovery에 필요한 대기는 명시적인 시간 제한과 함께 두고, 무한 대기나 임의 sleep 의존을 피한다. 종료 시험은 명시적인 반복 횟수와 제한 시간을 테스트 설정으로 기록한다. sanitizer와 ROS 의존성 간 제약은 사용 옵션과 실패 증상에 기록한다.

후속 시험은 v0.2 SQLite commit·Writer flush·MCAP 파일 검증/재시작, v0.3 웹/Electron 공통 계약·재생 seek/TF, v0.4 Python 대비 동일 입력 평가, v0.5 학습과 추론 리소스 격리, v0.6 권한 범위·응답 근거·도구 오류를 포함한다. 각 단계의 완료 증거는 [로드맵](roadmap.md)에 연결한다.
