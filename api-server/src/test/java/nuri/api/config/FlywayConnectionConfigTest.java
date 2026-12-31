package nuri.api.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.sql.Connection;
import java.sql.SQLException;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.flyway.autoconfigure.FlywayConfigurationCustomizer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/** 이관이 실제로 소켓 제한보다 오래 도는 것은 DatabaseExceptionTranslationIntegrationTest 가 PostgreSQL 로 본다. */
class FlywayConnectionConfigTest {

    private final ApplicationContextRunner contexts = new ApplicationContextRunner().withUserConfiguration(FlywayConnectionConfig.class);

    @Test
    @DisplayName("소켓 제한을 풀지 못하면 빌린 연결을 돌려주고 실패를 알린다")
    void returnsTheConnectionWhenTheLimitCannotBeLifted() throws SQLException {
        DataSource pool = mock(DataSource.class);
        Connection borrowed = mock(Connection.class);
        when(pool.getConnection()).thenReturn(borrowed);
        doThrow(new SQLException("closed")).when(borrowed).setNetworkTimeout(any(), eq(0));

        contexts.run(context -> {
            var configuration = Flyway.configure().dataSource(pool);
            context.getBean(FlywayConfigurationCustomizer.class).customize(configuration);

            assertThatThrownBy(() -> configuration.getDataSource().getConnection()).isInstanceOf(SQLException.class).hasMessage("closed");
        });
        verify(borrowed).close();
    }

    @ParameterizedTest
    @ValueSource(strings = {"oracle", "mariadb", "mysql", "mssql", "cubrid"})
    @DisplayName("소켓 제한을 걸지 않는 다른 DB 의 연결은 건드리지 않는다")
    void leavesOtherVendorsAlone(String vendor) {
        contexts.withPropertyValues("app.database.vendor=" + vendor)
                .run(context -> assertThat(context).doesNotHaveBean(FlywayConfigurationCustomizer.class));
    }
}
