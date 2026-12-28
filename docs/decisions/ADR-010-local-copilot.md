# ADR-010 · 로컬 LLM과 MCP

[결정 인덱스](README.md) · [Copilot 설계](../architecture/intelligence-copilot.md)

- **상태** `PROPOSED` · Local-first는 사용자 프롬프트의 설계 방향이다.
- **맥락** 로봇 상태·세션 데이터에 근거한 진단과 자연어 요약이 필요하다.
- **결정** 로컬 모델을 Agent Host에 연결하고, Host가 MCP Client로 제한된 MCP Server tool에 접근한다. Backend/C++가 실제 조회와 계산을 수행한다.
- **대안** 애플리케이션 내부 직접 도구 연결, 외부 모델 의존.
- **근거와 트레이드오프** 로컬 데이터 흐름과 도구 계약을 제어하기 쉽다. 로컬 자원·모델 품질·툴 호출 형식의 편차를 측정해야 한다.
- **영향** Ollama와 llama.cpp, MCP transport·권한 전달은 v0.6 검증 범위다.
- **검증** 권한이 제한된 조회, no-data/timeout, 응답의 출처·시간·모델 버전.
