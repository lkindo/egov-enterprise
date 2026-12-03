package nuri.migration.etl;

import nuri.migration.etl.EtlChunkWriter.PreparedRow;
import nuri.migration.source.SourceIntrospector;
import org.postgresql.PGConnection;
import org.postgresql.copy.CopyIn;
import org.postgresql.copy.CopyManager;
import org.postgresql.core.BaseConnection;

import java.io.ByteArrayOutputStream;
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
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * PostgreSQL 대상 적재 시 {@link EtlChunkWriter}가 사용하는 {@code COPY FROM STDIN} 고속 적재 지원기.
 *
 * <p>호출자의 JDBC 트랜잭션 안에서 실행되므로 {@code KeyMapRegistry}·{@code MigrationStateStore} 기록과
 * 원자적으로 커밋·롤백된다. {@link CopyIn}에 고정 16 KiB UTF-8 스트림 버퍼로 직접 기록해 청크 전체 문자열·바이트
 * 복제 힙 스파이크를 피하며, 대용량 BLOB/CLOB·미지원 드라이버·객체형·NUL 바이트는 {@link #supportsCopy}가
 * {@code false}를 반환해 기존 JDBC batch 경로로 안전하게 위임한다.
 */
public final class EtlPostgresCopySupport {

    static final int MAX_COPY_VALUE_CHARS = 131_072;
    static final int MAX_COPY_BINARY_BYTES = 131_072;
    static final long MAX_COPY_CHUNK_BYTES = 2L * 1024 * 1024;

    private static final int STREAM_BUFFER_BYTES = 16_384;
    private static final byte[] LOWER_HEX = "0123456789abcdef".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] ESC_NULL = {'\\', 'N'};
    private static final byte[] ESC_BACKSLASH = {'\\', '\\'};
    private static final byte[] ESC_TAB = {'\\', 't'};
    private static final byte[] ESC_LF = {'\\', 'n'};
    private static final byte[] ESC_CR = {'\\', 'r'};
    private static final byte[] HEX_PREFIX = {'\\', '\\', 'x'};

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
        long estimatedChunkBytes = 0L;
        for (PreparedRow row : rows) {
            Object[] args = row == null ? null : row.arguments();
            if (args == null || args.length != columnCount) {
                return false;
            }
            for (Object value : args) {
                long estimated = estimateEncodedBytes(value);
                if (estimated < 0L) {
                    return false;
                }
                estimatedChunkBytes += estimated;
                if (estimatedChunkBytes > MAX_COPY_CHUNK_BYTES) {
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
        CopyManager copyManager = new CopyManager(connection.unwrap(BaseConnection.class));
        CopyIn copyIn = copyManager.copyIn(copySql);
        long copied;
        try {
            CopyStreamBuffer out = new CopyStreamBuffer(copyIn);
            streamRows(out, rows);
            out.flush();
            copied = copyIn.endCopy();
        } catch (SQLException | RuntimeException failure) {
            cancelCopyQuietly(copyIn, failure);
            throw failure;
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
        ByteArrayOutputStream baos = new ByteArrayOutputStream(Math.max(128, rows.size() * 64));
        try {
            streamRows(new CopyByteWriter() {
                @Override
                public void writeByte(byte b) {
                    baos.write(b);
                }

                @Override
                public void writeBytes(byte[] bytes) {
                    baos.writeBytes(bytes);
                }
            }, rows);
        } catch (SQLException impossible) {
            throw new IllegalStateException(impossible);
        }
        return baos.toString(StandardCharsets.UTF_8);
    }

    static boolean isCopyEncodable(Object value) {
        return estimateEncodedBytes(value) >= 0L;
    }

    private static long estimateEncodedBytes(Object value) {
        if (value == null || value instanceof Boolean) {
            return 2L;
        }
        if (value instanceof byte[] bytes) {
            if (bytes.length > MAX_COPY_BINARY_BYTES) {
                return -1L;
            }
            return (bytes.length * 2L) + 3L;
        }
        if (value instanceof CharSequence seq) {
            int len = seq.length();
            if (len > MAX_COPY_VALUE_CHARS || hasNulOrUnpairedSurrogate(seq)) {
                return -1L;
            }
            return len * 2L + 1L;
        }
        if (value instanceof Byte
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
                || value instanceof java.sql.Timestamp) {
            return 32L;
        }
        if (value instanceof Float f) {
            return Float.isFinite(f) ? 32L : -1L;
        }
        if (value instanceof Double d) {
            return Double.isFinite(d) ? 32L : -1L;
        }
        return -1L;
    }

    private static boolean hasNulOrUnpairedSurrogate(CharSequence seq) {
        for (int i = 0; i < seq.length(); i++) {
            char ch = seq.charAt(i);
            if (ch == '\0') {
                return true;
            }
            if (Character.isHighSurrogate(ch)) {
                if (i + 1 >= seq.length() || !Character.isLowSurrogate(seq.charAt(i + 1))) {
                    return true;
                }
                i++;
            } else if (Character.isLowSurrogate(ch)) {
                return true;
            }
        }
        return false;
    }

    private static void streamRows(CopyByteWriter out, List<PreparedRow> rows) throws SQLException {
        for (PreparedRow row : rows) {
            Object[] args = row.arguments();
            for (int i = 0; i < args.length; i++) {
                if (i > 0) {
                    out.writeByte((byte) '\t');
                }
                appendEncodedValue(out, args[i]);
            }
            out.writeByte((byte) '\n');
        }
    }

    private static void appendEncodedValue(CopyByteWriter out, Object value) throws SQLException {
        if (value == null) {
            out.writeBytes(ESC_NULL);
            return;
        }
        if (value instanceof Boolean b) {
            out.writeByte((byte) (b ? 't' : 'f'));
            return;
        }
        if (value instanceof byte[] bytes) {
            out.writeBytes(HEX_PREFIX);
            for (byte b : bytes) {
                int v = b & 0xFF;
                out.writeByte(LOWER_HEX[v >>> 4]);
                out.writeByte(LOWER_HEX[v & 0x0F]);
            }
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
        ByteArrayOutputStream baos = new ByteArrayOutputStream(text.length());
        try {
            appendEscapedText(new CopyByteWriter() {
                @Override
                public void writeByte(byte b) {
                    baos.write(b);
                }

                @Override
                public void writeBytes(byte[] bytes) {
                    baos.writeBytes(bytes);
                }
            }, text);
        } catch (SQLException impossible) {
            throw new IllegalStateException(impossible);
        }
        out.append(baos.toString(StandardCharsets.UTF_8));
    }

    private static void appendEscapedText(CopyByteWriter out, CharSequence text) throws SQLException {
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            switch (ch) {
                case '\\' -> out.writeBytes(ESC_BACKSLASH);
                case '\t' -> out.writeBytes(ESC_TAB);
                case '\n' -> out.writeBytes(ESC_LF);
                case '\r' -> out.writeBytes(ESC_CR);
                case '\0' -> throw new IllegalArgumentException("COPY 텍스트 형식은 NUL(\\0) 바이트를 허용하지 않습니다");
                default -> writeUtf8CodePoint(out, text, ch, i);
            }
            if (Character.isHighSurrogate(ch)) {
                i++;
            }
        }
    }

    private static void writeUtf8CodePoint(
            CopyByteWriter out,
            CharSequence text,
            char ch,
            int index
    ) throws SQLException {
        if (ch < 0x80) {
            out.writeByte((byte) ch);
        } else if (ch < 0x800) {
            out.writeByte((byte) (0xC0 | (ch >> 6)));
            out.writeByte((byte) (0x80 | (ch & 0x3F)));
        } else if (Character.isHighSurrogate(ch)) {
            if (index + 1 >= text.length() || !Character.isLowSurrogate(text.charAt(index + 1))) {
                throw new IllegalArgumentException("COPY 텍스트 형식에 짝 없는 UTF-16 서로게이트가 포함되었습니다");
            }
            int cp = Character.toCodePoint(ch, text.charAt(index + 1));
            out.writeByte((byte) (0xF0 | (cp >> 18)));
            out.writeByte((byte) (0x80 | ((cp >> 12) & 0x3F)));
            out.writeByte((byte) (0x80 | ((cp >> 6) & 0x3F)));
            out.writeByte((byte) (0x80 | (cp & 0x3F)));
        } else if (Character.isLowSurrogate(ch)) {
            throw new IllegalArgumentException("COPY 텍스트 형식에 짝 없는 UTF-16 서로게이트가 포함되었습니다");
        } else {
            out.writeByte((byte) (0xE0 | (ch >> 12)));
            out.writeByte((byte) (0x80 | ((ch >> 6) & 0x3F)));
            out.writeByte((byte) (0x80 | (ch & 0x3F)));
        }
    }

    private static void cancelCopyQuietly(CopyIn copyIn, Throwable primaryFailure) {
        if (copyIn == null) {
            return;
        }
        try {
            if (copyIn.isActive()) {
                copyIn.cancelCopy();
            }
        } catch (SQLException cancelFailure) {
            primaryFailure.addSuppressed(cancelFailure);
        }
    }

    private interface CopyByteWriter {
        void writeByte(byte b) throws SQLException;

        void writeBytes(byte[] bytes) throws SQLException;
    }

    private static final class CopyStreamBuffer implements CopyByteWriter {
        private final CopyIn copyIn;
        private final byte[] buffer = new byte[STREAM_BUFFER_BYTES];
        private int position;

        private CopyStreamBuffer(CopyIn copyIn) {
            this.copyIn = copyIn;
        }

        @Override
        public void writeByte(byte b) throws SQLException {
            if (position == buffer.length) {
                flush();
            }
            buffer[position++] = b;
        }

        @Override
        public void writeBytes(byte[] bytes) throws SQLException {
            if (position + bytes.length > buffer.length) {
                flush();
            }
            System.arraycopy(bytes, 0, buffer, position, bytes.length);
            position += bytes.length;
        }

        private void flush() throws SQLException {
            if (position > 0) {
                copyIn.writeToCopy(buffer, 0, position);
                position = 0;
            }
        }
    }
}
