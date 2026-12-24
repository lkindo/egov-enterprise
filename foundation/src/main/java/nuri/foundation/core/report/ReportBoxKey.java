package nuri.foundation.core.report;

import java.time.LocalDateTime;
import java.util.Comparator;

/** 목록에서 보고 하나를 가리키고 줄 세우는 값. 번호는 종류 안에서만 하나다. */
public record ReportBoxKey(ReportBoxKind kind, Long reportSn, LocalDateTime registeredAt) {

    /** 새 것부터. 원천마다 같은 순서로 내줘야 앞에서부터 합친 결과가 전체의 앞부분과 같다. */
    public static final Comparator<ReportBoxKey> NEWEST_FIRST = Comparator
            .comparing(ReportBoxKey::registeredAt, Comparator.nullsLast(Comparator.reverseOrder()))
            .thenComparing(ReportBoxKey::kind)
            .thenComparing(ReportBoxKey::reportSn, Comparator.reverseOrder());
}
