package nuri.business.domain.log;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Objects;

/**
 * 로그 보존 배치 삭제의 공통 경계(기준일·청크 크기)를 검증한다.
 */
public final class LogRetentionBatch {

    /**
     * Oracle {@code IN} 목록 상한(1,000건) 및 JDBC 바인딩 파라미터 안전 범위에 맞춘 최대 묶음 크기.
     */
    public static final int MAX_BATCH_SIZE = 1_000;

    private LogRetentionBatch() {
    }

    static String requireCutoffYmd(String cutoffYmd) {
        if (cutoffYmd == null || cutoffYmd.length() != 8) {
            throw new IllegalArgumentException("cutoffYmd must be yyyyMMdd");
        }
        for (int i = 0; i < 8; i++) {
            char ch = cutoffYmd.charAt(i);
            if (ch < '0' || ch > '9') {
                throw new IllegalArgumentException("cutoffYmd must be yyyyMMdd");
            }
        }
        try {
            LocalDate.parse(cutoffYmd, DateTimeFormatter.BASIC_ISO_DATE);
        } catch (DateTimeParseException failure) {
            throw new IllegalArgumentException("cutoffYmd must be yyyyMMdd", failure);
        }
        return cutoffYmd;
    }

    static LocalDateTime requireCutoff(LocalDateTime cutoff) {
        return Objects.requireNonNull(cutoff, "cutoff");
    }

    static int requireBatchSize(int batchSize) {
        if (batchSize <= 0 || batchSize > MAX_BATCH_SIZE) {
            throw new IllegalArgumentException("batchSize must be between 1 and " + MAX_BATCH_SIZE);
        }
        return batchSize;
    }
}
