package nuri.migration.etl;

import nuri.migration.adapter.EvidenceLevel;
import nuri.migration.adapter.SourceReadSessionPolicy;
import nuri.migration.archive.ArchiveRun;
import nuri.migration.archive.ArchiveRun.DumpOnlyRead;
import nuri.migration.archive.ArchiveRun.TableArchive;
import nuri.migration.archive.ArchiveWriteException;
import nuri.migration.domain.DomainViolation;
import nuri.migration.domain.TargetValueGuard;
import nuri.migration.etl.EtlChunkWriter.PreparedRow;
import nuri.migration.etl.EtlChunkWriter.WriteOutcome;
import nuri.migration.etl.EtlRowTransformer.NullifyTally;
import nuri.migration.etl.EtlRowTransformer.WritePlan;
import nuri.migration.identity.JdbcTypedValueCodec;
import nuri.migration.identity.TypedKeyTuple;
import nuri.migration.isolate.IsolationTally;
import nuri.migration.isolate.RowIsolationPolicy;
import nuri.migration.keymap.KeyMapRegistry;
import nuri.migration.keymap.KeyMapRegistry.Checkpoint;
import nuri.migration.lookup.LookupMisses;
import nuri.migration.lookup.LookupRules;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.CompositeForeignKey;
import nuri.migration.model.MappingSpec.RunContext;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.protect.ColumnProtector;
import nuri.migration.schema.MigrationSchemaManager;
import nuri.migration.source.SourceIntrospector;
import nuri.migration.state.KeyDiagnostics;
import nuri.migration.state.MigrationScratchIndex;
import nuri.migration.state.MigrationStateStore;
import nuri.migration.state.MigrationStateStore.CheckpointEntry;
import nuri.migration.transform.TransformerRegistry;
import nuri.migration.verify.ReconciliationRun;
import nuri.migration.verify.ReconciliationRun.MappingTally;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.sql.DataSource;
import java.math.BigInteger;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * ETL 실행기 — FK 위상정렬 → 스트리밍(keyset-fetch) 소스 조회 → 컬럼 매핑/코드맵/변환/타입강제/키맵 재작성 →
 * 배치·트랜잭션 타깃 적재의 전체 수명주기를 조율한다.
 *
 * <p>원천 읽기({@link EtlSourceReader}), 행 변환/정제/격리({@link EtlRowTransformer}),
 * 대상 청크 쓰기({@link EtlChunkWriter}), 사전 계약 검증({@link EtlContractSupport}),
 * 원천 SQL/조회 조인({@link EtlSourceQuerySupport}) 협력 객체로 책임을 나눈다.
 */
@Component
public class EtlExecutor {

    /** 스트리밍 fetch/배치 청크 크기. */
    private static final int CHUNK = 500;
    /** 정렬 키가 NULL 인 행이 있다 — keyset 이 다시 읽지 못하므로 읽기 전에 멈춘다. */
    static final String ORDER_KEY_NULL = "ORDER_KEY_NULL";

    private final SourceIntrospector introspector;
    private final TransformerRegistry transformers;
    private final JdbcTypedValueCodec identityCodec = new JdbcTypedValueCodec();
    /** 보호 컬럼 암호화 키를 주는 환경. 키는 이 경계로만 들어오고 어디에도 기록하지 않는다. */
    private final Function<String, String> environment;
    private final Supplier<KeysetSeenIdentities> seenIdentitiesSupplier;
    private final EtlRowTransformer rowTransformer;
    private final EtlChunkWriter chunkWriter;
    private final EtlSourceReader sourceReader;

    @Autowired
    public EtlExecutor(SourceIntrospector introspector, TransformerRegistry transformers) {
        this(introspector, transformers, System::getenv, KeysetSeenIdentities::new);
    }

    /** 시험과 승인된 secret provider adapter 가 같은 키 경계를 쓴다. */
    public EtlExecutor(SourceIntrospector introspector, TransformerRegistry transformers,
                       Function<String, String> environment) {
        this(introspector, transformers, environment, KeysetSeenIdentities::new);
    }

    EtlExecutor(SourceIntrospector introspector, TransformerRegistry transformers,
                Function<String, String> environment,
                Supplier<KeysetSeenIdentities> seenIdentitiesSupplier) {
        this.introspector = introspector;
        this.transformers = transformers;
        this.environment = Objects.requireNonNull(environment, "environment");
        this.seenIdentitiesSupplier = Objects.requireNonNull(seenIdentitiesSupplier, "seenIdentitiesSupplier");
        this.rowTransformer = new EtlRowTransformer(this.transformers, this.identityCodec);
        this.chunkWriter = new EtlChunkWriter(this.rowTransformer, this.identityCodec);
        this.sourceReader = new EtlSourceReader(CHUNK, this.seenIdentitiesSupplier, this.rowTransformer);
    }

    /**
     * 테이블별 적재 결과. {@code sequenceResets} 는 원본 키를 쓴 컬럼의 시퀀스 재설정 기록이다 —
     * 이름과 결과만 담고 키 값은 담지 않는다. {@code nullified} 는 대상 컬럼마다 {@code nullify} 로 NULL 이 된 행 수다
     * (ADR-0029 L3a-1) — 실행마다 표 전체를 다시 읽으므로 표 전체의 수이고, 값은 담지 않는다. {@code mappingId} 는 한
     * 소스를 나눈 매핑의 id 다(ADR-0029 L3c) — 기본 매핑은 null 이다. {@code lookupMisses} 는 {@code at_most_one} 조회
     * 별칭마다 짝이 없어 NULL 을 넣은 행 수다(ADR-0029 L3d) — {@code nullified} 와 같은 범위의 수다. {@code isolated} 는
     * 원장이 승인한 위반으로만 실패해 적재하지 않은 행 수, {@code isolations} 는 (원장 행, 컬럼, 위반)마다의 행 수와 모든 행
     * 순번이다(ADR-0029 L3b) — 값·키는 담지 않는다. 끝까지 적재한 실행에서 {@code read == transformed + isolated} 다.
     */
    public record TableResult(String sourceTable, String targetTable,
                              long read, long transformed, long written, List<String> errors,
                              List<TargetSequenceSynchronizer.SequenceReset> sequenceResets,
                              Map<String, Long> nullified, String mappingId, Map<String, Long> lookupMisses,
                              long isolated, List<IsolationTally.Isolation> isolations) {

        public TableResult {
            sequenceResets = sequenceResets == null ? List.of() : List.copyOf(sequenceResets);
            nullified = nullified == null ? Map.of() : Collections.unmodifiableMap(new LinkedHashMap<>(nullified));
            mappingId = mappingId == null || mappingId.isEmpty() ? null : mappingId;
            lookupMisses = lookupMisses == null ? Map.of()
                    : Collections.unmodifiableMap(new LinkedHashMap<>(lookupMisses));
            isolations = isolations == null ? List.of() : List.copyOf(isolations);
        }

        /** 승인 행 격리 도입 전 생성자 호환 — 격리한 행이 없다. */
        public TableResult(String sourceTable, String targetTable,
                           long read, long transformed, long written, List<String> errors,
                           List<TargetSequenceSynchronizer.SequenceReset> sequenceResets,
                           Map<String, Long> nullified, String mappingId, Map<String, Long> lookupMisses) {
            this(sourceTable, targetTable, read, transformed, written, errors, sequenceResets, nullified, mappingId,
                    lookupMisses, 0L, List.of());
        }

        /** 매핑 id·조회 조인 도입 전 생성자 호환 — 기본 매핑이고 조회하지 않았다. */
        public TableResult(String sourceTable, String targetTable,
                           long read, long transformed, long written, List<String> errors,
                           List<TargetSequenceSynchronizer.SequenceReset> sequenceResets,
                           Map<String, Long> nullified, long isolated, List<IsolationTally.Isolation> isolations) {
            this(sourceTable, targetTable, read, transformed, written, errors, sequenceResets, nullified, null,
                    Map.of(), isolated, isolations);
        }

        /** 조회 조인 도입 전 생성자 호환 — 조회하지 않은 매핑이다. */
        public TableResult(String sourceTable, String targetTable,
                           long read, long transformed, long written, List<String> errors,
                           List<TargetSequenceSynchronizer.SequenceReset> sequenceResets,
                           Map<String, Long> nullified, String mappingId) {
            this(sourceTable, targetTable, read, transformed, written, errors, sequenceResets, nullified, mappingId,
                    Map.of());
        }

        /** 매핑 id·승인 행 격리 도입 전 생성자 호환 — 기본 매핑이다. */
        public TableResult(String sourceTable, String targetTable,
                           long read, long transformed, long written, List<String> errors,
                           List<TargetSequenceSynchronizer.SequenceReset> sequenceResets,
                           Map<String, Long> nullified) {
            this(sourceTable, targetTable, read, transformed, written, errors, sequenceResets, nullified, null);
        }

        /** 시퀀스 재설정 기록 도입 전 생성자 호환. */
        public TableResult(String sourceTable, String targetTable,
                           long read, long transformed, long written, List<String> errors) {
            this(sourceTable, targetTable, read, transformed, written, errors, List.of(), Map.of());
        }

        /** nullify 집계 도입 전 생성자 호환. */
        public TableResult(String sourceTable, String targetTable,
                           long read, long transformed, long written, List<String> errors,
                           List<TargetSequenceSynchronizer.SequenceReset> sequenceResets) {
            this(sourceTable, targetTable, read, transformed, written, errors, sequenceResets, Map.of());
        }
    }

