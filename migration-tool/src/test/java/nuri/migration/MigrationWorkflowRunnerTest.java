package nuri.migration;

import nuri.migration.adapter.AdapterIdentity;
import nuri.migration.adapter.AdapterPreflight;
import nuri.migration.adapter.DatabaseFamily;
import nuri.migration.adapter.EvidenceLevel;
import nuri.migration.adapter.PreflightFinding;
import nuri.migration.adapter.PreflightSeverity;
import nuri.migration.adapter.SourceAdapter;
import nuri.migration.adapter.SourceAdapterRegistry;
import nuri.migration.adapter.SourceReadSessionPolicy;
import nuri.migration.archive.ArchiveOutcome;
import nuri.migration.archive.ArchiveRun;
import nuri.migration.artifact.ArtifactFileStore;
import nuri.migration.artifact.CatalogSnapshotArtifactCodec;
import nuri.migration.artifact.CatalogSnapshotDigester;
import nuri.migration.artifact.MappingSpecDigester;
import nuri.migration.artifact.MigrationExecutionContract;
import nuri.migration.artifact.MigrationPlanArtifactCodec;
import nuri.migration.artifact.SourceDriverEvidence;
import nuri.migration.discovery.CatalogObject;
import nuri.migration.discovery.CatalogObject.ObjectReference;
import nuri.migration.discovery.CatalogSnapshot;
import nuri.migration.discovery.DiscoveryRequest;
import nuri.migration.discovery.DiscoveryScope;
import nuri.migration.discovery.ObjectKind;
import nuri.migration.discovery.SnapshotCapability;
import nuri.migration.domain.TargetValueGuard;
import nuri.migration.etl.EtlExecutor;
import nuri.migration.etl.MigrationMode;
import nuri.migration.jdbc.SourceJdbcEndpoint;
import nuri.migration.jdbc.SourceJdbcEndpointFactory;
import nuri.migration.model.MappingLoader;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.DbConfig;
import nuri.migration.model.MappingSpec.RunContext;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.plan.DispositionDecision;
import nuri.migration.plan.MigrationPlan;
import nuri.migration.plan.MigrationPlanner;
import nuri.migration.plan.ObjectDisposition;
import nuri.migration.postgres.PostgresTargetSchemaFingerprinter;
import nuri.migration.postgres.TargetSchemaFingerprint;
import nuri.migration.schema.MigrationSchemaManager;
import nuri.migration.source.SourceIntrospector;
import nuri.migration.transform.TransformerRegistry;
import nuri.migration.validate.MappingValidator;
import nuri.migration.validate.ValidationResult;
import nuri.migration.verify.MigrationReport;
import nuri.migration.verify.MigrationVerifier;
import nuri.migration.verify.ReconciliationRun;
import nuri.migration.workflow.WorkflowReviewLoader;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.boot.DefaultApplicationArguments;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.ArgumentMatchers.nullable;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.willThrow;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

class MigrationWorkflowRunnerTest {

    @TempDir
    Path temp;

    private final MappingLoader loader = mock(MappingLoader.class);
    private final MappingValidator validator = mock(MappingValidator.class);
    private final EtlExecutor executor = mock(EtlExecutor.class);
    private final MigrationSchemaManager schemaManager = mock(MigrationSchemaManager.class);
    private final MigrationVerifier verifier = mock(MigrationVerifier.class);
    private final SourceIntrospector introspector = mock(SourceIntrospector.class);
    private final SourceJdbcEndpointFactory sourceEndpoints = mock(SourceJdbcEndpointFactory.class);
    private final SourceJdbcEndpoint sourceEndpoint = mock(SourceJdbcEndpoint.class);
    private final SourceAdapter adapter = mock(SourceAdapter.class);
    private final JdbcTemplate sourceJdbc = mock(JdbcTemplate.class);
    private final JdbcTemplate targetJdbc = mock(JdbcTemplate.class);
    private final DataSource sourceDataSource = mock(DataSource.class);
    private final DataSource targetDataSource = mock(DataSource.class);
    private final Connection sourceConnection = mock(Connection.class);
    private final Connection targetConnection = mock(Connection.class);
    private final DatabaseMetaData sourceMetadata = mock(DatabaseMetaData.class);
    private final DatabaseMetaData targetMetadata = mock(DatabaseMetaData.class);
    private final PostgresTargetSchemaFingerprinter fingerprinter = mock(PostgresTargetSchemaFingerprinter.class);
    private final ArtifactFileStore files = new ArtifactFileStore();
    private final CatalogSnapshotArtifactCodec inventoryCodec = new CatalogSnapshotArtifactCodec();
    private final MigrationPlanArtifactCodec planCodec = new MigrationPlanArtifactCodec();
    private final MigrationPlanner planner = new MigrationPlanner();
    private final TransformerRegistry transformers = new TransformerRegistry();

    private MigrationWorkflowRunner runner;
    /** 원장을 선언하지 않은 mapping — plan·load 가 게이트로 멈춰야 한다. */
    private MappingSpec unbound;
    private MappingSpec mapping;
    private List<String> liveTermRow = List.of();
    private CatalogSnapshot snapshot;
    private TargetSchemaFingerprint targetFingerprint;
    private AdapterIdentity experimentalIdentity;
    private SourceDriverEvidence driverEvidence;
    private SourceReadSessionPolicy readSessionPolicy;
    private Path mappingPath;

    @BeforeEach
    void setUp() throws Exception {
        mappingPath = temp.resolve("mapping.yml");
        Files.writeString(mappingPath, "tables: []");
        DbConfig source = new DbConfig(
                "jdbc:h2:mem:workflow-source", "sentinel-source-user", "sentinel-source-password", "driver",
                "sentinel-source-endpoint");
        DbConfig target = new DbConfig(
                "jdbc:postgresql://sentinel-target/db", "sentinel-target-user", "sentinel-target-password", "driver",
                "sentinel-target-endpoint");
        TableMapping table = new TableMapping(
                "legacy.legacy_user", "public.tb_user_info", null, "USER_ID", "user_id",
                List.of(new ColumnMapping("USER_ID", "user_id", null, null, null, null, null)), null);
        unbound = new MappingSpec(
                source, target, List.of(table), Map.of(), new RunContext("workflow-run", "legacy-source"));
        // [ADR-0029 L3a-2] plan·load 는 원장을 선언한 mapping 만 받는다 — 기본 mapping 은 원장을 선언한다.
        mapping = bind(unbound, ledgerText("CONFIRMED", CONFIRMED_HISTORY));
        liveTerm("N");
        snapshot = snapshot(List.of(
                object(ObjectKind.TABLE, "legacy_user"),
                columnObject("legacy_user", "USER_ID", Types.VARCHAR)));
        targetFingerprint = targetFingerprint("e");
        experimentalIdentity = identity(EvidenceLevel.EXPERIMENTAL);
        readSessionPolicy = SourceReadSessionPolicy.repeatableRead(
                EvidenceLevel.EXPERIMENTAL, "operator-frozen test snapshot");
        driverEvidence = SourceDriverEvidence.bundled(mapping.source().driver());

        given(loader.loadContent(any(String.class))).willReturn(mapping);
        given(sourceJdbc.getDataSource()).willReturn(sourceDataSource);
        given(targetJdbc.getDataSource()).willReturn(targetDataSource);
        given(sourceDataSource.getConnection()).willReturn(sourceConnection);
        given(targetDataSource.getConnection()).willReturn(targetConnection);
        given(sourceConnection.getMetaData()).willReturn(sourceMetadata);
        given(targetConnection.getMetaData()).willReturn(targetMetadata);
        given(targetMetadata.getDatabaseProductName()).willReturn("PostgreSQL");
        given(introspector.jdbc(mapping.source())).willReturn(sourceJdbc);
        given(introspector.jdbc(mapping.target())).willReturn(targetJdbc);
        given(sourceEndpoints.open(eq(mapping.source()), anyList(), nullable(String.class)))
                .willReturn(sourceEndpoint);
        given(sourceEndpoint.jdbc()).willReturn(sourceJdbc);
        given(sourceEndpoint.dataSource()).willReturn(sourceDataSource);
        given(sourceEndpoint.evidence()).willReturn(driverEvidence);
        given(adapter.id()).willReturn("postgresql-pg-catalog");
        given(adapter.discoveryScope(any(DiscoveryRequest.class))).willAnswer(invocation ->
                scopeFor(invocation.getArgument(0)));
        given(adapter.supports(sourceMetadata)).willReturn(true);
        given(adapter.identity()).willReturn(experimentalIdentity);
        given(adapter.sourceReadSessionPolicy()).willReturn(readSessionPolicy);
        given(adapter.preflight(eq(sourceConnection), any(DiscoveryRequest.class)))
                .willReturn(preflight(experimentalIdentity, List.of()));
        given(adapter.discover(eq(sourceConnection), any(DiscoveryRequest.class))).willReturn(snapshot);
        given(fingerprinter.fingerprintBound(targetConnection, mapping, Set.of("public"))).willReturn(targetFingerprint);
        given(validator.validate(mapping)).willReturn(pass());
        given(validator.validateLiveSource(mapping, sourceJdbc)).willReturn(pass());
        given(validator.validateLiveTarget(mapping, targetJdbc)).willReturn(pass());
        given(validator.validateTargetStandard(eq(mapping), any(), any())).willReturn(pass());
        List<EtlExecutor.TableResult> results = List.of(
                new EtlExecutor.TableResult("legacy.legacy_user", "public.tb_user_info", 1, 1, 0, List.of()));
        given(executor.execute(eq(mapping), any(MigrationMode.class), eq(sourceJdbc),
                nullable(JdbcTemplate.class), eq(readSessionPolicy), anyBoolean(), any(), any(ArchiveRun.class),
                anyBoolean(), any(ReconciliationRun.class))).willReturn(results);
        given(verifier.verify(eq(mapping), eq(results), nullable(JdbcTemplate.class), any(ArchiveOutcome.class),
                any(ReconciliationRun.class)))
                .willReturn(new MigrationReport(List.of(), MigrationReport.Status.PASS));

        runner = new MigrationWorkflowRunner(
                loader, validator, executor, verifier, introspector,
                new SourceAdapterRegistry(List.of(adapter)), files, inventoryCodec, planCodec,
                planner, new WorkflowReviewLoader(), fingerprinter, sourceEndpoints, transformers);
        // 대상 제어 스키마는 이미 이 도구의 버전이다(ADR-0029 L3c). 올려야 하는 경우는 따로 시험한다.
        given(schemaManager.inspect(any())).willReturn(new MigrationSchemaManager.ControlSchemaStatus("2", false));
        runner.schemaManagerForTesting(schemaManager);
    }

