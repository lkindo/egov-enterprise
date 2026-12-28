package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

@Schema(description = "문서함과 그 폴더")
public record DocumentBoxViewDto(
        @Schema(description = "문서함") DocumentBoxDto box,
        @Schema(description = "폴더. 얕은 폴더부터, 같은 깊이는 이름 순. 첫 줄이 맨 위 폴더다") List<DocumentFolderDto> folders) {

    @Schema(description = "문서함의 폴더")
    public record DocumentFolderDto(
            @Schema(description = "문서폴더일련번호") Long docFldrSn,
            @Schema(description = "버전. 이름을 바꾸거나 지울 때 함께 보낸다") Integer version,
            @Schema(description = "상위문서폴더일련번호. 맨 위 폴더만 비어 있다") Long upDocFldrSn,
            @Schema(description = "폴더명") String fldrNm,
            @Schema(description = "폴더깊이. 맨 위가 0, 가장 깊은 폴더가 3") int fldrDpth,
            @Schema(description = "휴지통을 뺀 문서 수") long documents) {
    }
}
