package nuri.migration.etl;

import nuri.migration.etl.EtlRowTransformer.WritePlan;
import nuri.migration.identity.JdbcTypedValueCodec;
import nuri.migration.identity.TypedKeyEncoding;
import nuri.migration.identity.TypedKeyTuple;
import nuri.migration.identity.TypedValue;
import nuri.migration.keymap.KeyMapRegistry;
import nuri.migration.keymap.KeyMapRegistry.Checkpoint;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.IdentityComponentSpec;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.state.KeyDiagnostics;
import nuri.migration.state.MigrationScratchIndex;
import nuri.migration.state.MigrationStateStore;
import nuri.migration.state.MigrationStateStore.CheckpointEntry;
import nuri.migration.verify.ReconciliationRun.MappingTally;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * {@link EtlExecutor}의 대상 적재 계층 — JDBC 배치/원자적 청크 쓰기, 행별 재시도,
 * {@code TARGET_GENERATED} {@code INSERT ... RETURNING} 쓰기 및 keymap/checkpoint 커밋을 담당한다.
 */
public final class EtlChunkWriter {

    private final EtlRowTransformer rowTransformer;
    private final JdbcTypedValueCodec identityCodec;

    EtlChunkWriter(EtlRowTransformer rowTransformer, JdbcTypedValueCodec identityCodec) {
        this.rowTransformer = Objects.requireNonNull(rowTransformer, "rowTransformer");
        this.identityCodec = Objects.requireNonNull(identityCodec, "identityCodec");
    }

    record PreparedRow(Map<String, Object> source, Object[] arguments,
                       CheckpointEntry checkpoint, long ordinal) {}

    /** chunk 쓰기 결과. {@code completed} 가 false 면 이 chunk 는 커밋하지 않았고 run 을 멈춘다. */
    record WriteOutcome(long written, boolean completed) {}

    private record GeneratedRow(Map<String, Object> source, Map<String, Object> transformed,
                                TypedKeyTuple sourceIdentity, long ordinal) {}