    @Test
    void privateIndexDriverCannotBeUsedAsAWorkflowTarget() {
        DbConfig target = new DbConfig("jdbc:h2:mem:untrusted-target", "synthetic-user", "synthetic-password",
                "org.h2.Driver", "synthetic-target");
        MappingSpec denied = new MappingSpec(mapping.source(), target, mapping.tables(), mapping.codemaps(),
                mapping.run(), mapping.ledger(), mapping.archives());
        given(loader.loadContent(any(String.class))).willReturn(denied);
        assertThatThrownBy(() -> runner.run(args("--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + temp.resolve("unused-inventory.json"), "--plan=" + temp.resolve("blocked-plan.json"))))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("H2는 내부 임시 인덱스 전용이며 workflow target으로 사용할 수 없습니다.")
                .hasMessageNotContaining(target.url()).hasMessageNotContaining(target.password());
        org.mockito.Mockito.verifyNoInteractions(introspector);
    }

    @Test
    void discoverSetsReadOnlyBeforePreflightAndWritesCanonicalInventory() throws Exception {
        Path inventory = temp.resolve("inventory.json");

        runner.run(args(
                "--command=discover", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--schemas=legacy,archive"));

        String inventoryArtifact = files.readUtf8(inventory);
        assertThat(CatalogSnapshotDigester.sha256(
                inventoryCodec.read(inventoryArtifact)))
                .isEqualTo(CatalogSnapshotDigester.sha256(snapshot));
        assertThat(inventoryCodec.readEnvelope(inventoryArtifact).sourceEndpointBinding()
                .matches(mapping.source())).isTrue();
        assertThat(inventoryArtifact).doesNotContain(
                mapping.source().url(),
                mapping.source().username(),
                mapping.source().password(),
                mapping.source().endpointId());
        ArgumentCaptor<DiscoveryRequest> request = ArgumentCaptor.forClass(DiscoveryRequest.class);
        InOrder order = inOrder(sourceConnection, adapter);
        order.verify(sourceConnection).setReadOnly(true);
        order.verify(adapter).preflight(eq(sourceConnection), request.capture());
        order.verify(adapter).discover(eq(sourceConnection), any(DiscoveryRequest.class));
        assertThat(request.getValue().schemas()).containsExactlyInAnyOrder("legacy", "archive");
        verify(loader, never()).load(any(Path.class));
    }

    @Test
    void aSourceUsernameThatNamesASourceSchemaIsNotACredentialButAPasswordThatDoesStillIs() throws Exception {
        // [GAP-MIG-001] Oracle 처럼 owner 가 곧 접속 사용자면 schema 한정 이름이 사용자 이름을 담는다. 원천
        //   사용자 이름이 원천 schema 이름과 같으면 사용자 이름 검사에서 뺀다. 비밀번호는 schema 이름과 같아도 막는다.
        DbConfig source = mapping.source();
        DbConfig owner = new DbConfig(source.url(), "legacy", source.password(), source.driver(), source.endpointId());
        MappingSpec ownerMapping = new MappingSpec(owner, mapping.target(), mapping.tables(), Map.of(), mapping.run());
        given(loader.loadContent(any(String.class))).willReturn(ownerMapping);
        given(sourceEndpoints.open(eq(owner), anyList(), nullable(String.class))).willReturn(sourceEndpoint);
        Path inventory = temp.resolve("owner-inventory.json");

        runner.run(args("--command=discover", "--mapping=" + mappingPath, "--inventory=" + inventory));

        assertThat(files.readUtf8(inventory)).contains("\"legacy\"");

        DbConfig leakingPassword = new DbConfig(
                source.url(), source.username(), "legacy", source.driver(), source.endpointId());
        given(loader.loadContent(any(String.class))).willReturn(
                new MappingSpec(leakingPassword, mapping.target(), mapping.tables(), Map.of(), mapping.run()));
        given(sourceEndpoints.open(eq(leakingPassword), anyList(), nullable(String.class))).willReturn(sourceEndpoint);
        Path refused = temp.resolve("password-inventory.json");

        assertThatThrownBy(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + refused)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("database credential이 artifact에 포함될 수 없습니다.");
        assertThat(refused).doesNotExist();
    }

    @Test
    void anOwnerSchemaMatchIgnoresCaseButNeedsTheWholeName() {
        assertThat(MigrationWorkflowRunner.namesOwnerSchema("LEGACY", Set.of("legacy"))).isTrue();
        assertThat(MigrationWorkflowRunner.namesOwnerSchema("legacy", Set.of("archive", "LEGACY"))).isTrue();
        assertThat(MigrationWorkflowRunner.namesOwnerSchema("legacy_ro", Set.of("legacy"))).isFalse();
        assertThat(MigrationWorkflowRunner.namesOwnerSchema("legacy", Set.of())).isFalse();
        assertThat(MigrationWorkflowRunner.namesOwnerSchema(" ", Set.of(" "))).isFalse();
        assertThat(MigrationWorkflowRunner.namesOwnerSchema(null, Set.of("legacy"))).isFalse();
    }

    @Test
    void discoverLoadsEndpointBindingsFromRealYamlAndWritesInventory() throws Exception {
        MappingLoader realLoader = new MappingLoader(Map.of(
                "SOURCE_DB_URL", mapping.source().url(),
                "SOURCE_DB_USER", mapping.source().username(),
                "SOURCE_DB_PASSWORD", mapping.source().password(),
                "SOURCE_ENDPOINT_ID", mapping.source().endpointId(),
                "TARGET_DB_URL", mapping.target().url(),
                "TARGET_DB_USER", mapping.target().username(),
                "TARGET_DB_PASSWORD", mapping.target().password(),
                "TARGET_ENDPOINT_ID", mapping.target().endpointId()
        )::get);
        Files.writeString(mappingPath, """
                source:
                  url: ${SOURCE_DB_URL}
                  username: ${SOURCE_DB_USER}
                  password: ${SOURCE_DB_PASSWORD}
                  driver: driver
                  endpointId: ${SOURCE_ENDPOINT_ID}
                target:
                  url: ${TARGET_DB_URL}
                  username: ${TARGET_DB_USER}
                  password: ${TARGET_DB_PASSWORD}
                  driver: driver
                  endpointId: ${TARGET_ENDPOINT_ID}
                tables: []
                """);
        MigrationWorkflowRunner realLoaderRunner = new MigrationWorkflowRunner(
                realLoader, validator, executor, verifier, introspector,
                new SourceAdapterRegistry(List.of(adapter)), files, inventoryCodec, planCodec,
                planner, new WorkflowReviewLoader(), fingerprinter, sourceEndpoints, transformers);
        Path inventory = temp.resolve("real-yaml-inventory.json");

        realLoaderRunner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + inventory));

        ArgumentCaptor<DbConfig> sourceConfig = ArgumentCaptor.forClass(DbConfig.class);
        verify(sourceEndpoints).open(sourceConfig.capture(), anyList(), nullable(String.class));
        assertThat(sourceConfig.getValue().endpointId()).isEqualTo(mapping.source().endpointId());
        assertThat(inventoryCodec.readEnvelope(files.readUtf8(inventory)).sourceEndpointBinding()
                .matches(sourceConfig.getValue())).isTrue();
        assertThat(inventory).exists();
    }

    @Test
    void blockingPreflightStopsBeforeDiscoveryOrArtifactWrite() throws Exception {
        Path inventory = temp.resolve("blocked-inventory.json");
        given(adapter.preflight(eq(sourceConnection), any(DiscoveryRequest.class)))
                .willReturn(preflight(experimentalIdentity, List.of(new PreflightFinding(
                        PreflightSeverity.BLOCKING, "READ_ONLY_SIGNAL_MISSING", "blocked"))));

        assertThatThrownBy(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + inventory)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("preflight");

        assertThat(inventory).doesNotExist();
        verify(adapter, never()).discover(any(), any());
    }

    @Test
    void approvedCommandsRequireCredentialFreeSourceAndTargetEndpointBindings() {
        MappingSpec missingTargetEndpoint = new MappingSpec(
                mapping.source(),
                new DbConfig(
                        mapping.target().url(), mapping.target().username(), mapping.target().password(),
                        mapping.target().driver()),
                mapping.tables(), mapping.codemaps(), mapping.run());
        given(loader.loadContent(any(String.class))).willReturn(missingTargetEndpoint);

        assertThatThrownBy(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath,
                "--inventory=" + temp.resolve("unbound.json"))))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("endpoint");

        verify(sourceEndpoints, never()).open(any(), anyList(), any());
    }

    @Test
    void planAndLoadRejectAChangedSourceUrlEvenWhenTheEndpointLabelIsReusedBeforeAnySideEffect()
            throws Exception {
        Path inventory = temp.resolve("endpoint-inventory.json");
        Path plan = temp.resolve("endpoint-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));

        MappingSpec changedEndpoint = new MappingSpec(
                new DbConfig(
                        "jdbc:postgresql://different-source-host/different-db",
                        mapping.source().username(), mapping.source().password(),
                        mapping.source().driver(), mapping.source().endpointId()),
                mapping.target(), mapping.tables(), mapping.codemaps(), mapping.run());
        given(loader.loadContent(any(String.class))).willReturn(changedEndpoint);

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("source endpoint");
        assertThat(plan).doesNotExist();
        verify(fingerprinter, never()).fingerprintBound(any(), any(), any());
        verify(sourceEndpoints, never()).open(any(), anyList(), any());

        given(loader.loadContent(any(String.class))).willReturn(mapping);
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        given(loader.loadContent(any(String.class))).willReturn(changedEndpoint);
        clearInvocations(fingerprinter, sourceEndpoints);

        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("source endpoint");
        verify(fingerprinter, never()).fingerprintBound(any(), any(), any());
        verify(sourceEndpoints, never()).open(any(), anyList(), any());
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void planConnectsStableIdReviewDecisionsAndWritesBlockedDraftWithoutReview() throws Exception {
        CatalogObject view = object(ObjectKind.VIEW, "legacy_view");
        CatalogSnapshot withView = snapshot(List.of(snapshot.objects().get(0), snapshot.objects().get(1), view));
        Path inventory = temp.resolve("inventory.json");
        Path blockedPlan = temp.resolve("blocked-plan.json");
        Path approvedPlan = temp.resolve("approved-plan.json");
        Path review = temp.resolve("review.yml");
        files.writeAtomic(inventory, inventoryArtifact(withView));

        runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + blockedPlan));
        assertThat(planCodec.read(files.readUtf8(blockedPlan)).commitReady()).isFalse();

        String mappingDigest = MappingSpecDigester.sha256(mapping);
        String executionContractDigest = executionContractDigest(mapping);
        // [ADR-0029 L3a-2] 원장 coverage 는 inventory 컬럼으로 판정하므로 컬럼 객체도 inventory 에 두고 검토한다.
        Files.writeString(review, reviewYaml(
                inventoryDigest(withView),
                targetFingerprint.digest(), mappingDigest, executionContractDigest,
                view.stableId()) + """
                  "%s":
                    disposition: TARGET_OWNED
                    targetObject: public.tb_user_info.user_id
                    reviewed: true
                    rationale: approved mapped column target ownership
                """.formatted(snapshot.objects().get(1).stableId()));
        runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + approvedPlan, "--review=" + review));

