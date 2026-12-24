package nuri.foundation.core.report;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

@Schema(description = "보고함 목록의 한 줄")
public record ReportBoxItem(
        @Schema(description = "종류") ReportBoxKind kind,
        @Schema(description = "그 종류 안의 보고 번호") Long reportSn,
        @Schema(description = "제목") String title,
        @Schema(description = "보고 일자(yyyyMMdd)") String reportYmd,
        @Schema(description = "등록일시") LocalDateTime registeredAt,
        @Schema(description = "받은 보고면 보낸 사람, 보낸 보고면 받는 사람 가운데 한 명의 이름") String personNm,
        @Schema(description = "받는 사람의 수") int receiverCount,
        @Schema(description = "받은 보고면 내가 읽었는지, 보낸 보고면 모두 읽었는지") boolean read,
        @Schema(description = "받은 보고면 내 의견이, 보낸 보고면 의견이 하나라도 있는지") boolean answered) {
}