    /**
     * generated identity는 JDBC batch가 반환값을 증명하지 못하므로 행별 INSERT ... RETURNING 경로만 사용한다.
     *
     * <p>chunk 의 모든 행을 먼저 변환한 뒤에 쓴다. 한 행이라도 변환에 실패하면 이 chunk 의
     * 어느 행도 쓰지 않고 멈춘다.
     *
     * <p>쓰기도 chunk 를 한 transaction 으로 커밋한다. 한 행이라도 INSERT RETURNING·keymap·
     * checkpoint 기록에 실패하면 chunk 전체를 롤백하고 멈춘다.
     *
     * @return 계속 진행하면 true, 행 변환·쓰기 실패로 멈추면 false
     */
    boolean processGeneratedRows(
            List<Map<String, Object>> rows,
            EtlSourceQuerySupport.ChunkLookups lookups,
            MappingSpec spec,
            TableMapping table,
            WritePlan writePlan,
            KeyMapRegistry registry,
            MigrationStateStore state,
            Connection connection,
            EtlExecutor.TableCounts counts,
            List<String> errors,
            long firstOrdinal
    ) {
        if (connection == null) {
            boolean completed = true;
            for (int index = 0; index < rows.size(); index++) {
                Checkpoint checkpoint = registry.checkpoint();
                try {
                    lookups.check(rows.get(index), counts.lookupMisses);
                    rowTransformer.transformRow(rows.get(index), spec, table, registry, writePlan, counts.nullified,
                            null, counts.reconciliation);
                    counts.transformed++;
                } catch (RuntimeException failure) {
                    errors.add(EtlRowTransformer.rowFailureMessage(table, failure, firstOrdinal + index));
                    completed = false;
                    break;
                } finally {
                    registry.rollback(checkpoint);
                }
            }
            errors.add(MappingIndex.label(table)
                    + ": TARGET_GENERATED dry-run은 DB 생성 identity를 materialize할 수 없습니다");
            return completed;
        }

        Checkpoint chunkCheckpoint = registry.checkpoint();
        List<GeneratedRow> prepared = new ArrayList<>(rows.size());
        for (int index = 0; index < rows.size(); index++) {
            Map<String, Object> row = rows.get(index);
            Checkpoint rowCheckpoint = registry.checkpoint();
            try {
                lookups.check(row, counts.lookupMisses);
                Map<String, Object> transformed = rowTransformer.transformRow(
                        row, spec, table, registry, writePlan, counts.nullified, null, counts.reconciliation);
                TypedKeyTuple sourceIdentity = rowTransformer.tupleFromValues(
                        row, table.identity().sourceComponents());
                counts.transformed++;
                String encodedSource = TypedKeyEncoding.encode(
                        sourceIdentity, 256, "tb_migration_checkpoint.source_key");
                CheckpointEntry durable = state.find(table.source(), table.effectiveId(), encodedSource);
                if (durable != null) {
                    if (!TypedKeyEncoding.isTyped(durable.targetKey())) {
                        throw new IllegalStateException(table.source()
                                + ": typed identity checkpoint target_key가 legacy 형식입니다");
                    }
                    TypedKeyTuple durableTarget = TypedKeyEncoding.decode(durable.targetKey());
                    TypedKeyTuple mappedTarget = registry.translate(table.source(), sourceIdentity);
                    if (mappedTarget == null) {
                        registry.rollback(chunkCheckpoint);
                        errors.add("resume checkpoint/keymap missing for durable generated identity("
                                + MappingIndex.label(table) + ", sourceDigest="
                                + KeyDiagnostics.digest(encodedSource) + ")");
                        return false;
                    }
                    if (!mappedTarget.equals(durableTarget)) {
                        registry.rollback(chunkCheckpoint);
                        errors.add("resume checkpoint/keymap mismatch for durable generated identity("
                                + MappingIndex.label(table) + ", sourceDigest="
                                + KeyDiagnostics.digest(encodedSource) + ")");
                        return false;
                    }
                    rowTransformer.applyTargetIdentity(
                            transformed, table.identity().targetComponents(), durableTarget);
                    CheckpointEntry expected = rowTransformer.checkpoint(row, transformed, table, writePlan);
                    if (!durable.rowChecksum().equals(expected.rowChecksum())
                            || !durable.targetKey().equals(expected.targetKey())
                            || !durable.targetTable().equalsIgnoreCase(expected.targetTable())) {
                        registry.rollback(chunkCheckpoint);
                        errors.add("resume checkpoint/source checksum 불일치(" + MappingIndex.label(table)
                                + ", sourceDigest=" + KeyDiagnostics.digest(encodedSource) + ")");
                        return false;
                    }
                    counts.reconciliation.accepted(firstOrdinal + index, row, durable.targetKey());
                    counts.reconciliation.resumed();
                    registry.rollback(rowCheckpoint);
                    continue;
                }
                prepared.add(new GeneratedRow(row, transformed, sourceIdentity, firstOrdinal + index));
            } catch (MigrationScratchIndex.ScratchIndexException failure) {
                registry.rollback(chunkCheckpoint);
                throw failure;
            } catch (RuntimeException failure) {
                registry.rollback(chunkCheckpoint);
                errors.add(EtlRowTransformer.rowFailureMessage(table, failure, firstOrdinal + index));
                return false;
            }
        }

        if (prepared.isEmpty()) {
            registry.rollback(chunkCheckpoint);
            return true;
        }
        List<CheckpointEntry> durableCheckpoints = new ArrayList<>(prepared.size());
        long ordinal = 0L;
        try {
            for (GeneratedRow candidate : prepared) {
                ordinal = candidate.ordinal();
                Map<String, Object> transformed = candidate.transformed();
                TypedKeyTuple generated = executeReturning(
                        connection,
                        writePlan.insertSql(),
                        EtlRowTransformer.toArguments(transformed, writePlan.insertColumns()),
                        table.identity().targetComponents());
                rowTransformer.applyTargetIdentity(transformed, table.identity().targetComponents(), generated);
                registry.register(table.source(), candidate.sourceIdentity(), generated);
                durableCheckpoints.add(
                        rowTransformer.checkpoint(candidate.source(), transformed, table, writePlan));
            }
            ordinal = 0L;
            registry.writePending(connection, chunkCheckpoint);
            state.write(connection, durableCheckpoints);
        } catch (SQLException | RuntimeException failure) {
            rollbackAndDiscard(connection, registry, chunkCheckpoint, table.target());
            errors.add(writeFailureMessage(table, ordinal,
                    "TARGET_GENERATED_WRITE_FAILED:INSERT_RETURNING/keymap/checkpoint", failure));
            return false;
        }
        commitAndAccept(connection, registry, chunkCheckpoint, state, durableCheckpoints, table.target());
        for (int i = 0; i < prepared.size(); i++) {
            counts.reconciliation.accepted(prepared.get(i).ordinal(), prepared.get(i).source(),
                    durableCheckpoints.get(i).targetKey());
        }
        counts.written += prepared.size();
        return true;
    }

