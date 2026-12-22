package nuri.migration.etl;

import nuri.migration.archive.ArchiveRun;
import nuri.migration.archive.ArchiveRun.DumpOnlyRead;
import nuri.migration.archive.ArchiveRun.TableArchive;
import nuri.migration.archive.ArchiveWriteException;
import nuri.migration.jdbc.JdbcLobReader;
import nuri.migration.jdbc.SourceReadStatements;
import nuri.migration.keymap.KeyMapRegistry;
import nuri.migration.keymap.KeyMapRegistry.Checkpoint;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec.IdStrategy;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.source.SourceIntrospector;
import nuri.migration.state.KeyDiagnostics;
import nuri.migration.state.MigrationScratchIndex;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;

/**
 * {@link EtlExecutor}의 원천 읽기 계층 — keyset 페이지네이션, 비정렬 dry-run 스트리밍,
 * 자기참조 2-pass 키 선채번 및 보관 전용 테이블 덤프를 담당한다.
 */
public final class EtlSourceReader {

    private final int chunkSize;
    private final Supplier<KeysetSeenIdentities> seenIdentitiesSupplier;
    private final EtlRowTransformer rowTransformer;

    EtlSourceReader(int chunkSize,
                    Supplier<KeysetSeenIdentities> seenIdentitiesSupplier,
                    EtlRowTransformer rowTransformer) {
        this.chunkSize = chunkSize;
        this.seenIdentitiesSupplier = Objects.requireNonNull(seenIdentitiesSupplier, "seenIdentitiesSupplier");
        this.rowTransformer = Objects.requireNonNull(rowTransformer, "rowTransformer");
    }

    record SourcePage(List<Map<String, Object>> rows, boolean hasMore) {}

    @FunctionalInterface
    interface ChunkProcessor {
        boolean process(List<Map<String, Object>> chunk, EtlSourceQuerySupport.ChunkLookups lookups);
    }

    /** @return 끝까지 처리하면 true, 행 변환 실패로 멈추면 false */
    boolean streamUnorderedDryRun(Connection source, TableMapping table,
                                  EtlExecutor.TableCounts counts, ChunkProcessor processor) throws SQLException {
        if (!table.lookups().isEmpty()) {
            // [ADR-0029 L3d] 열린 결과를 읽는 동안 조회 문장을 보낼 수 없다. 규칙(LookupRules)이 먼저 막는다.
            throw new IllegalStateException(MappingIndex.label(table) + ": 조회 조인에는 순서 키가 필요합니다");
        }
        String sql = EtlSourceQuerySupport.buildSourcePageSql(table, false);
        boolean boundedVariableValues = "Microsoft SQL Server".equals(source.getMetaData().getDatabaseProductName());
        try (PreparedStatement statement = SourceReadStatements.prepare(source, sql)) {
            try (ResultSet result = statement.executeQuery()) {
                String[] labels = EtlSourceQuerySupport.lowerLabels(result.getMetaData());
                List<Map<String, Object>> chunk = new ArrayList<>(chunkSize);
                long retainedBytes = 0;
                while (result.next()) {
                    counts.read++;
                    Map<String, Object> row = EtlSourceQuerySupport.readRow(result, labels, boundedVariableValues);
                    chunk.add(row);
                    retainedBytes += EtlSourceQuerySupport.rowBytes(row);
                    if (chunk.size() == chunkSize || retainedBytes >= JdbcLobReader.PAGE_BYTES) {
                        if (!processor.process(chunk, EtlSourceQuerySupport.ChunkLookups.NONE)) {
                            return false;
                        }
                        chunk.clear();
                        retainedBytes = 0;
                    }
                }
                if (!chunk.isEmpty()) {
                    return processor.process(chunk, EtlSourceQuerySupport.ChunkLookups.NONE);
                }
            }
        }
        return true;
    }

