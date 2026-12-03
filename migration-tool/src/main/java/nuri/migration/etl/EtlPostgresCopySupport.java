package nuri.migration.etl;

import nuri.migration.etl.EtlChunkWriter.PreparedRow;
import nuri.migration.source.SourceIntrospector;
import org.postgresql.PGConnection;
import org.postgresql.copy.CopyManager;
import org.postgresql.core.BaseConnection;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * PostgreSQL 대상 적재 시 {@link EtlChunkWriter}가 사용하는 {@code COPY FROM STDIN} 고속 적재 지원기.
 *
 * <p>호출자의 JDBC 트랜잭션 안에서 실행되므로 {@code KeyMapRegistry}·{@code MigrationStateStore} 기록과
 * 원자적으로 커밋·롤백된다. UTF-8 {@code InputStream} 경로로 스트리밍해 {@code Reader} 청크 경계에서
 * UTF-16 서로게이트 쌍이 깨지는 문제를 방지하며, 지원하지 않는 드라이버·객체형·NUL 바이트가 포함되면
 * {@link #supportsCopy}가 {@code false}를 반환해 기존 JDBC batch 경로로 안전하게 위임한다.
 */
public final class EtlPostgresCopySupport {

    private static final HexFormat HEX = HexFormat.of();
    private static final int ESTIMATED_CHARS_PER_ROW = 96;

    private EtlPostgresCopySupport() {}

    static boolean supportsCopy(Connection connection, List<String> insertColumns, List<PreparedRow> rows) {
        if (connection == null || insertColumns == null || insertColumns.isEmpty() || rows == null || rows.isEmpty()) {
            return false;
        }
        try {
            if (!connection.isWrapperFor(PGConnection.class) || !connection.isWrapperFor(BaseConnection.class)) {
                return false;
            }
        } catch (SQLException ignored) {
            return false;
        }
        int columnCount = insertColumns.size();
        for (PreparedRow row : rows) {
            Object[] args = row == null ? null : row.arguments();
            if (args == null || args.length != columnCount) {
                return false;
            }
            for (Object value : args) {
                if (!isCopyEncodable(value)) {
                    return false;
                }
            }
        }
        return true;
    }

    static long copyChunk(
            Connection connection,
            String targetTable,
            List<String> insertColumns,
            List<PreparedRow> rows
    ) throws SQLException {
        Objects.requireNonNull(connection, "connection");
        Objects.requireNonNull(targetTable, "targetTable");
        Objects.requireNonNull(insertColumns, "insertColumns");
        Objects.requireNonNull(rows, "rows");
        if (insertColumns.isEmpty() || rows.isEmpty()) {
            throw new IllegalArgumentException("COPY 대상 컬럼과 행은 비어 있을 수 없습니다");
        }

        String copySql = buildCopySql(targetTable, insertColumns);
        byte[] payload = formatRows(rows).getBytes(StandardCharsets.UTF_8);
        CopyManager copyManager = new CopyManager(connection.unwrap(BaseConnection.class));
        long copied;
        try (ByteArrayInputStream stream = new ByteArrayInputStream(payload)) {
            copied = copyManager.copyIn(copySql, stream);
        } catch (IOException ioFailure) {
            throw new SQLException("PostgreSQL COPY 스트림 쓰기 실패", ioFailure);
        }
        if (copied != rows.size()) {
            throw new SQLException("PostgreSQL COPY 영향행 불일치: expected=" + rows.size() + ", actual=" + copied);
        }
        return copied;
    }

    static String buildCopySql(String targetTable, List<String> insertColumns) {
        String quotedColumns = insertColumns.stream()
                .map(SourceIntrospector::ident)
                .collect(Collectors.joining(", "));
        return "COPY " + SourceIntrospector.qualifiedIdent(targetTable)
                + " (" + quotedColumns + ") FROM STDIN WITH (FORMAT text)";
    }

    static String formatRows(List<PreparedRow> rows) {
        StringBuilder out = new StringBuilder(rows.size() * ESTIMATED_CHARS_PER_ROW);
        for (PreparedRow row : rows) {
            Object[] args = row.arguments();
            for (int i = 0; i < args.length; i++) {
                if (i > 0) {
                    out.append('\t');
                }
                appendEncodedValue(out, args[i]);
            }
            out.append('\n');
        }
        return out.toString();
    }

    static boolean isCopyEncodable(Object value) {
        if (value == null
                || value instanceof Boolean
                || value instanceof Byte
                || value instanceof Short
                || value instanceof Integer
                || value instanceof Long
                || value instanceof BigInteger
                || value instanceof BigDecimal
                || value instanceof UUID
                || value instanceof LocalDate
                || value instanceof LocalTime
                || value instanceof LocalDateTime
                || value instanceof OffsetDateTime
                || value instanceof Instant
                || value instanceof java.sql.Date
                || value instanceof java.sql.Time
                || value instanceof java.sql.Timestamp
                || value instanceof byte[]) {
            return true;
        }
        if (value instanceof Float f) {
            return Float.isFinite(f);
        }
        if (value instanceof Double d) {
            return Double.isFinite(d);
        }
        if (value instanceof CharSequence seq) {
            for (int i = 0; i < seq.length(); i++) {
                if (seq.charAt(i) == '\0') {
                    return false;
                }
            }
            return true;
        }
        return false;
    }

    private static void appendEncodedValue(StringBuilder out, Object value) {
        if (value == null) {
            out.append("\\N");
            return;
        }
        if (value instanceof Boolean b) {
            out.append(b ? 't' : 'f');
            return;
        }
        if (value instanceof byte[] bytes) {
            out.append("\\\\x");
            HEX.formatHex(out, bytes);
            return;
        }
        if (value instanceof CharSequence seq) {
            appendEscapedText(out, seq);
            return;
        }
        if (value instanceof java.sql.Timestamp ts) {
            appendEscapedText(out, java.sql.Timestamp.valueOf(roundToMicrosHalfUp(ts.toLocalDateTime())).toString());
            return;
        }
        if (value instanceof LocalDateTime ldt) {
            appendEscapedText(out, java.sql.Timestamp.valueOf(roundToMicrosHalfUp(ldt)).toString());
            return;
        }
        if (value instanceof LocalTime lt) {
            appendEscapedText(out, roundToMicrosHalfUp(lt).toString());
            return;
        }
        if (value instanceof OffsetDateTime odt) {
            appendEscapedText(out, roundToMicrosHalfUp(odt).toString());
            return;
        }
        if (value instanceof Instant instant) {
            appendEscapedText(out, roundToMicrosHalfUp(instant.atOffset(ZoneOffset.UTC)).toString());
            return;
        }
        if (isCopyEncodable(value)) {
            appendEscapedText(out, value.toString());
            return;
        }
        throw new IllegalArgumentException("COPY 인코딩 미지원 값 타입: " + value.getClass().getName());
    }

    /** pgJDBC TimestampUtils 와 동일하게 나노초(500ns 이상 올림)를 마이크로초 단위로 반올림한다. */
    static LocalDateTime roundToMicrosHalfUp(LocalDateTime value) {
        int rem = value.getNano() % 1_000;
        LocalDateTime truncated = value.minusNanos(rem);
        return rem >= 500 ? truncated.plusNanos(1_000L) : truncated;
    }

    private static LocalTime roundToMicrosHalfUp(LocalTime value) {
        int rem = value.getNano() % 1_000;
        LocalTime truncated = value.minusNanos(rem);
        return rem >= 500 ? truncated.plusNanos(1_000L) : truncated;
    }

    private static OffsetDateTime roundToMicrosHalfUp(OffsetDateTime value) {
        int rem = value.getNano() % 1_000;
        OffsetDateTime truncated = value.minusNanos(rem);
        return rem >= 500 ? truncated.plusNanos(1_000L) : truncated;
    }

    static void appendEscapedText(StringBuilder out, CharSequence text) {
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            switch (ch) {
                case '\\' -> out.append("\\\\");
                case '\t' -> out.append("\\t");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\0' -> throw new IllegalArgumentException("COPY 텍스트 형식은 NUL(\\0) 바이트를 허용하지 않습니다");
                default -> out.append(ch);
            }
        }
    }
}
