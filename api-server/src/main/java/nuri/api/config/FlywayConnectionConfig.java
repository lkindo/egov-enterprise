package nuri.api.config;

import java.sql.Connection;
import java.sql.SQLException;
import javax.sql.DataSource;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.flyway.autoconfigure.FlywayConfigurationCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.datasource.DelegatingDataSource;

/**
 * Flyway 가 빌려 쓰는 PostgreSQL 연결에서 소켓 읽기 제한을 푼다.
 *
 * <p>Flyway 는 앱과 같은 연결 풀을 쓰고, 그 풀에는 멈춘 연결을 놓아주는 소켓 제한이 걸려 있다(VendorSqlConfig 의 기본값이나 {@code DB_URL}
 * 의 {@code socketTimeout}). 스키마 이관의 문장은 그보다 오래 걸릴 수 있다. 도중에 끊기면 기동이 실패하는데 DB 는 그 문장을 계속 실행하며 표
 * 잠금을 쥐고, 다시 기동해도 같은 문장에서 끊긴다. 이관 문장의 상한은 이관 파일이 {@code statement_timeout} 으로 정한다.</p>
 *
 * <p>풀은 연결을 돌려받을 때 제한을 되돌리므로 앱이 쓰는 연결에는 그대로 걸려 있다.</p>
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "app.database.vendor", havingValue = "postgresql", matchIfMissing = true)
public class FlywayConnectionConfig {

    @Bean
    FlywayConfigurationCustomizer unboundedMigrationReads() {
        return configuration -> configuration.dataSource(new UnboundedReadDataSource(configuration.getDataSource()));
    }

    private static final class UnboundedReadDataSource extends DelegatingDataSource {

        private UnboundedReadDataSource(DataSource pool) {
            super(pool);
        }

        @Override
        public Connection getConnection() throws SQLException {
            Connection connection = super.getConnection();
            try {
                connection.setNetworkTimeout(Runnable::run, 0);
            } catch (SQLException | RuntimeException failure) {
                connection.close();
                throw failure;
            }
            return connection;
        }
    }
}
