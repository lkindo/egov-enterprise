package nuri.migration.profile;

import nuri.migration.discovery.CatalogObject;
import nuri.migration.discovery.CatalogObject.ObjectReference;
import nuri.migration.discovery.CatalogSnapshot;
import nuri.migration.discovery.ObjectKind;
import nuri.migration.profile.SourceProfile.ColumnProfile;
import nuri.migration.profile.SourceProfile.TableProfile;
import org.junit.jupiter.api.Test;

import org.mockito.InOrder;

import java.io.ByteArrayInputStream;
import java.io.StringReader;
import java.sql.Blob;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLXML;
import java.sql.Statement;
import java.sql.Types;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

class SourceProfilerTest {

    private static final AtomicInteger SEQUENCE = new AtomicInteger();

    private final SourceProfiler profiler = new SourceProfiler();

    @Test
    void profilesInventoryTablesComparesCommentsAndRedactsWithoutWritingToTheSource() throws Exception {
        try (Connection connection = h2()) {
            seed(connection, 12);
            List<CatalogObject> objects = new ArrayList<>(table("LEGACY_USER", false));
            objects.addAll(columns("LEGACY_USER", "USER_ID", "STAT_CD", "HP_NO", "REG_YMD"));
            objects.add(comment("LEGACY_USER.STAT_CD", "상태코드"));
            objects.add(comment("LEGACY_USER.HP_NO", "예전 코멘트"));
            connection.setReadOnly(true);

            SourceProfile profile = profiler.profile(connection, snapshot(objects), null);

            assertThat(connection.getAutoCommit()).isTrue();
            assertThat(profile.complete()).isTrue();
            TableProfile table = profile.tables().getFirst();
            assertThat(table.status()).isEqualTo("PROFILED");
            assertThat(table.rowsScanned()).isEqualTo(12);
            assertThat(table.truncated()).isFalse();
            assertThat(table.comment().text()).isNull();
            assertThat(table.comment().withheld()).isEqualTo("CREDENTIAL_LIKE");
            assertThat(table.columns()).extracting(ColumnProfile::name)
                    .containsExactly("USER_ID", "STAT_CD", "HP_NO", "REG_YMD");

            ColumnProfile status = column(table, "STAT_CD");
            assertThat(status.comment().text()).isEqualTo("상태코드");
            assertThat(status.comment().inventoryMatch()).isEqualTo("MATCH");
            assertThat(status.valueFrequencies()).isNotEmpty();

            ColumnProfile phone = column(table, "HP_NO");
            assertThat(phone.comment().inventoryMatch()).isEqualTo("MISMATCH");
            assertThat(phone.comment().redacted()).isTrue();
            assertThat(phone.comment().text()).isEqualTo("연락처 예: [REDACTED:PHONE]");
            assertThat(phone.frequencyOmittedReason()).isEqualTo("PERSONAL_PATTERN");

            assertThat(column(table, "USER_ID").comment().inventoryMatch()).isEqualTo("ABSENT");
            assertThat(column(table, "REG_YMD").comment().inventoryMatch()).isEqualTo("NOT_IN_INVENTORY");
            assertThat(column(table, "REG_YMD").patternMatches()).containsEntry("YMD8", 12L);
            try (var rows = connection.createStatement().executeQuery("SELECT count(*) FROM LEGACY_USER")) {
                rows.next();
                assertThat(rows.getLong(1)).isEqualTo(12);
            }
        }
    }