    WriteOutcome writeChunkAtomically(Connection connection, String sql, List<PreparedRow> rows,
                                      MappingSpec spec, TableMapping table, WritePlan writePlan,
                                      KeyMapRegistry registry, MigrationStateStore state,
                                      Checkpoint checkpoint, MappingTally reconciliation,
                                      List<String> errors) {
        List<Object[]> batch = rows.stream().map(PreparedRow::arguments).toList();
        List<CheckpointEntry> checkpoints = rows.stream().map(PreparedRow::checkpoint).toList();
        long written;
        try {
            if (EtlPostgresCopySupport.supportsCopy(connection, writePlan.insertColumns(), rows)) {
                written = EtlPostgresCopySupport.copyChunk(
                        connection, table.target(), writePlan.insertColumns(), rows);
            } else {
                written = executeBatch(connection, sql, batch);
            }
            registry.writePending(connection, checkpoint);
            state.write(connection, checkpoints);
        } catch (SQLException e) {
            rollbackAndDiscard(connection, registry, checkpoint, table.target());
            return writeRowsAtomically(
                    connection, sql, rows, spec, table, writePlan, registry, state, reconciliation, errors);
        }
        commitAndAccept(connection, registry, checkpoint, state, checkpoints, table.target());
        recordAcceptedSamples(reconciliation, rows);
        return new WriteOutcome(written, true);
    }

    /**
     * batch 가 실패한 chunk 를 같은 transaction 안에서 행마다 다시 쓴다. 드라이버가 batch 결과를 증명하지 못한
     * 경우처럼 행마다 쓰면 성공하는 chunk 는 그대로 한 번에 커밋한다. 한 행이라도 실패하면 chunk 전체를
     * 롤백하고 처음 실패한 행만 밝힌 뒤 멈춘다 — 그 행을 빼고 나머지를 커밋하지 않는다.
     */
    private WriteOutcome writeRowsAtomically(Connection connection, String sql, List<PreparedRow> rows,
                                             MappingSpec spec, TableMapping table, WritePlan writePlan,
                                             KeyMapRegistry registry, MigrationStateStore state,
                                             MappingTally reconciliation, List<String> errors) {
        Checkpoint chunkCheckpoint = registry.checkpoint();
        List<CheckpointEntry> checkpoints = new ArrayList<>(rows.size());
        long written = 0L;
        for (PreparedRow row : rows) {
            Object[] arguments;
            try {
                // 재변환은 nullify·codemap 결과를 두 번 세지 않는다(L3a-1·L4 D2).
                Map<String, Object> transformed = rowTransformer.transformRow(
                        row.source(), spec, table, registry, writePlan, null, null, null);
                arguments = EtlRowTransformer.toArguments(transformed, writePlan.insertColumns());
                checkpoints.add(rowTransformer.checkpoint(row.source(), transformed, table, writePlan));
            } catch (MigrationScratchIndex.ScratchIndexException failure) {
                rollbackAndDiscard(connection, registry, chunkCheckpoint, table.target());
                throw failure;
            } catch (RuntimeException failure) {
                rollbackAndDiscard(connection, registry, chunkCheckpoint, table.target());
                errors.add(writeFailureMessage(table, row.ordinal(), "ROW_RETRY_TRANSFORM_FAILED", failure));
                return new WriteOutcome(0L, false);
            }
            try {
                written += executeSingle(connection, sql, arguments);
            } catch (SQLException failure) {
                rollbackAndDiscard(connection, registry, chunkCheckpoint, table.target());
                errors.add(writeFailureMessage(table, row.ordinal(), "ATOMIC_WRITE_FAILED", failure));
                return new WriteOutcome(0L, false);
            }
        }
        try {
            registry.writePending(connection, chunkCheckpoint);
            state.write(connection, checkpoints);
        } catch (SQLException failure) {
            rollbackAndDiscard(connection, registry, chunkCheckpoint, table.target());
            errors.add(writeFailureMessage(table, 0L, "ATOMIC_WRITE_FAILED:keymap/checkpoint", failure));
            return new WriteOutcome(0L, false);
        }
        commitAndAccept(connection, registry, chunkCheckpoint, state, checkpoints, table.target());
        // 재시도에서 새로 생성·해석된 커밋 대상 키로만 대사 표본을 남긴다(롤백된 chunk 나 폐기 키는 남지 않는다).
        if (reconciliation != null) {
            for (int i = 0; i < rows.size(); i++) {
                reconciliation.accepted(rows.get(i).ordinal(), rows.get(i).source(), checkpoints.get(i).targetKey());
            }
        }
        return new WriteOutcome(written, true);
    }

    static void recordAcceptedSamples(MappingTally reconciliation, List<PreparedRow> rows) {
        if (reconciliation == null) {
            return;
        }
        for (PreparedRow row : rows) {
            if (row.checkpoint() != null) {
                reconciliation.accepted(row.ordinal(), row.source(), row.checkpoint().targetKey());
            }
        }
    }

