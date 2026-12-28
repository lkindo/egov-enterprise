package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import java.util.List;

@Schema(description = "문서 상세")
public record DocumentDto(
        @Schema(description = "보관문서일련번호") Long kpngDocSn,
        @Schema(description = "버전. 저장할 때 함께 보낸다") Integer version,
        @Schema(description = "문서함일련번호") Long docBoxSn,
        @Schema(description = "문서함명") String docBoxNm,
        @Schema(description = "문서폴더일련번호") Long docFldrSn,
        @Schema(description = "문서제목") String docTtl,
        @Schema(description = "문서내용. 문서를 설명하는 글") String docCn,
        @Schema(description = "버전순서. 마지막 버전") int verSeq,
        @Schema(description = "휴지통으로 옮긴 때") LocalDateTime delDt,
        @Schema(description = "휴지통에 두는 기한. 지나면 다음 새벽에 지운다. 휴지통에 있을 때만 싣는다") LocalDateTime purgeDt,
        @Schema(description = "내가 쓰기 대상이고 문서함이 사용 중인가") boolean writable,
        @Schema(description = "올린 버전. 최근 것부터") List<DocumentVersionDto> versions) {

    @Schema(description = "문서의 버전 하나")
    public record DocumentVersionDto(
            @Schema(description = "버전순서") int verSeq,
            @Schema(description = "원본파일명") String orgnlFileNm,
            @Schema(description = "파일크기(바이트)") Long fileSz,
            @Schema(description = "첨부파일일련번호. 휴지통에 있으면 비어 있다") Long atchFileSn,
            @Schema(description = "변경내용. 바뀐 점 한 줄") String chgCn,
            @Schema(description = "올린 사람. 계정이 지워졌으면 비어 있다") String uploaderNm,
            @Schema(description = "올린 때") LocalDateTime uploadedDt) {
    }
}
