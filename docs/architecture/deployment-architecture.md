# 배포 구조와 장애 범위

[문서 홈](../README.md) · [시스템 아키텍처](system-architecture.md) · [개발 환경](../development/build-environment.md)

## v0.1 배치

```mermaid
flowchart LR
    subgraph Dev["Ubuntu 24.04 개발 호스트"]
        Pub["ROS 2 테스트 publisher / 별도 프로세스"]
        subgraph JVM["Java PoC / 단일 JVM"]
            Poll["Java poller"]
            JNI["librois_jni.so"]
            Core["librois_core.so / executor thread"]
            Poll --> JNI --> Core
        end
        Pub -->|동일 로컬 ROS Domain| Core
    end
```

Java가 설치 경로에서 JNI 라이브러리를 로드하고, OS loader가 Native Core 및 Jazzy 공유 라이브러리를 해석한다. Node 생성 전에 ABI·메시지 타입 지원 설치 여부와 라이브러리 해석 오류를 식별할 수 있게 한다. 개발 호스트에서 ROS underlay와 ROIS overlay를 source한 셸을 기준으로 JNI 스모크를 검증한다.

## v0.2 이후 배치

- JVM에 Spring Boot와 JNI/C++ 라이브러리를 함께 배치하고, rosbag2 Recorder는 별도 프로세스로 띄우는 안을 검토한다. Backend는 기록 세션과 완료 메타데이터를 소유하며, Recorder는 지정 경로의 MCAP을 기록한다.
- Studio는 웹 브라우저 또는 동일 React 아티팩트를 사용하는 Electron 프로세스로 실행한다. 분석/학습은 워크로드를 측정해 추론과 오프라인 학습을 따로 배치한다.
- v0.6에는 로컬 Host, MCP, LLM의 논리 경계를 유지한다. 로컬 개발 환경에서는 loopback 또는 로컬 IPC를 후보로 두고, 외부 공개 배치는 인증과 권한 모델 검증 후 설계한다.

| 실패 | 관측 및 처리 |
| --- | --- |
| ROS discovery 지연·QoS 불일치 | 유효한 초기 빈 graph, 매칭 수, QoS 이벤트/오류를 구분한다. PoC는 대기 기한 이후 진단을 표시한다. |
| 구성 오류·예외·Executor 중지 | 오류 코드를 반환하고 처리 가능한 실패는 `FAILED` 진단으로 보존한다. `stop`이 리소스를 회수한다. |
| Native 치명적 오류 | JVM 전체가 종료될 수 있다. 운영 요구가 생기면 전체 프로세스의 재시작·진단 수집을 운영 계층에서 수행한다. JVM 독립 복구가 필요하면 IPC 경계 ADR을 재검토한다. |
| Recorder/SQLite 실패나 디스크 공간 부족 | 세션과 각 저장 sink 상태를 따로 표시한다. 기록을 실패 또는 부분 완료로 남기고 성공 결과만 완료로 공개한다. |
| 느린 스트림 클라이언트·학습 실패 | 클라이언트별 제한·재연결, 독립 잡 상태를 제공한다. SDK 폴링 스레드에 네트워크·학습 작업을 실행시키지 않는다. |

Native in-process 통합과 별도 서비스의 판단 기준은 [ADR-005](../decisions/ADR-005-native-isolation.md)에 있다.