    @Test
    void rowLimitTruncatesAndUnreadableOrMissingTablesMakeTheProfileIncomplete() throws Exception {
        try (Connection connection = h2()) {
            seed(connection, 9);
            List<CatalogObject> objects = new ArrayList<>(table("LEGACY_USER", false));
            objects.addAll(columns("LEGACY_USER", "USER_ID", "STAT_CD", "HP_NO", "REG_YMD"));
            objects.addAll(table("Quoted Name", true));
            objects.addAll(columns("Quoted Name", "ID"));
            objects.addAll(table("GONE_TABLE", false));
            objects.addAll(columns("GONE_TABLE", "ID"));

            SourceProfile profile = profiler.profile(connection, snapshot(objects), 5L);

            assertThat(profile.complete()).isFalse();
            assertThat(profile.rowLimit()).isEqualTo(5L);
            TableProfile user = profile.tables().stream().filter(t -> t.name().equals("LEGACY_USER")).findFirst()
                    .orElseThrow();
            assertThat(user.rowsScanned()).isEqualTo(5);
            assertThat(user.truncated()).isTrue();
            TableProfile quoted = profile.tables().stream().filter(t -> t.name().equals("Quoted Name")).findFirst()
                    .orElseThrow();
            assertThat(quoted.status()).isEqualTo("SKIPPED_IDENTIFIER");
            TableProfile gone = profile.tables().stream().filter(t -> t.name().equals("GONE_TABLE")).findFirst()
                    .orElseThrow();
            assertThat(gone.status()).isEqualTo("FAILED");
            assertThat(gone.failureSqlState()).matches("[0-9A-Z]{5}");
            assertThat(gone.columns()).singleElement().satisfies(column -> assertThat(column.rows()).isZero());
        }
    }

    @Test
    void ownerFallsBackToTheCatalogAndCommentsAreFoundWithoutAnUnknownCatalog() throws Exception {
        try (Connection connection = h2()) {
            seed(connection, 6);
            List<CatalogObject> objects = new ArrayList<>(List.of(new CatalogObject(ObjectKind.TABLE, "PUBLIC", null,
                    "LEGACY_USER", false, null, null, List.of(), Map.of())));
            objects.add(new CatalogObject(ObjectKind.COLUMN, "PUBLIC", null, "LEGACY_USER.STAT_CD", false, null,
                    null, List.of(), Map.of("parentTable", "LEGACY_USER", "size", "1", "nullable", "false",
                    "nativeType", "CHAR", "jdbcType", "1", "scale", "x")));
            objects.add(new CatalogObject(ObjectKind.TABLE, null, "bad schema", "BAD", false, null, null,
                    List.of(), Map.of()));

            SourceProfile profile = profiler.profile(connection, snapshot(objects), null);

            TableProfile user = profile.tables().stream().filter(t -> t.name().equals("LEGACY_USER")).findFirst()
                    .orElseThrow();
            assertThat(user.status()).isEqualTo("PROFILED");
            assertThat(user.rowsScanned()).isEqualTo(6);
            ColumnProfile status = user.columns().getFirst();
            assertThat(status.name()).isEqualTo("STAT_CD");
            assertThat(status.declaredSize()).isEqualTo(1L);
            assertThat(status.declaredNullable()).isFalse();
            assertThat(status.jdbcType()).isEqualTo(1);
            assertThat(status.declaredScale()).isNull();
            assertThat(status.comment().text()).isEqualTo("상태코드");
            assertThat(user.comment().withheld()).isEqualTo("CREDENTIAL_LIKE");
            TableProfile bad = profile.tables().stream().filter(t -> t.name().equals("BAD")).findFirst()
                    .orElseThrow();
            assertThat(bad.status()).isEqualTo("SKIPPED_IDENTIFIER");
            assertThat(profile.complete()).isFalse();
        }
    }

