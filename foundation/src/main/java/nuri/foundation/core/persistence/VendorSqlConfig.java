package nuri.foundation.core.persistence;

import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.util.Properties;
import javax.sql.DataSource;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.datasource.IsolationLevelDataSourceAdapter;

/** {@code app.database.vendor} 로 SQL 구현을 고른다. 모르는 값은 기본값으로 넘기지 않고 기동을 멈춘다(ADR-0047). */
@Configuration
public class VendorSqlConfig {

    private static final String POSTGRESQL = "postgresql";
    private static final String ORACLE = "oracle";
    private static final String MARIADB = "mariadb";
    private static final String MYSQL = "mysql";
    private static final String MSSQL = "mssql";
    private static final String CUBRID = "cubrid";
    static final int POSTGRES_DEFAULT_CONNECT_TIMEOUT_SECONDS = 5;
    static final int POSTGRES_MIN_SOCKET_TIMEOUT_SECONDS = 60;
    static final int POSTGRES_SOCKET_TIMEOUT_BUFFER_SECONDS = 15;
    private static final long DEFAULT_QUERY_TIMEOUT_MS = 30_000L;
    private static final String JPA_QUERY_TIMEOUT_KEY = "spring.jpa.properties.jakarta.persistence.query.timeout";
    private static final String POSTGRES_URL_PREFIX = "jdbc:postgresql:";

    @Bean
    public VendorSqlDialect vendorSqlDialect(@Value("${app.database.vendor:postgresql}") String vendor) {
        if (POSTGRESQL.equals(vendor)) {
            return new PostgresqlSqlDialect();
        }
        if (ORACLE.equals(vendor)) {
            return new OracleSqlDialect();
        }
        if (MARIADB.equals(vendor)) {
            return new MariaDbSqlDialect();
        }
        if (MYSQL.equals(vendor)) {
            return new MySqlSqlDialect();
        }
        if (MSSQL.equals(vendor)) {
            return new SqlServerSqlDialect();
        }
        if (CUBRID.equals(vendor)) {
            return new CubridSqlDialect();
        }
        throw new IllegalStateException("Unsupported app.database.vendor: " + vendor);
    }

