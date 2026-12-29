package nuri.foundation.core.report;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import java.util.List;

/** 보고함에서 연 보고. 받은 사람에게는 자기 것만, 작성자에게는 받는 사람 모두의 것을 싣는다. */
@Schema(description = "보고함의 보고 상세")
public record ReportBoxDetail(
        ReportBoxKind kind,
        Long reportSn,
        @Schema(description = "제목") String title,
        @Schema(description = "보고 일자(yyyyMMdd)") String reportYmd,
        @Schema(description = "내용") String content,
        @Schema(description = "등록일시") LocalDateTime registeredAt,
        @Schema(description = "작성자 이름") String authorNm,
        @Schema(description = "내가 쓴 보고인지") boolean mine,
        @Schema(description = "받는 사람의 수") int receiverCount,
        @Schema(description = "작성자에게는 받는 사람 모두, 받은 사람에게는 자기 자신만") List<Receiver> receivers,
        @Schema(description = "첨부 묶음 번호") Long atchFileSn,
        @Schema(description = "본문과 같은 때에 읽은 첨부. 볼 권한이 없으면 비어 있다(null)", nullable = true, types = {"array", "null"}) List<Attachment> attachments,
        @Schema(description = "의견을 남길 수 있는지") boolean answerable,
        @Schema(description = "의견을 저장할 때 돌려보내는 확인값. 본문이나 첨부가 바뀌면 달라진다") String readToken) {

    /** 읽을 수만 있는 사람에게 주는 상세. */
    public ReportBoxDetail withoutAnswer() {
        return new ReportBoxDetail(kind, reportSn, title, reportYmd, content, registeredAt, authorNm, mine, receiverCount, receivers, atchFileSn, attachments, false, null);
    }

    @Schema(description = "첨부 파일 하나")
    public record Attachment(
            @Schema(description = "묶음 안의 순번") Integer fileSn,
            @Schema(description = "파일 이름") String fileName,
            @Schema(description = "크기(바이트)") Long fileSize) {
    }

    @Schema(description = "받는 사람 한 명의 열람과 의견")
    public record Receiver(
            @Schema(description = "이름. 계정이 지워졌으면 비어 있다") String userNm,
            @Schema(description = "나인지") boolean me,
            @Schema(description = "처음 연 때") LocalDateTime readAt,
            @Schema(description = "의견(메모 보고면 지시)") String opinion,
            @Schema(description = "의견을 남긴 때") LocalDateTime opinionAt) {
    }
}
