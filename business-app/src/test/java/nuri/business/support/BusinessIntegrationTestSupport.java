package nuri.business.support;

import nuri.business.TestApplication;
import nuri.business.core.config.TestMessagingConfig;
import nuri.business.security.config.TestSecurityConfig;
import nuri.foundation.core.persistence.PostgresqlSqlDialect;
import nuri.foundation.core.persistence.VendorSqlDialect;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(classes = TestApplication.class)
@Import({
    TestSecurityConfig.class,
    TestMessagingConfig.class,
    BusinessIntegrationTestSupport.H2RowLockTestConfig.class
})
@Transactional
@ActiveProfiles("test")
public abstract class BusinessIntegrationTestSupport {

    /** H2 는 PostgreSQL 의 FOR NO KEY UPDATE 문법을 받지 않으므로 H2 통합 시험에서만 FOR UPDATE 로 낮춘다. */
    @TestConfiguration(proxyBeanMethods = false)
    static class H2RowLockTestConfig {
        @Bean
        @Primary
        VendorSqlDialect h2CompatibleVendorSqlDialect() {
            return new PostgresqlSqlDialect() {
                @Override
                public String selectForLock(String columns, String table, String tail, RowLock lock) {
                    return super.selectForLock(columns, table, tail, RowLock.FOR_UPDATE);
                }
            };
        }
    }
}