    @Test
    void readsInOneRolledBackTransactionWithTheDriverSpecificFetchSizeAndRestoresAutocommit() throws Exception {
        for (String product : List.of("MySQL", "PostgreSQL")) {
            Connection connection = mock(Connection.class);
            DatabaseMetaData metadata = mock(DatabaseMetaData.class);
            Statement statement = mock(Statement.class);
            ResultSet empty = mock(ResultSet.class);
            given(connection.getAutoCommit()).willReturn(true);
            given(connection.getMetaData()).willReturn(metadata);
            given(metadata.getDatabaseProductName()).willReturn(product);
            given(metadata.getColumns(any(), any(), any(), any())).willReturn(empty);
            given(metadata.getTables(any(), any(), any(), any())).willReturn(empty);
            given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                    .willReturn(statement);
            given(statement.executeQuery(any())).willReturn(empty);
            List<CatalogObject> objects = new ArrayList<>(table("LEGACY_USER", false));
            objects.addAll(columns("LEGACY_USER", "USER_ID"));

            profiler.profile(connection, snapshot(objects), null);

            InOrder order = inOrder(connection, statement);
            order.verify(connection).setAutoCommit(false);
            order.verify(statement).setFetchSize(product.equals("MySQL") ? Integer.MIN_VALUE : 500);
            order.verify(statement).executeQuery("SELECT USER_ID FROM PUBLIC.LEGACY_USER");
            order.verify(connection).rollback();
            order.verify(connection).setAutoCommit(true);
        }
    }

    @Test
    void aFailingTableIsRolledBackBeforeTheNextTableIsRead() throws Exception {
        Connection connection = mock(Connection.class);
        DatabaseMetaData metadata = mock(DatabaseMetaData.class);
        Statement statement = mock(Statement.class);
        ResultSet empty = mock(ResultSet.class);
        given(connection.getMetaData()).willReturn(metadata);
        given(metadata.getColumns(any(), any(), any(), any())).willReturn(empty);
        given(metadata.getTables(any(), any(), any(), any())).willReturn(empty);
        given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                .willReturn(statement);
        given(statement.executeQuery(any())).willThrow(new java.sql.SQLException("gone", "42P01"));
        List<CatalogObject> objects = new ArrayList<>(table("ONE", false));
        objects.addAll(columns("ONE", "ID"));

        SourceProfile profile = profiler.profile(connection, snapshot(objects), null);

        assertThat(profile.tables().getFirst().failureSqlState()).isEqualTo("42P01");
        assertThat(profile.tables().getFirst().failureReason()).isNull();
        verify(connection, times(2)).rollback();
    }

    /**
     * ADR-0029 L4-B R1 — 값 읽기 도우미가 고정 사유로 멈추면(일광절약 간격의 지역 일시 등) SQLSTATE 가 없다. 그 사유를 FAILED
     * 행에 남겨야 운영자가 원인을 알고, 다음 테이블은 그대로 읽는다. 드라이버 문구는 싣지 않는다.
     */
    @Test
    void aValueReadStopKeepsItsFixedReasonOnTheFailedTable() throws Exception {
        TimeZone original = TimeZone.getDefault();
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("Asia/Seoul"));
            Connection connection = mock(Connection.class);
            DatabaseMetaData metadata = mock(DatabaseMetaData.class);
            given(connection.getMetaData()).willReturn(metadata);
            given(metadata.getDatabaseProductName()).willReturn("Vendor");
            ResultSet empty = mock(ResultSet.class);
            given(metadata.getColumns(any(), any(), any(), any())).willReturn(empty);
            given(metadata.getTables(any(), any(), any(), any())).willReturn(empty);
            Statement statement = mock(Statement.class);
            given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                    .willReturn(statement);
            ResultSet gapRows = mock(ResultSet.class);
            given(statement.executeQuery("SELECT LOGIN_AT FROM PUBLIC.GAP")).willReturn(gapRows);
            given(gapRows.next()).willReturn(true, false);
            ResultSetMetaData rowMetadata = mock(ResultSetMetaData.class);
            given(gapRows.getMetaData()).willReturn(rowMetadata);
            given(rowMetadata.getColumnType(1)).willReturn(Types.TIMESTAMP);
            given(rowMetadata.getColumnClassName(1)).willReturn("vendor.sql.TIMESTAMP");
            given(rowMetadata.getColumnTypeName(1)).willReturn("TIMESTAMP");
            given(gapRows.getObject(1, LocalDateTime.class)).willReturn(LocalDateTime.of(1987, 5, 10, 2, 30));
            given(statement.executeQuery("SELECT ID FROM PUBLIC.NEXT")).willReturn(empty);
            List<CatalogObject> objects = new ArrayList<>(table("GAP", false));
            objects.addAll(columns("GAP", "LOGIN_AT"));
            objects.addAll(table("NEXT", false));
            objects.addAll(columns("NEXT", "ID"));

