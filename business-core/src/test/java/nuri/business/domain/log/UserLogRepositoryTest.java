package nuri.business.domain.log;

import jakarta.persistence.EntityManager;
import nuri.business.domain.user.entity.User;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;



import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.groups.Tuple.tuple;

@Transactional
@DisplayName("사용자 로그 리포지토리 테스트")
class UserLogRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private UserLogRepository userLogRepository;

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void setUp() {
        jdbcTemplate.execute("DELETE FROM TB_SYS_LOG");
        jdbcTemplate.execute("DELETE FROM TB_USER_LOG");
    }

    @Test
    @DisplayName("사용자 로그 검색")
    void searchUserLogs() {
        // given
        User user = User.builder()
                .userId("user01")
                .userNm("Tester")
                .pswd("password")
                .esntlId("ESNTL_01")
                .build();
        entityManager.persist(user);

        UserLog log = UserLog.builder()
                .ocrnYmd("20240408")
                .dmndUserId("ESNTL_01")
                .srvcNm("TestService")
                .mthdNm("testMethod")
                .crtCnt(1)
                .build();
        userLogRepository.save(log);
        entityManager.flush();
        entityManager.clear();

        // when
        Page<UserLog> result = userLogRepository.searchUserLogs("Tester", "2024-04-01", "2024-04-30", PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
        assertThat(result.getContent().get(0).getSrvcNm()).isEqualTo("TestService");
        assertThat(org.hibernate.Hibernate.isInitialized(result.getContent().get(0).getVnUserMaster())).isTrue();
    }

    @Test
    @DisplayName("사용자 로그 검색 - 이름의 % 와 _ 를 글자로 찾고 목록과 총건수가 같다")
    void searchUserLogsTreatsPatternCharactersLiterally() {
        for (String[] person : new String[][]{{"ESNTL_11", "user11", "김_민"}, {"ESNTL_12", "user12", "김하민"}}) {
            entityManager.persist(User.builder().esntlId(person[0]).userId(person[1]).userNm(person[2]).pswd("password").build());
            userLogRepository.save(UserLog.builder().ocrnYmd("20240408").dmndUserId(person[0]).srvcNm("TestService")
                    .mthdNm("testMethod").crtCnt(1).build());
        }
        entityManager.flush();
        entityManager.clear();

        Page<UserLog> underscore = userLogRepository.searchUserLogs("김_민", null, null, PageRequest.of(0, 1));
        assertThat(underscore.getContent()).extracting(UserLog::getDmndUserId).containsExactly("ESNTL_11");
        assertThat(underscore.getTotalElements()).isOne();
        assertThat(userLogRepository.searchUserLogs("%", null, null, PageRequest.of(0, 1)).getTotalElements()).isZero();
    }

    @Test
    @DisplayName("사용자 로그 검색 - 와일드카드 이름과 날짜 범위를 함께 주면 본문과 총건수가 일치하고 기간 밖 행은 제외된다")
    void searchUserLogsCombinesLiteralWildcardNameAndDateRangeConsistently() {
        entityManager.persist(User.builder().esntlId("ESNTL_21").userId("user21").userNm("박%민").pswd("password").build());
        entityManager.persist(User.builder().esntlId("ESNTL_22").userId("user22").userNm("박하민").pswd("password").build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20260410").dmndUserId("ESNTL_21").srvcNm("InRange")
                .mthdNm("m").crtCnt(1).build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20260510").dmndUserId("ESNTL_21").srvcNm("OutOfRange")
                .mthdNm("m").crtCnt(1).build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20260410").dmndUserId("ESNTL_22").srvcNm("WildcardOther")
                .mthdNm("m").crtCnt(1).build());
        entityManager.flush();
        entityManager.clear();

        Page<UserLog> result = userLogRepository.searchUserLogs("박%민", "2026-04-01", "2026-04-30", PageRequest.of(0, 10));
        assertThat(result.getContent()).extracting(UserLog::getSrvcNm).containsExactly("InRange");
        assertThat(result.getTotalElements()).isEqualTo(result.getContent().size());
    }

    @Test
    @DisplayName("사용자 로그 검색 - 모든 조건이 null일 때")
    void searchUserLogs_NullConditions() {
        // given
        User user = User.builder()
                .userId("user02")
                .userNm("Tester2")
                .pswd("password")
                .esntlId("ESNTL_02")
                .build();
        entityManager.persist(user);

        UserLog log = UserLog.builder()
                .ocrnYmd("20240408")
                .dmndUserId("ESNTL_02")
                .srvcNm("TestService")
                .mthdNm("testMethod")
                .crtCnt(1)
                .build();
        userLogRepository.save(log);
        entityManager.flush();
        entityManager.clear();

        // when
        Page<UserLog> result = userLogRepository.searchUserLogs(null, null, null, PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
        assertThat(result.getContent().get(0).getSrvcNm()).isEqualTo("TestService");
        assertThat(org.hibernate.Hibernate.isInitialized(result.getContent().get(0).getVnUserMaster())).isTrue();
    }

    @Test
    @DisplayName("같은 날짜의 로그가 페이지를 넘으면 복합 기본키 순서로 한 번씩 반환된다")
    void sameDayLogsHaveStablePageBoundaries() {
        entityManager.persist(User.builder().userId("alpha").userNm("Alpha").pswd("password")
                .esntlId("LOG_ALPHA").build());
        entityManager.persist(User.builder().userId("beta").userNm("Beta").pswd("password")
                .esntlId("LOG_BETA").build());
        logOnSameDay("LOG_ALPHA", "AlphaService", "alphaMethod");
        logOnSameDay("LOG_BETA", "BetaService", "alphaMethod");
        logOnSameDay("LOG_ALPHA", "BetaService", "betaMethod");
        logOnSameDay("LOG_BETA", "BetaService", "betaMethod");
        logOnSameDay("LOG_BETA", "AlphaService", "betaMethod");
        entityManager.flush();
        entityManager.clear();

        Page<UserLog> first = userLogRepository.searchUserLogs(null, "2026-11-20", "2026-11-20", PageRequest.of(0, 2));
        Page<UserLog> second = userLogRepository.searchUserLogs(null, "2026-11-20", "2026-11-20", PageRequest.of(1, 2));
        Page<UserLog> third = userLogRepository.searchUserLogs(null, "2026-11-20", "2026-11-20", PageRequest.of(2, 2));
        assertThat(first.getTotalElements()).isEqualTo(5);
        // pk_tb_user_log(ocrn_ymd, dmnd_user_id, mthd_nm, srvc_nm) DESC 순서다.
        assertThat(first).extracting(UserLog::getDmndUserId, UserLog::getMthdNm, UserLog::getSrvcNm)
                .containsExactly(tuple("LOG_BETA", "betaMethod", "BetaService"),
                        tuple("LOG_BETA", "betaMethod", "AlphaService"));
        assertThat(second).extracting(UserLog::getDmndUserId, UserLog::getMthdNm, UserLog::getSrvcNm)
                .containsExactly(tuple("LOG_BETA", "alphaMethod", "BetaService"),
                        tuple("LOG_ALPHA", "betaMethod", "BetaService"));
        assertThat(third).extracting(UserLog::getDmndUserId, UserLog::getMthdNm, UserLog::getSrvcNm)
                .containsExactly(tuple("LOG_ALPHA", "alphaMethod", "AlphaService"));
    }

    @Test
    @DisplayName("발생일자 오름차순 정렬은 복합 기본키 네 열을 모두 같은 방향으로 반전한다")
    void sortByOcrnYmdAscendingReversesAllFourPrimaryKeyColumns() {
        entityManager.persist(User.builder().userId("alpha").userNm("Alpha").pswd("password")
                .esntlId("LOG_ALPHA").build());
        entityManager.persist(User.builder().userId("beta").userNm("Beta").pswd("password")
                .esntlId("LOG_BETA").build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20261119").dmndUserId("LOG_ALPHA")
                .srvcNm("AlphaService").mthdNm("alphaMethod").crtCnt(1).build());
        logOnSameDay("LOG_ALPHA", "AlphaService", "alphaMethod");
        logOnSameDay("LOG_BETA", "BetaService", "alphaMethod");
        logOnSameDay("LOG_ALPHA", "BetaService", "betaMethod");
        logOnSameDay("LOG_BETA", "BetaService", "betaMethod");
        logOnSameDay("LOG_BETA", "AlphaService", "betaMethod");
        entityManager.flush();
        entityManager.clear();

        Page<UserLog> desc = userLogRepository.searchUserLogs(
                null, "2026-11-19", "2026-11-20", PageRequest.of(0, 10));
        Page<UserLog> asc = userLogRepository.searchUserLogs(
                null, "2026-11-19", "2026-11-20",
                PageRequest.of(0, 10, Sort.by(Sort.Order.asc("ocrnYmd"))));

        assertThat(desc).extracting(UserLog::getOcrnYmd, UserLog::getDmndUserId, UserLog::getMthdNm, UserLog::getSrvcNm)
                .containsExactly(
                        tuple("20261120", "LOG_BETA", "betaMethod", "BetaService"),
                        tuple("20261120", "LOG_BETA", "betaMethod", "AlphaService"),
                        tuple("20261120", "LOG_BETA", "alphaMethod", "BetaService"),
                        tuple("20261120", "LOG_ALPHA", "betaMethod", "BetaService"),
                        tuple("20261120", "LOG_ALPHA", "alphaMethod", "AlphaService"),
                        tuple("20261119", "LOG_ALPHA", "alphaMethod", "AlphaService"));
        assertThat(asc).extracting(UserLog::getOcrnYmd, UserLog::getDmndUserId, UserLog::getMthdNm, UserLog::getSrvcNm)
                .containsExactly(
                        tuple("20261119", "LOG_ALPHA", "alphaMethod", "AlphaService"),
                        tuple("20261120", "LOG_ALPHA", "alphaMethod", "AlphaService"),
                        tuple("20261120", "LOG_ALPHA", "betaMethod", "BetaService"),
                        tuple("20261120", "LOG_BETA", "alphaMethod", "BetaService"),
                        tuple("20261120", "LOG_BETA", "betaMethod", "AlphaService"),
                        tuple("20261120", "LOG_BETA", "betaMethod", "BetaService"));
    }

    @Test
    @DisplayName("사용자 로그 검색 - int 범위를 넘는 offset은 400으로 거부한다")
    void searchUserLogsRejectsOffsetBeyondIntegerRange() {
        var overflowingPage = PageRequest.of(Integer.MAX_VALUE, 10);
        assertThatThrownBy(() -> userLogRepository.searchUserLogs(null, null, null, overflowingPage))
                .isInstanceOfSatisfying(nuri.foundation.core.exception.BusinessException.class, ex ->
                        assertThat(ex.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE));
    }

    private void logOnSameDay(String actor, String service, String method) {
        userLogRepository.save(UserLog.builder().ocrnYmd("20261120").dmndUserId(actor).srvcNm(service)
                .mthdNm(method).crtCnt(1).build());
    }

    @Test
    @DisplayName("사용자 로그 검색 - 검색어만 있는 경우")
    void searchUserLogs_OnlySearchWrd() {
        // when
        Page<UserLog> result = userLogRepository.searchUserLogs("Tester", null, null, PageRequest.of(0, 10));
        
        // then
        assertThat(result).isNotNull();
    }

    @Test
    @DisplayName("사용자 로그 검색 - 날짜 조건 중 하나가 빈 문자열일 때")
    void searchUserLogs_EmptyDate() {
        // when
        Page<UserLog> result = userLogRepository.searchUserLogs(null, "", "2024-04-30", PageRequest.of(0, 10));
        
        // then
        assertThat(result).isNotNull();
    }

    /**
     * [2026-10-20] 통계 서비스가 이 질의의 열을 순서로 읽는다 — [일자, 조회, 등록, 수정, 삭제]. 순서가 바뀌면 화면의 '조회 요청' 에
     * 등록 수가 실리는데 타입으로는 잡히지 않는다. 그래서 실제로 실행해 값마다 다른 숫자로 열을 가린다. 같은 날의 여러 행(사용자·서비스별)은
     * 더하고, 기간 밖의 날은 싣지 않으며, NULL 카운터는 합에서 빠진다.
     */
    @Test
    @DisplayName("날짜별 사용자 활동은 [일자, 조회, 등록, 수정, 삭제] 순서이고 일자 오름차순이다")
    void countByDateReturnsInquiryCreateUpdateDeleteInDateOrder() {
        entityManager.persist(User.builder().userId("user04").userNm("Tester4").pswd("password").esntlId("ESNTL_04").build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20261002").dmndUserId("ESNTL_04").srvcNm("A").mthdNm("a")
                .inqCnt(100).crtCnt(3).mdfcnCnt(5).delCnt(7).build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20261002").dmndUserId("ESNTL_04").srvcNm("B").mthdNm("b")
                .inqCnt(20).crtCnt(1).mdfcnCnt(null).delCnt(0).build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20261001").dmndUserId("ESNTL_04").srvcNm("A").mthdNm("a")
                .inqCnt(9).crtCnt(0).mdfcnCnt(2).delCnt(1).build());
        userLogRepository.save(UserLog.builder().ocrnYmd("20261005").dmndUserId("ESNTL_04").srvcNm("A").mthdNm("a")
                .inqCnt(1).crtCnt(1).mdfcnCnt(1).delCnt(1).build());
        entityManager.flush();
        entityManager.clear();

        java.util.List<Object[]> rows = userLogRepository.countByDate("20261001", "20261003");

        assertThat(rows).extracting(row -> row[0]).containsExactly("20261001", "20261002");
        assertThat(java.util.Arrays.stream(rows.get(0), 1, 5).map(value -> ((Number) value).longValue()))
                .containsExactly(9L, 0L, 2L, 1L);
        assertThat(java.util.Arrays.stream(rows.get(1), 1, 5).map(value -> ((Number) value).longValue()))
                .containsExactly(120L, 4L, 5L, 7L);
    }

    @Test
    @DisplayName("사용자 로그 청크 삭제는 복합 기본키 4단계 순서로 묶음 상한만큼 지우고 경계 이후 행은 보존한다")
    void deleteExpiredBatchRespectsFourColumnCompositeKeyBoundaries() {
        entityManager.persist(User.builder().userId("ua").userNm("UserA").pswd("password").esntlId("ESNTL_A").build());
        entityManager.persist(User.builder().userId("ub").userNm("UserB").pswd("password").esntlId("ESNTL_B").build());
        UserLog r1 = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20200101").dmndUserId("ESNTL_B").mthdNm("mB").srvcNm("sB").crtCnt(1).build());
        UserLog r2 = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20200102").dmndUserId("ESNTL_A").mthdNm("mB").srvcNm("sB").crtCnt(1).build());
        UserLog r3 = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20200102").dmndUserId("ESNTL_B").mthdNm("mA").srvcNm("sB").crtCnt(1).build());
        UserLog r4 = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20200102").dmndUserId("ESNTL_B").mthdNm("mB").srvcNm("sA").crtCnt(1).build());
        UserLog r5 = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20200102").dmndUserId("ESNTL_B").mthdNm("mB").srvcNm("sB").crtCnt(1).build());
        UserLog r6 = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20200103").dmndUserId("ESNTL_A").mthdNm("mA").srvcNm("sA").crtCnt(1).build());
        UserLog retained = userLogRepository.save(UserLog.builder()
                .ocrnYmd("20260101").dmndUserId("ESNTL_A").mthdNm("mA").srvcNm("sA").crtCnt(1).build());
        entityManager.flush();
        entityManager.clear();

        assertThat(userLogRepository.deleteExpiredBatch("20260101", 2)).isEqualTo(2);
        assertThat(userLogRepository.findById(keyOf(r1))).isEmpty();
        assertThat(userLogRepository.findById(keyOf(r2))).isEmpty();
        assertThat(userLogRepository.findById(keyOf(r3))).isPresent();
        assertThat(userLogRepository.findById(keyOf(r4))).isPresent();
        assertThat(userLogRepository.findById(keyOf(retained))).isPresent();

        assertThat(userLogRepository.deleteExpiredBatch("20260101", 2)).isEqualTo(2);
        assertThat(userLogRepository.findById(keyOf(r3))).isEmpty();
        assertThat(userLogRepository.findById(keyOf(r4))).isEmpty();
        assertThat(userLogRepository.findById(keyOf(r5))).isPresent();
        assertThat(userLogRepository.findById(keyOf(r6))).isPresent();

        assertThat(userLogRepository.deleteExpiredBatch("20260101", 2)).isEqualTo(2);
        assertThat(userLogRepository.findById(keyOf(r5))).isEmpty();
        assertThat(userLogRepository.findById(keyOf(r6))).isEmpty();
        assertThat(userLogRepository.findById(keyOf(retained))).isPresent();

        assertThat(userLogRepository.deleteExpiredBatch("20260101", 2)).isZero();
        assertThat(userLogRepository.findById(keyOf(retained))).isPresent();

        assertThatThrownBy(() -> userLogRepository.deleteExpiredBatch("20261301", 2))
                .hasCauseInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> userLogRepository.deleteExpiredBatch("20260101", 0))
                .hasRootCauseInstanceOf(IllegalArgumentException.class);
    }

    private static UserLogId keyOf(UserLog row) {
        return new UserLogId(row.getOcrnYmd(), row.getDmndUserId(), row.getSrvcNm(), row.getMthdNm());
    }
}