    /** @return 끝까지 처리하면 true, 행 변환 실패로 멈추면 false */
    boolean readKeysetPages(Connection source, TableMapping table,
                            EtlExecutor.TableCounts counts, ChunkProcessor processor) throws SQLException {
        List<Object> cursor = null;
        // 표 전체의 중복 판정은 힙이 아니라 실행 전용 디스크 색인이 맡는다 — 행 수에 비례해 힙이 자라지 않는다.
        try (KeysetSeenIdentities seen = seenIdentitiesSupplier.get()) {
            boolean hasMore;
            do {
                SourcePage page = readSourcePage(source, table, cursor, counts.archive.columns());
                hasMore = page.hasMore();
                List<Map<String, Object>> accepted = new ArrayList<>(page.rows().size());
                for (Map<String, Object> row : page.rows()) {
                    counts.read++;
                    String sourceKey = rowTransformer.sourceKey(row, table);
                    if (!seen.firstSourceKey(sourceKey)) {
                        throw new SQLException(
                                "중복 source identity(" + table.source() + "): sourceDigest="
                                        + KeyDiagnostics.digest(sourceKey));
                    }
                    String orderDigest = EtlSourceQuerySupport.orderDigest(row, table);
                    if (!seen.firstOrderDigest(orderDigest)) {
                        throw new SQLException(
                                "중복 order identity(" + table.source() + "): orderDigest="
                                        + orderDigest);
                    }
                    // [ADR-0029 L3e] 읽은 행은 모두 덤프한다 — 재개로 건너뛸 행·격리할 행도 같은 읽기의 행이다.
                    counts.archive.row(row);
                    accepted.add(row);
                }
                // [ADR-0029 L3d] 페이지를 다 읽어 결과를 닫은 뒤, 같은 연결·같은 읽기 트랜잭션에서 조회 표를 읽는다.
                EtlSourceQuerySupport.ChunkLookups lookups = accepted.isEmpty()
                        ? EtlSourceQuerySupport.ChunkLookups.NONE
                        : EtlSourceQuerySupport.resolveLookups(source, table, accepted);
                if (!accepted.isEmpty() && !processor.process(accepted, lookups)) {
                    return false;
                }
                if (!page.rows().isEmpty()) {
                    cursor = EtlSourceQuerySupport.orderValues(page.rows().get(page.rows().size() - 1), table);
                }
                // Do not retain the previous large page while JDBC constructs the next one.
                accepted.clear();
                page.rows().clear();
            } while (hasMore);
            return true;
        }
    }

    /** {@code extraColumns} 는 같은 SELECT 에 더해 읽을 보관 컬럼이다(ADR-0029 L3e). */
    SourcePage readSourcePage(Connection source, TableMapping table,
                              List<Object> cursor, List<String> extraColumns) throws SQLException {
        String sql = EtlSourceQuerySupport.buildSourcePageSql(table, cursor != null, extraColumns);
        boolean boundedVariableValues = "Microsoft SQL Server".equals(source.getMetaData().getDatabaseProductName());
        try (PreparedStatement statement = SourceReadStatements.prepare(source, sql)) {
            if (cursor != null) {
                EtlSourceQuerySupport.bindSeek(statement, cursor);
            }
            statement.setMaxRows(chunkSize + 1);
            try (ResultSet result = statement.executeQuery()) {
                String[] labels = EtlSourceQuerySupport.lowerLabels(result.getMetaData());
                List<Map<String, Object>> rows = new ArrayList<>(chunkSize + 1);
                long retainedBytes = 0;
                boolean hasMore = false;
                while (result.next()) {
                    if (rows.size() == chunkSize || (!rows.isEmpty() && retainedBytes >= JdbcLobReader.PAGE_BYTES)) {
                        // Look ahead at ordering values only; do not allocate another large payload.
                        Map<String, Object> boundary = new LinkedHashMap<>();
                        for (int i = 0; i < labels.length; i++) {
                            for (String key : table.effectiveOrderKeys()) {
                                if (labels[i].equalsIgnoreCase(key)) boundary.put(labels[i], boundedVariableValues
                                        ? JdbcLobReader.read(result, i + 1, true)
                                        : JdbcLobReader.scalar(result, i + 1));
                            }
                        }
                        String lastOrderDigest = EtlSourceQuerySupport.orderDigest(rows.getLast(), table);
                        if (lastOrderDigest.equals(EtlSourceQuerySupport.orderDigest(boundary, table))) {
                            throw new SQLException(table.source()
                                    + ": keyset page 경계의 order identity 중복: orderDigest=" + lastOrderDigest);
                        }
                        hasMore = true;
                        break;
                    }
                    Map<String, Object> row = EtlSourceQuerySupport.readRow(result, labels, boundedVariableValues);
                    rows.add(row);
                    retainedBytes += EtlSourceQuerySupport.rowBytes(row);
                }
                return new SourcePage(rows, hasMore);
            }
        }
    }

