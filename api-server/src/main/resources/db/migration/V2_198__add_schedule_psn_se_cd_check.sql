-- V2_198: 일정 소유구분코드(tb_schdl_info.psn_se_cd)의 허용 값 CHECK 제약을 NOT VALID 로 추가한다(ADR-0090).
--
-- [설계·무중단] V2_196 이 추가한 psn_se_cd(VARCHAR(1), NULL 허용)는 1(개인)·2(부서 공식)·3(전사 공식) 또는
--   NULL(구버전·레거시 개인)만 유효하다. 허용 외 값이 저장되면 Schedule.isOfficial() 이 공식 일정으로 오판하므로
--   DB 계층에서도 도메인 불변식을 강제한다.
--   ADD CONSTRAINT ... NOT VALID 는 기존 행을 스캔하지 않고 짧은 배타 잠금(lock_timeout=5s)으로 새 INSERT 와 모든 UPDATE 를 즉시 검사하며,
--   기존 행 검증(VALIDATE CONSTRAINT, SHARE UPDATE EXCLUSIVE, 읽기·쓰기 비차단)은 V2_199 의 별도 트랜잭션으로 분리한다.
-- [되돌리기] V2_199 적용 뒤에만 ALTER TABLE tb_schdl_info DROP CONSTRAINT IF EXISTS ck_tb_schdl_info_psn_se_cd; 를 사용한다.
--   그 전(V2_199 실패 상태)에 지우면 다음 V2_199 실행이 누락 제약으로 멈추므로 오염 행을 정리하고 V2_199 를 재실행한다.
--   제약을 다시 추가할 때는 새 마이그레이션으로 한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE tb_schdl_info
    ADD CONSTRAINT ck_tb_schdl_info_psn_se_cd
    CHECK (psn_se_cd IS NULL OR psn_se_cd IN ('1', '2', '3'))
    NOT VALID;
