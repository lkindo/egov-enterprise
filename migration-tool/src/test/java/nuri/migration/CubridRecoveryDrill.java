package nuri.migration;

import nuri.migration.adapter.CubridSourceAdapter;
import nuri.migration.etl.EtlExecutor;
import nuri.migration.etl.MigrationMode;
import nuri.migration.model.MappingSpec;
import nuri.migration.source.SourceIntrospector;
import nuri.migration.transform.TransformerRegistry;
import nuri.migration.verify.MigrationVerifier;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.postgresql.PostgreSQLContainer;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** Opt-in synthetic drill using a locally supplied JDBC driver. Never accepts an external database URL. */
public final class CubridRecoveryDrill {
    private static final String IMAGE = "cubrid/cubrid:11.4@sha256:1248b77ad39888df9e064655937188ab99fe056ed7e35b57d06155a015dc1791";

    public static void main(String[] args) throws Exception {
        Class.forName("cubrid.jdbc.driver.CUBRIDDriver");
        // CUBRID limits user passwords to 31 bytes.
        String password = UUID.randomUUID().toString().replace("-", "").substring(0, 24);
        try (var donor = new GenericContainer<>(IMAGE);
             var receiver = new PostgreSQLContainer("postgres:17-alpine")) {
            donor.withEnv("CUBRID_DB", "drilldb").withEnv("CUBRID_LOCALE", "ko_KR.utf8")
                    .withEnv("CUBRID_VOLUME_SIZE", "512M").withEnv("CUBRID_USER", "fixture")
                    .withEnv("CUBRID_PASSWORD", password).withExposedPorts(33000)
                    .waitingFor(Wait.forSuccessfulCommand("gosu cubrid csql -u dba -c 'select 1 from db_root' drilldb@localhost")
                            .withStartupTimeout(Duration.ofMinutes(2)));
            donor.start();
            receiver.withPassword(UUID.randomUUID().toString());
            receiver.start();
            var from = new MappingSpec.DbConfig("jdbc:cubrid:" + donor.getHost() + ":" + donor.getMappedPort(33000)
                    + ":drilldb:::?charset=utf-8", "fixture", password, "cubrid.jdbc.driver.CUBRIDDriver", "synthetic-cubrid");
            var to = new MappingSpec.DbConfig(receiver.getJdbcUrl(), receiver.getUsername(), receiver.getPassword(),
                    "org.postgresql.Driver", "disposable-postgres");
            rehearse(from, to);
        }
    }

    private static void rehearse(MappingSpec.DbConfig from, MappingSpec.DbConfig to) {
        var source = new JdbcTemplate(new DriverManagerDataSource(from.url(), from.username(), from.password()));
        var target = new JdbcTemplate(new DriverManagerDataSource(to.url(), to.username(), to.password()));
        source.execute("CREATE TABLE legacy_rows (id bigint PRIMARY KEY, payload varchar(200))");
        source.batchUpdate("INSERT INTO legacy_rows VALUES (?, ?)", java.util.stream.IntStream.rangeClosed(1, 1001)
                .mapToObj(id -> new Object[] { (long) id, "합성-" + id }).toList());
        target.execute("CREATE TABLE public.tb_resume (id bigint PRIMARY KEY, payload text NOT NULL,"
                + " CHECK (id <> 501 OR payload = 'fixed'))");
        var table = new MappingSpec.TableMapping("legacy_rows", "public.tb_resume", null, "id", "id", List.of(
                new MappingSpec.ColumnMapping("id", "id", null, "long", null, null, null),
                new MappingSpec.ColumnMapping("payload", "payload", null, null, null, null, null)), null);
        var spec = new MappingSpec(from, to, List.of(table), Map.of(),
                new MappingSpec.RunContext("cubrid-recovery", "synthetic-cubrid"));
        var executor = new EtlExecutor(new SourceIntrospector(), new TransformerRegistry());
        var policy = new CubridSourceAdapter().sourceReadSessionPolicy();
        var verifier = new MigrationVerifier();
        var dry = executor.execute(spec, MigrationMode.DRY_RUN, source, target, policy, true);
        assertThat(dry).singleElement().satisfies(result -> {
            assertThat(result.errors()).isEmpty();
            assertThat(result.read()).isEqualTo(1001);
            assertThat(result.written()).isZero();
        });
        String count = "SELECT count(*) FROM public.tb_resume";
        String checkpoints = "SELECT count(*) FROM migration_control.tb_migration_checkpoint WHERE run_id='cubrid-recovery'";
        assertThat(target.queryForObject(count, Long.class)).isZero();
        var partial = executor.execute(spec, MigrationMode.COMMIT, source, target, policy, true);
        assertThat(partial).singleElement().satisfies(result ->
                assertThat(result.errors()).singleElement().asString().contains("row=501", "SQLSTATE=23514"));
        assertThat(verifier.verify(spec, partial, target).ok()).isFalse();
        assertThat(target.queryForObject(count, Long.class)).isEqualTo(500);
        assertThat(target.queryForObject(checkpoints, Long.class)).isEqualTo(500);
        source.update("UPDATE legacy_rows SET payload='fixed' WHERE id=501");
        for (int attempt = 0; attempt < 2; attempt++) {
            var loaded = executor.execute(spec, MigrationMode.COMMIT, source, target, policy, true);
            var report = verifier.verify(spec, loaded, target);
            assertThat(report.ok()).withFailMessage(report.toSummary()).isTrue();
            assertThat(target.queryForObject(checkpoints, Long.class)).isEqualTo(1001);
            assertThat(target.queryForList("SELECT payload FROM public.tb_resume ORDER BY id", String.class))
                    .isEqualTo(source.queryForList("SELECT payload FROM legacy_rows ORDER BY id", String.class));
        }
        target.update("UPDATE public.tb_resume SET payload='tampered' WHERE id=1");
        var altered = executor.execute(spec, MigrationMode.COMMIT, source, target, policy, true);
        assertThat(verifier.verify(spec, altered, target).ok()).isFalse();
        System.out.println("CUBRID recovery PASS: dry=1001, rollback=500, resume=1001, replay=1001, tampering detected");
    }
}