    /**
     * 쓰기 단계 실패를 대상 테이블과 행 위치, SQLSTATE 로만 밝힌다. 예외 원문에는 값이 들어갈 수 있어 싣지 않는다.
     * {@code ordinal} 이 0 이하이면 특정 행이 아니라 chunk 의 keymap·checkpoint 기록 실패다.
     */
    static String writeFailureMessage(TableMapping table, long ordinal, String code, Throwable failure) {
        String row = ordinal > 0 ? Long.toString(ordinal) : "-";
        return "행 쓰기 실패(" + MappingIndex.label(table) + ", target=" + table.target() + ", row=" + row + "): "
                + code + "(SQLSTATE=" + sqlState(failure) + ") — 이 chunk 는 기록하지 않고 적재를 멈췄습니다";
    }

    /** SQLSTATE 는 5자리 영숫자 코드만 싣는다. 값이 들어갈 수 있는 다른 문자열은 버린다. */
    static String sqlState(Throwable failure) {
        for (Throwable current = failure; current != null; current = current.getCause()) {
            if (current instanceof SQLException sql && sql.getSQLState() != null
                    && sql.getSQLState().matches("[0-9A-Z]{5}")) {
                return sql.getSQLState();
            }
        }
        return "-";
    }

    static long executeBatch(PreparedStatement statement, List<Object[]> batch) throws SQLException {
        for (Object[] arguments : batch) {
            bind(statement, arguments);
            statement.addBatch();
        }
        int[] updateCounts = statement.executeBatch();
        long written = exactInsertedRows(updateCounts, batch.size());
        if (written < 0) {
            throw new SQLException("data JDBC batch updateCounts가 정확한 1행 기록을 증명하지 못했습니다");
        }
        return written;
    }

    /** 각 입력 행이 정확히 한 행을 기록했다는 것을 JDBC updateCounts로 증명한다. */
    static long exactInsertedRows(int[] updateCounts, int expectedStatements) {
        if (updateCounts == null || updateCounts.length != expectedStatements) {
            return -1L;
        }
        long written = 0L;
        for (int count : updateCounts) {
            if (count == Statement.SUCCESS_NO_INFO || count == Statement.EXECUTE_FAILED || count != 1) {
                return -1L;
            }
            written = Math.addExact(written, count);
        }
        return written;
    }

    private TypedKeyTuple executeReturning(
            Connection connection,
            String sql,
            Object[] arguments,
            List<IdentityComponentSpec> returnedComponents
    ) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            bind(statement, arguments);
            try (ResultSet result = statement.executeQuery()) {
                if (!result.next()) {
                    throw new SQLException("INSERT ... RETURNING이 identity 행을 반환하지 않았습니다");
                }
                List<TypedValue> values = new ArrayList<>(returnedComponents.size());
                for (int i = 0; i < returnedComponents.size(); i++) {
                    values.add(identityCodec.encode(
                            returnedComponents.get(i).type(), result.getObject(i + 1)));
                }
                if (result.next()) {
                    throw new SQLException("INSERT ... RETURNING이 둘 이상의 identity 행을 반환했습니다");
                }
                return TypedKeyTuple.of(values.toArray(TypedValue[]::new));
            }
        }
    }

    private static long executeBatch(Connection connection, String sql, List<Object[]> batch) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            return executeBatch(statement, batch);
        }
    }

    private static int executeSingle(Connection connection, String sql, Object[] arguments) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            bind(statement, arguments);
            int updateCount = statement.executeUpdate();
            if (updateCount != 1) {
                throw new SQLException("INSERT 영향행 불일치: expected=1, actual=" + updateCount);
            }
            return updateCount;
        }
    }

    private static void rollbackAndDiscard(Connection connection, KeyMapRegistry registry,
                                           Checkpoint checkpoint, String table) {
        SQLException rollbackFailure = null;
        try {
            connection.rollback();
        } catch (SQLException e) {
            rollbackFailure = e;
        }
        registry.rollback(checkpoint);
        if (rollbackFailure != null) {
            throw new AtomicTransactionException(
                    "target rollback 결과 불확정(" + table + ") — 재시도를 중단합니다", rollbackFailure);
        }
    }

    private static void commitAndAccept(Connection connection, KeyMapRegistry registry,
                                        Checkpoint checkpoint, MigrationStateStore state,
                                        List<CheckpointEntry> checkpoints, String table) {
        try {
            connection.commit();
        } catch (SQLException commitFailure) {
            registry.rollback(checkpoint);
            throw new AtomicTransactionException(
                    "data/keymap 원자 commit 결과 불확정(" + table + ") — 재시도를 중단합니다", commitFailure);
        }
        registry.accept(checkpoint);
        state.accept(checkpoints);
    }

    private static final class AtomicTransactionException extends IllegalStateException {
        private AtomicTransactionException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    private static void bind(PreparedStatement ps, Object[] args) throws SQLException {
        for (int i = 0; i < args.length; i++) {
            ps.setObject(i + 1, args[i]);
        }
    }
}
