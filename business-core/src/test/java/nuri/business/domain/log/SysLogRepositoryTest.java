package nuri.business.domain.log;

import nuri.business.domain.code.CommonCode;
import nuri.business.domain.code.CommonCodeRepository;
import nuri.business.support.PersistenceTestSupport;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.transaction.annotation.Transactional;


import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Transactional
@DisplayName("시스템 로그 리포지토리 테스트")
class SysLogRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private SysLogRepository sysLogRepository;

    @Autowired
    private CommonCodeRepository commonCodeRepository;

    @Autowired
    private EntityManager entityManager;

    @Test
    @DisplayName("시스템 로그 검색")
    void searchSysLogs() {
        // given
        CommonCode code = CommonCode.builder()
                .cdId("COM033")
                .dtlCd("C")
                .dtlCdNm("생성")
                .useYn("Y")
                .build();
        commonCodeRepository.save(code);

        SysLog log = SysLog.builder()
                .dmndId("REQ_001")
                .ocrnYmd("20240101")
                .prcsSeCd("C")
                .srvcNm("TestService")
                .mthdNm("testMethod")
                .rspnsCd("500")
                .errSeCd("SERVER")
                .build();
        sysLogRepository.save(log);
        sysLogRepository.save(SysLog.builder()
                .dmndId("REQ_OK_200")
                .ocrnYmd("20240101")
                .prcsSeCd("R")
                .srvcNm("TestService")
                .mthdNm("okMethod")
                .rspnsCd("200")
                .errSeCd("N")
                .build());
        sysLogRepository.save(SysLog.builder()
                .dmndId("REQ_NULL")
                .ocrnYmd("20240101")
                .prcsSeCd("R")
                .srvcNm("TestService")
                .mthdNm("nullMethod")
                .build());
        Long sysLogSn = log.getSysLogSn();

        /*
         * [2026-08-29] 종전에는 검색어 "생성" 이 조인한 공통코드의 dtlCdNm(처리구분 코드명)에
         * 걸리는 것을 확인했다. 화면은 '서비스 설명 · 요청ID' 로 검색된다고 안내하고 표에도 같은
         * 이름의 열을 보여 주므로, 관리자는 그 열의 값을 붙여 넣는다 — 그러면 언제나 0건이었다.
         * 두 열이 읽는 필드(srvcNm·dmndId)를 검사하고, 옛 축이 되살아나면 red 가 되게 한다.
         */
        assertThat(sysLogRepository
                .searchSysLogs("TestService", "20240101", "20240131", PageRequest.of(0, 10)).getContent())
                .as("서비스 설명(srvcNm)으로 검색되지 않으면 화면 안내가 거짓이 된다")
                .extracting(SysLog::getSysLogSn)
                .containsExactly(sysLogSn);

        assertThat(sysLogRepository
                .searchSysLogs("REQ_001", "20240101", "20240131", PageRequest.of(0, 10)).getContent())
                .as("요청ID(dmndId)로 검색되지 않으면 화면 안내가 거짓이 된다")
                .extracting(SysLog::getSysLogSn)
                .containsExactly(sysLogSn);

        assertThat(sysLogRepository
                .searchSysLogs("생성", "20240101", "20240131", PageRequest.of(0, 10)).getContent())
                .as("처리구분 코드명은 화면에 검색 축으로 안내된 적이 없다")
                .isEmpty();

        assertThat(sysLogRepository.countFailedByOcrnYmd("20240101"))
                .as("200/N 및 미기록(NULL) 행은 실패 요청 수에서 제외된다")
                .isEqualTo(1L);

        // 미사용 COM033 left join 제거로 공통코드 행 유무와 무관하게 중복/누락 없이 조회된다.
        SysLog unmappedCodeLog = sysLogRepository.save(SysLog.builder()
                .dmndId("REQ_UNMAPPED")
                .ocrnYmd("20240102")
                .prcsSeCd("Z")
                .srvcNm("TestService")
                .mthdNm("unmappedMethod")
                .rspnsCd("500")
                .errSeCd("SERVER")
                .build());
        commonCodeRepository.deleteAll();
        entityManager.flush();
        entityManager.clear();
        assertThat(sysLogRepository
                .searchSysLogs("TestService", "20240101", "20240131", PageRequest.of(0, 10)).getContent())
                .extracting(SysLog::getSysLogSn)
                .containsExactly(unmappedCodeLog.getSysLogSn(), sysLogSn);
    }

    @Test
    @DisplayName("시스템 로그 청크 삭제는 오래된 순으로 묶음 상한만큼만 지우고 잘못된 인자를 거부한다")
    void deleteExpiredBatchDeletesOldestUpToBatchSizeAndPreservesNewerRows() {
        SysLog oldest = sysLogRepository.save(SysLog.builder().dmndId("SYS_1").ocrnYmd("20200101").build());
        SysLog older = sysLogRepository.save(SysLog.builder().dmndId("SYS_2").ocrnYmd("20200102").build());
        SysLog middle = sysLogRepository.save(SysLog.builder().dmndId("SYS_3").ocrnYmd("20200103").build());
        SysLog boundary = sysLogRepository.save(SysLog.builder().dmndId("SYS_4").ocrnYmd("20210101").build());
        entityManager.flush();
        entityManager.clear();

        assertThat(sysLogRepository.deleteExpiredBatch("20210101", 2)).isEqualTo(2);
        assertThat(sysLogRepository.findById(oldest.getSysLogSn())).isEmpty();
        assertThat(sysLogRepository.findById(older.getSysLogSn())).isEmpty();
        assertThat(sysLogRepository.findById(middle.getSysLogSn())).isPresent();
        assertThat(sysLogRepository.findById(boundary.getSysLogSn())).isPresent();

        assertThat(sysLogRepository.deleteExpiredBatch("20210101", 2)).isEqualTo(1);
        assertThat(sysLogRepository.findById(middle.getSysLogSn())).isEmpty();
        assertThat(sysLogRepository.findById(boundary.getSysLogSn())).isPresent();
        assertThat(sysLogRepository.deleteExpiredBatch("20210101", 2)).isZero();

        assertThatThrownBy(() -> sysLogRepository.deleteExpiredBatch("invalid", 2))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> sysLogRepository.deleteExpiredBatch("20210101", 0))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
    }
}