    /**
     * PostgreSQL JDBC 기본 connectTimeout/socketTimeout 보강.
     *
     * <p>Statement.setQueryTimeout 이 닿지 않는 경로(em.find·flush DML·반열림 소켓 블랙홀)에서도
     * 커넥션과 요청 스레드가 무기한 묶이지 않도록 URL/속성에 미지정된 경우에만 안전한 드라이버 기본값을 채운다.
     * 같은 풀을 쓰는 스키마 이관은 이보다 오래 걸릴 수 있어 api-server 의 FlywayConnectionConfig 가 그 연결에서만 푼다.
     */
    @Bean
    @ConditionalOnProperty(name = "app.database.vendor", havingValue = POSTGRESQL, matchIfMissing = true)
    static BeanPostProcessor postgresqlConnectionTimeouts(Environment environment) {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                if (!(bean instanceof HikariDataSource pool) || pool.isRunning()) {
                    return bean;
                }
                String jdbcUrl = pool.getJdbcUrl();
                if (jdbcUrl == null || !jdbcUrl.regionMatches(true, 0, POSTGRES_URL_PREFIX, 0, POSTGRES_URL_PREFIX.length())) {
                    return bean;
                }
                Properties props = pool.getDataSourceProperties();
                if (!hasJdbcParameter(jdbcUrl, "connectTimeout") && !hasDataSourceProperty(props, "connectTimeout")) {
                    pool.addDataSourceProperty("connectTimeout", String.valueOf(POSTGRES_DEFAULT_CONNECT_TIMEOUT_SECONDS));
                }
                if (!hasJdbcParameter(jdbcUrl, "socketTimeout") && !hasDataSourceProperty(props, "socketTimeout")) {
                    pool.addDataSourceProperty("socketTimeout", String.valueOf(resolvePostgresSocketTimeoutSeconds(environment)));
                }
                return pool;
            }
        };
    }

    private static int resolvePostgresSocketTimeoutSeconds(Environment environment) {
        long queryTimeoutMs = DEFAULT_QUERY_TIMEOUT_MS;
        String raw = environment == null ? null : environment.getProperty(JPA_QUERY_TIMEOUT_KEY);
        if (raw != null && !raw.isBlank()) {
            try {
                queryTimeoutMs = Long.parseLong(raw.trim());
            } catch (NumberFormatException ignored) {
                queryTimeoutMs = DEFAULT_QUERY_TIMEOUT_MS;
            }
        }
        if (queryTimeoutMs <= 0L) {
            return POSTGRES_MIN_SOCKET_TIMEOUT_SECONDS;
        }
        long querySeconds = Math.ceilDiv(queryTimeoutMs, 1_000L);
        long computed = querySeconds > Long.MAX_VALUE - POSTGRES_SOCKET_TIMEOUT_BUFFER_SECONDS
                ? POSTGRES_MIN_SOCKET_TIMEOUT_SECONDS
                : Math.max(POSTGRES_MIN_SOCKET_TIMEOUT_SECONDS, querySeconds + POSTGRES_SOCKET_TIMEOUT_BUFFER_SECONDS);
        return (int) Math.min(Integer.MAX_VALUE, computed);
    }

    private static boolean hasJdbcParameter(String jdbcUrl, String name) {
        int queryStart = jdbcUrl.indexOf('?');
        if (queryStart < 0) {
            return false;
        }
        String query = jdbcUrl.substring(queryStart + 1);
        for (String pair : query.split("&")) {
            int sep = pair.indexOf('=');
            String key = sep < 0 ? pair : pair.substring(0, sep);
            if (key.equals(name)) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasDataSourceProperty(Properties props, String name) {
        if (props == null) {
            return false;
        }
        for (String key : props.stringPropertyNames()) {
            if (key.equals(name)) {
                return true;
            }
        }
        return false;
    }

    /**
     * CUBRID 연결. 세션 잠금 대기 상한을 건 뒤 드라이버가 구현하지 않은 JDBC 4.1·4.2 동작을 감싼다(CubridJdbcDataSource). 한 처리기가 둘을 이 순서로
     * 한다 — 감싼 뒤에는 Hikari 풀이 보이지 않아, 따로 두면 처리기 순서에 따라 풀 설정 대신 꺼낼 때마다 세션 설정을 건다.
     */
    @Bean
    @ConditionalOnProperty(name = "app.database.vendor", havingValue = CUBRID)
    static BeanPostProcessor cubridConnections() {
        BeanPostProcessor session = sessionInitializedWith(CubridSqlDialect.SESSION_LOCK_WAIT_SQL);
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                if (!(bean instanceof DataSource) || bean instanceof CubridJdbcDataSource) {
                    return bean;
                }
                return new CubridJdbcDataSource((DataSource) session.postProcessAfterInitialization(bean, beanName));
            }
        };
    }

    /**
     * 연결을 열 때 세션 설정 하나를 건다. CUBRID 의 행 잠금 대기는 기본이 무한이고 세션 설정으로만 묶인다(CubridSqlDialect). 설정 파일 한 줄에
     * 기대면 빠졌을 때 오류 없이 무한히 기다리므로 코드가 건다.
     *
     * <p>시작 전의 Hikari 풀은 풀 설정으로 건다(새 연결마다 한 번). 그 밖의 DataSource 는 연결을 꺼낼 때마다 건다.
     */
    static BeanPostProcessor sessionInitializedWith(String sql) {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                if (bean instanceof HikariDataSource pool && !pool.isRunning()) {
                    pool.setConnectionInitSql(sql);
                    return pool;
                }
                if (bean instanceof DataSource dataSource && !(bean instanceof SessionInitializingDataSource)) {
                    return new SessionInitializingDataSource(dataSource, sql);
                }
                return bean;
            }
        };
    }

    @Bean
    @ConditionalOnProperty(name = "app.database.vendor", havingValue = ORACLE)
    static BeanPostProcessor oracleIsolationMapping() {
        return repeatableReadAs(Connection.TRANSACTION_SERIALIZABLE);
    }

    @Bean
    @ConditionalOnProperty(name = "app.database.vendor", havingValue = MSSQL)
    static BeanPostProcessor sqlServerIsolationMapping() {
        return repeatableReadAs(IsolationMappingDataSource.SQL_SERVER_SNAPSHOT);
    }

    /** 호출부의 REPEATABLE READ(스냅숏 일관 조회)를 같은 뜻의 벤더 격리 수준으로 바꾼다(IsolationMappingDataSource). */
    static BeanPostProcessor repeatableReadAs(int isolation) {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                return bean instanceof DataSource dataSource && !(bean instanceof IsolationMappingDataSource)
                        ? new IsolationMappingDataSource(dataSource, isolation) : bean;
            }
        };
    }

    @Bean
    @ConditionalOnProperty(name = "app.database.vendor", havingValue = MARIADB)
    static BeanPostProcessor mariadbReadCommitted() {
        return readCommittedByDefault();
    }

    @Bean
    @ConditionalOnProperty(name = "app.database.vendor", havingValue = MYSQL)
    static BeanPostProcessor mysqlReadCommitted() {
        return readCommittedByDefault();
    }

    /**
     * InnoDB 의 기본 격리 수준은 REPEATABLE READ 다. 그 스냅숏은 일반 읽기에만 걸리고 잠금 읽기·쓰기는 최신 행을 보며, 쓰기 충돌도
     * PostgreSQL 처럼 재시도 오류로 끝나지 않는다. 기본을 PostgreSQL 과 같은 READ COMMITTED 로 둔다(설계서 §5). 호출부가 명시한
     * REPEATABLE READ(읽기 전용 일관 조회)는 바꾸지 않는다.
     *
     * <p>시작 전의 Hikari 풀은 풀 설정으로 건다. 풀이 새 연결마다 걸고, 다른 수준으로 바꾼 연결은 반납 때 되돌린다. 그 밖의
     * DataSource 는 연결을 꺼낼 때마다 건다.
     */
    static BeanPostProcessor readCommittedByDefault() {
        return new BeanPostProcessor() {
            @Override
            public Object postProcessAfterInitialization(Object bean, String beanName) {
                if (bean instanceof HikariDataSource pool && !pool.isRunning()) {
                    pool.setTransactionIsolation("TRANSACTION_READ_COMMITTED");
                    return pool;
                }
                if (bean instanceof DataSource dataSource && !(bean instanceof IsolationLevelDataSourceAdapter)) {
                    IsolationLevelDataSourceAdapter adapter = new IsolationLevelDataSourceAdapter();
                    adapter.setTargetDataSource(dataSource);
                    adapter.setIsolationLevel(Connection.TRANSACTION_READ_COMMITTED);
                    return adapter;
                }
                return bean;
            }
        };
    }
}