            SourceProfile profile = profiler.profile(connection, snapshot(objects), null);

            assertThat(profile.complete()).isFalse();
            TableProfile gap = profile.tables().stream().filter(t -> t.name().equals("GAP")).findFirst().orElseThrow();
            assertThat(gap.status()).isEqualTo("FAILED");
            assertThat(gap.failureSqlState()).isNull();
            assertThat(gap.failureReason()).isEqualTo("LOCAL_TIMESTAMP_IN_ZONE_GAP");
            TableProfile next = profile.tables().stream().filter(t -> t.name().equals("NEXT")).findFirst().orElseThrow();
            assertThat(next.status()).isEqualTo("PROFILED");
            assertThat(next.failureReason()).isNull();
        } finally {
            TimeZone.setDefault(original);
        }
    }

    /**
     * ADR-0029 L4-B R2 — ojdbc 는 REMARKS 를 주지 않으므로 Oracle 코멘트는 소유자 한정 사전 뷰에서 읽는다. inventory 에는
     * 해시가 없어 대조는 NOT_IN_INVENTORY 다. R1 — 값은 적재기와 같은 {@code JdbcLobReader.scalar} 로 읽어 드라이버 고유
     * 시각 객체도 시각으로 센다.
     */
    @Test
    void oracleCommentsComeFromOwnerScopedDictionaryViewsAndDriverTimestampsCountAsTemporal() throws Exception {
        Connection connection = mock(Connection.class);
        DatabaseMetaData metadata = mock(DatabaseMetaData.class);
        given(connection.getMetaData()).willReturn(metadata);
        given(metadata.getDatabaseProductName()).willReturn("Oracle");
        // 드라이버 메타데이터는 코멘트를 주지 않는다(ojdbc 의 REMARKS 는 null) — 사전 뷰를 읽지 않으면 코멘트가 사라진다.
        ResultSet noRemarks = mock(ResultSet.class);
        given(metadata.getColumns(any(), any(), any(), any())).willReturn(noRemarks);
        given(metadata.getTables(any(), any(), any(), any())).willReturn(noRemarks);
        PreparedStatement columnComments = dictionary(connection, ORACLE_COLUMN_COMMENTS);
        ResultSet columnRows = mock(ResultSet.class);
        given(columnComments.executeQuery()).willReturn(columnRows);
        given(columnRows.next()).willReturn(true, true, false);
        given(columnRows.getString(1)).willReturn("STAT_CD", "END_DT");
        given(columnRows.getString(2)).willReturn("상태코드", (String) null);
        PreparedStatement tableComments = dictionary(connection, ORACLE_TABLE_COMMENTS);
        ResultSet tableRows = mock(ResultSet.class);
        given(tableComments.executeQuery()).willReturn(tableRows);
        given(tableRows.next()).willReturn(true);
        given(tableRows.getString(1)).willReturn("레거시 사용자");
        Statement statement = mock(Statement.class);
        given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                .willReturn(statement);
        ResultSet rows = mock(ResultSet.class);
        given(statement.executeQuery("SELECT STAT_CD, END_DT FROM PUBLIC.LEGACY_USER")).willReturn(rows);
        given(rows.next()).willReturn(true, false);
        ResultSetMetaData rowMetadata = mock(ResultSetMetaData.class);
        given(rows.getMetaData()).willReturn(rowMetadata);
        given(rowMetadata.getColumnType(1)).willReturn(Types.CHAR);
        given(rowMetadata.getColumnType(2)).willReturn(Types.TIMESTAMP);
        given(rowMetadata.getColumnClassName(2)).willReturn("oracle.sql.TIMESTAMP");
        given(rows.getObject(1)).willReturn("A  ");
        given(rows.getObject(2)).willReturn(new Object());
        given(rows.getObject(2, LocalDateTime.class)).willReturn(LocalDateTime.of(2024, 1, 31, 13, 45, 10, 123456000));
        List<CatalogObject> objects = new ArrayList<>(table("LEGACY_USER", false));
        objects.addAll(columns("LEGACY_USER", "STAT_CD", "END_DT"));

        TableProfile table = profiler.profile(connection, snapshot(objects), null).tables().getFirst();

        assertThat(table.status()).isEqualTo("PROFILED");
        assertThat(table.comment().text()).isEqualTo("레거시 사용자");
        assertThat(table.comment().inventoryMatch()).isEqualTo("NOT_IN_INVENTORY");
        ColumnProfile status = column(table, "STAT_CD");
        assertThat(status.comment().text()).isEqualTo("상태코드");
        assertThat(status.comment().inventoryMatch()).isEqualTo("NOT_IN_INVENTORY");
        assertThat(status.trailingSpaces()).isEqualTo(1);
        ColumnProfile end = column(table, "END_DT");
        assertThat(end.comment().inventoryMatch()).isEqualTo("ABSENT");
        assertThat(end.temporalValues()).isEqualTo(1);
        assertThat(end.otherValues()).isZero();
        assertThat(end.minYear()).isEqualTo(2024);
        for (PreparedStatement dictionary : List.of(columnComments, tableComments)) {
            verify(dictionary).setString(1, "PUBLIC");
            verify(dictionary).setString(2, "LEGACY_USER");
        }
        verify(metadata, never()).getColumns(any(), any(), any(), any());
        verify(metadata, never()).getTables(any(), any(), any(), any());
    }

    /** 스키마가 비면 카탈로그를 소유자로 쓰고, 소유자가 없으면 묻지 않으며, 사전 뷰를 읽지 못하면 코멘트가 없는 것이다. */
    @Test
    void oracleDictionaryOwnerFallsBackToTheCatalogAndUnreadableCommentsAreAbsent() throws Exception {
        Connection connection = mock(Connection.class);
        DatabaseMetaData metadata = mock(DatabaseMetaData.class);
        given(connection.getMetaData()).willReturn(metadata);
        given(metadata.getDatabaseProductName()).willReturn("Oracle");
        // 드라이버 메타데이터는 코멘트를 주지 않는다(ojdbc 의 REMARKS 는 null) — 사전 뷰를 읽지 않으면 코멘트가 사라진다.
        ResultSet noRemarks = mock(ResultSet.class);
        given(metadata.getColumns(any(), any(), any(), any())).willReturn(noRemarks);
        given(metadata.getTables(any(), any(), any(), any())).willReturn(noRemarks);
        PreparedStatement columnComments = dictionary(connection, ORACLE_COLUMN_COMMENTS);
        given(columnComments.executeQuery()).willThrow(new java.sql.SQLException("denied", "42000"));
        PreparedStatement tableComments = dictionary(connection, ORACLE_TABLE_COMMENTS);
        given(tableComments.executeQuery()).willThrow(new java.sql.SQLException("denied", "42000"));
        Statement statement = mock(Statement.class);
        given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                .willReturn(statement);
        ResultSet empty = mock(ResultSet.class);
        given(statement.executeQuery(any())).willReturn(empty);
        List<CatalogObject> objects = new ArrayList<>(List.of(
                new CatalogObject(ObjectKind.TABLE, "LEGACY", "", "BY_CATALOG", false, null, null, List.of(),
                        Map.of()),
                new CatalogObject(ObjectKind.COLUMN, "LEGACY", "", "BY_CATALOG.ID", false, null, null, List.of(),
                        Map.of("parentTable", "BY_CATALOG", "originalName", "ID")),
                new CatalogObject(ObjectKind.TABLE, null, null, "NO_OWNER", false, null, null, List.of(), Map.of()),
                new CatalogObject(ObjectKind.COLUMN, null, null, "NO_OWNER.ID", false, null, null, List.of(),
                        Map.of("parentTable", "NO_OWNER", "originalName", "ID"))));

        SourceProfile profile = profiler.profile(connection, snapshot(objects), null);

        assertThat(profile.complete()).isTrue();
        for (TableProfile table : profile.tables()) {
            assertThat(table.comment().inventoryMatch()).isEqualTo("ABSENT");
            assertThat(table.columns().getFirst().comment().inventoryMatch()).isEqualTo("ABSENT");
        }
        verify(columnComments).setString(1, "LEGACY");
        verify(tableComments).setString(1, "LEGACY");
        verify(connection, times(1)).prepareStatement(ORACLE_COLUMN_COMMENTS);
        verify(connection, times(1)).prepareStatement(ORACLE_TABLE_COMMENTS);
        verify(statement).executeQuery("SELECT ID FROM LEGACY.BY_CATALOG");
        verify(statement).executeQuery("SELECT ID FROM NO_OWNER");
    }

    @Test
    void rejectsNonPositiveRowLimits() throws Exception {
        try (Connection connection = h2()) {
            assertThatThrownBy(() -> profiler.profile(connection, snapshot(List.of()), 0L))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void freesLobLocatorsBoundsLongStringsAndSkipsBinaryPayloads() throws Exception {
        Connection connection = mock(Connection.class);
        DatabaseMetaData metadata = mock(DatabaseMetaData.class);
        given(connection.getMetaData()).willReturn(metadata);
        given(metadata.getDatabaseProductName()).willReturn("PostgreSQL");
        ResultSet empty = mock(ResultSet.class);
        given(metadata.getColumns(any(), any(), any(), any())).willReturn(empty);
        given(metadata.getTables(any(), any(), any(), any())).willReturn(empty);
        Statement statement = mock(Statement.class);
        given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                .willReturn(statement);
        ResultSet rows = mock(ResultSet.class);
        given(statement.executeQuery("SELECT B, C, X, BIN_COL, LONG_TXT, SHORT_TXT FROM PUBLIC.LOB_TBL"))
                .willReturn(rows);
        ResultSetMetaData rowMeta = mock(ResultSetMetaData.class);
        given(rows.getMetaData()).willReturn(rowMeta);
        given(rowMeta.getColumnType(1)).willReturn(Types.BLOB);
        given(rowMeta.getColumnType(2)).willReturn(Types.CLOB);
        given(rowMeta.getColumnType(3)).willReturn(Types.SQLXML);
        given(rowMeta.getColumnType(4)).willReturn(Types.LONGVARBINARY);
        given(rowMeta.getColumnType(5)).willReturn(Types.LONGVARCHAR);
        given(rowMeta.getColumnType(6)).willReturn(Types.LONGVARCHAR);

        Blob blob = mock(Blob.class);
        Clob clob = mock(Clob.class);
        SQLXML sqlxml = mock(SQLXML.class);
        given(rows.next()).willReturn(true, false);
        given(rows.getObject(1)).willReturn(blob);
        given(rows.getObject(2)).willReturn(clob);
        given(rows.getObject(3)).willReturn(sqlxml);
        given(rows.getBinaryStream(4)).willReturn(new ByteArrayInputStream(new byte[] {1, 2, 3}));
        String personalPrefix = "900101-1234567 " + "x".repeat(SourceProfiler.MAX_PROFILED_CHARS);
        given(rows.getCharacterStream(5)).willReturn(new StringReader(personalPrefix));
        given(rows.getCharacterStream(6)).willReturn(new StringReader("ACTIVE"));

        List<CatalogObject> objects = new ArrayList<>(table("LOB_TBL", false));
        objects.addAll(columns("LOB_TBL", "B", "C", "X", "BIN_COL", "LONG_TXT", "SHORT_TXT"));

        SourceProfile profile = profiler.profile(connection, snapshot(objects), null);

        assertThat(profile.complete()).isTrue();
        TableProfile tbl = profile.tables().getFirst();
        assertThat(column(tbl, "B").lobValues()).isEqualTo(1L);
        assertThat(column(tbl, "C").lobValues()).isEqualTo(1L);
        assertThat(column(tbl, "X").lobValues()).isEqualTo(1L);
        assertThat(column(tbl, "BIN_COL").lobValues()).isEqualTo(1L);
        ColumnProfile longTxt = column(tbl, "LONG_TXT");
        assertThat(longTxt.textValues()).isEqualTo(1L);
        assertThat(longTxt.lobValues()).isZero();
        assertThat(longTxt.maxLength()).isEqualTo(SourceProfiler.MAX_PROFILED_CHARS + 1);
        assertThat(longTxt.personalPatternDetected()).isTrue();
        assertThat(column(tbl, "SHORT_TXT").textValues()).isEqualTo(1L);
        assertThat(column(tbl, "SHORT_TXT").lobValues()).isZero();

        verify(blob).free();
        verify(clob).free();
        verify(sqlxml).free();
        verify(rows, never()).getObject(4);
        verify(rows, never()).getObject(5);
    }

    @Test
    void boundsMySqlAndPostgreSqlScansWithLimitAndMaxRowsWhenRowLimitSet() throws Exception {
        for (String product : List.of("MySQL", "MariaDB", "PostgreSQL")) {
            Connection connection = mock(Connection.class);
            DatabaseMetaData metadata = mock(DatabaseMetaData.class);
            Statement statement = mock(Statement.class);
            ResultSet empty = mock(ResultSet.class);
            given(connection.getAutoCommit()).willReturn(true);
            given(connection.getMetaData()).willReturn(metadata);
            given(metadata.getDatabaseProductName()).willReturn(product);
            given(metadata.getColumns(any(), any(), any(), any())).willReturn(empty);
            given(metadata.getTables(any(), any(), any(), any())).willReturn(empty);
            given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                    .willReturn(statement);
            given(statement.executeQuery(any())).willReturn(empty);
            List<CatalogObject> objects = new ArrayList<>(table("LEGACY_USER", false));
            objects.addAll(columns("LEGACY_USER", "USER_ID"));

            profiler.profile(connection, snapshot(objects), 5L);

            boolean mysqlFamily = product.equals("MySQL") || product.equals("MariaDB");
            String expectedSql = mysqlFamily
                    ? "SELECT USER_ID FROM PUBLIC.LEGACY_USER LIMIT 6"
                    : "SELECT USER_ID FROM PUBLIC.LEGACY_USER";
            InOrder order = inOrder(statement);
            order.verify(statement).setFetchSize(product.equals("MySQL") ? Integer.MIN_VALUE : 500);
            order.verify(statement).setMaxRows(6);
            order.verify(statement).executeQuery(expectedSql);
        }
    }

    @Test
    void fallsBackWhenLargeMaxRowsThrowsUnsupportedOperationException() throws Exception {
        Connection connection = mock(Connection.class);
        DatabaseMetaData metadata = mock(DatabaseMetaData.class);
        Statement statement = mock(Statement.class);
        ResultSet empty = mock(ResultSet.class);
        given(connection.getAutoCommit()).willReturn(true);
        given(connection.getMetaData()).willReturn(metadata);
        given(metadata.getDatabaseProductName()).willReturn("PostgreSQL");
        given(metadata.getColumns(any(), any(), any(), any())).willReturn(empty);
        given(metadata.getTables(any(), any(), any(), any())).willReturn(empty);
        given(connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY))
                .willReturn(statement);
        org.mockito.Mockito.doThrow(new UnsupportedOperationException("not supported"))
                .when(statement).setLargeMaxRows(org.mockito.ArgumentMatchers.anyLong());
        given(statement.executeQuery(any())).willReturn(empty);
        List<CatalogObject> objects = new ArrayList<>(table("LEGACY_USER", false));
        objects.addAll(columns("LEGACY_USER", "USER_ID"));

        SourceProfile profile = profiler.profile(connection, snapshot(objects), (long) Integer.MAX_VALUE + 1L);

        assertThat(profile.complete()).isTrue();
        verify(statement).setLargeMaxRows((long) Integer.MAX_VALUE + 2L);
    }

    private static void seed(Connection connection, int rows) throws Exception {
        try (Statement statement = connection.createStatement()) {
            statement.execute("CREATE TABLE LEGACY_USER (USER_ID varchar(20), STAT_CD char(1), HP_NO varchar(20), "
                    + "REG_YMD varchar(8))");
            statement.execute("COMMENT ON TABLE LEGACY_USER IS 'password=legacy-secret'");
            statement.execute("COMMENT ON COLUMN LEGACY_USER.STAT_CD IS '상태코드'");
            statement.execute("COMMENT ON COLUMN LEGACY_USER.HP_NO IS '연락처 예: 010-1111-2222'");
            statement.execute("COMMENT ON COLUMN LEGACY_USER.REG_YMD IS '등록일자'");
            for (int index = 0; index < rows; index++) {
                statement.execute("INSERT INTO LEGACY_USER VALUES ('user" + index + "', '" + (index % 2 == 0 ? "A" : "R")
                        + "', '010-2222-" + (1000 + index) + "', '2024010" + (index % 9 + 1) + "')");
            }
        }
    }

    private static final String ORACLE_COLUMN_COMMENTS =
            "SELECT COLUMN_NAME, COMMENTS FROM ALL_COL_COMMENTS WHERE OWNER = ? AND TABLE_NAME = ?";
    private static final String ORACLE_TABLE_COMMENTS =
            "SELECT COMMENTS FROM ALL_TAB_COMMENTS WHERE OWNER = ? AND TABLE_NAME = ?";

    private static PreparedStatement dictionary(Connection connection, String sql) throws Exception {
        PreparedStatement statement = mock(PreparedStatement.class);
        given(connection.prepareStatement(sql)).willReturn(statement);
        return statement;
    }

    private static ColumnProfile column(TableProfile table, String name) {
        return table.columns().stream().filter(column -> column.name().equals(name)).findFirst().orElseThrow();
    }

    private static List<CatalogObject> table(String name, boolean quoted) {
        return List.of(new CatalogObject(ObjectKind.TABLE, null, "PUBLIC", name, quoted, null, null, List.of(),
                Map.of()));
    }

    private static List<CatalogObject> columns(String table, String... names) {
        List<CatalogObject> columns = new ArrayList<>();
        for (int index = 0; index < names.length; index++) {
            columns.add(new CatalogObject(ObjectKind.COLUMN, null, "PUBLIC", table + "." + names[index], false, null,
                    null, List.of(new ObjectReference(ObjectKind.TABLE, null, "PUBLIC", table)),
                    Map.of("parentTable", table, "originalName", names[index], "ordinal",
                            String.valueOf(index + 1))));
        }
        return columns;
    }

    private static CatalogObject comment(String name, String text) {
        return CatalogObject.hashOnlyDefinition(ObjectKind.COMMENT, null, "PUBLIC", name, false, text, List.of(),
                Map.of("parentKind", "COLUMN"));
    }

    private static CatalogSnapshot snapshot(List<CatalogObject> objects) {
        return CatalogSnapshot.of(new CatalogSnapshot.DatabaseInfo("H2", "2", "h2", "2"), objects, List.of());
    }

    private static Connection h2() throws Exception {
        return DriverManager.getConnection("jdbc:h2:mem:profile_" + SEQUENCE.incrementAndGet() + ";DB_CLOSE_DELAY=-1",
                "sa", "");
    }
}
