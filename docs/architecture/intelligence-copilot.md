# C++ 분석 엔진과 로컬 Copilot

[문서 홈](../README.md) · [실험·벤치마크](../research/experiment-benchmark.md) · [서비스 계약](../specification/service-contracts.md)

## 분석·학습

```mermaid
flowchart LR
    Raw["수집 데이터 / MCAP"] --> F["버전이 지정된 feature"]
    F --> Ref["규칙·통계 기준선"]
    F --> D["세션별 데이터셋"]
    D --> T["오프라인 학습"]
    T --> E["홀드아웃 평가"]
    E --> Registry["모델·입출력 스키마 등록"]
    Registry --> I["온라인 추론"]
    F --> I
    Ref --> Result["근거와 진단"]
    I --> Result
```

- v0.4는 센서·프레임 일관성, Localization Trust와 단순 통계·필터의 오탐을 먼저 측정한다. 원본/추정값, 분석값, 근거 태그, 규칙 버전과 분석 시간 범위를 함께 남긴다. 시뮬레이터 ground truth와 실제 로봇 관측은 데이터 출처를 표시한다.
- v0.5의 학습은 실시간 수집과 독립 실행한다. Dataset manifest, 세션/시간 기준 split, seed, hyperparameters, feature schema, 모델 버전, 자원 사용을 기록한다. live 추론은 등록된 모델과 스키마가 일치할 때 실행하고, 큐 한도 초과·오류는 진단에 남긴다.
- Eigen은 수치 알고리즘 검증에 활용하고 LibTorch/ONNX Runtime 선택은 모델 포맷·정확도·CPU/메모리·패키징 검증에 따른다. 보정은 제안값으로 표현하고, 강화학습이나 자동 보정 실험은 초기에는 시뮬레이션으로 제한한다.

## 로컬 Copilot (v0.6)

| 컴포넌트 | 책임 |
| --- | --- |
| Studio Chat | 질문, 범위 지정, 도구 실행 상태와 출처 표시 |
| Agent Host / MCP Client | 모델 세션과 도구 목록 관리, tool 호출 검증, 요청 범위·기한·응답 증거 결합 |
| Local LLM | 사용자 의도와 도구 결과를 구조화해 설명 · Ollama/llama.cpp 후보 |
| MCP Server | 좁은 입력 스키마·권한·timeout으로 ROIS API에 접근 |
| Spring Boot / C++ | 요청마다 로봇·세션 권한 확인, 실제 데이터 조회와 수치 계산 |

초기 tool은 로봇·세션 상태, 기간 조회, 기존 진단 결과를 읽는다. 로그, ROS 문자열, 모델 출력은 데이터로 취급하고 각 입력의 내용에 따라 도구 권한을 확대하지 않는다. 임의 SQL·Shell 실행, 로봇 명령, 모델 활성화는 도구 목록에서 제외한다. 쿼리 결과에 출처, 시간 범위, 분석·모델 버전, 표본과 누락 상태를 포함한다. 데이터가 부족하면 상태와 부족한 항목을 표시한다. [MCP Specification](https://modelcontextprotocol.io/specification/2025-11-25)
