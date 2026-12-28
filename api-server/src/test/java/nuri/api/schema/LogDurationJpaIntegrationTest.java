package nuri.api.schema;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Pattern;
import nuri.api.support.XlsxExport;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.log.LoginLogRepository;
import nuri.business.domain.log.PrivacyLogRepository;
import nuri.business.domain.log.SensitiveAuditLog;
import nuri.business.domain.log.SysLog;
import nuri.business.domain.log.WebLog;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.log.LogManageService;
import nuri.business.service.log.LoginLogManageService;
import nuri.business.service.log.PrivacyLogManageService;
import nuri.business.service.log.SensitiveAuditQueryService;
import nuri.business.service.log.dto.WebLogDto;
import nuri.foundation.security.service.CustomUserDetails;
import org.hibernate.resource.jdbc.spi.StatementInspector;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertAll;

/** Actual new-column ORM writes, legacy writer compatibility, Long range and unchanged API DTO types. */
@Tag("schema-validation")
@SpringBootTest(properties="nuri.durable-work.enabled=false")
@Import({AuthorizationSchemaRehearsalTestConfiguration.class,LogDurationJpaIntegrationTest.CaptureTestConfiguration.class})
@ActiveProfiles({"test","tc"})
@Transactional
public class LogDurationJpaIntegrationTest {
    public static class CapturedSql implements StatementInspector {
        final List<String> statements = new CopyOnWriteArrayList<>();
        @Override public String inspect(String sql) { statements.add(sql); return sql; }
    }
    @TestConfiguration(proxyBeanMethods=false)
    public static class CaptureTestConfiguration {
        @Bean CapturedSql capturedSql() { return new CapturedSql(); }
        @Bean HibernatePropertiesCustomizer captureStatements(CapturedSql collector) {
            return properties->properties.put("hibernate.session_factory.statement_inspector",collector);
        }
    }
    @Autowired private CapturedSql capturedSql;
    @PersistenceContext private EntityManager entityManager;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private LogManageService systemLogs;
    @Autowired private JsonMapper json;
    @Autowired private LoginLogManageService loginService;
    @Autowired private PrivacyLogManageService privacyService;
    @Autowired private LoginLogRepository logins;
    @Autowired private PrivacyLogRepository privacy;
    @Autowired private SensitiveAuditQueryService audit;

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void dayIncludesStartAndLastMicrosecondButNotNextMidnight(boolean startOfDay) {
        var midnight = LocalDateTime.of(2028, 3, 1, 0, 0);
        var start = midnight.minusDays(1);
        var included = startOfDay ? start : midnight.minusNanos(1_000);
        for (var at : List.of(start.minusNanos(1_000), included, midnight)) {
            String id = "day-" + at.getDayOfYear();
            jdbc.update("INSERT INTO tb_login_log(user_id, crt_dt, cntn_mthd_cd, err_ocrn_yn) VALUES(?, ?, 'LOGIN', 'N')",
                    "day-boundary", at);
            jdbc.update("INSERT INTO tb_privacy_log(dmnd_id, inq_info, inq_dt) VALUES(?, ?, ?)", id, "day-boundary", at);
            entityManager.persist(SensitiveAuditLog.create(id, "SUCCEEDED", "day-test", "{}", "day-boundary", at));
        }
        entityManager.flush();
        entityManager.clear();

        var page = PageRequest.of(0, 1);
        var login = logins.searchLoginLogs("day-boundary", "20280229", "20280229", page);
        var inquiry = privacy.searchPrivacyLogs("day-boundary", "2028-02-29", "2028-02-29", page);
        var filter = new BaseSearchDto();
        filter.setSearchKeyword("day-boundary");
        filter.setSearchKeywordFrom("20280229");
        filter.setSearchKeywordTo("20280229");
        var loginRows = XlsxExport.fetchAllWithinCap(filter, loginService::selectLoginLogListTotCnt, loginService::selectLoginLogList);
        var privacyRows = XlsxExport.fetchAllWithinCap(filter, privacyService::selectPrivacyLogList);
        var principal = CustomUserDetails.builder().userId("auditor").esntlId("AUDITOR").enabled(true)
                .permissions(List.of("ADT_LOG_READ")).authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        var before = SecurityContextHolder.getContext();
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
        SecurityContextHolder.setContext(context);
        try {
            var entries = audit.search("day-boundary", null, null, "20280229", "20280229", 0, 1, Sort.unsorted());
            var counts = new ArrayList<Integer>();
            var export = audit.exportEntries("day-boundary", null, null, "20280229", "20280229", 10, counts::add);
            assertAll(
                    () -> assertThat(loginRows).singleElement().satisfies(row ->
                            assertThat(row.getLgnSn()).isEqualTo(login.getContent().getFirst().getLgnSn())),
                    () -> assertThat(privacyRows).singleElement().satisfies(row ->
                            assertThat(row.prvcLogSn()).isEqualTo(inquiry.getContent().getFirst().getPrvcLogSn())),
                    () -> assertThat(login.getTotalElements()).isOne(),
                    () -> assertThat(login.getContent().getFirst().getCrtDt()).isEqualTo(included),
                    () -> assertThat(inquiry.getTotalElements()).isOne(),
                    () -> assertThat(inquiry.getContent().getFirst().getInqDt()).isEqualTo(included),
                    () -> assertThat(entries.getTotalElements()).isOne(),
                    () -> assertThat(entries.getContent().getFirst().occurredAt()).isEqualTo(included),
                    () -> assertThat(counts).containsExactly(1, 1),
                    () -> assertThat(export).containsExactlyElementsOf(entries.getContent()));
        } finally {
            SecurityContextHolder.setContext(before);
        }
    }


