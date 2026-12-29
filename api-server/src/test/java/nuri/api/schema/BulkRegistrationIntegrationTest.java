package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import nuri.business.service.department.DeptBulkService;
import nuri.business.service.department.dto.DeptBulkRegisterRequest.Item;
import nuri.business.service.user.UserService;
import nuri.business.service.user.dto.UserDto;
import nuri.business.domain.user.exception.UserErrorCode;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;

/**
 * 일괄 등록이 모두 저장되거나 하나도 저장되지 않는지, 같은 파일을 동시에 등록해도 한 벌만 생기는지 실제 PostgreSQL·실제 빈으로 본다(ADR-0082).
 */
@Tag("schema-validation")
@SpringBootTest
@org.springframework.context.annotation.Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@DisplayName("사용자·부서 일괄 등록 — 원자성과 동시 등록")
class BulkRegistrationIntegrationTest {

    private static final String PASSWORD = "Kx7#mPq2vL!w";

    @Autowired private UserService users;
    @Autowired private DeptBulkService departments;
    @Autowired private JdbcTemplate jdbc;

    private String suffix;
    private List<String> registrars;
    private String adminGroup;

    /** 등록은 잠금 뒤 DB 의 현재 권한을 다시 본다 — 권한을 든 사용자를 실제 행으로 둔다. */
    @BeforeEach
    void signInAsRegistrar() {
        suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        registrars = List.of("BLA" + suffix, "BLB" + suffix);
        adminGroup = "BLG" + suffix;
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_authrt_info(authrt_cd,authrt_nm,authrt_crt_ymd,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) "
                + "VALUES(?,'일괄 등록 시험',to_char(CURRENT_DATE,'YYYYMMDD'),CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')"), adminGroup);
        for (String permission : List.of("USER_CREATE", "DEPT_CREATE", "DEPT_READ")) {
            jdbc.update("INSERT INTO tb_authrt_grnt_map(authrt_cd,authrt_type_cd,authrt_grnt_cd,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) "
                    + "VALUES(?,'OPERATION',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')", adminGroup, permission);
        }
        for (String registrar : registrars) {
            jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd) "
                    + "VALUES(?,?,'일괄 등록 시험 관리자','!authentication-disabled!','P','N',to_char(CURRENT_DATE,'YYYYMMDD'))"), registrar, registrar);
            jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id,authrt_cd,mbr_type_cd,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) "
                    + "VALUES(?,?,'USR03',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')", registrar, adminGroup);
        }
        signIn(registrars.getFirst());
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        List<String> created = jdbc.queryForList("SELECT esntl_id FROM tb_user_info WHERE user_id LIKE ?", String.class, "u" + suffix + "%");
        for (String esntlId : created) {
            AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_authrt_chg_hstry WHERE scrty_dcsn_trgt_id = ? OR chg_user_idntfr = ?", esntlId, esntlId);
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", esntlId);
            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", esntlId);
        }
        registrars.forEach(registrar -> AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_sys_adt_log WHERE frst_rgtr_id = ?", registrar));
        jdbc.update("DELETE FROM tb_ognz_info WHERE up_ognz_id IN (SELECT ognz_id FROM tb_ognz_info WHERE ognz_nm = ?)", "본부" + suffix);
        jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_nm = ?", "본부" + suffix);
        registrars.forEach(registrar -> jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", registrar));
        jdbc.update("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd = ?", adminGroup);
        jdbc.update("DELETE FROM tb_authrt_info WHERE authrt_cd = ?", adminGroup);
        registrars.forEach(registrar -> jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", registrar));
    }

    @Test
    @DisplayName("마지막 사람이 어긋나면 앞사람도 남지 않고, 고치면 모두 임시 비밀번호와 기본 그룹으로 등록된다")
    void registersAllOrNothing() {
        assertThatThrownBy(() -> users.registerUsers(List.of(user(1, null), user(2, null), user(3, "NO_SUCH_DEPT"))))
                .isInstanceOfSatisfying(BusinessException.class, error -> assertThat(error.getField()).isEqualTo("users[2].ognzId"));
        assertThat(countUsers()).isZero();

        assertThat(users.registerUsers(List.of(user(1, null), user(2, null), user(3, null)))).isEqualTo(3);
        assertThat(countUsers()).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_info u JOIN tb_authrt_user_map m ON m.scrty_dcsn_trgt_id = u.esntl_id"
                + " WHERE u.user_id LIKE ? AND u.tmpr_pswd_yn = 'Y' AND m.authrt_cd = 'ROLE_USER'", Integer.class, "u" + suffix + "%")).isEqualTo(3);
    }

    @Test
    @DisplayName("같은 아이디를 두 관리자가 동시에 등록하면 한쪽만 저장된다")
    void concurrentUsersRegisterOnce() throws Exception {
        List<BusinessException> refusals = race(() -> users.registerUsers(List.of(user(1, null), user(2, null))));
        assertThat(refusals).singleElement().satisfies(refused -> {
            assertThat(refused.getErrorCode()).isEqualTo(UserErrorCode.DUPLICATE_USER_ID);
            assertThat(refused.getField()).isEqualTo("users[0].userId");
        });
        assertThat(countUsers()).isEqualTo(2);
    }

    @Test
    @DisplayName("같은 부서 파일을 두 관리자가 동시에 등록해도 한 벌만 생긴다")
    void concurrentDepartmentsRegisterOnce() throws Exception {
        List<Item> items = List.of(new Item("본부" + suffix + " > 1팀", null, "", ""), new Item("본부" + suffix, "설명", "", ""));
        List<BusinessException> refusals = race(() -> departments.register(items));
        assertThat(refusals).singleElement().satisfies(refused -> {
            assertThat(refused.getErrorCode()).as("검사할 때 없던 부서가 생겼다").isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION);
            assertThat(refused.getField()).isEqualTo("depts[0].path");
        });
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_ognz_info c JOIN tb_ognz_info p ON p.ognz_id = c.up_ognz_id"
                + " WHERE p.ognz_nm = ? AND c.ognz_nm = '1팀'", Integer.class, "본부" + suffix)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_ognz_info WHERE ognz_nm = ?", Integer.class, "본부" + suffix)).isEqualTo(1);
    }

    /** 두 관리자가 같은 일을 동시에 시작한다. 업무 거절을 모아 돌려주고, 그 밖의 예외는 시험 실패로 둔다. */
    private List<BusinessException> race(Callable<Integer> registration) throws Exception {
        CyclicBarrier start = new CyclicBarrier(2);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            List<Future<BusinessException>> futures = new ArrayList<>();
            for (String registrar : registrars) {
                futures.add(executor.submit(() -> {
                    signIn(registrar);
                    try {
                        start.await(10, TimeUnit.SECONDS);
                        registration.call();
                        return null;
                    } catch (BusinessException refused) {
                        return refused;
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                }));
            }
            List<BusinessException> refusals = new ArrayList<>();
            for (Future<BusinessException> future : futures) {
                BusinessException refused = future.get(30, TimeUnit.SECONDS);
                if (refused != null) refusals.add(refused);
            }
            return refusals;
        } finally {
            executor.shutdownNow();
        }
    }

    private int countUsers() {
        return jdbc.queryForObject("SELECT count(*) FROM tb_user_info WHERE user_id LIKE ?", Integer.class, "u" + suffix + "%");
    }

    private UserDto user(int number, String ognzId) {
        return UserDto.builder().userId("u" + suffix + number).userNm("일괄 등록 시험").pswd(PASSWORD).ognzId(ognzId).build();
    }

    private static void signIn(String registrar) {
        var principal = CustomUserDetails.builder().userId(registrar).esntlId(registrar).enabled(true)
                .permissions(List.of("USER_CREATE", "DEPT_CREATE", "DEPT_READ")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
