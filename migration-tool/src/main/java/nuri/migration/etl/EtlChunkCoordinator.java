package nuri.migration.etl;

import nuri.migration.archive.ArchiveRun;
import nuri.migration.archive.ArchiveRun.TableArchive;
import nuri.migration.archive.ArchiveWriteException;
import nuri.migration.domain.TargetValueGuard;
import nuri.migration.etl.EtlChunkWriter.PreparedRow;
import nuri.migration.etl.EtlChunkWriter.WriteOutcome;
import nuri.migration.etl.EtlExecutor.TableCounts;
import nuri.migration.etl.EtlExecutor.TableResult;
import nuri.migration.etl.EtlRowTransformer.WritePlan;
import nuri.migration.identity.TypedKeyTuple;
import nuri.migration.isolate.IsolationTally;
import nuri.migration.isolate.RowIsolationPolicy;
import nuri.migration.keymap.KeyMapRegistry;
import nuri.migration.keymap.KeyMapRegistry.Checkpoint;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.CompositeForeignKey;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.protect.ColumnProtector;
import nuri.migration.state.KeyDiagnostics;
import nuri.migration.state.MigrationScratchIndex;
import nuri.migration.state.MigrationStateStore;
import nuri.migration.state.MigrationStateStore.CheckpointEntry;
import nuri.migration.verify.ReconciliationRun;

import javax.sql.DataSource;
import java.math.BigInteger;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 테이블 단위 실행, chunk 키 프리페치, 행 변환·체크포인트 대조 및 배치 적재 루프를 조율한다.
 */
public final class EtlChunkCoordinator {

    private final EtlSourceReader sourceReader;
    private final EtlRowTransformer rowTransformer;
    private final EtlChunkWriter chunkWriter;

    EtlChunkCoordinator(EtlSourceReader sourceReader, EtlRowTransformer rowTransformer, EtlChunkWriter chunkWriter) {
        this.sourceReader = sourceReader;
        this.rowTransformer = rowTransformer;
        this.chunkWriter = chunkWriter;
    }

    /** {@code isolatedKeys} 는 격리한 행이 시퀀스 컬럼(소문자)에 썼을 정수 키 최댓값이다. 결과·문구에 싣지 않는다. */
    record TableExecution(TableResult result, boolean sourceSessionFailed,
                          boolean rowFailureStopped, Map<String, BigInteger> isolatedKeys) {}