    /**
     * [ADR-0029 L3e] 덤프만 하는 표를 keyset 으로 읽어 덤프한다(적재하지 않는다). 읽기·쓰기에 실패하면 실패를 남기고 남은
     * 표를 읽지 않는다 — 원천 SQL 실패면 false 를 돌려 읽기 세션을 되돌린다.
     */
    boolean dumpOnlyTables(Connection source, List<DumpOnlyRead> reads, ArchiveRun archives) {
        for (DumpOnlyRead read : reads) {
            TableMapping table = read.table();
            // 표 전체 order digest 중복 판정은 힙이 아니라 실행 전용 디스크 색인이 맡는다 — 대용량 보관 표 OOM 방지.
            try (TableArchive archive = archives.dumpOnlyTable(read);
                 KeysetSeenIdentities seen = seenIdentitiesSupplier.get()) {
                long rows = 0;
                List<Object> cursor = null;
                boolean hasMore;
                do {
                    SourcePage page = readSourcePage(source, table, cursor, List.of());
                    hasMore = page.hasMore();
                    for (Map<String, Object> row : page.rows()) {
                        rows++;
                        if (!seen.firstOrderDigest(EtlSourceQuerySupport.orderDigest(row, table))) {
                            throw new SQLException("ORDER_TUPLE_UNIQUENESS_UNPROVEN");
                        }
                        archive.row(row);
                    }
                    if (!page.rows().isEmpty()) {
                        cursor = EtlSourceQuerySupport.orderValues(page.rows().getLast(), table);
                    }
                    page.rows().clear();
                } while (hasMore);
                archive.complete(rows);
            } catch (SQLException failure) {
                String reason = failure instanceof JdbcLobReader.ContentReadException content
                        ? content.reason() : "SQL_EXECUTION_FAILED";
                archives.fail("보관 덤프 읽기 실패(" + table.source() + "): " + reason);
                return false;
            } catch (ArchiveWriteException failure) {
                archives.fail("보관 덤프를 쓰지 못했습니다(" + table.source() + "): " + failure.reason());
                return true;
            } catch (MigrationScratchIndex.ScratchIndexException failure) {
                // 실행 전용 임시 색인 장애는 행 거부가 아니라 실행 중단 사유다(readKeysetPages 와 동일 경계).
                throw failure;
            } catch (IllegalStateException failure) {
                // 정렬 키가 NULL·공백인 행이나 읽기에 없는 보관 컬럼 — 값은 싣지 않는다.
                archives.fail("보관 덤프를 마치지 못했습니다(" + table.source() + "): ARCHIVE_ROW_REJECTED");
                return true;
            }
        }
        return true;
    }

    /**
     * 자기참조 매핑의 키를 먼저 채번한다. [ADR-0029 L3c] 자기참조는 fkRef 가 자기 소스를 가리키고 그 소스의 부모(keymap
     * 소유 매핑)가 이 매핑일 때뿐이다. 소유 매핑이 아닌 매핑이 자기 소스를 가리키면 형제 소유 매핑의 keymap 을 번역할
     * 뿐이라(실행 순서가 소유 매핑을 먼저 둔다) 선채번하지 않는다.
     */
    void preMintSelfReferences(Connection sourceConnection, Connection targetConn, MappingIndex index,
                               TableMapping table, KeyMapRegistry registry) throws SQLException {
        boolean selfReference = table.columns().stream().anyMatch(column ->
                !isBlank(column.fkRef()) && index.sameSource(table, column.fkRef())
                        && (index.parent(column.fkRef()) == null || index.resolvesTo(column.fkRef(), table)));
        if (!selfReference) {
            return;
        }
        IdStrategy id = table.idStrategy();
        if (id == null || isBlank(id.sourceKey()) || isBlank(id.generator())) {
            throw new SQLException(table.source() + ": 자기참조 2-pass에는 완전한 idStrategy가 필수입니다");
        }
        if (table.effectiveOrderKeys().isEmpty()) {
            throw new SQLException(table.source()
                    + ": 자기참조 2-pass에는 명시적 orderBy/orderByKeys가 필수입니다");
        }

        Checkpoint reservation = registry.checkpoint();
        String sql = "SELECT " + SourceIntrospector.ident(id.sourceKey()) + " FROM "
                + SourceIntrospector.qualifiedIdent(table.source())
                + (isBlank(table.where()) ? "" : " WHERE " + table.where())
                + " ORDER BY " + EtlSourceQuerySupport.orderByClause(table);
        boolean boundedVariableValues = "Microsoft SQL Server".equals(sourceConnection.getMetaData().getDatabaseProductName());
        try (var seen = registry.reservationKeys();
             PreparedStatement statement = SourceReadStatements.prepare(sourceConnection, sql);
             ResultSet result = statement.executeQuery()) {
            while (result.next()) {
                Object raw = boundedVariableValues
                        ? JdbcLobReader.read(result, 1, true) : JdbcLobReader.scalar(result, 1);
                if (raw == null || raw.toString().isBlank()) {
                    throw new SQLException(table.source() + ": 자기참조 sourceKey가 null/blank입니다");
                }
                String legacyKey = raw.toString();
                if (!seen.add(legacyKey)) {
                    throw new SQLException(table.source() + ": 자기참조 sourceKey 중복: digest="
                            + KeyDiagnostics.digest(legacyKey));
                }
                registry.mintOrGet(table.source(), legacyKey, id.generator());
            }
        } catch (SQLException | RuntimeException e) {
            registry.rollback(reservation);
            throw e;
        }

        if (targetConn == null) {
            registry.accept(reservation);
            return;
        }
        try {
            registry.writePending(targetConn, reservation);
            targetConn.commit();
            registry.accept(reservation);
        } catch (SQLException e) {
            EtlExecutor.safeRollback(targetConn);
            registry.rollback(reservation);
            throw e;
        }
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}
