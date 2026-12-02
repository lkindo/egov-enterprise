package nuri.migration.profile;

import nuri.migration.artifact.ArtifactRedactionGuard;
import nuri.migration.artifact.PersonalDataPatterns;
import nuri.migration.discovery.CatalogObject;
import nuri.migration.discovery.CatalogSnapshot;
import nuri.migration.discovery.ObjectKind;
import nuri.migration.jdbc.JdbcLobReader;
import nuri.migration.jdbc.JvmFailureBoundary;
import nuri.migration.profile.ColumnProfiler.ColumnDeclaration;
import nuri.migration.profile.SourceProfile.ColumnProfile;
import nuri.migration.profile.SourceProfile.CommentEvidence;
import nuri.migration.profile.SourceProfile.TableProfile;
import nuri.migration.source.SourceIntrospector;

import java.io.IOException;
import java.io.InputStream;
import java.io.Reader;
import java.sql.Blob;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.SQLFeatureNotSupportedException;
import java.sql.SQLXML;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * inventory 의 테이블을 읽기 전용으로 한 번씩 훑어 {@link SourceProfile} 을 만든다(ADR-0029 결정 1 의 {@code profile}).
 *
 * <ul>
 *   <li>테이블·컬럼은 inventory 가 본 것만 읽는다. 식별자가 따옴표 없이 쓸 수 없는 모양이면 읽지 않고
 *       {@code SKIPPED_IDENTIFIER} 로 남긴다(적재기의 식별자 규칙과 같다).</li>
 *   <li>모든 테이블을 한 연결·한 트랜잭션에서 읽고 끝나면 롤백한다. 소스에 쓰지 않는다.</li>
 *   <li>SQL 오류는 그 테이블을 {@code FAILED} 와 SQLSTATE 로 남기고 다음 테이블로 간다. 산출물의 {@code complete}
 *       가 거짓이 되고, 실행기는 산출물을 쓴 뒤 실패로 끝낸다.</li>
 *   <li>코멘트는 JDBC REMARKS 로 다시 읽어 inventory 에 해시로 남은 코멘트와 대조한다. Oracle 은 드라이버가 REMARKS 를
 *       주지 않아 소유자 한정 사전 뷰에서 읽는다({@link #oracleColumnComments}).</li>
 *   <li>값은 적재기와 같은 {@link JdbcLobReader#scalar} 로 읽는다 — 드라이버 고유 시각 객체도 시각으로 센다.</li>
 * </ul>
 */
public final class SourceProfiler {

    private static final int FETCH_SIZE = 500;
    private static final String MYSQL = "MySQL";
    private static final String MARIADB = "MariaDB";
    private static final String ORACLE = "Oracle";
    static final int MAX_PROFILED_CHARS = 64 * 1024;

    public SourceProfile profile(Connection connection, CatalogSnapshot inventory, Long rowLimit) throws SQLException {
        Objects.requireNonNull(connection, "connection");
        Objects.requireNonNull(inventory, "inventory");
        if (rowLimit != null && rowLimit <= 0) {
            throw new IllegalArgumentException("rowLimit must be positive");
        }
        Map<String, Set<String>> commentHashes = commentHashes(inventory);
        Map<String, List<CatalogObject>> columnsByTable = columnsByTable(inventory);
        List<CatalogObject> tables = inventory.objects().stream()
                .filter(object -> object.kind() == ObjectKind.TABLE)
                .sorted(Comparator.comparing(SourceProfiler::tableKey))
                .toList();

        boolean autoCommit = connection.getAutoCommit();
        String product = connection.getMetaData().getDatabaseProductName();
        List<TableProfile> profiles = new ArrayList<>();
        try {
            // PostgreSQL 은 autocommit 이 꺼져 있어야 fetch size 만큼 나눠 읽는다(아니면 결과 전체를 메모리에 올린다).
            connection.setAutoCommit(false);
            for (CatalogObject table : tables) {
                profiles.add(profileTable(connection, product, table,
                        columnsByTable.getOrDefault(tableKey(table), List.of()), commentHashes, rowLimit));
            }
        } finally {
            connection.rollback();
            connection.setAutoCommit(autoCommit);
        }
        boolean complete = profiles.stream().allMatch(profile -> "PROFILED".equals(profile.status()));
        return new SourceProfile(SourceProfile.CURRENT_VERSION, rowLimit, complete, profiles);
    }

    private TableProfile profileTable(Connection connection, String product, CatalogObject table,
                                      List<CatalogObject> columns, Map<String, Set<String>> commentHashes,
                                      Long rowLimit) throws SQLException {
        List<ColumnDeclaration> declarations = columns.stream()
                .map(SourceProfiler::declaration)
                .sorted(Comparator.comparing(ColumnDeclaration::ordinal,
                        Comparator.nullsLast(Comparator.naturalOrder())).thenComparing(ColumnDeclaration::name))
                .toList();
        boolean oracle = ORACLE.equals(product);
        Map<String, String> remarks = oracle ? oracleColumnComments(connection, table) : columnRemarks(connection, table);
        CommentEvidence tableComment = comment(oracle ? oracleTableComment(connection, table)
                        : tableRemarks(connection, table),
                commentHashes.get(commentKey(table.catalog(), table.schema(), table.name())));
        String qualified = qualifiedSource(table);
        if (qualified == null || declarations.isEmpty()
                || declarations.stream().anyMatch(column -> !safeIdentifier(column.name()))) {
            return new TableProfile(table.catalog(), table.schema(), table.name(), "SKIPPED_IDENTIFIER", null,
                    null, 0L, false, tableComment, unscanned(declarations, table, remarks, commentHashes));
        }
        List<ColumnProfiler> profilers = declarations.stream().map(column -> new ColumnProfiler()).toList();
        String select = "SELECT " + String.join(", ", declarations.stream().map(ColumnDeclaration::name).toList())
                + " FROM " + qualified
                + (rowLimit != null && isMySqlFamily(product) ? " LIMIT " + capLimit(rowLimit) : "");
        long scanned = 0;
        boolean truncated = false;
        try (Statement statement = connection.createStatement(
                ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY)) {
            // MySQL Connector/J 는 Integer.MIN_VALUE 일 때만 행을 하나씩 흘려 보낸다.
            statement.setFetchSize(MYSQL.equals(product) ? Integer.MIN_VALUE : FETCH_SIZE);
            applyRowLimit(statement, rowLimit);
            try (ResultSet rows = statement.executeQuery(select)) {
                int[] columnTypes = columnTypes(rows.getMetaData(), profilers.size());
                while (rows.next()) {
                    if (rowLimit != null && scanned >= rowLimit) {
                        truncated = true;
                        break;
                    }
                    scanned++;
                    for (int index = 0; index < profilers.size(); index++) {
                        profileCell(rows, columnTypes[index], index + 1, profilers.get(index));
                    }
                }
            }
        } catch (SQLException failure) {
            connection.rollback();
            // 값 읽기 도우미의 고정 사유(일광절약 간격 등)는 SQLSTATE 가 없다 — 사유를 따로 남겨야 운영자가 원인을 안다.
            String reason = failure instanceof JdbcLobReader.ContentReadException content
                    ? content.reason()
                    : (failure instanceof ProfileLobReadException ? failure.getMessage() : null);
            return new TableProfile(table.catalog(), table.schema(), table.name(), "FAILED",
                    sqlState(failure), reason, 0L, false, tableComment,
                    unscanned(declarations, table, remarks, commentHashes));
        }
        List<ColumnProfile> columnProfiles = new ArrayList<>();
        for (int index = 0; index < declarations.size(); index++) {
            ColumnDeclaration declaration = declarations.get(index);
            columnProfiles.add(profilers.get(index).finish(declaration,
                    columnComment(table, declaration.name(), remarks, commentHashes)));
        }
        return new TableProfile(table.catalog(), table.schema(), table.name(), "PROFILED", null, null,
                scanned, truncated, tableComment, columnProfiles);
    }

    private static boolean isMySqlFamily(String product) {
        return MYSQL.equals(product) || MARIADB.equals(product);
    }

    private static long capLimit(long rowLimit) {
        return rowLimit == Long.MAX_VALUE ? Long.MAX_VALUE : rowLimit + 1L;
    }

    private static void applyRowLimit(Statement statement, Long rowLimit) throws SQLException {
        if (rowLimit == null) {
            return;
        }
        long maxRows = capLimit(rowLimit);
        if (maxRows <= Integer.MAX_VALUE) {
            statement.setMaxRows((int) maxRows);
            return;
        }
        try {
            statement.setLargeMaxRows(maxRows);
        } catch (SQLFeatureNotSupportedException | UnsupportedOperationException ignored) {
            // 2^31-1 초과는 드라이버가 지원하지 않으면 행 루프의 rowLimit 으로 멈춘다.
        }
    }

    private static int[] columnTypes(ResultSetMetaData rowMeta, int count) throws SQLException {
        int[] types = new int[count];
        for (int index = 0; index < count; index++) {
            types[index] = rowMeta == null ? Types.OTHER : rowMeta.getColumnType(index + 1);
        }
        return types;
    }

    private static void profileCell(ResultSet rows, int jdbcType, int column, ColumnProfiler profiler)
            throws SQLException {
        if (jdbcType == Types.BINARY || jdbcType == Types.VARBINARY || jdbcType == Types.LONGVARBINARY) {
            try (InputStream stream = rows.getBinaryStream(column)) {
                if (stream == null) {
                    profiler.accept(null);
                } else {
                    profiler.acceptLob();
                }
                return;
            } catch (IOException failure) {
                JvmFailureBoundary.rethrowSuppressedFatal(failure);
                throw new ProfileLobReadException("LOB_READ_FAILED");
            } catch (SQLFeatureNotSupportedException unsupported) {
                // getBinaryStream 을 지원하지 않는 드라이버는 아래 scalar 경로로 물러나고 locator 를 정리한다.
            }
        }
        if (jdbcType == Types.LONGVARCHAR || jdbcType == Types.LONGNVARCHAR) {
            try (Reader reader = rows.getCharacterStream(column)) {
                if (reader == null) {
                    profiler.accept(null);
                    return;
                }
                StringBuilder text = new StringBuilder();
                char[] buffer = new char[4096];
                while (text.length() <= MAX_PROFILED_CHARS) {
                    int remaining = MAX_PROFILED_CHARS + 1 - text.length();
                    int read = reader.read(buffer, 0, Math.min(buffer.length, remaining));
                    if (read < 0) {
                        break;
                    }
                    if (read == 0) {
                        throw new ProfileLobReadException("LOB_READ_STALLED");
                    }
                    text.append(buffer, 0, read);
                }
                // 최대 MAX_PROFILED_CHARS + 1 자까지만 힙에 올려 길이 초과(LENGTH_EXCEEDED)와 개인정보 패턴 신호를 유지한다.
                profiler.accept(text.toString());
                return;
            } catch (IOException failure) {
                JvmFailureBoundary.rethrowSuppressedFatal(failure);
                throw new ProfileLobReadException("LOB_READ_FAILED");
            } catch (SQLFeatureNotSupportedException unsupported) {
                // getCharacterStream 을 지원하지 않는 드라이버는 아래 scalar 경로로 물러난다.
            }
        }
        Object value = JdbcLobReader.scalar(rows, column);
        try {
            profiler.accept(value);
        } finally {
            releaseValue(value);
        }
    }

    private static void releaseValue(Object value) {
        if (value instanceof Blob blob) {
            try {
                blob.free();
            } catch (SQLException | AbstractMethodError ignored) {
                // 컬럼 집계가 끝난 뒤 최선으로 LOB locator 를 반납한다.
            }
        } else if (value instanceof Clob clob) {
            try {
                clob.free();
            } catch (SQLException | AbstractMethodError ignored) {
                // 컬럼 집계가 끝난 뒤 최선으로 LOB locator 를 반납한다.
            }
        } else if (value instanceof SQLXML xml) {
            try {
                xml.free();
            } catch (SQLException | AbstractMethodError ignored) {
                // 컬럼 집계가 끝난 뒤 최선으로 SQLXML locator 를 반납한다.
            }
        } else if (value instanceof InputStream stream) {
            try {
                stream.close();
            } catch (IOException ignored) {
                // 스트림 정리는 최선으로 마친다.
            }
        } else if (value instanceof Reader reader) {
            try {
                reader.close();
            } catch (IOException ignored) {
                // 리더 정리는 최선으로 마친다.
            }
        }
    }

    private static List<ColumnProfile> unscanned(List<ColumnDeclaration> declarations, CatalogObject table,
                                                 Map<String, String> remarks,
                                                 Map<String, Set<String>> commentHashes) {
        return declarations.stream()
                .map(declaration -> new ColumnProfiler().finish(declaration,
                        columnComment(table, declaration.name(), remarks, commentHashes)))
                .toList();
    }

    private static CommentEvidence columnComment(CatalogObject table, String column, Map<String, String> remarks,
                                                 Map<String, Set<String>> commentHashes) {
        return comment(remarks.get(column),
                commentHashes.get(commentKey(table.catalog(), table.schema(), table.name() + "." + column)));
    }

    /** JDBC 코멘트를 inventory 해시와 대조하고, 개인정보·자격처럼 보이는 부분을 가린다. */
    static CommentEvidence comment(String remarks, Set<String> inventoryHashes) {
        boolean inInventory = inventoryHashes != null && !inventoryHashes.isEmpty();
        if (remarks == null || remarks.isBlank()) {
            return new CommentEvidence(null, false, null, inInventory ? "INVENTORY_ONLY" : "ABSENT");
        }
        String match = !inInventory ? "NOT_IN_INVENTORY"
                : inventoryHashes.contains(CatalogObject.definitionHash(remarks)) ? "MATCH" : "MISMATCH";
        String redacted = PersonalDataPatterns.redact(remarks);
        if (ArtifactRedactionGuard.isSensitiveText(redacted)) {
            return new CommentEvidence(null, false, "CREDENTIAL_LIKE", match);
        }
        return new CommentEvidence(redacted, !redacted.equals(remarks), null, match);
    }

    /**
     * 컬럼 코멘트. MySQL 처럼 inventory 의 카탈로그({@code def})를 메타데이터 조회가 받지 않는 드라이버가 있어,
     * 카탈로그를 주고 한 줄도 없으면 카탈로그 없이 한 번 더 묻는다. 읽지 못하면 코멘트가 없는 것으로 본다.
     */
    private static Map<String, String> columnRemarks(Connection connection, CatalogObject table) {
        Map<String, String> remarks = columnRemarks(connection, table, table.catalog());
        return remarks.isEmpty() && table.catalog() != null ? columnRemarks(connection, table, null) : remarks;
    }

    private static Map<String, String> columnRemarks(Connection connection, CatalogObject table, String catalog) {
        Map<String, String> remarks = new HashMap<>();
        try (ResultSet rows = connection.getMetaData().getColumns(catalog, table.schema(), table.name(), null)) {
            while (rows.next()) {
                if (table.name().equals(rows.getString("TABLE_NAME"))) {
                    String column = rows.getString("COLUMN_NAME");
                    String text = rows.getString("REMARKS");
                    if (column != null && text != null) {
                        remarks.put(column, text);
                    }
                }
            }
        } catch (SQLException failure) {
            return Map.of();
        }
        return remarks;
    }

    private static String tableRemarks(Connection connection, CatalogObject table) {
        String remarks = tableRemarks(connection, table, table.catalog());
        return remarks == null && table.catalog() != null ? tableRemarks(connection, table, null) : remarks;
    }

    private static String tableRemarks(Connection connection, CatalogObject table, String catalog) {
        try (ResultSet rows = connection.getMetaData().getTables(catalog, table.schema(), table.name(), null)) {
            while (rows.next()) {
                if (table.name().equals(rows.getString("TABLE_NAME"))) {
                    return rows.getString("REMARKS");
                }
            }
        } catch (SQLException failure) {
            return null;
        }
        return null;
    }

    /**
     * Oracle 컬럼 코멘트. ojdbc 는 연결 속성 {@code remarksReporting} 이 꺼져 있으면(기본) REMARKS 를 null 로 주므로
     * (ojdbc11 23.26.3 실측) 소유자 한정 사전 뷰 {@code ALL_COL_COMMENTS} 에서 읽는다(ADR-0029 L4-B R2). discovery 와 가시성 증명은 바꾸지 않아
     * inventory 에는 Oracle 코멘트 해시가 없고, 대조는 {@code NOT_IN_INVENTORY} 다. 읽지 못하면 코멘트가 없는 것으로 본다.
     */
    private static Map<String, String> oracleColumnComments(Connection connection, CatalogObject table) {
        String owner = owner(table);
        if (owner == null) {
            return Map.of();
        }
        Map<String, String> remarks = new HashMap<>();
        try (PreparedStatement statement = connection.prepareStatement(
                "SELECT COLUMN_NAME, COMMENTS FROM ALL_COL_COMMENTS WHERE OWNER = ? AND TABLE_NAME = ?")) {
            statement.setString(1, owner);
            statement.setString(2, table.name());
            try (ResultSet rows = statement.executeQuery()) {
                // COLUMN_NAME 은 NOT NULL 이다. 코멘트가 없는 컬럼의 null 은 comment() 가 없는 것으로 본다.
                while (rows.next()) {
                    remarks.put(rows.getString(1), rows.getString(2));
                }
            }
        } catch (SQLException failure) {
            return Map.of();
        }
        return remarks;
    }

    /** Oracle 표 코멘트. {@link #oracleColumnComments} 와 같은 이유로 {@code ALL_TAB_COMMENTS} 에서 읽는다. */
    private static String oracleTableComment(Connection connection, CatalogObject table) {
        String owner = owner(table);
        if (owner == null) {
            return null;
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "SELECT COMMENTS FROM ALL_TAB_COMMENTS WHERE OWNER = ? AND TABLE_NAME = ?")) {
            statement.setString(1, owner);
            statement.setString(2, table.name());
            try (ResultSet rows = statement.executeQuery()) {
                return rows.next() ? rows.getString(1) : null;
            }
        } catch (SQLException failure) {
            return null;
        }
    }

    /** 표를 가진 소유자 — 스키마, 없으면 카탈로그다({@link #qualifiedSource} 와 같은 순서). */
    private static String owner(CatalogObject table) {
        if (table.schema() != null && !table.schema().isBlank()) {
            return table.schema();
        }
        return table.catalog() != null && !table.catalog().isBlank() ? table.catalog() : null;
    }

    private static Map<String, Set<String>> commentHashes(CatalogSnapshot inventory) {
        Map<String, Set<String>> hashes = new HashMap<>();
        for (CatalogObject object : inventory.objects()) {
            if (object.kind() == ObjectKind.COMMENT && object.definitionHash() != null) {
                hashes.computeIfAbsent(commentKey(object.catalog(), object.schema(), object.name()),
                        key -> new HashSet<>()).add(object.definitionHash());
            }
        }
        return hashes;
    }

    private static Map<String, List<CatalogObject>> columnsByTable(CatalogSnapshot inventory) {
        Map<String, List<CatalogObject>> columns = new LinkedHashMap<>();
        for (CatalogObject object : inventory.objects()) {
            if (object.kind() != ObjectKind.COLUMN) {
                continue;
            }
            String parent = object.attributes().get("parentTable");
            if (parent == null) {
                continue;
            }
            columns.computeIfAbsent(commentKey(object.catalog(), object.schema(), parent),
                    key -> new ArrayList<>()).add(object);
        }
        return columns;
    }

    private static ColumnDeclaration declaration(CatalogObject column) {
        Map<String, String> attributes = column.attributes();
        String name = attributes.get("originalName");
        if (name == null) {
            String parent = attributes.getOrDefault("parentTable", "");
            name = column.name().startsWith(parent + ".") ? column.name().substring(parent.length() + 1)
                    : column.name();
        }
        return new ColumnDeclaration(name, integer(attributes.get("ordinal")), attributes.get("nativeType"),
                integer(attributes.get("jdbcType")), longValue(attributes.get("size")),
                integer(attributes.get("scale")), bool(attributes.get("nullable")));
    }

    private static String qualifiedSource(CatalogObject table) {
        String owner = table.schema() != null && !table.schema().isBlank() ? table.schema() : table.catalog();
        if (table.quoted() || !safeIdentifier(table.name())
                || (owner != null && !owner.isBlank() && !safeIdentifier(owner))) {
            return null;
        }
        String identifier = owner == null || owner.isBlank() ? table.name() : owner + "." + table.name();
        return SourceIntrospector.qualifiedIdent(identifier);
    }

    private static boolean safeIdentifier(String value) {
        return value != null && value.matches("[A-Za-z_][A-Za-z0-9_$]*");
    }

    private static String tableKey(CatalogObject table) {
        return commentKey(table.catalog(), table.schema(), table.name());
    }

    private static String commentKey(String catalog, String schema, String name) {
        return String.valueOf(catalog) + '\u0000' + schema + '\u0000' + name;
    }

    private static String sqlState(SQLException failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql && sql.getSQLState() != null
                    && sql.getSQLState().matches("[0-9A-Z]{5}")) {
                return sql.getSQLState();
            }
        }
        return null;
    }

    private static Integer integer(String value) {
        try {
            return value == null ? null : Integer.valueOf(value);
        } catch (NumberFormatException failure) {
            return null;
        }
    }

    private static Long longValue(String value) {
        try {
            return value == null ? null : Long.valueOf(value);
        } catch (NumberFormatException failure) {
            return null;
        }
    }

    private static Boolean bool(String value) {
        return value == null ? null : Boolean.valueOf(value);
    }

    private static final class ProfileLobReadException extends SQLException {
        private ProfileLobReadException(String reason) {
            super(reason);
        }
    }
}