    TableExecution runTable(Connection sourceConnection, DataSource targetDs, MappingSpec spec,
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
                    EtlExecutor.resultMappingId(t)), false, true, Map.of());
        }
        List<String> targetCols = EtlContractSupport.canonicalTargetColumns(t);
        List<String> insertCols = EtlContractSupport.insertTargetColumns(t);
        List<String> returningCols = EtlContractSupport.returningTargetColumns(t);
        RowIsolationPolicy isolation = RowIsolationPolicy.of(t);
        WritePlan writePlan = new WritePlan(
                targetCols,
                insertCols,
                returningCols,
                EtlContractSupport.buildInsertSql(t.target(), insertCols, returningCols),
                protector,
                guards,
                isolation,
                sequenceColumns);
        String tableLabel = MappingIndex.label(t);
        TableCounts counts = new TableCounts(isolation.active()
                ? new IsolationTally(tableLabel, isolation.caps()) : null, archive,
                reconciliation.table(tableLabel.toLowerCase(Locale.ROOT)));
        boolean sourceSessionFailed = false;
        boolean rowFailureStopped = false;

        Connection targetConn = null;
        try {
            if (commit) {
                targetConn = targetDs.getConnection();
                targetConn.setReadOnly(false);
                targetConn.setAutoCommit(false);
                // [ADR-0029 L4 D2] 물리 FK 집행 증명의 전제 — 쓰기 세션이 RI 트리거를 끄지 않았다(origin). 아니면 쓰지 않는다.
                if (reconciliation.active() && !EtlSequenceCoordinator.replicationRoleOrigin(targetConn, reconciliation)) {
                    errors.add("이관 실패(" + tableLabel + "): SESSION_REPLICATION_ROLE_NOT_ORIGIN");
                    return new TableExecution(new TableResult(t.source(), t.target(), 0L, 0L,
                            state == null ? 0L : state.count(t.source(), t.effectiveId()), errors, List.of(),
                            Map.of(), EtlExecutor.resultMappingId(t)), false, true, Map.of());
                }
            }
            sourceReader.preMintSelfReferences(sourceConnection, targetConn, index, t, reg);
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
            EtlExecutor.safeRollback(targetConn);
        } catch (SQLException failure) {
            sourceSessionFailed = true;
            String reason = failure instanceof nuri.migration.jdbc.JdbcLobReader.ContentReadException content
                    ? content.reason() : "SQL_EXECUTION_FAILED";
            errors.add("이관 실패(" + tableLabel + "): " + reason);
            EtlExecutor.safeRollback(targetConn);
        } catch (Throwable failure) {
            EtlExecutor.safeRollback(targetConn);
            throw EtlExecutor.propagate(failure);
        } finally {
            // 마치지 않은 이 실행의 덤프·격리 키 파일은 지운다(마친 파일은 그대로).
            archive.close();
            EtlExecutor.safeClose(targetConn);
        }
        long durableWritten = state == null ? counts.written : state.count(t.source(), t.effectiveId());
        IsolationTally isolated = counts.isolated;
        return new TableExecution(
                new TableResult(t.source(), t.target(), counts.read, counts.transformed, durableWritten, errors,
                        List.of(), counts.nullified.columns(), EtlExecutor.resultMappingId(t), counts.lookupMisses.counts(),
                        isolated == null ? 0L : isolated.isolated(),
                        isolated == null ? List.of() : isolated.isolations()),
                sourceSessionFailed, rowFailureStopped,
                isolated == null ? Map.of() : isolated.maxPreservedKeys());
    }

    /** 보관 파일을 열거나 쓰지 못해 멈춘 표의 오류. 사유 코드만 싣고 경로·값은 싣지 않는다(ADR-0029 L3e). */
    private static String archiveFailure(TableMapping table, ArchiveWriteException failure) {
        return "보관 파일을 쓰지 못했습니다(" + MappingIndex.label(table) + "): " + failure.reason()
                + " — 이 표의 보관 파일은 지우고 적재를 멈췄습니다";
    }

    /** 행 변환·쓰기 실패로 run 이 멈춘 뒤의 테이블. 앞서 커밋된 checkpoint 수만 기록 건수로 보인다. */
    static TableResult notProcessed(TableMapping table, TableMapping stoppedAt,
                                    MigrationStateStore state) {
        long durableWritten = state == null ? 0L : state.count(table.source(), table.effectiveId());
        return new TableResult(table.source(), table.target(), 0L, 0L, durableWritten,
                List.of("적재 중단으로 처리하지 않음(" + MappingIndex.label(table) + "): 앞 테이블 "
                        + MappingIndex.label(stoppedAt) + " 의 행 실패 — RUN_STOPPED_BY_ROW_FAILURE"),
                List.of(), Map.of(), EtlExecutor.resultMappingId(table));
    }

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
                    || !EtlExecutor.isBlank(col.transform()) || !EtlExecutor.isBlank(col.codemap())) {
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
                                    + MappingIndex.label(t) + ", sourceDigest="
                                    + KeyDiagnostics.digest(checkpoint.sourceKey()) + ")");
                            return false;
                        }
                        if (!durable.rowChecksum().equals(checkpoint.rowChecksum())
                                || !durable.targetKey().equals(checkpoint.targetKey())
                                || !durable.targetTable().equalsIgnoreCase(checkpoint.targetTable())) {
                            reg.rollback(chunkCheckpoint);
                            errors.add("resume checkpoint/source checksum 불일치(" + MappingIndex.label(t)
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
                errors.add(EtlExecutor.rowFailureMessage(t, failure, firstOrdinal + index));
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
}
