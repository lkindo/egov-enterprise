package nuri.business.service.scrap.dto;

import com.fasterxml.jackson.annotation.JsonCreator;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.*;

import lombok.Builder;
import lombok.Getter;
import lombok.Setter;
import lombok.AllArgsConstructor;
import lombok.NoArgsConstructor;
import java.time.LocalDateTime;

/**
 * 스크랩 DTO (v5 standardized)
 */
@Getter
@Setter
@Builder
@NoArgsConstructor(onConstructor_ = @JsonCreator)
// ConstructorProperties must not turn READ_ONLY fields into JSON creator inputs.
@AllArgsConstructor(onConstructor_ = @JsonCreator(mode = JsonCreator.Mode.DISABLED))
public class ScrapDto {
    private Long scrapSn;

    @Size(min = 64, max = 64)
    @Pattern(regexp = "^[a-f0-9]{64}$", message = "수정 상태 토큰이 올바르지 않습니다.")
    @Schema(description = "목록 또는 상세에서 받은 편집 시점의 상태값. 수정할 때 필수이며 등록할 때는 사용하지 않습니다.")
    private String editToken;

    @Size(max = 20)
    private String bbsId;
    private Long pstSn;
    @Size(max = 100)
    private String scrapNm;
    @Size(max = 1000)
    private String scrapUrl;
    @Size(max = 4000)
    private String scrapExpln;
    /** 사용여부. DB 체크제약(ck_tb_bbs_scrap_use_yn: 'Y'/'N')을 DTO 에 미러링한다. */
    @Size(max = 1)
    @NotBlank
    @Pattern(regexp = "^(?:Y|N)$", message = "사용여부는 Y 또는 N 이어야 합니다.")
    @Schema(allowableValues = {"Y", "N"})
    private String useYn;
    /**
     * 소유자(=frstRgtrId=loginId). <b>응답 전용 파생 필드</b>로, 요청 본문에서는 받지 않는다.
     * 등록/수정 시 소유자는 컨트롤러가 인증 주체(SecurityUtil.getCurrentLoginId)에서 주입하므로
     * 클라이언트에 입력을 강요하는 @NotBlank 는 두지 않는다(두면 정상 요청이 100% 400).
     */
    @Size(max = 20)
    private String userId;
    private String frstRgtrId;
    private LocalDateTime crtDt;
    /**
     * 게시판 글 스크랩이 지금도 열리는지 — 글이 삭제·비밀글·게시 기간 밖이 되면 false. 외부·일반 주소는 판정 대상이 아니라 null 이다.
     * 목록 응답에만 채우는 파생 값이며 요청 본문에서는 받지 않는다.
     */
    @Schema(nullable = true, types = {"boolean", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    private Boolean targetAvailable;

    // 엔티티↔DTO 매핑은 ScrapMapper (MapStruct, 프레임워크 표준) 가 전담한다 — ScrapService 가 이를 호출한다.
}
