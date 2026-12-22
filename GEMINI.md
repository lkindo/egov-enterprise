# GEMINI.md — eGov Enterprise Gemini 어댑터

> 이 파일은 Gemini/Antigravity의 자동 탐색을 위한 **얇은 어댑터**다.
> 프로젝트 공통 규칙 원본은 [AGENTS.md](AGENTS.md)이며, 여기에는 같은 규칙을 복제하지 않는다.

@./AGENTS.md
@./.agent/memory/project-context.md
@./.agent/memory/decisions.md
@./.agent/memory/known-gaps.md

Antigravity 는 위 `@` 줄의 본문을 싣지 않고 경로만 보여 준다. `AGENTS.md` 는 따로 실리지만 공용 메모리 3개는 실리지 않으므로, 변경·검토 작업을 시작할 때 세 파일을 직접 연다. 자동 게이트가 잡지 못하는 경계가 여기에 적혀 있어, 읽지 않으면 어겨도 드러나지 않는다.

## 상속

- Gemini 런타임이 사용자 글로벌 `~/.gemini/GEMINI.md`를 먼저 로드한다. 사용자 홈 절대경로나 글로벌 문서의 절 번호를 저장소에 고정하지 않는다.
- 이 어댑터는 글로벌 기본 규칙 위에 `AGENTS.md`의 프로젝트 규칙과 공용 메모리를 연결한다.
- 글로벌·플랫폼 규칙과 프로젝트 규칙이 충돌하면 상위 규칙을 따르고, 조용히 임의 해석하지 말고 충돌과 영향을 보고한다.

## Gemini 실행 어댑터

- 작업에 정확히 맞는 저장소 스킬(`.agents/skills/` 안내 파일 → 정본 `.agent/skills/`) 또는 사용 가능한 네이티브 스킬만 선택한다. 스킬 전수 탐색이나 이름만 맞춘 강제 호출은 하지 않는다.
- 셸 명령은 `.agents/hooks.json`의 PreToolUse 가드(scripts/agent-guard.mjs)를 거친다. 막히면 돌려받은 이유와 대신 쓸 방법을 따르고, 우회하지 않는다.
- 스킬이 헌법·`AGENTS.md`·현재 구현과 충돌하면 스킬을 적용하지 말고 상위 원본과 실제 증거를 따른다.
- 세션 저널과 공용 메모리 승격은 [AGENTS.md Documentation and memory](AGENTS.md#documentation-and-memory)를 따른다.
- 작업 브랜치의 승인 범위와 마무리는 [AGENTS.md 공유 워킹트리와 Git](AGENTS.md#공유-워킹트리와-git)에 연결한다.
- 프로젝트 정책은 `AGENTS.md`에서만 바꾼다. 이 파일은 import 경로나 Gemini 전용 실행 매핑이 달라질 때만 함께 갱신한다.
