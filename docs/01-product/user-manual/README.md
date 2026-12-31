# 사용자·관리자 상세 매뉴얼

이 디렉터리는 프로젝트의 도메인별 기능·메뉴·화면·제약조건을 업무 흐름 단위로 정리한 원천 매뉴얼(SSOT)이다.
개별 문서는 `docs/README.md`에 매번 행을 추가하지 않고 이 하위 색인에 등록하며, `project-composer`로 프로젝트를 생성할 때는 선택하지 않은 기능 디렉터리와 해당 색인 행이 함께 제거된다.

## 빌드 및 캡처

- 작성 중 빠른 미리보기(기존 캡처 재사용, 미촬영 항목 자리표시자 표시): `node scripts/manual-build.mjs --module core,survey --preview --format html --allow-missing-shots`
- 격리 환경 캡처(Docker PostgreSQL 17 임시 컨테이너 + 합성 한국어 시드, 공유 DB 미접속): `node scripts/manual-capture.mjs --module all` (또는 `--module core`, `--module survey`, `--module core,survey`)
- 서비스 매뉴얼 화면에 사진 싣기: 위 캡처 뒤 `node scripts/manual-shots.mjs`. 원고가 부르는 사진을 256색 PNG로 줄여 `<기능>/shots/`에 넣고, 부르지 않는 사진은 지웁니다. 바뀐 사진은 눈으로 확인한 뒤 커밋해 주세요. 원고에 `<!-- shot: … -->`를 더하고 사진을 싣지 않으면 서버 시험이 실패합니다.
- 오프라인 HTML + A4 PDF 전체 생성: `node scripts/manual-build.mjs --format both` (특정 모듈만: `--module core`)
- Windows PowerShell에서는 `npm run ... -- --flag` 대신 `node scripts/*.mjs --flag` 형식을 직접 실행해 주세요.

## 작성 규약

- 서술은 `~니다`, 요청은 `~해 주세요`/`~하세요`를 쓰고 `~하십시오`와 과장 표현은 쓰지 않는다.
- 실제 메뉴·화면·버튼 표기는 화면 표시 그대로 옮긴다.
- 머리말의 `keywords`에는 제목에 없지만 사용자가 그 업무를 부르는 말(`동호회`, `법인차`)을 적는다. 매뉴얼 도우미가 제목처럼 찾는 데 쓰고 화면에는 나오지 않는다. 다른 매뉴얼에도 맞는 넓은 말은 적지 않는다. 여러 낱말로 적으면(`비밀번호 초기화`) 질문에 그 낱말이 다 있을 때만 제목만큼 높게 치므로, 다른 매뉴얼과 겹치는 말은 이렇게 좁혀 적는다.
- 링크는 인라인 링크만 사용한다. 본문에 `![]()`로 빌드 산출물 이미지를 직접 넣지 않고, 코드 펜스 밖에 `<!-- shot: <id> -->` 지시자와 굵은 캡션을 함께 적는다.
- `.agent/memory/`, `docs/archived/`, `.env` 경로는 빌더 입력에서 제외한다.

## 문서 색인

