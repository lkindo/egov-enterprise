package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/** 문서와 폴더를 바꾸는 요청. 문서를 바꾸는 요청은 모두 화면이 읽은 버전을 함께 보낸다. */
public final class DocumentRequests {

    private DocumentRequests() {
    }

    @Schema(description = "문서 등록 요청. 파일은 multipart 의 file 로 함께 보낸다")
    public record DocumentCreateRequest(
            @Schema(description = "문서폴더일련번호") @NotNull(message = "폴더를 선택해 주세요.") Long docFldrSn,
            @Schema(description = "문서제목") @NotBlank(message = "제목을 입력해 주세요.")
            @Size(max = 200, message = "제목은 200자까지 입력할 수 있습니다.") String docTtl,
            @Schema(description = "문서내용. 문서를 설명하는 글", nullable = true, types = {"string", "null"})
            @Size(max = 1000, message = "설명은 1,000자까지 입력할 수 있습니다.") String docCn) {
    }

    @Schema(description = "새 버전 등록 요청. 파일은 multipart 의 file 로 함께 보낸다")
    public record DocumentVersionRequest(
            @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
            @Schema(description = "변경내용. 바뀐 점 한 줄", nullable = true, types = {"string", "null"})
            @Size(max = 200, message = "바뀐 점은 200자까지 입력할 수 있습니다.") String chgCn) {
    }

    @Schema(description = "문서의 제목·설명·폴더를 바꾸는 요청")
    public record DocumentUpdateRequest(
            @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
            @Schema(description = "문서폴더일련번호. 같은 문서함의 폴더여야 한다") @NotNull(message = "폴더를 선택해 주세요.") Long docFldrSn,
            @Schema(description = "문서제목") @NotBlank(message = "제목을 입력해 주세요.")
            @Size(max = 200, message = "제목은 200자까지 입력할 수 있습니다.") String docTtl,
            @Schema(description = "문서내용. 문서를 설명하는 글", nullable = true, types = {"string", "null"})
            @Size(max = 1000, message = "설명은 1,000자까지 입력할 수 있습니다.") String docCn) {
    }

    @Schema(description = "휴지통의 문서를 되돌리는 요청")
    public record DocumentRestoreRequest(@Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version) {
    }

    @Schema(description = "폴더 등록 요청")
    public record DocumentFolderCreateRequest(
            @Schema(description = "상위문서폴더일련번호") @NotNull(message = "상위 폴더를 선택해 주세요.") Long upDocFldrSn,
            @Schema(description = "폴더명") @NotBlank(message = "폴더 이름을 입력해 주세요.")
            @Size(max = 100, message = "폴더 이름은 100자까지 입력할 수 있습니다.") String fldrNm) {
    }

    @Schema(description = "폴더 이름 바꾸기 요청")
    public record DocumentFolderRenameRequest(
            @Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version,
            @Schema(description = "폴더명") @NotBlank(message = "폴더 이름을 입력해 주세요.")
            @Size(max = 100, message = "폴더 이름은 100자까지 입력할 수 있습니다.") String fldrNm) {
    }
}
