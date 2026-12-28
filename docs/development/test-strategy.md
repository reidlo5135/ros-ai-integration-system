# 개발 검증 전략

[문서 홈](../README.md) · [요구사항](../01-requirements.md) · [실험·벤치마크](../research/experiment-benchmark.md)

아래는 ROIS 구현 후 실행할 acceptance 계획이다. 참고 저장소에 대해 실행한 결과는 [실물 분석](../02-existing-repository-analysis.md)에 있다.

| ID / 요구 | 수준 | 시나리오 및 확인 |
| --- | --- | --- |
| T01 / R01, R06 | Native 통합 | 시작·정지·중복 정지·중복 시작 거부와, 정지 또는 시작 실패 뒤 새 `Runtime`을 만드는 경우를 실행한다. Thread join, `FAILED` 전환, 정상 종료를 확인한다. |
| T02 / R02 | ROS 통합 | 로컬 isolated Domain에서 알려진 Odometry publisher를 띄운다. discovery에 이름과 타입이 나타나고, 구독 해제의 반환 이후 새 enqueue가 중단되는지 확인한다. |
| T03 / R03 | ROS·단위 | reliable/best-effort 호환과 불일치, publisher 미기동, 큐 용량 초과를 분리한다. 위치·순번·포화 카운터·최대 점유가 기대와 일치한다. |
| T04 / R04 | 단위·N-API 경계 | ROS 없이 `BoundedQueue`의 포화, 순서, 꺼내기와 손실 수를 시험한다. 잘못된 인자, 잘못된 토픽 이름, 종료 뒤 호출이 `code`를 가진 JS 오류가 되는지 확인한다. |
| T05 / R05 | Node 통합 | publisher가 보낸 값, frame, 시각, 순번이 TypeScript client에서 같은지 확인한다. ns 값의 정밀도와 `NaN`, 긴 문자열도 시험한다. |
| T06 / R06 | 동시성 통합 | start 직후 stop, 수신 중 stop, 콜백 안에서 stop, 연속 stop, 실패한 start 이후 재시도, JS 스레드가 막힌 상태와 CPU 부하에서의 종료를 시험한다. SIGTERM에서 정상 종료하는지 확인한다. C++ 시험은 별도 sanitizer 빌드로도 실행한다. |

재현 시험은 알려진 값과 순번을 가진 publisher fixture를 사용한다. discovery에 필요한 대기는 명시적인 시간 제한과 함께 두고, 무한 대기나 임의 sleep 의존을 피한다. 종료 시험은 명시적인 반복 횟수와 제한 시간을 테스트 설정으로 기록한다. sanitizer와 ROS 의존성 간 제약은 사용 옵션과 실패 증상에 기록한다.

후속 시험은 v0.2 SQLite commit·Writer flush·MCAP 파일 검증, 서버가 재시작된 뒤의 작업 상태, v0.3 웹 화면과 재생 seek/TF, v0.4 Python 대비 동일 입력 평가, v0.5 학습과 추론 리소스 격리, v0.6 권한 범위·응답 근거·도구 오류를 포함한다. 각 단계의 완료 증거는 [로드맵](roadmap.md)에 연결한다.
