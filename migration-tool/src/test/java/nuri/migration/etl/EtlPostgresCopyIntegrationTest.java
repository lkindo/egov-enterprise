package nuri.migration.etl;

import nuri.migration.identity.IdentityValueType;
import nuri.migration.identity.TargetIdentityPolicy;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.DbConfig;
import nuri.migration.model.MappingSpec.IdentityComponentSpec;
import nuri.migration.model.MappingSpec.IdentityStrategy;
import nuri.migration.model.MappingSpec.RunContext;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.source.SourceIntrospector;
import nuri.migration.transform.TransformerRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

import java.math.BigDecimal;
import java.sql.Date;
import java.sql.Timestamp;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

@Testcontainers(disabledWithoutDocker = true)
class EtlPostgresCopyIntegrationTest {

    @Container
    private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:17-alpine");

    private static final AtomicInteger SEQUENCE = new AtomicInteger();

    private final EtlExecutor executor = new EtlExecutor(new SourceIntrospector(), new TransformerRegistry());

    @Test
    void copyLoadsSpecialCharactersSurrogatePairAcross64kBoundaryBinaryNullAndTemporalValues() {
        Fixture fixture = fixture("copy_ok");
        JdbcTemplate source = jdbc(fixture.source());
        source.execute("CREATE TABLE " + fixture.sourceTable()
                + " (ID bigint PRIMARY KEY, TXT text, BIN bytea, FLAG boolean, AMT decimal(12,2), DT date, TS timestamp)");
        byte[] binary = new byte[] {0x00, 0x0A, (byte) 0xAB, (byte) 0xFF};
        // UTF-16 index 65535..65536 경계를 가로지르는 서로게이트 쌍을 배치해 stream 인코딩 보존을 검증한다.
        String surrogateAcrossBoundary = "a".repeat(65_535) + "😀🚀";
        Timestamp roundedSubMicros = Timestamp.valueOf("2026-12-03 14:15:16.789000500");
        source.update("INSERT INTO " + fixture.sourceTable() + " VALUES (?, ?, ?, ?, ?, ?, ?)",
                1L, "한글\t탭\n개행\\역슬래시\r캐리지", binary, true, new BigDecimal("1234.56"),
                Date.valueOf("2026-12-03"), roundedSubMicros);
        source.update("INSERT INTO " + fixture.sourceTable() + " VALUES (?, ?, ?, ?, ?, ?, ?)",
                2L, null, null, false, new BigDecimal("0.00"), null, null);
        source.update("INSERT INTO " + fixture.sourceTable() + " VALUES (?, ?, ?, ?, ?, ?, ?)",
                3L, surrogateAcrossBoundary, null, true, new BigDecimal("1.00"), null, null);

        fixture.targetJdbc().execute("CREATE TABLE " + fixture.targetTable()
                + " (id bigint PRIMARY KEY, txt text, bin bytea, flag boolean, amt numeric(12,2), dt date, ts timestamp)");

        List<ColumnMapping> columns = List.of(
                new ColumnMapping("ID", "id", null, null, null, null, null),
                new ColumnMapping("TXT", "txt", null, null, null, null, null),
                new ColumnMapping("BIN", "bin", null, null, null, null, null),
                new ColumnMapping("FLAG", "flag", null, null, null, null, null),
                new ColumnMapping("AMT", "amt", null, null, null, null, null),
                new ColumnMapping("DT", "dt", null, null, null, null, null),
                new ColumnMapping("TS", "ts", null, null, null, null, null));
        MappingSpec spec = spec(fixture, columns);

        List<EtlExecutor.TableResult> results = executor.execute(spec, MigrationMode.COMMIT);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).written()).isEqualTo(3L);
        assertThat(results.get(0).errors()).isEmpty();

        Map<String, Object> first = fixture.targetJdbc().queryForMap(
                "SELECT txt, bin, flag, amt, dt, ts FROM " + fixture.targetTable() + " WHERE id = 1");
        assertThat(first.get("txt")).isEqualTo("한글\t탭\n개행\\역슬래시\r캐리지");
        assertThat((byte[]) first.get("bin")).containsExactly(binary);
        assertThat(first.get("flag")).isEqualTo(true);
        assertThat((BigDecimal) first.get("amt")).isEqualByComparingTo("1234.56");
        assertThat(first.get("dt").toString()).isEqualTo("2026-12-03");
        assertThat(first.get("ts")).isEqualTo(Timestamp.valueOf("2026-12-03 14:15:16.789001"));

        Map<String, Object> second = fixture.targetJdbc().queryForMap(
                "SELECT txt, bin, flag, amt, dt, ts FROM " + fixture.targetTable() + " WHERE id = 2");
        assertThat(second.get("txt")).isNull();
        assertThat(second.get("bin")).isNull();
        assertThat(second.get("flag")).isEqualTo(false);
        assertThat((BigDecimal) second.get("amt")).isEqualByComparingTo("0.00");
        assertThat(second.get("dt")).isNull();
        assertThat(second.get("ts")).isNull();

        assertThat(fixture.targetJdbc().queryForObject(
                "SELECT txt FROM " + fixture.targetTable() + " WHERE id = 3", String.class))
                .isEqualTo(surrogateAcrossBoundary);

        assertThat(fixture.targetJdbc().queryForObject(
                "SELECT count(*) FROM migration_control.tb_migration_checkpoint WHERE run_id = ?",
                Long.class, fixture.runId())).isEqualTo(3L);

        // Resume run stays idempotent with no duplicate inserts.
        List<EtlExecutor.TableResult> rerun = executor.execute(spec, MigrationMode.COMMIT);
        assertThat(rerun.get(0).errors()).isEmpty();
        assertThat(fixture.targetJdbc().queryForObject(
                "SELECT count(*) FROM " + fixture.targetTable(), Long.class)).isEqualTo(3L);
    }

    @Test
    void copyUniqueConstraintViolationRollsBackChunkAtomicallyAndPinpointsExactFailingRowViaFallback() {
        Fixture fixture = fixture("copy_fail");
        JdbcTemplate source = jdbc(fixture.source());
        source.execute("CREATE TABLE " + fixture.sourceTable()
                + " (ID bigint PRIMARY KEY, CODE varchar(20))");
        source.update("INSERT INTO " + fixture.sourceTable() + " VALUES (1, 'DUP_CODE')");
        source.update("INSERT INTO " + fixture.sourceTable() + " VALUES (2, 'DUP_CODE')");

        fixture.targetJdbc().execute("CREATE TABLE " + fixture.targetTable()
                + " (id bigint PRIMARY KEY, code varchar(20) NOT NULL UNIQUE)");

        List<ColumnMapping> columns = List.of(
                new ColumnMapping("ID", "id", null, null, null, null, null),
                new ColumnMapping("CODE", "code", null, null, null, null, null));
        MappingSpec spec = spec(fixture, columns);

        List<EtlExecutor.TableResult> results = executor.execute(spec, MigrationMode.COMMIT);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).written()).isEqualTo(0L);
        assertThat(results.get(0).errors())
                .anySatisfy(msg -> {
                    assertThat(msg).contains("row=2");
                    assertThat(msg).contains("ATOMIC_WRITE_FAILED(SQLSTATE=23505)");
                });
        // Atomic rollback leaves zero target rows and zero checkpoints.
        assertThat(fixture.targetJdbc().queryForObject(
                "SELECT count(*) FROM " + fixture.targetTable(), Long.class)).isEqualTo(0L);
        assertThat(fixture.targetJdbc().queryForObject(
                "SELECT count(*) FROM migration_control.tb_migration_checkpoint WHERE run_id = ?",
                Long.class, fixture.runId())).isEqualTo(0L);
    }

    private static MappingSpec spec(Fixture fixture, List<ColumnMapping> columns) {
        IdentityStrategy identity = new IdentityStrategy(
                TargetIdentityPolicy.PRESERVE,
                List.of(new IdentityComponentSpec("ID", IdentityValueType.SIGNED_INTEGER)),
                List.of(new IdentityComponentSpec("id", IdentityValueType.SIGNED_INTEGER)),
                Map.of("id", IdentityStrategy.NO_SEQUENCE));
        TableMapping mapping = new TableMapping(
                fixture.sourceTable(), fixture.targetTable(), null, null,
                List.of("ID"), null, columns, null, identity, List.of());
        return new MappingSpec(
                fixture.source(), fixture.target(), List.of(mapping), Map.of(),
                new RunContext(fixture.runId(), fixture.source().url()));
    }

    private static Fixture fixture(String prefix) {
        int sequence = SEQUENCE.incrementAndGet();
        String suffix = prefix + '_' + sequence;
        DbConfig source = new DbConfig(
                "jdbc:h2:mem:" + suffix + ";DB_CLOSE_DELAY=-1", "sa", "", "org.h2.Driver");
        DbConfig target = new DbConfig(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword(), POSTGRES.getDriverClassName());
        return new Fixture(
                source, target, new JdbcTemplate(dataSource(target)), "run_" + UUID.randomUUID(),
                "legacy_copy_" + suffix, "tb_copy_" + suffix);
    }

    private static JdbcTemplate jdbc(DbConfig config) {
        return new JdbcTemplate(dataSource(config));
    }

    private static DriverManagerDataSource dataSource(DbConfig config) {
        DriverManagerDataSource ds = new DriverManagerDataSource(config.url(), config.username(), config.password());
        ds.setDriverClassName(config.driver());
        return ds;
    }

    private record Fixture(
            DbConfig source,
            DbConfig target,
            JdbcTemplate targetJdbc,
            String runId,
            String sourceTable,
            String targetTable
    ) {}
}