| 문서 | 대상 | 도메인 | 설명 |
|---|---|---|---|
| [로그인·내 정보·비밀번호·추가 인증·첨부 사용량](core/user-login-account-security.md) | 사용자 | 공통 기반 | 로그인, 세션 교체·잠금, 내 정보 수정, 비밀번호 변경, 인증앱(TOTP)·복구 코드, 내 첨부 사용량 회수 |
| [업무 홈·나의 업무 허브·협업 허브](core/user-work-home-hub.md) | 사용자 | 공통 기반 | 업무 홈 요약 카드·실시간 상태·배너·팝업, 나의 업무 허브, 협업 허브(쪽지·스크랩) |
| [통합 검색 및 빠른 이동](core/user-unified-search.md) | 사용자 | 공통 기반 | 게시글 제목·본문과 업무·일정·결재·보고·임직원·메뉴를 함께 검색, 2자 최소 길이, 칸별 부분 실패 처리, `Ctrl+K` 빠른 이동 |
| [부서 업무 및 업무함 관리](core/user-dept-job-manage.md) | 사용자 | 공통 기반 | 부서 업무 조회·등록·상세·수정·담당자 바꾸기·삭제, 업무함 관리 및 버전·참조 제약 |
| [사용자·부서·부재·분류 그룹 관리](core/admin-user-department-manage.md) | 관리자 | 공통 기반 | 계정 관리·마스킹·일괄 작업·잠금/초기화, 조직도 계층 저장, 부재·대리결재, 분류 그룹 |
| [권한 그룹·부서별 배정·메뉴 현황 관리](core/admin-authority-access-manage.md) | 관리자 | 공통 기반 | 화면별·기능별 권한, 묶음 적용, 복수 그룹·`OPERATION`/`NAVIGATION`, 부서별 배정, 그룹별 메뉴 현황 |
| [권한과 개인정보 조회 기록 정기 점검](core/admin-access-reviews.md) | 관리자 | 공통 기반 | 권한 배정·개인정보 조회 기록의 점검 시작, 줄마다 판정과 회수, 조치 기록, 완료와 증적 엑셀 |
| [로그인 보안 정책·시스템 정책·조직 정책](core/admin-login-security-policy.md) | 관리자 | 공통 기반 | 사이트 전체 2단계 인증 스위치, 사용자별 IP·시간 제한, 시스템 정책 upsert·개정 이력, 조직 정책 허브 |
| [시스템 메뉴 관리 및 화면 관리](core/admin-system-menu-program.md) | 관리자 | 공통 기반 | 단일 초안 원자 메뉴 구조 저장·3단계 깊이·표시 충돌 검사, 읽기 전용 화면 목록·메뉴 핸드오프 |
| [통합 코드·행정 구역·공공기관 코드 관리](core/admin-code-master-manage.md) | 관리자 | 공통 기반 | 표준 코드 논리 삭제·`제품이 읽음`·변경 이력, 행정 구역 물리 삭제·계층, 기관 코드 조회·수신 확인 |
| [감사·시스템·접속·활동 로그·모니터링·후속 작업](core/admin-audit-monitoring-logs.md) | 관리자 | 공통 기반 | 로그 통합/6개 개별 로그·사유 기반 XLSX, 모니터링 허브·첨부 정합성, 후속 작업 재처리 |
| [관리자 업무 현황 및 통계 분석](core/admin-dashboard-stats.md) | 관리자 | 공통 기반 | KPI·운영 신호·최근 실패 요청, 통계 개요·사용자 API 활동·성공 로그인 추이 분석 및 CSV 반출 |
| [문항형 설문 참여 및 결과 확인](survey/user-survey-participation.md) | 사용자 | 설문·투표 | 설문 목록 조회, 단일·복수·주관식·기타 응답 제출, 결과 숨김·통계·엑셀 내려받기 |
| [온라인 투표 참여 및 결과 확인](survey/user-poll-participation.md) | 사용자 | 설문·투표 | 투표 목록, 1인 1표 선택·확인, 참여 완료 및 집계 결과 확인 |
| [여론조사 관리 및 통계](survey/admin-opinion-manage.md) | 관리자 | 설문·투표 | 만족도 여론조사 조회·등록·수정·폐기·삭제, 항목별 득표 및 통계 |
| [설문 템플릿·설문지·문항 관리](survey/admin-questionnaire-manage.md) | 관리자 | 설문·투표 | 템플릿 등록·수정·삭제, 설문지 등록·기간·공개 전환·복제, 문항·항목 구성 |
| [설문 응답 관리 및 전체 제출 취소](survey/admin-response-manage.md) | 관리자 | 설문·투표 | 응답자 검색·설문별 좁히기, 상세 조회, 전체 제출 취소(복구 불가) |
| [온라인 투표 관리](survey/admin-online-poll-manage.md) | 관리자 | 설문·투표 | 온라인 투표 등록(항목 2개 이상)·수정·폐기·삭제, 진행 현황 확인 |
| [지식 허브(위키·FAQ·질의응답) 조회 및 활용](board/user-knowledge-hub.md) | 사용자 | 게시판·지식 | 지식 허브 3탭 탐색, 검색·정렬·미해결만 필터, 인기 문서·최근 활동·이용 현황 |
| [게시글 모아보기·목록(7종 템플릿)·상세 조회](board/user-board-list-detail.md) | 사용자 | 게시판·지식 | 게시판 모아보기, 7종 템플릿 목록, 검색·기간·정렬, 상세·추천·Q&A 해결·첨부 다운로드 |
| [게시글 작성·수정·첨부·게시 기간 설정](board/user-board-write-edit.md) | 사용자 | 게시판·지식 | 쓰기 게시판 선택, 서식 편집기·첨부 한도, 비밀글 정책, 게시 기간·행사 일자·버전 충돌 |
| [게시판 목록 관리 및 만들기 마법사](board/admin-board-master-maker.md) | 관리자 | 게시판·지식 | 전체 게시판 목록·일괄 사용 전환·메뉴 요약, 3단계 만들기 마법사·완료 화면 |
| [게시판 운영(게시물·설정·메뉴·접근) 및 게시물 통계](board/admin-board-operations.md) | 관리자 | 게시판·지식 | 일정·상단 고정 단건/일괄, 설정 변경 이력, 공개 준비 점검·영구 삭제, 게시물 통계 |
| [게시글 댓글 및 만족도 평가 작성·수정·삭제](comment/user-comment-satisfaction.md) | 사용자 | 댓글 | 댓글 이어 읽기·등록·인라인 수정·삭제, 익명 만족도 별점(1~5) 등록·수정·삭제 |
| [댓글 및 평가 관리(모더레이션)](comment/admin-comment-moderation.md) | 관리자 | 댓글 | 게시판·글 번호 필터, 상세 패널, 관리자 논리 삭제, 현재 페이지 CSV 반출 |
| [커뮤니티 목록 탐색·가입·회원 전용 게시판·운영자 기능](community/user-community-portal.md) | 사용자 | 커뮤니티 | 커뮤니티 검색·범위 필터, 가입·탈퇴, 회원 전용 게시판, 운영자 승인·지정·소개 수정 |
| [커뮤니티 개설·수정·폐쇄 및 회원 승인 관리](community/admin-community-manage.md) | 관리자 | 커뮤니티 | 커뮤니티 관리 대화상자, 활성 템플릿 연결, 논리 폐쇄·재오픈, 가입 승인·반려·탈퇴 |
| [템플릿 원장 관리 및 참조 삭제 차단](template/admin-template-ledger.md) | 관리자 | 템플릿 | 원장 메타데이터 CRUD, 내장 게시판 레이아웃 구분, 커뮤니티·게시판 참조 삭제 차단 |
| [게시된 안내 페이지 목록 및 상세 열람](cms/user-content-pages.md) | 사용자 | 콘텐츠 페이지 | 게시 안내 페이지 목록 검색·상세 열람, 업무 홈 소개 위젯 |
| [콘텐츠 페이지 작성·게시·이력·업무 홈 지정·영구 파기](cms/admin-content-pages.md) | 관리자 | 콘텐츠 페이지 | 섹션/셀 편집, 미리보기·게시·이력·메뉴 연결·홈 지정, `CMS_PURGE` 영구 파기 |
| [도움말 센터(FAQ·1:1 Q&A 문의·도움말·온라인 매뉴얼) 이용](help/user-help-center.md) | 사용자 | 도움말·온라인 매뉴얼 | 공개 FAQ 아코디언, 비밀 1:1 Q&A 문의 등록, 도움말·온라인 매뉴얼 조회 및 정책 링크 |
| [도움말 콘텐츠(HPCM) 및 온라인 매뉴얼 관리](help/admin-help-manual-manage.md) | 관리자 | 도움말·온라인 매뉴얼 | HPCM 도움말 및 온라인 매뉴얼 CRUD·버전 충돌·물리 삭제 관리 |
| [개인 주소록 및 구성원 연락처 관리](addressbook/user-address-book-manage.md) | 사용자 | 주소록 | 개인 주소록 등록·목록·CSV·상세 구성원 CRUD·버전 충돌·수신자 피커 연동 |
| [메일 작성·발송 및 발신 이력·재발송 관리](mail/user-mail-send-history.md) | 사용자 | 메일 | 평문 메일 발송, SMTP 상태 배너, 수신자 피커, 이력 필터·재발송·ADR-0033 한계 |
| [쪽지함 조회·작성·첨부·답장·전달](note/user-note-mailbox.md) | 사용자 | 쪽지 | 받은·보낸 쪽지함, 첨부·답장·전달, 당사자별 논리 삭제·조건부 물리 삭제 |
| [알림 벨·드로어 및 알림 센터 조회·읽음·삭제](notification/user-notification-bell-center.md) | 사용자 | 알림 | 헤더 벨·실시간 STOMP·60초 폴링, 드로어 바로 처리, 알림 센터 검색·삭제 |
| [관리자 알림 지정 발송 및 전달 점검](notification/admin-notification-dispatch.md) | 관리자 | 알림 | 최대 100명 지정 발송 모달, 수신자 피커, 내부 링크 검증, 후속 작업 점검 |
| [업무 홈 홍보 배너·공지 팝업 확인 및 숨김](promotion/user-home-banners-popups.md) | 사용자 | 배너·팝업 | 홍보 배너 캐러셀, 데스크톱·휴대폰 순차 공지 팝업, 오늘 하루 보지 않기 |
| [배너 및 팝업 자산 관리·미리보기](promotion/admin-banner-popup-manage.md) | 관리자 | 배너·팝업 | 배너·팝업 CRUD, 이미지 업로드, 데스크톱·휴대폰 미리보기, 권한 주의사항 |
| [내 스크랩 저장·목록·수정·삭제 관리](scrap/user-scrap-manage.md) | 사용자 | 스크랩 | 게시글 스크랩 버튼, 협업 허브 탭, 전체 목록 원본 삭제 경고·모달 CRUD |
| [문자 메시지 발송 및 수신 결과·권한 관리](sms/admin-sms-dispatch-manage.md) | 관리자 | 문자 발송 | SMS/LMS 비동기 발송, 수신자 마스킹·감사 로그, 바이트 카운터·전달 결과 |
| [결재 허브 조회·기안·휴가 신청·승인·보완·재상신 및 대리결재](informalsanction/user-approval-hub-draft.md) | 사용자 | 비공식 결재 | 4탭 허브, 10초 되돌리기 큐, 집중 모드, 3단계 기안, 휴가·지출 신청 양식, 보완·재상신·대리결재 |
| [월간 일정 캘린더 및 부서 일정 관리](schedule/user-schedule-calendar.md) | 사용자 | 일정 | 월간 캘린더, 개인·부서·전사 공유, 첨부파일, 직접 URL 부서 일정 |
| [회의실·차량 예약과 변경·취소](reservation/user-room-vehicle-reservation.md) | 사용자 | 회의실·차량 예약 | 하루 시간표, 겹치지 않는 예약, 내 예약의 변경·취소, 예약 담당자의 취소 사유 |
| [예약 자원(회의실·차량) 관리와 예약 담당자](reservation/admin-reservation-resources.md) | 관리자 | 회의실·차량 예약 | 회의실·차량 등록·수정, 사용 안 함 전환, 예약 담당자 권한 묶음 |
| [회의록 쓰기·확정과 맡은 할 일](meeting/user-meeting-minutes.md) | 사용자 | 회의록 | 안건과 할 일 적기, 확정·확인·다시 열기, 할 일을 부서 업무로 만들기 |
| [문서함에 문서 두기](docbox/user-document-boxes.md) | 사용자 | 문서함 | 폴더와 문서 올리기, 새 버전, 옮기기, 휴지통과 되돌리기 |
| [문서함과 볼 사람 관리](docbox/admin-document-boxes.md) | 관리자 | 문서함 | 문서함 등록·수정·삭제, 볼 부서와 사람, 저장 한도 |
| [업무 요청과 접수함](workrequest/user-work-requests.md) | 사용자 | 업무 요청 | 창구에 요청, 접수함에서 맡기·넘기기·반려·완료, 대화와 다시 열기 |
| [요청 창구와 담당자 관리](workrequest/admin-request-desks.md) | 관리자 | 업무 요청 | 창구 등록·수정, 담당자 지정과 변경 기록, 사용 안 함 전환 |
| [보고함에서 받은 보고 읽기·의견 남기기](report/user-report-box.md) | 사용자 | 업무 보고 | 업무 보고와 메모 보고를 한곳에서 읽기, 의견, 읽은 사람 확인 |
| [업무 보고 등록·보내기·수정·삭제](report/user-work-report-manage.md) | 사용자 | 업무 보고 | 받는 사람 지정, 첨부 교체·제거, 버전 잠금·물리 삭제 |
| [메모 보고 작성·수신 열람·지시사항 등록 및 잠금 관리](memoreport/user-memo-report-manage.md) | 사용자 | 메모 보고 | 수신자 지정 보고, 최초 열람 기록, 무결성 토큰 지시·수정/삭제 잠금 |
| [행사 참가 신청 및 취소](event/user-event-participation.md) | 사용자 | 행사·외부인사 | 진행 행사 카드, 정원·마감·신청/취소·재신청 및 승인/반려 상태 |
| [행사 정보·신청자 승인 및 외부인사 관리](event/admin-event-external-hr-manage.md) | 관리자 | 행사·외부인사 | 행사 CRUD, 신청자 심사, 외부인사 마스킹·감사 로그·삭제 순서 |
| [포상 기록 관리](reward/admin-reward-record-manage.md) | 관리자 | 포상 기록 | 포상 기록 CRUD, 수상자 검색(`UserPicker`), 활성 계정 검증·버전 잠금 |
| [업무 홈 실시간 상태 구역 안내](dashboard/user-home-realtime-status.md) | 사용자 | 실시간 대시보드 | `#home-realtime` 3개 STOMP 지표, 5s/30s/60s 주기, 연결 상태 및 권한 |
| [업무 화면 패턴 갤러리 및 화면 구성 예제(시연 전용)](showcase/admin-patterns-layout-showcase.md) | 관리자 | 시연·참조 | `demo` 전용 A1/A2+A3/A7 정적 패턴 갤러리, 로컬 `localStorage` 토큰 시뮬레이터 |
