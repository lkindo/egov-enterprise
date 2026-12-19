# 사용자·관리자 상세 매뉴얼

이 디렉터리는 프로젝트의 도메인별 기능·메뉴·화면·제약조건을 업무 흐름 단위로 정리한 원천 매뉴얼(SSOT)이다.
개별 문서는 `docs/README.md`에 매번 행을 추가하지 않고 이 하위 색인에 등록하며, `project-composer`로 프로젝트를 생성할 때는 선택하지 않은 기능 디렉터리와 해당 색인 행이 함께 제거된다.

## 빌드 및 캡처

- 작성 중 빠른 미리보기(기존 캡처 재사용, 미촬영 항목 자리표시자 표시): `npm run manual:build -- --module survey --preview --format html --allow-missing-shots`
- 격리 환경 캡처(Docker PostgreSQL 17 임시 컨테이너 + 합성 한국어 시드, 공유 DB 미접속): `npm run manual:capture -- --module survey`
- 오프라인 HTML + A4 PDF 전체 생성: `npm run manual:build -- --module survey --format both`

## 작성 규약

- 서술은 `~니다`, 요청은 `~해 주세요`/`~하세요`를 쓰고 `~하십시오`와 과장 표현은 쓰지 않는다.
- 실제 메뉴·화면·버튼 표기는 화면 표시 그대로 옮긴다.
- 링크는 인라인 링크만 사용한다. 본문에 `![]()`로 빌드 산출물 이미지를 직접 넣지 않고, 코드 펜스 밖에 `<!-- shot: <id> -->` 지시자와 굵은 캡션을 함께 적는다.
- `.agent/memory/`, `docs/archived/`, `.env` 경로는 빌더 입력에서 제외한다.

## 문서 색인

| 문서 | 대상 | 도메인 | 설명 |
|---|---|---|---|
| [문항형 설문 참여 및 결과 확인](survey/user-survey-participation.md) | 사용자 | 설문·투표 | 설문 목록 조회, 단일·복수·주관식·기타 응답 제출, 결과 숨김·통계·엑셀 내려받기 |
| [온라인 투표 참여 및 결과 확인](survey/user-poll-participation.md) | 사용자 | 설문·투표 | 투표 목록, 1인 1표 선택·확인, 참여 완료 및 집계 결과 확인 |
| [여론조사 관리 및 통계](survey/admin-opinion-manage.md) | 관리자 | 설문·투표 | 만족도 여론조사 조회·등록·수정·폐기·삭제, 항목별 득표 및 통계 |
| [설문 템플릿·설문지·문항 관리](survey/admin-questionnaire-manage.md) | 관리자 | 설문·투표 | 템플릿 등록·수정·삭제, 설문지 등록·기간·공개 전환·복제, 문항·항목 구성 |
| [설문 응답 관리 및 전체 제출 취소](survey/admin-response-manage.md) | 관리자 | 설문·투표 | 응답자 검색·설문별 좁히기, 상세 조회, 전체 제출 취소(복구 불가) |
| [온라인 투표 관리](survey/admin-online-poll-manage.md) | 관리자 | 설문·투표 | 온라인 투표 등록(항목 2개 이상)·수정·폐기·삭제, 진행 현황 확인 |
