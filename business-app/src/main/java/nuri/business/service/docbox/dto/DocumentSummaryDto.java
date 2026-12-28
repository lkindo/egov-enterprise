package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

@Schema(description = "문서 목록 한 줄과 마지막 버전")
public record DocumentSummaryDto(
        @Schema(description = "보관문서일련번호") Long kpngDocSn,
        @Schema(description = "버전. 되돌리거나 지울 때 함께 보낸다") Integer version,
        @Schema(description = "문서제목") String docTtl,
        @Schema(description = "문서함일련번호") Long docBoxSn,
        @Schema(description = "문서함명") String docBoxNm,
        @Schema(description = "문서폴더일련번호") Long docFldrSn,
        @Schema(description = "폴더명. 맨 위 폴더면 비어 있다") String fldrNm,
        @Schema(description = "버전순서. 마지막 버전") int verSeq,
        @Schema(description = "원본파일명") String orgnlFileNm,
        @Schema(description = "파일크기(바이트)") Long fileSz,
        @Schema(description = "첨부파일일련번호. 휴지통에 있으면 비어 있다") Long atchFileSn,
        @Schema(description = "마지막 버전을 올린 사람. 계정이 지워졌으면 비어 있다") String uploaderNm,
        @Schema(description = "마지막 버전을 올린 때") LocalDateTime uploadedDt,
        @Schema(description = "휴지통으로 옮긴 때") LocalDateTime delDt,
        @Schema(description = "휴지통에 두는 기한. 지나면 다음 새벽에 지운다. 휴지통에 있을 때만 싣는다") LocalDateTime purgeDt) {
}