    @Test
    void writesOnlyNewPhysicalColumnsAndPreservesDtosNullsAndLegacyWriters() {
        var factory=entityManager.getEntityManagerFactory().unwrap(org.hibernate.engine.spi.SessionFactoryImplementor.class);
        assertThat(factory.getSessionFactoryOptions().getStatementInspector()).isSameAs(capturedSql);
        capturedSql.statements.clear();
        var system=systemLog(0L);
        var web=webLog(1200L);
        entityManager.persist(system);entityManager.persist(web);entityManager.flush();entityManager.clear();
        var inserts=capturedSql.statements.stream().map(sql->sql.replace("\"","").toLowerCase(Locale.ROOT))
                .filter(sql->Pattern.compile("insert\\s+into\\s+(?:public\\.)?tb_(?:sys|web)_log\\b").matcher(sql).find()).toList();
        assertThat(inserts).as("Captured SQL: %s",capturedSql.statements).hasSize(2).allSatisfy(sql->{
            assertThat(sql).contains("prcs_req_msec");
            assertThat(Pattern.compile("\\bprcs_tm\\b").matcher(sql).find()).isFalse();
        });
        assertThat(jdbc.queryForObject("SELECT prcs_tm FROM tb_sys_log WHERE sys_log_sn=?",Long.class,system.getSysLogSn())).isZero();
        assertThat(jdbc.queryForObject("SELECT prcs_tm FROM tb_web_log WHERE web_log_sn=?",Long.class,web.getWebLogSn())).isEqualTo(1200L);
        var systemJson=json.valueToTree(systemLogs.selectSysLogDetail(system.getSysLogSn()));
        var webJson=json.valueToTree(WebLogDto.from(entityManager.find(WebLog.class,web.getWebLogSn())));
        assertThat(systemJson.get("prcsTm").isString()).isTrue();
        assertThat(systemJson.get("prcsTm").asString()).isEqualTo("0");
        assertThat(webJson.get("prcsTm").isNumber()).isTrue();
        assertThat(webJson.get("prcsTm").asLong()).isEqualTo(1200L);

        // Old writers remain supported after Redirect; only one representation is supplied per statement.
        jdbc.update("UPDATE tb_sys_log SET prcs_tm=42 WHERE sys_log_sn=?",system.getSysLogSn());
        jdbc.update("UPDATE tb_web_log SET prcs_tm=NULL WHERE web_log_sn=?",web.getWebLogSn());
        entityManager.clear();
        assertThat(entityManager.find(SysLog.class,system.getSysLogSn()).getPrcsTm()).isEqualTo(42L);
        assertThat(entityManager.find(WebLog.class,web.getWebLogSn()).getPrcsTm()).isNull();
        for(Long duration:new Long[]{null,Long.MIN_VALUE,Long.MAX_VALUE}) {
            var sys=systemLog(duration);var view=webLog(duration);
            entityManager.persist(sys);entityManager.persist(view);entityManager.flush();entityManager.clear();
            assertThat(entityManager.find(SysLog.class,sys.getSysLogSn()).getPrcsTm()).isEqualTo(duration);
            assertThat(entityManager.find(WebLog.class,view.getWebLogSn()).getPrcsTm()).isEqualTo(duration);
            assertThat(jdbc.queryForObject("SELECT prcs_tm FROM tb_sys_log WHERE sys_log_sn=?",Long.class,sys.getSysLogSn())).isEqualTo(duration);
            assertThat(jdbc.queryForObject("SELECT prcs_tm FROM tb_web_log WHERE web_log_sn=?",Long.class,view.getWebLogSn())).isEqualTo(duration);
        }
    }
    private static SysLog systemLog(Long duration) {
        return SysLog.builder().dmndId("D02"+UUID.randomUUID().toString().replace("-","").substring(0,16))
                .srvcNm("duration fixture").mthdNm("fixture").prcsSeCd("R").rspnsCd("200")
                .errSeCd("N").ocrnYmd("20261030").prcsTm(duration).build();
    }
    private static WebLog webLog(Long duration) {
        return WebLog.builder().url("/synthetic-duration").occrYmd("20261030").prcsTm(duration).build();
    }
}