    public List<TableResult> execute(MappingSpec spec, MigrationMode mode) {
        if (spec == null) {
            throw new IllegalArgumentException("mapping spec이 없습니다.");
        }
        JdbcTemplate sourceJt = spec.source() == null ? null : introspector.jdbc(spec.source());
        JdbcTemplate targetJt = spec.target() == null ? null : introspector.jdbc(spec.target());
        return execute(spec, mode, sourceJt, targetJt);
    }

    /** workflow가 소유하는 source endpoint를 재생성하지 않고 그대로 사용하는 실행 경계. */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt
    ) {
        return execute(
                spec,
                mode,
                sourceJt,
                targetJt,
                SourceReadSessionPolicy.repeatableRead(
                        EvidenceLevel.UNVERIFIED,
                        "legacy execute overload compatibility"),
                true);
    }

    /** adapter가 승인한 정책으로 load 전체를 하나의 source read transaction에 고정한다. */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt,
            SourceReadSessionPolicy sourceReadPolicy,
            boolean sourceFreezeAcknowledged
    ) {
        return execute(spec, mode, sourceJt, targetJt, sourceReadPolicy, sourceFreezeAcknowledged, Map.of());
    }

    /**
     * {@code controlSchemaUpgradeAcknowledged}(ADR-0029 L3c)가 있어야 이미 있는 제어 스키마를 이 도구의 버전으로 올린다.
     * 없는데 올려야 하면 COMMIT 은 행을 읽거나 쓰기 전에 멈춘다. 처음 만드는 대상은 확인이 필요 없다.
     */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt,
            SourceReadSessionPolicy sourceReadPolicy,
            boolean sourceFreezeAcknowledged,
            boolean controlSchemaUpgradeAcknowledged
    ) {
        return execute(spec, mode, sourceJt, targetJt, sourceReadPolicy, sourceFreezeAcknowledged, Map.of(),
                ArchiveRun.counting(), controlSchemaUpgradeAcknowledged);
    }

    /**
     * 승인 workflow 의 실행 경계. {@code rowGuards} 는 매핑마다(키: 매핑 라벨 — 기본 매핑은 소스 표 이름, 나눈 매핑은
     * {@code source#id}) 값 한계 가드를 받는 대상 컬럼과 그 한계다(ADR-0029 L3b·L3c) — 승인 workflow 가 live 대상 계약으로
     * 정한다({@code MappingValidator#rowGuards}). isolate 를 선언한 컬럼에 가드가 없으면 연결을 열기 전에 멈춘다.
     */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt,
            SourceReadSessionPolicy sourceReadPolicy,
            boolean sourceFreezeAcknowledged,
            Map<String, Map<String, TargetValueGuard.Limit>> rowGuards
    ) {
        return execute(spec, mode, sourceJt, targetJt, sourceReadPolicy, sourceFreezeAcknowledged, rowGuards,
                ArchiveRun.counting());
    }

    /**
     * 승인 workflow 의 실행 경계(ADR-0029 L3e). {@code archives} 는 보관 덤프·격리 키 반출을 받는다 — COMMIT 은 load 가 검사한
     * 보관 디렉터리에 쓰는 {@link ArchiveRun#writing}, dry-run 은 세기만 하는 {@link ArchiveRun#counting} 이다. COMMIT 에 보관
     * 선언이나 isolate 가 있는데 파일을 쓰지 않는 {@code archives} 면 연결을 열기 전에 멈춘다. 결과는
     * {@link ArchiveRun#outcome()} 으로 읽는다.
     */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt,
            SourceReadSessionPolicy sourceReadPolicy,
            boolean sourceFreezeAcknowledged,
            Map<String, Map<String, TargetValueGuard.Limit>> rowGuards,
            ArchiveRun archives
    ) {
        return execute(spec, mode, sourceJt, targetJt, sourceReadPolicy, sourceFreezeAcknowledged, rowGuards, archives,
                false);
    }

    /**
     * 승인 workflow 의 전체 실행 경계 — 값 한계 가드(L3b), 보관 덤프·격리 키 반출(L3e), 제어 스키마 업그레이드
     * 확인(L3c)을 함께 받는다. {@code controlSchemaUpgradeAcknowledged} 가 없는데 이미 있는 제어 스키마를 올려야 하면
     * COMMIT 은 행을 읽거나 쓰기 전에 멈춘다.
     */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt,
            SourceReadSessionPolicy sourceReadPolicy,
            boolean sourceFreezeAcknowledged,
            Map<String, Map<String, TargetValueGuard.Limit>> rowGuards,
            ArchiveRun archives,
            boolean controlSchemaUpgradeAcknowledged
    ) {
        return execute(spec, mode, sourceJt, targetJt, sourceReadPolicy, sourceFreezeAcknowledged, rowGuards, archives,
                controlSchemaUpgradeAcknowledged, ReconciliationRun.none());
    }

    /**
     * 승인 workflow 의 전체 실행 경계에 load 안 대사(ADR-0029 L4 D2·D7)의 수집을 더한다. {@code reconciliation} 이 활성이면
     * 행을 읽기 전에 같은 원천 읽기 세션에서 (소스, where) 묶음마다 원천 집계를 재고, COMMIT 대상 쓰기 연결의
     * {@code session_replication_role} 을 확인하며, 실패 없이 변환한 행의 codemap 결과·표본 원값과 격리 행의 기여를
     * {@code reconciliation} 에만 모은다. 비활성({@link ReconciliationRun#none()})이면 종전과 같다.
     */
    public List<TableResult> execute(
            MappingSpec spec,
            MigrationMode mode,
            JdbcTemplate sourceJt,
            JdbcTemplate targetJt,
            SourceReadSessionPolicy sourceReadPolicy,
            boolean sourceFreezeAcknowledged,
            Map<String, Map<String, TargetValueGuard.Limit>> rowGuards,
            ArchiveRun archives,
            boolean controlSchemaUpgradeAcknowledged,
            ReconciliationRun reconciliation
    ) {
        if (spec == null) {
            throw new IllegalArgumentException("mapping spec이 없습니다.");
        }
        Objects.requireNonNull(archives, "archives");
        Objects.requireNonNull(reconciliation, "reconciliation");
        if (spec.source() == null) {
            throw new IllegalArgumentException("mapping.source 접속 설정이 없습니다.");
        }
        if (mode == MigrationMode.COMMIT && spec.target() == null) {
            throw new IllegalArgumentException("commit 모드에는 mapping.target 접속 설정이 필수입니다.");
        }
        requireSourceReadSession(sourceReadPolicy, sourceFreezeAcknowledged);
        boolean commit = mode == MigrationMode.COMMIT;
        // [ADR-0029 L3c] 매핑 키 중복·keymap 소유 매핑 둘·id 형식 오류는 모드와 무관하게 연결을 열기 전에 멈춘다.
        MappingIndex index = requireMappingIndex(spec.tables());
        // [ADR-0029 L3d] 조회 조인의 선언 오류(id·순서 키 없음, 별칭 미선언 등)도 연결을 열기 전에 멈춘다.
        List<String> lookupViolations = LookupRules.violations(spec.tables());
        if (!lookupViolations.isEmpty()) {
            throw new IllegalArgumentException(lookupViolations.getFirst());
        }
        if (commit) {
            requireCommitContract(spec);
        }
        // 보호 컬럼 선언 위반·키 부재는 연결을 열거나 실행 상태를 만들기 전에 멈춘다.
        ColumnProtector protector = ColumnProtector.forRun(spec, environment);
        requireNullifyRules(spec);
        Map<String, Map<String, TargetValueGuard.Limit>> guards = EtlContractSupport.normalizeGuards(rowGuards);
        requireIsolationRules(spec, guards);
        requireArchiveRules(spec, archives, commit);
        List<DumpOnlyRead> dumpOnlyReads = ArchiveRun.dumpOnlyReads(spec);
        DataSource sourceDs = requireDataSource(sourceJt, "source JDBC");
        DataSource targetDs = targetJt == null ? null : targetJt.getDataSource();
        if (commit && targetDs == null) {
            throw new IllegalArgumentException("commit 모드에는 target JDBC DataSource가 필수입니다.");
        }
        RunContext run = spec.run();
        KeyMapRegistry registry = commit
                ? new KeyMapRegistry(run.runId(), run.sourceNamespace())
                : new KeyMapRegistry();
        MigrationStateStore state = commit ? new MigrationStateStore(run) : null;

        try (registry; state) {
            List<TableResult> results = new ArrayList<>();
            boolean stateInitialized = false;
            try {
                List<TableMapping> orderedTables = TableOrderer.order(spec.tables());
                requireCompositeForeignKeyOrder(orderedTables);
                if (orderedTables.isEmpty()) {
                    if (commit) {
                        initializeCommitState(targetJt, registry, state, spec.tables(),
                                controlSchemaUpgradeAcknowledged);
                        stateInitialized = true;
                    }
                } else {
                    // 원본 키를 쓰는 컬럼의 시퀀스를 행을 쓰기 전에 정한다. 정할 수 없으면 여기서 멈춘다.
                    List<TargetSequenceSynchronizer.Target> sequencePlan = commit
                            ? planTargetSequences(targetDs, orderedTables)
                            : List.of();
                    boolean tablesRan = false;
                    // [ADR-0029 L3b] 격리한 행이 시퀀스 컬럼에 썼을 정수 키 최댓값(표 → 컬럼). 메모리에만 두고 결과에 싣지 않는다.
                    Map<String, Map<String, BigInteger>> isolatedKeys = new HashMap<>();
                    try (Connection sourceConnection = sourceDs.getConnection()) {
                        try {
                            sourceConnection.setReadOnly(true);
                            sourceConnection.setTransactionIsolation(sourceReadPolicy.jdbcIsolation());
                            sourceConnection.setAutoCommit(false);
                            // [ADR-0029 L4 D2] 원천 표를 훑기 전에 대상 쓰기 세션의 복제 역할을 한 번 본다. 표마다 쓰기 연결을 열 때도
                            //   다시 본다.
                            TableResult roleFailure = commit
                                    ? requireOriginRole(targetDs, orderedTables, reconciliation)
                                    : null;
                            TableResult preflightFailure = roleFailure != null ? roleFailure
                                    : EtlSourceQuerySupport.preflightOrderTupleUniqueness(
                                            sourceConnection, orderedTables, commit);
                            // [ADR-0029 L3e] 덤프만 하는 표의 정렬 키 NULL 부재·유일성은 어느 모드든 행을 읽거나 쓰기 전에 증명한다.
                            String archivePreflight = preflightFailure == null
                                    ? EtlSourceQuerySupport.preflightDumpOnlyKeys(sourceConnection, dumpOnlyReads)
                                    : null;
                            // [ADR-0029 L4 D2] 원천 집계는 어느 모드든 행을 읽기 전에 같은 읽기 세션에서 잰다. 잴 수 없으면 멈춘다.
                            TableResult aggregateFailure = preflightFailure == null && archivePreflight == null
                                    ? EtlSourceQuerySupport.measureSourceAggregates(
                                            sourceConnection, orderedTables, reconciliation)
                                    : null;
                            if (preflightFailure != null) {
                                results.add(preflightFailure);
                                safeRollback(sourceConnection);
                            } else if (archivePreflight != null) {
                                archives.fail(archivePreflight);
                                safeRollback(sourceConnection);
                            } else if (aggregateFailure != null) {
                                results.add(aggregateFailure);
                                safeRollback(sourceConnection);
                            } else {
                                if (commit) {
                                    initializeCommitState(targetJt, registry, state, spec.tables(),
                                            controlSchemaUpgradeAcknowledged);
                                    stateInitialized = true;
                                }
                                boolean sourceSessionFailed = false;
                                tablesRan = true;
                                TableMapping stoppedAt = null;
                                for (TableMapping table : orderedTables) {
                                    if (stoppedAt != null) {
                                        // 앞 테이블의 행 변환·쓰기 실패로 run 을 멈췄다.
                                        //   남은 테이블은 읽지도 쓰지도 않고, 처리하지 않았다는 사실을 결과에 남긴다.
                                        results.add(notProcessed(table, stoppedAt, state));
                                        continue;
                                    }
                                    TableExecution execution = runTable(
                                            sourceConnection, targetDs, spec, index, table, registry, state, commit,
                                            protector, guards.getOrDefault(lower(MappingIndex.label(table)), Map.of()),
                                            sequenceColumns(sequencePlan, table), archives, reconciliation);
                                    results.add(execution.result());
                                    isolatedKeys.put(lower(MappingIndex.label(table)), execution.isolatedKeys());
                                    if (execution.sourceSessionFailed()) {
                                        sourceSessionFailed = true;
                                        safeRollback(sourceConnection);
                                        break;
                                    }
                                    if (execution.rowFailureStopped()) {
                                        stoppedAt = table;
                                    }
                                }
                                // [ADR-0029 L3e] 덤프만 하는 표는 매핑된 표를 모두 마친 같은 읽기 세션에서 읽는다. 앞에서 멈췄으면
                                //   읽지 않는다 — 그 덤프는 결과에 없고 검증이 실패로 판정한다.
                                if (!sourceSessionFailed && stoppedAt == null) {
                                    sourceSessionFailed = !sourceReader.dumpOnlyTables(
                                            sourceConnection, dumpOnlyReads, archives);
                                    if (sourceSessionFailed) {
                                        safeRollback(sourceConnection);
                                    }
                                }
                                if (!sourceSessionFailed) {
                                    sourceConnection.commit();
                                }
                            }
                        } catch (SQLException sourceFailure) {
                            safeRollback(sourceConnection);
                            throw new IllegalStateException("source read session failed", sourceFailure);
                        } catch (Throwable failure) {
                            safeRollback(sourceConnection);
                            throw propagate(failure);
                        }
                    }
                    if (tablesRan) {
                        // 오류가 난 테이블도 앞선 chunk 는 남으므로 재설정한다. 앞으로만 옮기므로 재실행해도 같다.
                        synchronizeTargetSequences(targetDs, sequencePlan, results, isolatedKeys);
                    }
                }
            } catch (SQLException sourceConnectionFailure) {
                if (stateInitialized) {
                    Objects.requireNonNull(state).mark(targetJt, "FAILED");
                }
                throw new IllegalStateException("source read session failed", sourceConnectionFailure);
            } catch (Throwable failure) {
                if (stateInitialized && !isJvmFatal(failure)) {
                    Objects.requireNonNull(state).mark(targetJt, "FAILED");
                }
                throw propagate(failure);
            }
            if (registry.hasPending()) {
                throw new IllegalStateException("처리 종료 후 미확정 keymap이 남았습니다 — 이관 결과를 신뢰할 수 없습니다");
            }
            if (stateInitialized) {
                boolean failed = results.stream().anyMatch(result -> !result.errors().isEmpty())
                        || !archives.outcome().errors().isEmpty();
                Objects.requireNonNull(state).mark(targetJt, failed ? "FAILED" : "LOADED");
            }
            return results;
        }
    }

    static void requireArchiveRules(MappingSpec spec, ArchiveRun archives, boolean commit) {
        EtlContractSupport.requireArchiveRules(spec, archives, commit);
    }

    private static List<TargetSequenceSynchronizer.Target> planTargetSequences(
            DataSource targetDs,
            List<TableMapping> orderedTables
    ) {
        try (Connection target = targetDs.getConnection()) {
            return TargetSequenceSynchronizer.plan(target, orderedTables);
        } catch (SQLException failure) {
            throw new IllegalStateException("대상 시퀀스 카탈로그를 읽지 못해 적재를 시작하지 않습니다", failure);
        }
    }

    /**
     * 실행한 테이블마다 재설정 기록이나 실패를 결과에 붙인다. 실패는 그 테이블의 오류가 되어 run 을 FAILED 로 만든다.
     * {@code isolatedKeys} 는 표·컬럼마다 격리한 행의 정수 키 최댓값이다 — 재설정 목표가 그 번호 뒤까지 간다(ADR-0029 L3b).
     */
    private static void synchronizeTargetSequences(
            DataSource targetDs,
            List<TargetSequenceSynchronizer.Target> plan,
            List<TableResult> results,
            Map<String, Map<String, BigInteger>> isolatedKeys
    ) {
        if (plan.isEmpty()) {
            return;
        }
        Map<String, List<TargetSequenceSynchronizer.SequenceReset>> resets = new LinkedHashMap<>();
        Map<String, List<String>> failures = new LinkedHashMap<>();
        // [ADR-0029 L3c] 결과와 재설정 대상은 매핑 라벨로 잇는다 — 한 소스를 나눈 두 매핑의 재설정이 서로 섞이지 않는다.
        Set<String> ranTables = new HashSet<>();
        for (TableResult result : results) {
            ranTables.add(resultLabel(result));
        }
        try (Connection target = targetDs.getConnection()) {
            for (TargetSequenceSynchronizer.Target planned : plan) {
                String table = planned.mapping().toLowerCase(Locale.ROOT);
                if (!ranTables.contains(table)) {
                    continue;
                }
                BigInteger isolatedMax = isolatedKeys.getOrDefault(table, Map.of())
                        .get(planned.column().toLowerCase(Locale.ROOT));
                try {
                    resets.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(TargetSequenceSynchronizer.apply(target, planned, isolatedMax));
                } catch (SQLException failure) {
                    safeRollback(target);
                    failures.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(sequenceFailure(planned, "SQL_EXECUTION_FAILED"));
                } catch (IllegalStateException failure) {
                    safeRollback(target);
                    failures.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(sequenceFailure(planned, failure.getMessage()));
                }
            }
        } catch (SQLException connectionFailure) {
            for (TargetSequenceSynchronizer.Target planned : plan) {
                String table = planned.mapping().toLowerCase(Locale.ROOT);
                if (ranTables.contains(table)) {
                    failures.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(sequenceFailure(planned, "SQL_EXECUTION_FAILED"));
                }
            }
        }
        for (int i = 0; i < results.size(); i++) {
            TableResult result = results.get(i);
            String table = resultLabel(result);
            if (!resets.containsKey(table) && !failures.containsKey(table)) {
                continue;
            }
            List<String> errors = new ArrayList<>(result.errors());
            errors.addAll(failures.getOrDefault(table, List.of()));
            results.set(i, new TableResult(result.sourceTable(), result.targetTable(), result.read(),
                    result.transformed(), result.written(), errors, resets.getOrDefault(table, List.of()),
                    result.nullified(), result.mappingId(), result.lookupMisses(), result.isolated(),
                    result.isolations()));
        }
    }

    /** 결과의 매핑 라벨(소문자). {@link TargetSequenceSynchronizer.Target#mapping} 과 같은 규칙이다. */
    private static String resultLabel(TableResult result) {
        String label = result.mappingId() == null ? result.sourceTable() : result.sourceTable() + "#" + result.mappingId();
        return label.toLowerCase(Locale.ROOT);
    }

    private static String sequenceFailure(TargetSequenceSynchronizer.Target planned, String reason) {
        return "시퀀스 재설정 실패(" + planned.targetTable() + "." + planned.column() + "): " + reason;
    }

    /**
     * 제어 스키마를 만들거나(확인이 있으면) 올리고, 기존 keymap·checkpoint 를 읽는다. 재개 가드(ADR-0029 L3c)가 이 run 의
     * checkpoint 에 있는데 mapping 에 없는 매핑 id 를 찾으면 run 상태를 바꾸거나 행을 쓰기 전에 멈춘다.
     */
    private static void initializeCommitState(
            JdbcTemplate target,
            KeyMapRegistry registry,
            MigrationStateStore state,
            List<TableMapping> declared,
            boolean controlSchemaUpgradeAcknowledged
    ) {
        new MigrationSchemaManager().migrateAndValidate(target, controlSchemaUpgradeAcknowledged);
        registry.preload(target); // 재실행 멱등: 기존 대응 재사용
        state.initialize(target, declared);
    }

    /** 매핑 색인 오류를 고정 어휘로 알린다. 문구는 소스 표기·매핑 id 뿐이다. */
    private static MappingIndex requireMappingIndex(List<TableMapping> tables) {
        MappingIndex index = MappingIndex.of(tables);
        if (!index.errors().isEmpty()) {
            throw new IllegalArgumentException(index.errors().getFirst());
        }
        return index;
    }

    /** 결과·문구에서 매핑을 가리는 라벨. 기본 매핑은 소스 표기 그대로다. */
    private static String label(TableMapping table) {
        return MappingIndex.label(table);
    }

    /** 결과에 싣는 매핑 id. 기본 매핑은 null 이다(실행 증거에 싣지 않는다). */
    static String resultMappingId(TableMapping table) {
        return table.id();
    }

    private static void requireSourceReadSession(
            SourceReadSessionPolicy policy,
            boolean sourceFreezeAcknowledged
    ) {
        if (policy == null || !policy.supported()) {
            throw new IllegalStateException("source read session policy is unsupported");
        }
        if (policy.sourceFreezeRequired() && !sourceFreezeAcknowledged) {
            throw new IllegalStateException("source freeze acknowledgement is required");
        }
    }

    private static DataSource requireDataSource(JdbcTemplate jdbc, String boundary) {
        DataSource dataSource = jdbc == null ? null : jdbc.getDataSource();
        if (dataSource == null) {
            throw new IllegalArgumentException(boundary + " DataSource가 없습니다.");
        }
        return dataSource;
    }

    static void requireCommitContract(MappingSpec spec) {
        EtlContractSupport.requireCommitContract(spec);
    }

    static void requireNullifyRules(MappingSpec spec) {
        EtlContractSupport.requireNullifyRules(spec);
    }

    static void requireIsolationRules(MappingSpec spec, Map<String, Map<String, TargetValueGuard.Limit>> guards) {
        EtlContractSupport.requireIsolationRules(spec, guards);
    }

    /** 이 매핑에서 시퀀스를 재설정할 대상 컬럼(소문자). COMMIT 이 아니거나 none 선언뿐이면 비어 있다. */
    private static Set<String> sequenceColumns(List<TargetSequenceSynchronizer.Target> plan, TableMapping table) {
        Set<String> columns = new HashSet<>();
        String mapping = label(table);
        for (TargetSequenceSynchronizer.Target planned : plan) {
            if (planned.sequence() != null && planned.mapping().equalsIgnoreCase(mapping)) {
                columns.add(planned.column().toLowerCase(Locale.ROOT));
            }
        }
        return columns;
    }

    private static String lower(String value) {
        return value.toLowerCase(Locale.ROOT);
    }

    static void requireCompositeForeignKeyOrder(List<TableMapping> orderedTables) {
        EtlContractSupport.requireCompositeForeignKeyOrder(orderedTables);
    }

    private TableExecution runTable(Connection sourceConnection, DataSource targetDs, MappingSpec spec,
                                    MappingIndex index, TableMapping t, KeyMapRegistry reg,
                                    MigrationStateStore state, boolean commit, ColumnProtector protector,
                                    Map<String, TargetValueGuard.Limit> guards, Set<String> sequenceColumns,
                                    ArchiveRun archives, ReconciliationRun reconciliation) {
        List<String> errors = new ArrayList<>();
        // [ADR-0029 L3e] 이 표의 보관 덤프를 읽기 전에 연다(COMMIT 은 파일 이름을 예약한다). 못 열면 읽지 않고 멈춘다.
        TableArchive archive;
        try {
            archive = archives.mappedTable(spec, t);
        } catch (ArchiveWriteException failure) {
            errors.add(archiveFailure(t, failure));
            return new TableExecution(new TableResult(t.source(), t.target(), 0L, 0L,
                    state == null ? 0L : state.count(t.source(), t.effectiveId()), errors, List.of(), Map.of(),
                    resultMappingId(t)), false, true, Map.of());
        }
        List<String> targetCols = canonicalTargetColumns(t);
        List<String> insertCols = insertTargetColumns(t);
        List<String> returningCols = EtlContractSupport.returningTargetColumns(t);
        RowIsolationPolicy isolation = RowIsolationPolicy.of(t);
        WritePlan writePlan = new WritePlan(
                targetCols,
                insertCols,
                returningCols,
                buildInsertSql(t.target(), insertCols, returningCols),
                protector,
                guards,
                isolation,
                sequenceColumns);
        TableCounts counts = new TableCounts(isolation.active()
                ? new IsolationTally(label(t), isolation.caps()) : null, archive,
                reconciliation.table(lower(label(t))));
        boolean sourceSessionFailed = false;
        boolean rowFailureStopped = false;

        Connection targetConn = null;
        try {
            if (commit) {
                targetConn = targetDs.getConnection();
                targetConn.setReadOnly(false);
                targetConn.setAutoCommit(false);
                // [ADR-0029 L4 D2] 물리 FK 집행 증명의 전제 — 쓰기 세션이 RI 트리거를 끄지 않았다(origin). 아니면 쓰지 않는다.
                if (reconciliation.active() && !replicationRoleOrigin(targetConn, reconciliation)) {
                    errors.add("이관 실패(" + label(t) + "): SESSION_REPLICATION_ROLE_NOT_ORIGIN");
                    return new TableExecution(new TableResult(t.source(), t.target(), 0L, 0L,
                            state == null ? 0L : state.count(t.source(), t.effectiveId()), errors, List.of(),
                            Map.of(), resultMappingId(t)), false, true, Map.of());
                }
            }
            preMintSelfReferences(sourceConnection, targetConn, index, t, reg);
            Connection chunkTarget = targetConn;
            EtlSourceReader.ChunkProcessor chunkProcessor = (chunk, lookups) -> processChunk(
                    chunk, lookups, spec, t, writePlan, reg, state, chunkTarget, counts, errors);
            if (t.effectiveOrderKeys().isEmpty()) {
                rowFailureStopped = !sourceReader.streamUnorderedDryRun(
                        sourceConnection, t, counts, chunkProcessor);
            } else {
                rowFailureStopped = !sourceReader.readKeysetPages(
                        sourceConnection, t, counts, chunkProcessor);
            }
            if (!rowFailureStopped && errors.isEmpty()) {
                // [ADR-0029 L3e] 끝까지 읽은 표만 덤프·격리 키 파일을 최종 이름으로 옮긴다. 덤프 행 수 = 조회 수를 검증이 본다.
                archive.complete(counts.read);
            }
        } catch (ArchiveWriteException failure) {
            errors.add(archiveFailure(t, failure));
            rowFailureStopped = true;
            safeRollback(targetConn);
        } catch (SQLException failure) {
            sourceSessionFailed = true;
            String reason = failure instanceof nuri.migration.jdbc.JdbcLobReader.ContentReadException content
                    ? content.reason() : "SQL_EXECUTION_FAILED";
            errors.add("이관 실패(" + label(t) + "): " + reason);
            safeRollback(targetConn);
        } catch (Throwable failure) {
            safeRollback(targetConn);
            throw propagate(failure);
        } finally {
            // 마치지 않은 이 실행의 덤프·격리 키 파일은 지운다(마친 파일은 그대로).
            archive.close();
            safeClose(targetConn);
        }
        long durableWritten = state == null ? counts.written : state.count(t.source(), t.effectiveId());
        IsolationTally isolated = counts.isolated;
        return new TableExecution(
                new TableResult(t.source(), t.target(), counts.read, counts.transformed, durableWritten, errors,
                        List.of(), counts.nullified.columns(), resultMappingId(t), counts.lookupMisses.counts(),
                        isolated == null ? 0L : isolated.isolated(),
                        isolated == null ? List.of() : isolated.isolations()),
                sourceSessionFailed, rowFailureStopped,
                isolated == null ? Map.of() : isolated.maxPreservedKeys());
    }

    /**
     * [ADR-0029 L4 D2] 대사가 활성이면 원천을 읽기 전에 대상 연결 하나로 복제 역할을 본다. origin 이 아니면 첫 표의 결과에 고정
     * 사유만 남기고 아무것도 읽지 않는다 — 원천 표 전체를 훑는 집계·사전 검사보다 먼저 멈춘다.
     */
    private static TableResult requireOriginRole(DataSource targetDs, List<TableMapping> orderedTables,
                                                 ReconciliationRun reconciliation) {
        if (!reconciliation.active() || orderedTables.isEmpty()) {
            return null;
        }
        try (Connection target = targetDs.getConnection()) {
            if (replicationRoleOrigin(target, reconciliation)) {
                return null;
            }
        } catch (SQLException failure) {
            throw new IllegalStateException("대상 세션의 복제 역할을 읽지 못해 적재를 시작하지 않습니다", failure);
        }
        TableMapping first = orderedTables.getFirst();
        return new TableResult(first.source(), first.target(), 0, 0, 0,
                List.of("이관 실패(" + label(first) + "): SESSION_REPLICATION_ROLE_NOT_ORIGIN"),
                List.of(), Map.of(), resultMappingId(first));
    }

    /**
     * [ADR-0029 L4 D2] PostgreSQL 대상 쓰기 연결의 {@code session_replication_role} 이 origin 인가. replica 세션에서는 기본
     * ({@code tgenabled = 'O'}) RI 트리거가 발화하지 않아 물리 FK 집행을 증명할 수 없으므로 그 표를 쓰지 않는다. local 세션은
     * 기본 트리거가 발화하지만 origin 만 받는다(보수적). 결과는 대사 홀더에 남긴다. PostgreSQL 이 아니면 확인하지 않는다(승인
     * workflow 의 대상은 PostgreSQL 이다).
     */
    private static boolean replicationRoleOrigin(Connection target, ReconciliationRun reconciliation)
            throws SQLException {
        if (!"PostgreSQL".equals(target.getMetaData().getDatabaseProductName())) {
            return true;
        }
        boolean origin;
        try (Statement statement = target.createStatement();
             ResultSet rows = statement.executeQuery("SELECT current_setting('session_replication_role')")) {
            origin = rows.next() && "origin".equals(rows.getString(1));
        }
        reconciliation.replicationRole(origin);
        return origin;
    }

    /** 보관 파일을 열거나 쓰지 못해 멈춘 표의 오류. 사유 코드만 싣고 경로·값은 싣지 않는다(ADR-0029 L3e). */
    private static String archiveFailure(TableMapping table, ArchiveWriteException failure) {
        return "보관 파일을 쓰지 못했습니다(" + label(table) + "): " + failure.reason()
                + " — 이 표의 보관 파일은 지우고 적재를 멈췄습니다";
    }

    /** 행 변환·쓰기 실패로 run 이 멈춘 뒤의 테이블. 앞서 커밋된 checkpoint 수만 기록 건수로 보인다. */
    private static TableResult notProcessed(TableMapping table, TableMapping stoppedAt,
                                            MigrationStateStore state) {
        long durableWritten = state == null ? 0L : state.count(table.source(), table.effectiveId());
        return new TableResult(table.source(), table.target(), 0L, 0L, durableWritten,
                List.of("적재 중단으로 처리하지 않음(" + label(table) + "): 앞 테이블 "
                        + label(stoppedAt) + " 의 행 실패 — RUN_STOPPED_BY_ROW_FAILURE"),
                List.of(), Map.of(), resultMappingId(table));
    }

    /** {@code isolatedKeys} 는 격리한 행이 시퀀스 컬럼(소문자)에 썼을 정수 키 최댓값이다. 결과·문구에 싣지 않는다. */
    private record TableExecution(TableResult result, boolean sourceSessionFailed,
                                  boolean rowFailureStopped, Map<String, BigInteger> isolatedKeys) {}

    static final class TableCounts {
        long read;
        long transformed;
        long written;
        final NullifyTally nullified = new NullifyTally();
        final LookupMisses lookupMisses = new LookupMisses();
        /** isolate 를 선언한 표에서만 있다(ADR-0029 L3b). */
        final IsolationTally isolated;
        /** 이 표의 보관 덤프와 격리 키 반출(ADR-0029 L3e). 보관이 없어도 있다. */
        final TableArchive archive;
        /** 이 매핑의 대사 수집(ADR-0029 L4 D2·D7). 대사가 비활성이면 아무 일도 하지 않는 수집이다. */
        final MappingTally reconciliation;

        private TableCounts(IsolationTally isolated, TableArchive archive, MappingTally reconciliation) {
            this.isolated = isolated;
            this.archive = archive;
            this.reconciliation = reconciliation;
        }
    }

    /** {@code extraColumns} 는 같은 SELECT 에 더해 읽을 보관 컬럼이다(ADR-0029 L3e). 테스트 리플렉션 호환용 위임. */
    private EtlSourceReader.SourcePage readSourcePage(Connection source, TableMapping table,
                                                      List<Object> cursor, List<String> extraColumns)
            throws SQLException {
        return sourceReader.readSourcePage(source, table, cursor, extraColumns);
    }

    static String buildSourcePageSql(TableMapping table, boolean seek) {
        return EtlSourceQuerySupport.buildSourcePageSql(table, seek);
    }

    /**
     * {@code extraColumns}(보관 컬럼, ADR-0029 L3e)를 적재 projection 뒤에 더한다 — 이미 읽는 컬럼은 한 번만 읽는다(대소문자
     * 무시). 적재·checkpoint 판정은 표 매핑의 컬럼만 쓰므로 더한 컬럼이 그 의미를 바꾸지 않는다.
     */
    static String buildSourcePageSql(TableMapping table, boolean seek, List<String> extraColumns) {
        return EtlSourceQuerySupport.buildSourcePageSql(table, seek, extraColumns);
    }

    /** 자기참조 2-pass 선채번. 테스트 리플렉션 호환용 위임. */
    private void preMintSelfReferences(Connection sourceConnection, Connection targetConn, MappingIndex index,
                                       TableMapping table, KeyMapRegistry registry) throws SQLException {
        sourceReader.preMintSelfReferences(sourceConnection, targetConn, index, table, registry);
    }

    /**
     * chunk 를 변환한 뒤 한 transaction 으로 쓴다.
     *
     * <p>행 하나라도 변환(transform·codemap·type·fkRef·identity)에 실패하면
     * 그 chunk 는 한 행도 쓰지 않는다. 이 chunk 에서 새로 만든 keymap 도 버리고 테이블과 run 을 멈춘다.
     *
     * <p>[ADR-0029 L3b] isolate 를 선언한 표는 수집 모드로 돈다.
     *
     * @return 계속 진행하면 true, 행 변환·쓰기 실패로 멈추면 false
     */
    private boolean processChunk(List<Map<String, Object>> chunk, EtlSourceQuerySupport.ChunkLookups lookups,
                                 MappingSpec spec, TableMapping t, WritePlan writePlan, KeyMapRegistry reg,
                                 MigrationStateStore state, Connection targetConn,
                                 TableCounts counts, List<String> errors) {
        reg.beginChunkCache();
        try {
            prefetchChunkKeys(chunk, t, reg);
            return processChunkWithCache(chunk, lookups, spec, t, writePlan, reg, state, targetConn, counts, errors);
        } finally {
            reg.clearChunkCache();
        }
    }

    private void prefetchChunkKeys(List<Map<String, Object>> chunk, TableMapping t, KeyMapRegistry reg) {
        if (chunk.isEmpty()) {
            return;
        }
        if (t.idStrategy() != null && t.idStrategy().sourceKey() != null) {
            String keyColumn = t.idStrategy().sourceKey().toLowerCase(Locale.ROOT);
            List<String> sourceIds = new ArrayList<>(chunk.size());
            for (Map<String, Object> row : chunk) {
                Object raw = row.get(keyColumn);
                if (raw != null) {
                    sourceIds.add(raw.toString());
                }
            }
            reg.prefetch(t.source(), sourceIds);
        }
        for (ColumnMapping col : t.columns()) {
            if (col.source() == null || col.fkRef() == null || col.fkRef().isBlank()
                    || !isBlank(col.transform()) || !isBlank(col.codemap())) {
                continue;
            }
            String sourceCol = col.source().toLowerCase(Locale.ROOT);
            List<String> fkValues = new ArrayList<>(chunk.size());
            for (Map<String, Object> row : chunk) {
                Object raw = row.get(sourceCol);
                if (raw != null) {
                    fkValues.add(raw.toString());
                }
            }
            reg.prefetch(col.fkRef(), fkValues);
        }
        for (CompositeForeignKey fk : t.foreignKeys()) {
            List<TypedKeyTuple> fkTuples = new ArrayList<>(chunk.size());
            for (Map<String, Object> row : chunk) {
                boolean hasNull = fk.sourceComponents().stream()
                        .anyMatch(component -> EtlRowTransformer.valueIgnoreCase(row, component.column()) == null);
                if (hasNull) {
                    continue;
                }
                try {
                    fkTuples.add(rowTransformer.tupleFromValues(row, fk.sourceComponents()));
                } catch (RuntimeException ignored) {
                    // 행 변환 단계에서 원래 오류 코드로 보고한다.
                }
            }
            reg.prefetchTyped(fk.parentSource(), fkTuples);
        }
        if (t.identity() != null) {
            List<TypedKeyTuple> identityTuples = new ArrayList<>(chunk.size());
            for (Map<String, Object> row : chunk) {
                try {
                    identityTuples.add(rowTransformer.tupleFromValues(row, t.identity().sourceComponents()));
                } catch (RuntimeException ignored) {
                    // 행 변환 단계에서 원래 오류 코드로 보고한다.
                }
            }
            reg.prefetchTyped(t.source(), identityTuples);
        }
    }

    private boolean processChunkWithCache(List<Map<String, Object>> chunk, EtlSourceQuerySupport.ChunkLookups lookups,
                                          MappingSpec spec, TableMapping t, WritePlan writePlan, KeyMapRegistry reg,
                                          MigrationStateStore state, Connection targetConn,
                                          TableCounts counts, List<String> errors) {
        long firstOrdinal = counts.read - chunk.size() + 1;
        if (EtlContractSupport.isTargetGenerated(t)) {
            return chunkWriter.processGeneratedRows(chunk, lookups, spec, t, writePlan, reg, state, targetConn,
                    counts, errors, firstOrdinal);
        }
        boolean collect = writePlan.isolation().active();
        Checkpoint chunkCheckpoint = reg.checkpoint();
        List<PreparedRow> batch = new ArrayList<>(chunk.size());
        for (int index = 0; index < chunk.size(); index++) {
            Map<String, Object> row = chunk.get(index);
            Checkpoint rowCheckpoint = reg.checkpoint();
            try {
                List<RuntimeException> failures = collect ? new ArrayList<>(0) : null;
                if (collect) {
                    // [ADR-0029 L3d·L3b] 조회 실패(LOOKUP_*)는 격리하지 않고 멈춘다. 짝 없는 행은 적재할 행만 센다 — 격리한
                    //   행은 nullify 처럼 세지 않는다.
                    lookups.requireResolved(row);
                } else {
                    lookups.check(row, counts.lookupMisses);
                }
                Map<String, Object> out = rowTransformer.transformRow(row, spec, t, reg, writePlan, counts.nullified,
                        failures, counts.reconciliation);
                if (failures != null && !failures.isEmpty()) {
                    reg.rollback(rowCheckpoint);
                    // 짝 없는 조회의 NULL 로 그 조회 컬럼이 실패했으면 격리하지 않고 멈춘다(LOOKUP_MISSING).
                    lookups.requireNoFailureOfMissedLookup(row, t, failures);
                    String stopped = rowTransformer.isolateRow(row, out, t, writePlan, state, counts.isolated,
                            counts.archive, counts.reconciliation, failures, firstOrdinal + index);
                    if (stopped != null) {
                        reg.rollback(chunkCheckpoint);
                        errors.add(stopped);
                        return false;
                    }
                    continue;
                }
                if (collect) {
                    lookups.countMisses(row, counts.lookupMisses);
                }
                counts.transformed++;
                CheckpointEntry checkpoint = null;
                if (state != null) {
                    checkpoint = rowTransformer.identityCheckpoint(row, out, t, writePlan);
                    CheckpointEntry durable = state.find(t.source(), t.effectiveId(), checkpoint.sourceKey());
                    if (durable != null) {
                        if (t.identity() != null
                                && reg.checkpoint().pendingSize() > rowCheckpoint.pendingSize()) {
                            reg.rollback(chunkCheckpoint);
                            errors.add("resume checkpoint/keymap missing for durable typed identity("
                                    + label(t) + ", sourceDigest="
                                    + KeyDiagnostics.digest(checkpoint.sourceKey()) + ")");
                            return false;
                        }
                        if (!durable.rowChecksum().equals(checkpoint.rowChecksum())
                                || !durable.targetKey().equals(checkpoint.targetKey())
                                || !durable.targetTable().equalsIgnoreCase(checkpoint.targetTable())) {
                            reg.rollback(chunkCheckpoint);
                            errors.add("resume checkpoint/source checksum 불일치(" + label(t)
                                    + ", sourceDigest=" + KeyDiagnostics.digest(checkpoint.sourceKey()) + ")");
                            return false;
                        }
                        // [ADR-0029 L4 D2] 검증을 통과해 재개로 건너뛸 행만 확정된 대상 키로 표본에 넣는다.
                        counts.reconciliation.accepted(firstOrdinal + index, row, durable.targetKey());
                        counts.reconciliation.resumed();
                        reg.rollback(rowCheckpoint);
                        continue;
                    }
                }
                batch.add(new PreparedRow(row, EtlRowTransformer.toArguments(out, writePlan.insertColumns()),
                        checkpoint, firstOrdinal + index));
            } catch (MigrationScratchIndex.ScratchIndexException failure) {
                reg.rollback(chunkCheckpoint);
                throw failure;
            } catch (RuntimeException failure) {
                reg.rollback(chunkCheckpoint);
                errors.add(rowFailureMessage(t, failure, firstOrdinal + index));
                return false;
            }
        }
        if (batch.isEmpty()) {
            reg.rollback(chunkCheckpoint);
            return true;
        }
        if (targetConn == null) {
            // dry-run에서도 이후 자식 fkRef 검증에 성공한 부모 keymap은 필요하지만 pending 표식은 남기지 않는다.
            reg.accept(chunkCheckpoint);
            EtlChunkWriter.recordAcceptedSamples(counts.reconciliation, batch);
            return true;
        }
        WriteOutcome outcome = chunkWriter.writeChunkAtomically(
                targetConn, writePlan.insertSql(), batch, spec, t, writePlan, reg, state,
                chunkCheckpoint, counts.reconciliation, errors);
        counts.written += outcome.written();
        return outcome.completed();
    }

    static String rowFailureMessage(TableMapping table, RuntimeException failure, long ordinal) {
        return EtlRowTransformer.rowFailureMessage(table, failure, ordinal);
    }

    static RowIsolationPolicy.Failure missingIdentity(Map<String, Object> out, TableMapping table,
                                                      List<RowIsolationPolicy.Failure> failures) {
        return EtlRowTransformer.missingIdentity(out, table, failures);
    }

    /** 행 변환이 어느 단계에서 실패했는지. 값은 담지 않는다. */
    enum RowFailureReason {
        TRANSFORM_FAILED,
        /** 표준 도메인 변환기 또는 비문자 type 의 공백 판정이 거부했다. detail 은 위반 코드다(ADR-0029 L3a-1). */
        DOMAIN_VIOLATION,
        /** nullify 로 NULL 이 된 행이 그 위반의 maxRows 를 넘었다. detail 은 위반 코드다. */
        NULLIFY_CAP_EXCEEDED,
        CODEMAP_UNDEFINED,
        CODEMAP_UNMAPPED,
        CODEMAP_INPUT_INVALID,
        TYPE_CONVERSION_FAILED,
        FK_REF_ORPHAN,
        FK_REF_FAILED,
        IDENTITY_FAILED,
        PROTECTED_COLUMN,
        /** 조회 키가 같은 조회 행이 둘 이상이다(ADR-0029 L3d). column 은 조회 별칭이다. */
        LOOKUP_FANOUT,
        /**
         * exactly_one 조회에 짝이 없거나 키가 비었다. isolate 가 있는 표(수집 모드)에서 짝 없는 at_most_one 조회의 컬럼이
         * 실패한 행도 같다 — 그 실패는 짝이 없어서 났으므로 격리하지 않는다.
         */
        LOOKUP_MISSING,
        /** at_most_one 조회의 짝 없는 행이 maxMissing 을 넘었다. */
        LOOKUP_MISSING_CAP_EXCEEDED,
        /** 조회 키 값이 문자·정수·고정소수가 아니다. */
        LOOKUP_KEY_TYPE,
        /** DB 가 돌려준 조회 행의 키가 요청한 키와 정규화해 같지 않다 — DB 비교 의미(collation·뒤 공백)가 다르다. */
        LOOKUP_KEY_MISMATCH,
        ROW_FAILED
    }

    /**
     * 행 변환 실패의 컬럼과 단계. 원인 예외(원문에 값이 들어갈 수 있다)는 붙이지 않는다.
     * {@code detail} 은 보호 컬럼 판정처럼 값이 들어가지 않는 고정 사유만 담는다.
     */
    static final class RowTransformFailure extends IllegalStateException {
        private final String column;
        private final RowFailureReason reason;
        private final String detail;

        RowTransformFailure(String column, RowFailureReason reason) {
            this(column, reason, null);
        }

        RowTransformFailure(String column, RowFailureReason reason, String detail) {
            super("row transform failed: " + reason.name());
            this.column = column;
            this.reason = reason;
            this.detail = detail;
        }

        String columnName() {
            return column;
        }

        RowFailureReason reason() {
            return reason;
        }

        String detail() {
            return detail;
        }
    }

    static String writeFailureMessage(TableMapping table, long ordinal, String code, Throwable failure) {
        return EtlChunkWriter.writeFailureMessage(table, ordinal, code, failure);
    }

    static String sqlState(Throwable failure) {
        return EtlChunkWriter.sqlState(failure);
    }

    static DomainViolation emptyText(Object value) {
        return EtlRowTransformer.emptyText(value);
    }

    static long executeBatch(PreparedStatement statement, List<Object[]> batch) throws SQLException {
        return EtlChunkWriter.executeBatch(statement, batch);
    }

    static long exactInsertedRows(int[] updateCounts, int expectedStatements) {
        return EtlChunkWriter.exactInsertedRows(updateCounts, expectedStatements);
    }

    public static List<String> canonicalTargetColumns(TableMapping t) {
        return EtlContractSupport.canonicalTargetColumns(t);
    }

    public static List<String> insertTargetColumns(TableMapping t) {
        return EtlContractSupport.insertTargetColumns(t);
    }

    public static String targetIdentityColumn(TableMapping table) {
        return EtlContractSupport.targetIdentityColumn(table);
    }

    static String buildInsertSql(String table, List<String> cols, List<String> returningColumns) {
        return EtlContractSupport.buildInsertSql(table, cols, returningColumns);
    }

    static void safeRollback(Connection conn) {
        if (conn == null) {
            return;
        }
        try {
            conn.rollback();
        } catch (SQLException ignore) {
            // 롤백 실패는 원인 오류를 덮지 않도록 무시
        }
    }

    private static boolean isJvmFatal(Throwable failure) {
        return failure instanceof VirtualMachineError
                || "java.lang.ThreadDeath".equals(failure.getClass().getName());
    }

    /** checked source failures are wrapped; non-fatal Errors stay visible to the outer sanitize boundary. */
    private static RuntimeException propagate(Throwable failure) {
        if (failure instanceof VirtualMachineError fatal) {
            throw fatal;
        }
        if (failure instanceof RuntimeException runtime) {
            return runtime;
        }
        if (failure instanceof Error error) {
            throw error;
        }
        return new IllegalStateException("migration execution failed");
    }

    private static void safeClose(Connection conn) {
        if (conn == null) {
            return;
        }
        try {
            conn.close();
        } catch (SQLException ignore) {
            // close 실패 무시
        }
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}
