package nuri.migration.etl;

import nuri.migration.etl.EtlChunkWriter.PreparedRow;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.postgresql.PGConnection;
import org.postgresql.core.BaseConnection;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("EtlPostgresCopySupport 단위 테스트")
class EtlPostgresCopySupportTest {

    @Test
    @DisplayName("COPY SQL 식별자 검증 및 특수문자/NULL/bytea/boolean 텍스트 인코딩을 정확히 수행한다")
    void buildsCopySqlAndFormatsTextRows() {
        String sql = EtlPostgresCopySupport.buildCopySql("public.tb_sample_item", List.of("id", "note", "payload", "flag"));
        assertThat(sql).isEqualTo(
                "COPY public.tb_sample_item (id, note, payload, flag) FROM STDIN WITH (FORMAT text)");

        List<PreparedRow> rows = List.of(
                new PreparedRow(
                        Map.of(),
                        new Object[] {1L, "line1\tline2\n\r\\slash", new byte[] {0x0A, (byte) 0xFF}, Boolean.TRUE},
                        null,
                        1L),
                new PreparedRow(
                        Map.of(),
                        new Object[] {2L, null, new byte[0], Boolean.FALSE},
                        null,
                        2L)
        );

        String encoded = EtlPostgresCopySupport.formatRows(rows);
        assertThat(encoded).isEqualTo(
                "1\tline1\\tline2\\n\\r\\\\slash\t\\\\x0aff\tt\n"
                        + "2\t\\N\t\\\\x\tf\n");
    }

    @Test
    @DisplayName("드라이버 래퍼·NUL 바이트·비유한 부동소수·미지원 객체가 있으면 supportsCopy 가 false 로 batch 폴백한다")
    void supportsCopyFallsBackCleanlyOnUnsupportedDriversOrValues() throws Exception {
        Connection nonPg = mock(Connection.class);
        when(nonPg.isWrapperFor(PGConnection.class)).thenReturn(false);

        List<String> cols = List.of("a", "b");
        List<PreparedRow> validRows = List.of(new PreparedRow(
                Map.of(),
                new Object[] {"ok", new BigDecimal("12.34")},
                null,
                1L));
        assertThat(EtlPostgresCopySupport.supportsCopy(nonPg, cols, validRows)).isFalse();

        Connection pg = mock(Connection.class);
        when(pg.isWrapperFor(PGConnection.class)).thenReturn(true);
        when(pg.isWrapperFor(BaseConnection.class)).thenReturn(true);

        assertThat(EtlPostgresCopySupport.supportsCopy(pg, cols, validRows)).isTrue();
        assertThat(EtlPostgresCopySupport.supportsCopy(pg, List.of(), validRows)).isFalse();
        assertThat(EtlPostgresCopySupport.supportsCopy(pg, cols, List.of())).isFalse();

        for (Object unsupported : new Object[] {
                "has\0nul",
                "\uD83D",
                "a".repeat(EtlPostgresCopySupport.MAX_COPY_VALUE_CHARS + 1),
                new byte[EtlPostgresCopySupport.MAX_COPY_BINARY_BYTES + 1],
                Double.NaN,
                Double.POSITIVE_INFINITY,
                Float.NaN,
                new Object()
        }) {
            List<PreparedRow> rows = List.of(new PreparedRow(Map.of(), new Object[] {"ok", unsupported}, null, 1L));
            assertThat(EtlPostgresCopySupport.supportsCopy(pg, cols, rows)).isFalse();
        }

        List<PreparedRow> typedTemporalRows = List.of(new PreparedRow(
                Map.of(),
                new Object[] {
                        UUID.fromString("00000000-0000-0000-0000-000000000001"),
                        LocalDate.of(2026, 12, 3),
                },
                null,
                1L));
        assertThat(EtlPostgresCopySupport.supportsCopy(pg, cols, typedTemporalRows)).isTrue();
        assertThat(EtlPostgresCopySupport.isCopyEncodable(Timestamp.from(Instant.parse("2026-12-03T01:02:03Z")))).isTrue();
        assertThatThrownBy(() -> EtlPostgresCopySupport.appendEscapedText(new StringBuilder(), "bad\0text"))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