        MigrationPlan approved = planCodec.read(files.readUtf8(approvedPlan));
        assertThat(approved.commitReady()).isTrue();
        assertThat(approved.mappingDigest()).isEqualTo(mappingDigest);
        assertThat(approved.executionContractDigest()).isEqualTo(executionContractDigest);
        assertThat(files.readUtf8(approvedPlan)).doesNotContain(
                mapping.source().endpointId(), mapping.target().endpointId());
        assertThat(approved.objects()).filteredOn(object -> object.sourceObjectId().equals(view.stableId()))
                .singleElement().extracting(object -> object.disposition())
                .isEqualTo(ObjectDisposition.EXPORT_ONLY);
    }

    @Test
    void planValidatesTheBoundTargetStandardAndNamesViolatingColumnsWithoutWritingThePlan() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("standard-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        given(validator.validateTargetStandard(eq(mapping), eq(targetFingerprint), any())).willReturn(
                new ValidationResult(List.of("기본값 없는 NOT NULL 타깃 컬럼을 채우는 매핑·const 가 없습니다:"
                        + " public.tb_user_info.frst_rgtr_id"), List.of()));

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("target standard contract validation 실패로 중단했습니다: 기본값 없는 NOT NULL 타깃 컬럼을"
                        + " 채우는 매핑·const 가 없습니다: public.tb_user_info.frst_rgtr_id");

        assertThat(plan).doesNotExist();
        ArgumentCaptor<CatalogSnapshot> inventorySnapshot = ArgumentCaptor.forClass(CatalogSnapshot.class);
        verify(validator).validateTargetStandard(eq(mapping), eq(targetFingerprint), inventorySnapshot.capture());
        assertThat(CatalogSnapshotDigester.sha256(inventorySnapshot.getValue()))
                .isEqualTo(CatalogSnapshotDigester.sha256(snapshot));
    }

    @Test
    void targetStandardGateCapsReportedErrorsAndFailsClosedWithoutAResult() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        List<String> many = java.util.stream.IntStream.rangeClosed(1, 22)
                .mapToObj(index -> "violation-" + index).toList();
        given(validator.validateTargetStandard(eq(mapping), eq(targetFingerprint), any()))
                .willReturn(new ValidationResult(many, List.of()));

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + temp.resolve("capped.json"))))
                .hasMessageContaining("violation-20 (외 2건)")
                .hasMessageNotContaining("violation-21");

        given(validator.validateTargetStandard(eq(mapping), eq(targetFingerprint), any())).willReturn(null);
        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + temp.resolve("null.json"))))
                .hasMessage("target standard contract validation 결과가 없어 중단했습니다.");
    }

    @Test
    void loadRevalidatesTheTargetStandardAfterTheDigestCheckAndBeforeExecution() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        given(validator.validateTargetStandard(eq(mapping), eq(targetFingerprint), any())).willReturn(
                new ValidationResult(List.of("값의 선언 최대 길이가 타깃보다 깁니다: public.tb_user_info.user_id"), List.of()));

        assertThatThrownBy(() -> runner.run(args(
                "--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan,
                "--ack-adapter=postgresql-pg-catalog", "--ack-source-freeze")))
                .hasMessageContaining("target standard contract validation 실패")
                .hasMessageContaining("public.tb_user_info.user_id");

        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void planRejectsInvalidMappingBeforeTargetFingerprintOrArtifactWrite() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("invalid-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        given(validator.validate(mapping))
                .willReturn(new ValidationResult(List.of("invalid identity contract"), List.of()));

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("static mapping");

        assertThat(plan).doesNotExist();
        verify(fingerprinter, never()).fingerprintBound(any(), any(), any());
    }

    @Test
    void planAndLoadRequireExactCurrentCliDiscoveryScope() throws Exception {
        Path scopedInventory = temp.resolve("scoped-inventory.json");
        Path scopedPlan = temp.resolve("scoped-plan.json");
        DiscoveryRequest legacyOnly = DiscoveryRequest.forSchemas(Set.of("legacy"));
        files.writeAtomic(scopedInventory, inventoryCodec.write(
                snapshot, driverEvidence, scopeFor(legacyOnly), mapping.source()));

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + scopedInventory, "--plan=" + scopedPlan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("scope");
        verify(fingerprinter, never()).fingerprintBound(any(), any(), any());

        runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + scopedInventory, "--plan=" + scopedPlan,
                "--schemas=legacy"));
        assertThat(scopedPlan).exists();

        Path inventory = temp.resolve("all-inventory.json");
        Path plan = temp.resolve("all-plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        assertThatThrownBy(() -> runner.run(args(
                "--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan,
                "--schemas=legacy", "--ack-adapter=postgresql-pg-catalog",
                "--ack-source-freeze")))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("scope");
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void reviewFreeTextCannotPersistBoundDatabaseCredentials() throws Exception {
        CatalogObject view = object(ObjectKind.VIEW, "legacy_view");
        CatalogSnapshot withView = snapshot(List.of(snapshot.objects().get(0), snapshot.objects().get(1), view));
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("credential-plan.json");
        Path review = temp.resolve("review.yml");
        files.writeAtomic(inventory, inventoryArtifact(withView));
        String unsafeReview = reviewYaml(
                inventoryDigest(withView),
                targetFingerprint.digest(),
                MappingSpecDigester.sha256(mapping),
                executionContractDigest(mapping),
                view.stableId()).replace(
                "reviewed export-only object", "sentinel-source-user sentinel-source-password");
        Files.writeString(review, unsafeReview);

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan, "--review=" + review)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("database credential이 artifact에 포함될 수 없습니다.");

        assertThat(plan).doesNotExist();
    }

    @Test
    void aSourceUsernameThatIsNotASourceSchemaIsStillRefusedOnItsOwn() throws Exception {
        // 예외는 원천 schema 이름과 같은 원천 사용자 이름뿐이다 — schema 가 아닌 사용자 이름은 비밀번호 없이
        //   혼자 실려도 plan 이 멈춘다. inventory 의 schema 집합으로 판정하는 plan 경로다.
        CatalogObject view = object(ObjectKind.VIEW, "legacy_view");
        CatalogSnapshot withView = snapshot(List.of(snapshot.objects().get(0), snapshot.objects().get(1), view));
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("username-plan.json");
        Path review = temp.resolve("review.yml");
        files.writeAtomic(inventory, inventoryArtifact(withView));
        Files.writeString(review, reviewYaml(
                inventoryDigest(withView),
                targetFingerprint.digest(),
                MappingSpecDigester.sha256(mapping),
                executionContractDigest(mapping),
                view.stableId()).replace("reviewed export-only object", "reviewed by sentinel-source-user"));

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan, "--review=" + review)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("database credential이 artifact에 포함될 수 없습니다.");
        assertThat(plan).doesNotExist();
    }

    @Test
    void aTargetUsernameThatNamesASourceSchemaIsStillRefused() throws Exception {
        // 대상 접속 정보에는 예외가 없다 — 대상 사용자 이름이 원천 schema 이름과 같으면 discover 가 멈춘다.
        DbConfig target = mapping.target();
        DbConfig named = new DbConfig(target.url(), "legacy", target.password(), target.driver(), target.endpointId());
        given(loader.loadContent(any(String.class))).willReturn(
                new MappingSpec(mapping.source(), named, mapping.tables(), Map.of(), mapping.run()));
        Path inventory = temp.resolve("target-user-inventory.json");

        assertThatThrownBy(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + inventory)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("database credential이 artifact에 포함될 수 없습니다.");
        assertThat(inventory).doesNotExist();
    }

    @Test
    void validateRechecksSemanticsAndRejectsBlockedOrTamperedPlans() throws Exception {
        Path blocked = temp.resolve("blocked.json");
        CatalogSnapshot withView = snapshot(List.of(object(ObjectKind.VIEW, "legacy_view")));
        MigrationPlan blockedPlan = planner.plan(
                withView, new MappingSpec(null, null, List.of(), Map.of()), Map.of(), targetFingerprint.digest());
        files.writeAtomic(blocked, planCodec.write(blockedPlan));

        assertThatThrownBy(() -> runner.run(args("--command=validate", "--plan=" + blocked)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("commitReady");

        Path approved = temp.resolve("approved.json");
        writeApprovedArtifacts(temp.resolve("unused-inventory.json"), approved, snapshot, mapping);
        Files.writeString(approved, Files.readString(approved).replace("tb_user_info", "tb_admin_info"));
        assertThatThrownBy(() -> runner.run(args("--command=validate", "--plan=" + approved)))
                .isInstanceOf(MigrationExecutionException.class);
    }

    @Test
    void planAndLoadRejectNonPostgresTargetBeforeFingerprinting() throws Exception {
        given(targetMetadata.getDatabaseProductName()).willReturn("H2");
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("PostgreSQL");

        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("PostgreSQL");
        verify(fingerprinter, never()).fingerprintBound(any(), any(), any());
    }

    @Test
    void loadDryRunRequiresAllBindingsAndRediscoveryButNeverUsesTargetWriteValidation() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);

        runner.run(args(
                "--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan,
                "--ack-adapter=postgresql-pg-catalog", "--ack-source-freeze"));

        verify(adapter).preflight(eq(sourceConnection), any(DiscoveryRequest.class));
        verify(adapter).discover(eq(sourceConnection), any(DiscoveryRequest.class));
        verify(fingerprinter).fingerprintBound(targetConnection, mapping, Set.of("public"));
        verify(validator).validateTargetStandard(eq(mapping), eq(targetFingerprint), any());
        verify(executor).execute(
                eq(mapping), eq(MigrationMode.DRY_RUN), eq(sourceJdbc), isNull(), eq(readSessionPolicy), eq(true),
                eq(Map.of()), argThat(archives -> !archives.writesFiles()), eq(false), any(ReconciliationRun.class));
        verify(validator, never()).validateLiveTarget(any(), any());
        InOrder lifetime = inOrder(sourceEndpoint, executor);
        lifetime.verify(sourceEndpoint).jdbc();
        lifetime.verify(executor).execute(
                eq(mapping), eq(MigrationMode.DRY_RUN), eq(sourceJdbc), isNull(), eq(readSessionPolicy), eq(true),
                eq(Map.of()), argThat(archives -> !archives.writesFiles()), eq(false), any(ReconciliationRun.class));
        lifetime.verify(sourceEndpoint).close();
        try (var entries = Files.list(temp)) {
            Path evidence = entries.filter(path -> path.getFileName().toString().startsWith("plan.json.load-"))
                    .findFirst().orElseThrow();
            String json = Files.readString(evidence);
            assertThat(json).contains("\"status\":\"PASS\"", "\"mode\":\"DRY_RUN\"")
                    .doesNotContain("sentinel-target", "sentinel-source", "jdbc:");
        }
    }

    @Test
    void failedExecutionLeavesDurableFailureEvidenceWithoutExceptionPayload() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        given(executor.execute(eq(mapping), any(MigrationMode.class), eq(sourceJdbc),
                nullable(JdbcTemplate.class), eq(readSessionPolicy), anyBoolean(), any(), any(ArchiveRun.class),
                anyBoolean(), any(ReconciliationRun.class)))
                .willThrow(new IllegalStateException("sentinel-source-password"));
        assertThatThrownBy(() -> load(inventory, plan)).isInstanceOf(MigrationExecutionException.class);
        try (var entries = Files.list(temp)) {
            Path evidence = entries.filter(path -> path.getFileName().toString().startsWith("plan.json.load-"))
                    .findFirst().orElseThrow();
            assertThat(Files.readString(evidence)).contains("\"status\":\"FAILED\"")
                    .doesNotContain("sentinel-source-password", "jdbc:");
        }
    }

    @Test
    void failedVerificationGateNamesTheFirstNonPassingTableWithoutRowValues() throws Exception {
        // 행 변환 실패는 테이블·컬럼·행 순번으로 밝혀진다. 종전 gate 는 그것을 버렸다.
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        String note = "오류 1건 — 첫 오류: 행 변환 실패(legacy.legacy_user, column=user_id, row=7): "
                + "ROW_TRANSFORM_FAILED:CODEMAP_UNMAPPED — 이 chunk 는 기록하지 않고 적재를 멈췄습니다";
        given(verifier.verify(eq(mapping), any(), nullable(JdbcTemplate.class), any(ArchiveOutcome.class),
                any(ReconciliationRun.class))).willReturn(new MigrationReport(List.of(
                new MigrationReport.TableReport("legacy.passed", "public.passed", 1, 1, 0, 0, -1,
                        MigrationReport.Status.PASS, ""),
                new MigrationReport.TableReport("legacy.legacy_user", "public.tb_user_info", 7, 6, 0, 1, -1,
                        MigrationReport.Status.FAIL, note)), MigrationReport.Status.FAIL));

        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("migration verification이 PASS가 아니므로 load를 실패 처리합니다."
                        + " 첫 실패: legacy.legacy_user — " + note);
    }

    @Test
    void firstFailureIsEmptyForPassingReportsAndBoundedForLongNotes() {
        assertThat(MigrationWorkflowRunner.firstFailure(new MigrationReport(List.of(
                new MigrationReport.TableReport("a", "b", 1, 1, 1, 0, 1, MigrationReport.Status.PASS, "")),
                MigrationReport.Status.PASS))).isEmpty();
        String warned = MigrationWorkflowRunner.firstFailure(new MigrationReport(List.of(
                new MigrationReport.TableReport("a", "b", 2, 1, 1, 0, 1, MigrationReport.Status.WARN, "x".repeat(900))),
                MigrationReport.Status.WARN));
        assertThat(warned).startsWith(" 첫 실패: a — xxx").endsWith("…").hasSize(601);
    }

    @Test
    void legacyFlatCodemapStopsTheWorkflowBeforeAnySourceConnectionWithAMigrationMessage() throws Exception {
        Files.writeString(mappingPath, """
                tables: []
                codemaps:
                  user_status:
                    "1": "A"
                    default: "P"
                """);
        MigrationWorkflowRunner realLoaderRunner = new MigrationWorkflowRunner(
                new MappingLoader(), validator, executor, verifier, introspector,
                new SourceAdapterRegistry(List.of(adapter)), files, inventoryCodec, planCodec,
                planner, new WorkflowReviewLoader(), fingerprinter, sourceEndpoints, transformers);

        assertThatThrownBy(() -> realLoaderRunner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + temp.resolve("i.json"))))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageStartingWith("codemap 'user_status': codemap 의 옛 평면 형식")
                .hasMessageContainingAll("unmapped: fallback", "codemap 결과에는 transform 이 적용되지 않습니다");
        verify(sourceEndpoints, never()).open(any(), anyList(), nullable(String.class));
    }

    @Test
    void loadDryRunRequiresExactAdapterAndSourceFreezeBeforeLiveDiscovery() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);

        assertThatThrownBy(() -> loadWithoutApprovals(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("ack-adapter");
        verify(adapter, never()).discover(any(), any());

        assertThatThrownBy(() -> loadWithApprovals(
                inventory, plan, false, "postgresql-pg-catalog", MigrationMode.DRY_RUN))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("source-freeze");
        verify(adapter, never()).discover(any(), any());

        assertThatThrownBy(() -> loadWithApprovals(
                inventory, plan, true, "POSTGRESQL-PG-CATALOG", MigrationMode.DRY_RUN))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("exact");
        verify(adapter, never()).discover(any(), any());
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void loadFailsClosedWhenSelectedAdapterHasNoReadSessionPolicy() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        given(adapter.sourceReadSessionPolicy()).willReturn(
                SourceReadSessionPolicy.unsupported(
                        EvidenceLevel.EXPERIMENTAL, "generic snapshot is not defined"));
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);

        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("unsupported");

        verify(adapter, never()).discover(any(), any());
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void loadRejectsMappingSourceAndTargetDriftBeforeExecutor() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);

        MappingSpec changedRun = new MappingSpec(
                mapping.source(), mapping.target(), mapping.tables(), mapping.codemaps(),
                new RunContext("different-run", mapping.run().sourceNamespace()));
        given(loader.loadContent(any(String.class))).willReturn(changedRun);
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("mappingDigest");

        MappingSpec changedEndpoint = new MappingSpec(
                new DbConfig(
                        mapping.source().url(), mapping.source().username(), mapping.source().password(),
                        mapping.source().driver(), "different-source-endpoint"),
                mapping.target(), mapping.tables(), mapping.codemaps(), mapping.run());
        given(loader.loadContent(any(String.class))).willReturn(changedEndpoint);
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("source endpoint");

        MappingSpec changedMapping = new MappingSpec(
                mapping.source(), mapping.target(),
                List.of(new TableMapping(
                        "legacy.legacy_user", "public.tb_changed", null, "USER_ID", "user_id",
                        mapping.tables().getFirst().columns(), null)),
                mapping.codemaps(), mapping.run());
        given(loader.loadContent(any(String.class))).willReturn(changedMapping);
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("mappingDigest");

        given(loader.loadContent(any(String.class))).willReturn(mapping);
        CatalogSnapshot changedSource = snapshot(List.of(
                snapshot.objects().getFirst(), object(ObjectKind.TABLE, "unexpected_table")));
        given(adapter.discover(eq(sourceConnection), any(DiscoveryRequest.class))).willReturn(changedSource);
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("source inventory");

        given(adapter.discover(eq(sourceConnection), any(DiscoveryRequest.class))).willReturn(snapshot);
        given(fingerprinter.fingerprintBound(targetConnection, mapping, Set.of("public"))).willReturn(targetFingerprint("f"));
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("target schema");
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void loadRejectsDifferentDriverEvidenceBeforeConnectionOrExecutorAndStillClosesEndpoint()
            throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        given(sourceEndpoint.evidence()).willReturn(SourceDriverEvidence.isolated(
                "other.jdbc.Driver", List.of("f".repeat(64))));

        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("driver evidence");

        verify(sourceDataSource, never()).getConnection();
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
        verify(sourceEndpoint).close();
    }

    @Test
    void isolatedInProcessDriverNeedsExactEvidenceRiskAckAndCanNeverCommit() throws Exception {
        SourceDriverEvidence isolated = SourceDriverEvidence.isolated(
                "vendor.jdbc.Driver", List.of("a".repeat(64)));
        driverEvidence = isolated;
        given(sourceEndpoint.evidence()).willReturn(isolated);
        Path inventory = temp.resolve("isolated-inventory.json");
        Path plan = temp.resolve("isolated-plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);

        assertThatThrownBy(() -> loadWithDriverAck(
                inventory, plan, MigrationMode.DRY_RUN, null))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContainingAll("isolated source driver", "exact evidence digest ack");
        assertThatThrownBy(() -> loadWithDriverAck(
                inventory, plan, MigrationMode.DRY_RUN, "b".repeat(64)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContainingAll("isolated source driver", "exact evidence digest ack")
                .hasMessageNotContaining("b".repeat(64));

        assertThatCode(() -> loadWithDriverAck(
                inventory, plan, MigrationMode.DRY_RUN, isolated.aggregateDigest()))
                .doesNotThrowAnyException();

        assertThatThrownBy(() -> loadWithDriverAck(
                inventory, plan, MigrationMode.COMMIT, isolated.aggregateDigest()))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContainingAll("isolated", "commit");
    }

    @Test
    void loadRecomputesExecutionContractImmediatelyBeforeExecution() throws Exception {
        Path inventory = temp.resolve("contract-inventory.json");
        Path plan = temp.resolve("contract-plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        given(adapter.sourceReadSessionPolicy()).willReturn(
                SourceReadSessionPolicy.operatorFrozenReadCommitted(
                        EvidenceLevel.EXPERIMENTAL, "changed-policy"));

        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("execution contract");

        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void commitBlocksUnverifiedOrMissingExactAcknowledgementsAndAllowsExactExperimentalFreeze() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");

        given(adapter.identity()).willReturn(identity(EvidenceLevel.UNVERIFIED));
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        assertThatThrownBy(() -> loadCommit(inventory, plan, true, "postgresql-pg-catalog"))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("UNVERIFIED");

        given(adapter.identity()).willReturn(experimentalIdentity);
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        assertThatThrownBy(() -> loadCommit(inventory, plan, true, null))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("ack-adapter");
        assertThatThrownBy(() -> loadCommit(inventory, plan, false, "postgresql-pg-catalog"))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("source-freeze");
        assertThatThrownBy(() -> loadCommit(inventory, plan, true, "POSTGRESQL-PG-CATALOG"))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContaining("exact");

        // [ADR-0029 L3b] 값 한계 가드는 표준 검증과 같은 live 계약으로 정한 것을 그대로 실행기에 넘긴다.
        Map<String, Map<String, TargetValueGuard.Limit>> guards = Map.of("legacy.legacy_user",
                Map.of("user_nm", new TargetValueGuard.Limit(8L, null, null, null, true)));
        given(validator.rowGuards(eq(mapping), eq(targetFingerprint), any())).willReturn(guards);
        clearInvocations(executor);
        assertThatCode(() -> loadCommit(inventory, plan, true, "postgresql-pg-catalog"))
                .doesNotThrowAnyException();
        verify(validator).validateLiveTarget(mapping, targetJdbc);
        verify(executor).execute(
                eq(mapping), eq(MigrationMode.COMMIT), eq(sourceJdbc), eq(targetJdbc), eq(readSessionPolicy),
                eq(true), eq(guards), argThat(archives -> !archives.writesFiles()), eq(false),
                any(ReconciliationRun.class));
    }

    @Test
    void existingControlSchemaUpgradeNeedsExplicitAcknowledgementBeforeEvidenceOrExecution() throws Exception {
        Path inventory = temp.resolve("upgrade-inventory.json");
        Path plan = temp.resolve("upgrade-plan.json");
        given(adapter.identity()).willReturn(experimentalIdentity);
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        // [ADR-0029 L3c] V1 제어 스키마에 이력이 있는 대상 — 확인 없이는 증거도 남기지 않고 시작 전에 멈춘다. 확인한 실행은
        // 적재 뒤 버전을 다시 읽어 증거의 after 에 남긴다(막힌 시도·확인한 시도의 적용 전·적용 뒤 차례로 응답한다).
        given(schemaManager.inspect(targetJdbc)).willReturn(new MigrationSchemaManager.ControlSchemaStatus("1", true),
                new MigrationSchemaManager.ControlSchemaStatus("1", true),
                new MigrationSchemaManager.ControlSchemaStatus("2", false));

        assertThatThrownBy(() -> loadCommit(inventory, plan, true, "postgresql-pg-catalog"))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageContainingAll("--ack-control-schema-upgrade", "CONTROL_SCHEMA_UPGRADE_UNACKNOWLEDGED");
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
        try (var entries = Files.list(temp)) {
            assertThat(entries.map(path -> path.getFileName().toString()))
                    .noneMatch(name -> name.startsWith("upgrade-plan.json.load-"));
        }

        runner.run(args("--command=load", "--mapping=" + mappingPath, "--inventory=" + inventory,
                "--plan=" + plan, "--mode=commit", "--ack-adapter=postgresql-pg-catalog", "--ack-source-freeze",
                "--ack-control-schema-upgrade"));

        verify(executor).execute(eq(mapping), eq(MigrationMode.COMMIT), eq(sourceJdbc), eq(targetJdbc),
                eq(readSessionPolicy), eq(true), any(), any(ArchiveRun.class), eq(true), any(ReconciliationRun.class));
        try (var entries = Files.list(temp)) {
            Path evidence = entries.filter(path -> path.getFileName().toString().startsWith("upgrade-plan.json.load-"))
                    .findFirst().orElseThrow();
            assertThat(Files.readString(evidence)).contains("\"status\":\"PASS\"",
                    "\"controlSchema\":{\"before\":\"1\",\"after\":\"2\"}");
        }
        verify(schemaManager, times(3)).inspect(targetJdbc);
    }

    /** 처음 만드는 대상은 before 가 none 이고, 적재 뒤 버전을 읽지 못하면 원래 결과를 가리지 않고 after 를 unknown 으로 남긴다. */
    @Test
    void controlSchemaEvidenceRecordsNoneForAFreshTargetAndUnknownWhenTheVersionCannotBeReadAfterwards()
            throws Exception {
        Path inventory = temp.resolve("fresh-inventory.json");
        Path plan = temp.resolve("fresh-plan.json");
        given(adapter.identity()).willReturn(experimentalIdentity);
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);
        given(schemaManager.inspect(targetJdbc)).willReturn(new MigrationSchemaManager.ControlSchemaStatus(null, false))
                .willThrow(new IllegalStateException("sentinel-unreadable-control-schema"));

        loadCommit(inventory, plan, true, "postgresql-pg-catalog");

        ArgumentCaptor<ReconciliationRun> executed = ArgumentCaptor.forClass(ReconciliationRun.class);
        verify(executor).execute(eq(mapping), eq(MigrationMode.COMMIT), eq(sourceJdbc), eq(targetJdbc),
                eq(readSessionPolicy), eq(true), any(), any(ArchiveRun.class), eq(false), executed.capture());
        // [ADR-0029 L4 D2·D7] COMMIT 은 대상 질의를 넘긴다 — 없으면 verifier 가 참조·유일 인덱스·공통코드를 판정하지 못한다.
        assertThat(executed.getValue().queries()).as("COMMIT 은 대상 질의가 있다")
                .isInstanceOf(nuri.migration.postgres.PostgresReconciliationQueries.class);
        try (var entries = Files.list(temp)) {
            Path evidence = entries.filter(path -> path.getFileName().toString().startsWith("fresh-plan.json.load-"))
                    .findFirst().orElseThrow();
            assertThat(Files.readString(evidence)).contains("\"status\":\"PASS\"",
                            "\"controlSchema\":{\"before\":\"none\",\"after\":\"unknown\"}")
                    .doesNotContain("sentinel-unreadable-control-schema");
        }
    }

    @Test
    void aCommitWithArchivesOrIsolationNeedsASafeArchiveDirectoryBeforeAnyConnection() throws Exception {
        // [ADR-0029 L3e] 보관 선언·isolate 가 있는 COMMIT 은 --archive-dir 없이 시작하지 않는다 — 덤프·격리 키 없이 적재하지
        //   않는다. 디렉터리가 승인 산출물 옆이면 원시 값 덤프가 섞이므로 그것도 연결 전에 멈춘다.
        Path inventory = temp.resolve("archived-inventory.json");
        Path plan = temp.resolve("archived-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        MappingSpec archived = new MappingSpec(unbound.source(), unbound.target(), unbound.tables(), unbound.codemaps(),
                unbound.run(), mapping.ledger(), List.of(new MappingSpec.ArchiveDump("legacy_user_20311231",
                "legacy.legacy_user", null, List.of(), List.of("ETC1"), List.of("U7"), "2031-12-31")));
        stub(archived);
        writeApprovedArtifacts(inventory, plan, snapshot, archived);

        assertThatThrownBy(() -> loadCommit(inventory, plan, true, "postgresql-pg-catalog"))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("commit 에서 보관 선언(archives)이나 격리(isolate)가 있으면 --archive-dir 가 필요합니다 — 덤프·격리"
                        + " 키 없이 적재하지 않습니다.");
        assertThatThrownBy(() -> runner.run(args("--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan, "--mode=commit", "--ack-source-freeze",
                "--ack-adapter=postgresql-pg-catalog", "--archive-dir=" + temp.toRealPath())))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("보관 디렉터리는 mapping·plan·원장·inventory 파일이 있는 디렉터리나 그 아래에 둘 수 없습니다"
                        + " — 원시 값 덤프가 승인 산출물과 섞입니다");
        verify(sourceEndpoints, never()).open(any(), anyList(), nullable(String.class));
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());

        // 보관 선언 없이 isolate 만 있어도 격리 행의 키를 반출하므로 같은 게이트다.
        TableMapping user = unbound.tables().getFirst();
        MappingSpec isolatesOnly = new MappingSpec(unbound.source(), unbound.target(), List.of(new TableMapping(
                user.source(), user.target(), null, "USER_ID", "user_id", List.of(
                        new ColumnMapping("USER_ID", "user_id", null, null, null, null, null),
                        new ColumnMapping("END_YMD", "end_ymd", "ymd8", null, null, null, null, null, List.of(),
                                new MappingSpec.Isolate("U4", 3L, List.of("PLACEHOLDER_DATE")))), null)),
                unbound.codemaps(), unbound.run(), mapping.ledger(), List.of());
        stub(isolatesOnly);
        assertThatThrownBy(() -> loadCommit(inventory, plan, true, "postgresql-pg-catalog"))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("commit 에서 보관 선언(archives)이나 격리(isolate)가 있으면 --archive-dir 가 필요합니다 — 덤프·격리"
                        + " 키 없이 적재하지 않습니다.");
        verify(sourceEndpoints, never()).open(any(), anyList(), nullable(String.class));
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void everyPublishedDumpOrKeyFileIsWrittenIntoTheStartedEvidenceBeforeTheRunEnds() throws Exception {
        // [ADR-0029 L3e] 표의 파일을 최종 이름으로 옮길 때마다 STARTED 증거를 다시 쓴다 — 실행이 강제로 끝나 PASS·FAILED 를
        //   쓰지 못해도 옮긴 파일은 어떤 증거에 실린다.
        Path outside = outsideGitTempRoot();
        org.junit.jupiter.api.Assumptions.assumeTrue(outside != null, "Git 작업 트리 밖의 임시 디렉터리가 없습니다");
        Path dumps = Files.createTempDirectory(outside, "runner-evidence-").toRealPath();
        try {
            Path inventory = temp.resolve("inventory.json");
            Path plan = temp.resolve("plan.json");
            writeApprovedArtifacts(inventory, plan, snapshot, mapping);
            List<String> midRun = new java.util.ArrayList<>();
            given(executor.execute(eq(mapping), eq(MigrationMode.COMMIT), eq(sourceJdbc), eq(targetJdbc),
                    eq(readSessionPolicy), eq(true), any(), any(ArchiveRun.class), eq(false),
                    any(ReconciliationRun.class))).willAnswer(invocation -> {
                        ArchiveRun archives = invocation.getArgument(7);
                        try (ArchiveRun.TableArchive table = archives.mappedTable(mapping, mapping.tables().getFirst())) {
                            table.isolated(Map.of("user_id", "u1"), 1, List.of(
                                    new nuri.migration.isolate.RowIsolationPolicy.Match("U4", "user_id", "BLANK")));
                            table.complete(1);
                        }
                        try (java.util.stream.Stream<Path> files = Files.list(temp)) {
                            for (Path evidence : files.filter(path -> path.getFileName().toString()
                                    .startsWith("plan.json.load-")).toList()) {
                                midRun.add(Files.readString(evidence));
                            }
                        }
                        return List.of(new EtlExecutor.TableResult("legacy.legacy_user", "public.tb_user_info", 1, 1,
                                0, List.of()));
                    });

            runner.run(args("--command=load", "--mapping=" + mappingPath, "--inventory=" + inventory,
                    "--plan=" + plan, "--mode=commit", "--ack-source-freeze", "--ack-adapter=postgresql-pg-catalog",
                    "--archive-dir=" + dumps));

            String exported;
            try (java.util.stream.Stream<Path> files = Files.list(dumps)) {
                exported = files.map(path -> path.getFileName().toString()).filter(name -> name.startsWith("isolated-"))
                        .findFirst().orElseThrow();
            }
            assertThat(midRun).as("실행 중의 증거").singleElement().asString()
                    .contains("\"status\":\"STARTED\"", "\"isolatedKeyExports\":[{\"source\":\"legacy.legacy_user\","
                            + "\"file\":\"" + exported + "\"")
                    .doesNotContain(dumps.toString(), "u1");
        } finally {
            try (java.util.stream.Stream<Path> files = Files.list(dumps)) {
                for (Path file : files.toList()) {
                    Files.deleteIfExists(file);
                }
            }
            Files.deleteIfExists(dumps);
        }
    }

    @Test
    void anApprovedArchiveDirectoryOutsideTheInputsReachesTheExecutorAsAWritingRun() throws Exception {
        // [ADR-0029 L3e] 검사를 지난 디렉터리만 실행기에 쓰는 보관 실행으로 넘어가고, 검증도 그 결과를 받는다.
        Path outside = outsideGitTempRoot();
        org.junit.jupiter.api.Assumptions.assumeTrue(outside != null, "Git 작업 트리 밖의 임시 디렉터리가 없습니다");
        Path dumps = Files.createTempDirectory(outside, "runner-archive-").toRealPath();
        try {
            Path inventory = temp.resolve("inventory.json");
            Path plan = temp.resolve("plan.json");
            writeApprovedArtifacts(inventory, plan, snapshot, mapping);

            assertThatCode(() -> runner.run(args("--command=load", "--mapping=" + mappingPath,
                    "--inventory=" + inventory, "--plan=" + plan, "--mode=commit", "--ack-source-freeze",
                    "--ack-adapter=postgresql-pg-catalog", "--archive-dir=" + dumps)))
                    .doesNotThrowAnyException();
            verify(executor).execute(eq(mapping), eq(MigrationMode.COMMIT), eq(sourceJdbc), eq(targetJdbc),
                    eq(readSessionPolicy), eq(true), any(), argThat(ArchiveRun::writesFiles), eq(false),
                    any(ReconciliationRun.class));
            verify(verifier).verify(eq(mapping), any(), eq(targetJdbc), argThat(ArchiveOutcome::writesFiles),
                    any(ReconciliationRun.class));
        } finally {
            Files.deleteIfExists(dumps);
        }
    }

    /** Git 작업 트리 밖의 운영체제 임시 디렉터리. 없으면 null — Gradle 은 시험 임시 디렉터리를 저장소 안에 둘 수 있다. */
    private static Path outsideGitTempRoot() {
        for (String candidate : new String[] {System.getProperty("java.io.tmpdir"), System.getenv("TMPDIR"),
                System.getenv("TEMP"), System.getenv("TMP"), "/tmp"}) {
            if (candidate == null || candidate.isBlank()) {
                continue;
            }
            try {
                Path root = Path.of(candidate).toRealPath();
                boolean inGit = false;
                for (Path current = root; current != null; current = current.getParent()) {
                    inGit |= Files.exists(current.resolve(".git"));
                }
                if (Files.isDirectory(root) && !inGit) {
                    return root;
                }
            } catch (java.io.IOException | java.nio.file.InvalidPathException ignored) {
                // 다음 후보를 본다.
            }
        }
        return null;
    }

    @ParameterizedTest
    @ValueSource(strings = {"The server does not support SSL.", "서버가 SSL을 지원하지 않습니다."})
    void connectionFailureExposesOnlyTheFixedDiagnosticAndNeverItsCauseOrInventory(String message) throws Exception {
        Path inventory = temp.resolve("tls-refused-inventory.json");
        given(sourceDataSource.getConnection()).willThrow(new SQLException(
                message + " jdbc:private://sentinel-host/db sentinel-source-password",
                "08004", new IllegalStateException("sentinel-private-cause")));

        Throwable failure = catchThrowable(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + inventory)));

        assertThat(failure).isInstanceOf(MigrationExecutionException.class).hasNoCause()
                .hasMessage("discover 실패 — 상세정보는 보안상 제거되었습니다. MW_DIAGNOSTIC=DB_TLS_UNSUPPORTED");
        java.io.StringWriter trace = new java.io.StringWriter();
        failure.printStackTrace(new java.io.PrintWriter(trace));
        assertThat(trace.toString()).doesNotContain("sentinel-host", "sentinel-source-password", "sentinel-private-cause");
        assertThat(inventory).doesNotExist();
        verify(adapter, never()).discover(any(), any());
        verify(sourceEndpoint).close();
    }

    @Test
    void workflowFailureNeverLeaksJdbcUserPasswordPathOrUnsafeCause() throws Exception {
        Path inventory = temp.resolve("sentinel-private-path-inventory.json");
        given(adapter.preflight(eq(sourceConnection), any(DiscoveryRequest.class)))
                .willThrow(new SQLException(
                        "jdbc:postgresql://sentinel-host/db sentinel-source-user sentinel-source-password "
                                + mappingPath));

        Throwable failure = catchThrowable(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath, "--inventory=" + inventory)));

        assertThat(failure).isInstanceOf(MigrationExecutionException.class).hasNoCause();
        assertThat(failure.toString())
                .doesNotContain("jdbc:postgresql", "sentinel-host", "sentinel-source-user",
                        "sentinel-source-password", mappingPath.toString());
    }

    @Test
    void nonFatalErrorsAreSanitizedCauseFreeAfterEndpointClose() throws Exception {
        Path inventory = temp.resolve("nonfatal-inventory.json");
        given(adapter.preflight(eq(sourceConnection), any(DiscoveryRequest.class)))
                .willThrow(new LinkageError(
                        "jdbc:private://sentinel sentinel-source-user sentinel-source-password"));

        Throwable failure = catchThrowable(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath,
                "--inventory=" + inventory)));

        assertThat(failure).isInstanceOf(MigrationExecutionException.class).hasNoCause();
        assertThat(failure.toString()).doesNotContain(
                "jdbc:private", "sentinel-source-user", "sentinel-source-password");
        verify(sourceEndpoint).close();
    }

    @Test
    void assertionErrorsAreAlsoSanitizedAndJvmFatalErrorsAreRethrownAfterClose() throws Exception {
        Path inventory = temp.resolve("assertion-inventory.json");
        willThrow(new AssertionError("sentinel-private-assertion"))
                .given(adapter).preflight(eq(sourceConnection), any(DiscoveryRequest.class));

        Throwable assertion = catchThrowable(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath,
                "--inventory=" + inventory)));
        assertThat(assertion).isInstanceOf(MigrationExecutionException.class)
                .hasNoCause()
                .hasMessageNotContaining("sentinel-private-assertion");
        verify(sourceEndpoint).close();

        clearInvocations(sourceEndpoint);
        OutOfMemoryError fatal = new OutOfMemoryError("synthetic-fatal");
        willThrow(fatal).given(adapter)
                .preflight(eq(sourceConnection), any(DiscoveryRequest.class));
        assertThatThrownBy(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath,
                "--inventory=" + temp.resolve("fatal-inventory.json"))))
                .isSameAs(fatal);
        verify(sourceEndpoint).close();

        clearInvocations(sourceEndpoint);
        Throwable threadDeath = (Throwable) Class.forName("java.lang.ThreadDeath")
                .getDeclaredConstructor().newInstance();
        willThrow(threadDeath).given(adapter)
                .preflight(eq(sourceConnection), any(DiscoveryRequest.class));
        assertThatThrownBy(() -> runner.run(args(
                "--command=discover", "--mapping=" + mappingPath,
                "--inventory=" + temp.resolve("thread-death-inventory.json"))))
                .isSameAs(threadDeath);
        verify(sourceEndpoint).close();
    }

    @Test
    void ledgerBytesThatDifferFromTheDeclaredDigestStopThePlanBeforeAnyRowIsChecked() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("ledger-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        ledgerMapping(ledgerText("CONFIRMED", CONFIRMED_HISTORY));
        Files.writeString(temp.resolve("term-ledger.yml"), ledgerText("CONFIRMED", CONFIRMED_HISTORY) + "# edited");

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("용어 매핑 원장 digest 가 mapping 의 선언과 다릅니다.");
        assertThat(plan).doesNotExist();
    }

    @Test
    void anUnconfirmedRowOrADeprecatedLiveTermStopsThePlanAndNamesTheRow() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("ledger-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));

        ledgerMapping(ledgerText("PROPOSED", "[]"));
        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("용어 매핑 원장 검증 실패로 중단했습니다: legacy.legacy_user.USER_ID: 원장 행 L1 이"
                        + " 확정되지 않았습니다(PROPOSED)");

        ledgerMapping(ledgerText("CONFIRMED", CONFIRMED_HISTORY));
        liveTerm("Y");
        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("용어 매핑 원장 검증 실패로 중단했습니다: L1: 표준 용어 USER_ID 는 폐기됐습니다");
        assertThat(plan).doesNotExist();
    }

    @Test
    void aConfirmedLedgerIsBoundIntoTheMappingDigestOfThePlan() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("ledger-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        MappingSpec bound = ledgerMapping(ledgerText("CONFIRMED", CONFIRMED_HISTORY));

        runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan));

        MigrationPlan written = planCodec.read(files.readUtf8(plan));
        assertThat(written.mappingDigest()).isEqualTo(MappingSpecDigester.sha256(bound))
                .isNotEqualTo(MappingSpecDigester.sha256(unbound));
        verify(targetConnection, org.mockito.Mockito.atLeastOnce()).setReadOnly(true);
    }

    /**
     * [ADR-0029 L4 D7] 쓰기 검증 공통코드 컬럼을 codemap 없이 채우는 mapping 은 plan 이 원장 검증과 같은 읽기 전용
     * 연결에서 그룹을 읽어 멈춘다. 그룹 읽기 오류는 SQLSTATE 만 밝힌다.
     */
    @Test
    void aValidatedCodeColumnWithoutACodemapStopsThePlanAtTheCodeGate() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("code-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        MappingSpec approval = new MappingSpec(unbound.source(), unbound.target(), List.of(new TableMapping(
                "legacy.legacy_user", "public.tb_ifml_atrz_info", null, "USER_ID", "task_se_cd",
                List.of(new ColumnMapping("USER_ID", "task_se_cd", null, null, null, null, null)), null)),
                Map.of(), unbound.run());
        MappingSpec bound = bind(approval, LedgerFixtures.nonStandard(List.of(LedgerFixtures.row(
                "legacy.legacy_user", "USER_ID", "public.tb_ifml_atrz_info", "task_se_cd"))));
        stub(bound);
        List<String> reads = new java.util.ArrayList<>();
        runner.codeGroupReaderForTesting((connection, schema, groups) -> {
            reads.add(schema + groups);
            return Map.of("COM075", new nuri.migration.validate.CodeGroupState(true, Set.of("A01"), Set.of()));
        });

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessageStartingWith("용어 매핑 원장 검증 실패로 중단했습니다:")
                .hasMessageContaining("public.tb_ifml_atrz_info.task_se_cd: 쓰기 검증하는 공통코드 컬럼(COM075)은"
                        + " codemap(미매핑 그대로 쓰기 아님)이나 상수로 채웁니다(VALIDATE_BINDING_CODEMAP_REQUIRED)");
        assertThat(plan).doesNotExist();
        assertThat(reads).containsExactly("public[COM075]");

        runner.codeGroupReaderForTesting((connection, schema, groups) -> {
            throw new SQLException("permission denied for table tb_com_cd sentinel-value", "42501");
        });
        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("공통코드 표를 읽지 못했습니다(SQLSTATE=42501) — 이관 역할에 tb_com_cd·tb_com_dtl_cd SELECT 가"
                        + " 필요합니다");
        assertThat(plan).doesNotExist();
    }

    /** [ADR-0029 L4 D2·D7] load 는 실행기와 verifier 에 같은 활성 대사를 넘긴다. dry-run 은 대상 질의가 없다. */
    @Test
    void loadHandsTheSameActiveReconciliationToTheExecutorAndTheVerifier() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("plan.json");
        writeApprovedArtifacts(inventory, plan, snapshot, mapping);

        load(inventory, plan);

        ArgumentCaptor<ReconciliationRun> executed = ArgumentCaptor.forClass(ReconciliationRun.class);
        ArgumentCaptor<ReconciliationRun> verified = ArgumentCaptor.forClass(ReconciliationRun.class);
        verify(executor).execute(eq(mapping), eq(MigrationMode.DRY_RUN), eq(sourceJdbc), isNull(),
                eq(readSessionPolicy), eq(true), eq(Map.of()), any(ArchiveRun.class), eq(false), executed.capture());
        verify(verifier).verify(eq(mapping), any(), isNull(), any(ArchiveOutcome.class), verified.capture());
        assertThat(verified.getValue()).isSameAs(executed.getValue());
        assertThat(executed.getValue().active()).isTrue();
        assertThat(executed.getValue().queries()).as("dry-run 은 대상 질의가 없다").isNull();
        assertThat(executed.getValue().plan().mapping("legacy.legacy_user").target())
                .isEqualTo("public.tb_user_info");
    }

    @Test
    void aMappingWithoutALedgerStopsThePlanAndTheLoadAtTheGate() throws Exception {
        Path inventory = temp.resolve("unbound-inventory.json");
        Path plan = temp.resolve("unbound-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        stub(unbound);

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("mapping 은 용어 매핑 원장을 선언해야 합니다 — mapping-generate 로 만드세요");
        assertThat(plan).doesNotExist();

        // 원장 없이 승인된 plan 이 있어도 load 는 쓰기 전에 멈춘다.
        writeApprovedArtifacts(inventory, plan, snapshot, unbound);
        assertThatThrownBy(() -> load(inventory, plan))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("mapping 은 용어 매핑 원장을 선언해야 합니다 — mapping-generate 로 만드세요");
        verify(executor, never()).execute(any(), any(), any(), any(), any(), anyBoolean(), any(), any(), anyBoolean(), any());
    }

    @Test
    void aLedgerPathThatLeavesTheMappingDirectoryStopsThePlan() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("escape-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        Path nested = Files.createDirectory(temp.resolve("nested"));
        Path nestedMapping = nested.resolve("mapping.yml");
        Files.writeString(nestedMapping, "tables: []");
        // 같은 바이트의 원장이 mapping 디렉터리 위에 있다 — 경로 검사가 없으면 plan 이 그대로 지나간다.
        String text = ledgerText("CONFIRMED", CONFIRMED_HISTORY);
        MappingSpec escaping = new MappingSpec(unbound.source(), unbound.target(), unbound.tables(),
                unbound.codemaps(), unbound.run(), new MappingSpec.LedgerBinding("../term-ledger.yml",
                LedgerFixtures.sha256(text)));
        stub(escaping);

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + nestedMapping, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("용어 매핑 원장은 mapping 과 같은 디렉터리나 그 아래에 있어야 합니다.");
        assertThat(plan).doesNotExist();
    }

    @Test
    void aCodemapTheLedgerNamesMustBeDefinedInTheMapping() throws Exception {
        Path inventory = temp.resolve("inventory.json");
        Path plan = temp.resolve("codemap-plan.json");
        files.writeAtomic(inventory, inventoryArtifact(snapshot));
        TableMapping coded = new TableMapping(
                "legacy.legacy_user", "public.tb_user_info", null, "USER_ID", "user_id",
                List.of(new ColumnMapping("USER_ID", "user_id", null, null, "user_code", null, null)), null);
        String text = ledgerText("CONFIRMED", CONFIRMED_HISTORY).replace("    load: {}\n",
                "    load: {codemap: user_code}\n");
        MappingSpec bound = bind(new MappingSpec(unbound.source(), unbound.target(), List.of(coded), Map.of(),
                unbound.run()), text);
        stub(bound);

        assertThatThrownBy(() -> runner.run(args(
                "--command=plan", "--mapping=" + mappingPath, "--inventory=" + inventory, "--plan=" + plan)))
                .isInstanceOf(MigrationExecutionException.class)
                .hasMessage("용어 매핑 원장 검증 실패로 중단했습니다: L1: load.codemap 이 mapping 의 codemaps 에 없습니다");
        assertThat(plan).doesNotExist();
    }

    private static final String CONFIRMED_HISTORY = "[{to: REVIEWED, by: 검토자, at: \"2026-10-01\"},"
            + " {to: CONFIRMED, by: 업무담당, at: \"2026-10-02\"}]";

    private static String ledgerText(String status, String history) {
        return "schemaVersion: 2\n"
                + "entries:\n"
                + "  - id: L1\n"
                + "    source: {table: legacy.legacy_user, column: USER_ID}\n"
                + "    target: {table: public.tb_user_info, column: user_id}\n"
                + "    term: {name: 사용자ID, engAbbr: USER_ID, domain: ID V20}\n"
                + "    grade: EXACT\n"
                + "    status: " + status + "\n"
                + "    load: {}\n"
                + "    conformance: {rate: 100}\n"
                + "    history: " + history + "\n";
    }

    /** 원장을 mapping 디렉터리에 쓰고 그 원장을 선언한 mapping 을 돌려준다. */
    private MappingSpec bind(MappingSpec base, String ledgerText) throws Exception {
        Files.writeString(temp.resolve(LedgerFixtures.FILE), ledgerText, java.nio.charset.StandardCharsets.UTF_8);
        return new MappingSpec(base.source(), base.target(), base.tables(), base.codemaps(), base.run(),
                new MappingSpec.LedgerBinding(LedgerFixtures.FILE, LedgerFixtures.sha256(ledgerText)));
    }

    /** 원장을 선언한 mapping 을 로더가 돌려주게 하고, 그 mapping 에 대한 검증 대역을 맞춘다. */
    private MappingSpec ledgerMapping(String ledgerText) throws Exception {
        MappingSpec bound = bind(unbound, ledgerText);
        stub(bound);
        return bound;
    }

    /** 로더가 이 mapping 을 돌려주게 하고 정적·표준 검증과 대상 fingerprint 대역을 맞춘다. */
    private void stub(MappingSpec spec) throws SQLException {
        given(loader.loadContent(any(String.class))).willReturn(spec);
        given(validator.validate(spec)).willReturn(pass());
        given(validator.validateLiveSource(spec, sourceJdbc)).willReturn(pass());
        given(validator.validateLiveTarget(spec, targetJdbc)).willReturn(pass());
        given(validator.validateTargetStandard(eq(spec), any(), any())).willReturn(pass());
        given(fingerprinter.fingerprintBound(targetConnection, spec, Set.of("public"))).willReturn(targetFingerprint);
        given(executor.execute(eq(spec), any(MigrationMode.class), eq(sourceJdbc),
                nullable(JdbcTemplate.class), eq(readSessionPolicy), anyBoolean(), any(), any(ArchiveRun.class),
                anyBoolean(), any(ReconciliationRun.class))).willReturn(List.of(
                new EtlExecutor.TableResult("legacy.legacy_user", "public.tb_user_info", 1, 1, 0, List.of())));
    }

    /**
     * live 메타 대조 질의(확장 컬럼 확인 → 용어 조회)의 대역. 질의마다 새 결과를 돌려주므로 plan·load 를 이어 돌려도
     * 같다. 용어 조회는 USER_ID 한 행(폐기 여부 {@code deprecated})이다.
     */
    private void liveTerm(String deprecated) throws Exception {
        liveTermRow = List.of("USER_ID", "사용자ID", "ID V20", deprecated);
        given(targetConnection.createArrayOf(eq("text"), any())).willReturn(mock(java.sql.Array.class));
        given(targetConnection.prepareStatement(org.mockito.ArgumentMatchers.anyString())).willAnswer(invocation -> {
            String sql = invocation.getArgument(0);
            java.sql.PreparedStatement statement = mock(java.sql.PreparedStatement.class);
            java.sql.ResultSet rows = mock(java.sql.ResultSet.class);
            given(statement.executeQuery()).willReturn(rows);
            if (sql.contains("information_schema.columns")) {
                given(rows.next()).willReturn(true);
                given(rows.getInt(1)).willReturn(2);
            } else {
                List<String> row = liveTermRow;
                given(rows.next()).willReturn(true, false);
                for (int index = 0; index < row.size(); index++) {
                    given(rows.getString(index + 1)).willReturn(row.get(index));
                }
            }
            return statement;
        });
    }

    private void load(Path inventory, Path plan) {
        loadWithApprovals(
                inventory, plan, true, "postgresql-pg-catalog", MigrationMode.DRY_RUN);
    }

    private void loadWithoutApprovals(Path inventory, Path plan) {
        runner.run(args(
                "--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan));
    }

    private void loadWithApprovals(
            Path inventory,
            Path plan,
            boolean freeze,
            String acknowledgement,
            MigrationMode mode
    ) {
        java.util.ArrayList<String> values = new java.util.ArrayList<>(List.of(
                "--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan,
                "--mode=" + (mode == MigrationMode.COMMIT ? "commit" : "dry-run")));
        if (freeze) {
            values.add("--ack-source-freeze");
        }
        if (acknowledgement != null) {
            values.add("--ack-adapter=" + acknowledgement);
        }
        runner.run(args(values.toArray(String[]::new)));
    }

    private void loadCommit(Path inventory, Path plan, boolean freeze, String acknowledgement) {
        loadWithApprovals(inventory, plan, freeze, acknowledgement, MigrationMode.COMMIT);
    }

    private void loadWithDriverAck(
            Path inventory,
            Path plan,
            MigrationMode mode,
            String driverAcknowledgement
    ) {
        java.util.ArrayList<String> values = new java.util.ArrayList<>(List.of(
                "--command=load", "--mapping=" + mappingPath,
                "--inventory=" + inventory, "--plan=" + plan,
                "--mode=" + (mode == MigrationMode.COMMIT ? "commit" : "dry-run"),
                "--ack-adapter=postgresql-pg-catalog", "--ack-source-freeze"));
        if (driverAcknowledgement != null) {
            values.add("--ack-source-driver=" + driverAcknowledgement);
        }
        runner.run(args(values.toArray(String[]::new)));
    }

    private void writeApprovedArtifacts(
            Path inventory,
            Path plan,
            CatalogSnapshot sourceSnapshot,
            MappingSpec spec
    ) {
        String inventoryArtifact = inventoryArtifact(sourceSnapshot, spec.source());
        files.writeAtomic(inventory, inventoryArtifact);
        String sourceInventoryDigest = inventoryCodec.readEnvelope(inventoryArtifact).semanticDigest();
        java.util.LinkedHashMap<String, DispositionDecision> decisions = new java.util.LinkedHashMap<>();
        sourceSnapshot.objects().stream()
                .filter(object -> object.kind() == ObjectKind.COLUMN)
                .forEach(column -> decisions.put(
                        column.stableId(),
                        new DispositionDecision(
                                ObjectDisposition.TARGET_OWNED,
                                "public.tb_user_info.user_id",
                                true,
                                "approved mapped column target ownership")));
        MigrationPlan migrationPlan = planner.plan(
                sourceSnapshot, spec, decisions, targetFingerprint.digest(), sourceInventoryDigest,
                executionContractDigest(spec));
        assertThat(migrationPlan.commitReady()).isTrue();
        files.writeAtomic(plan, planCodec.write(migrationPlan));
    }

    private static AdapterIdentity identity(EvidenceLevel evidence) {
        return new AdapterIdentity(
                "postgresql-pg-catalog", DatabaseFamily.POSTGRESQL, "PostgreSQL",
                Set.of("PostgreSQL"), "exact test evidence", evidence);
    }

    private static AdapterPreflight preflight(
            AdapterIdentity identity,
            List<PreflightFinding> findings
    ) {
        return new AdapterPreflight(
                identity,
                new CatalogSnapshot.DatabaseInfo("PostgreSQL", "17", "driver", "1"),
                true,
                true,
                findings);
    }

    private static CatalogSnapshot snapshot(List<CatalogObject> objects) {
        return new CatalogSnapshot(
                CatalogSnapshot.CURRENT_SCHEMA_VERSION,
                Instant.parse("2026-08-30T00:00:00Z"),
                new CatalogSnapshot.DatabaseInfo("PostgreSQL", "17", "driver", "1"),
                new CatalogSnapshot.EnvironmentInfo("db", "legacy", "UTF-8", "C", "UTC"),
                SnapshotCapability.unknown(), objects, List.of());
    }

    private static CatalogObject object(ObjectKind kind, String name) {
        return new CatalogObject(
                kind, "db", "legacy", name, false, null, null, List.of(), Map.of());
    }

    private static CatalogObject columnObject(String table, String column, int jdbcType) {
        return new CatalogObject(
                ObjectKind.COLUMN,
                "db",
                "legacy",
                table + "." + column,
                false,
                null,
                null,
                List.of(new ObjectReference(ObjectKind.TABLE, "db", "legacy", table)),
                Map.of(
                        "parentTable", table,
                        "originalName", column,
                        "jdbcType", Integer.toString(jdbcType)));
    }

    private static TargetSchemaFingerprint targetFingerprint(String digestSeed) {
        TargetSchemaFingerprint generated = TargetSchemaFingerprint.create(
                "PostgreSQL", "17",
                List.of(new TargetSchemaFingerprint.TableMetadata(
                        "db", "public", "tb_user_info", "TABLE",
                        List.of(new TargetSchemaFingerprint.ColumnMetadata(
                                "user_id", Types.VARCHAR, "varchar", 40, 0,
                                DatabaseMetaData.columnNoNulls, null, 1, false, false)),
                        new TargetSchemaFingerprint.PrimaryKeyMetadata(
                                "pk_tb_user_info",
                                List.of(new TargetSchemaFingerprint.PrimaryKeyColumn((short) 1, "user_id"))))));
        if ("e".equals(digestSeed)) {
            return generated;
        }
        return new TargetSchemaFingerprint(
                generated.schemaVersion(), generated.databaseProduct(), generated.databaseVersion(),
                digestSeed.repeat(64), generated.tables());
    }

    private static String reviewYaml(
            String inventoryDigest,
            String targetDigest,
            String mappingDigest,
            String executionContractDigest,
            String objectId
    ) {
        return """
                schemaVersion: 2
                sourceInventoryDigest: %s
                targetSchemaDigest: %s
                mappingDigest: %s
                executionContractDigest: %s
                decisions:
                  "%s":
                    disposition: EXPORT_ONLY
                    reviewed: true
                    rationale: reviewed export-only object
                """.formatted(
                inventoryDigest, targetDigest, mappingDigest, executionContractDigest, objectId);
    }

    private String executionContractDigest(MappingSpec spec) {
        return MigrationExecutionContract.capture(spec, adapter, transformers).digest();
    }

    private String inventoryArtifact(CatalogSnapshot sourceSnapshot) {
        return inventoryArtifact(sourceSnapshot, mapping.source());
    }

    private String inventoryArtifact(CatalogSnapshot sourceSnapshot, DbConfig sourceEndpoint) {
        return inventoryCodec.write(
                sourceSnapshot, driverEvidence, scopeFor(DiscoveryRequest.allUserObjects()),
                sourceEndpoint);
    }

    private String inventoryDigest(CatalogSnapshot sourceSnapshot) {
        return inventoryCodec.readEnvelope(inventoryArtifact(sourceSnapshot)).semanticDigest();
    }

    private static DiscoveryScope scopeFor(DiscoveryRequest request) {
        return DiscoveryScope.capture(
                "postgresql-pg-catalog", request, Set.of(), Set.of());
    }

    private static ValidationResult pass() {
        return new ValidationResult(List.of(), List.of());
    }

    private static DefaultApplicationArguments args(String... values) {
        return new DefaultApplicationArguments(values);
    }
}
