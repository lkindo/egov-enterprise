package nuri.business.service.addressbook.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.time.LocalDateTime;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Schema(description = "주소록 정보 DTO")
public class AddressBookDto {
    @Schema(description = "주소록 일련번호", example = "1")
    private Long adbkSn;

    @Size(min = 64, max = 64)
    @Pattern(regexp = "^[a-f0-9]{64}$", message = "수정 상태 토큰이 올바르지 않습니다.")
    @Schema(description = "상세 조회 시 받은 수정 상태 토큰. 수정 시 필수이며 오래된 상태는 409로 거절합니다.",
            minLength = 64, maxLength = 64)
    private String editToken;

    @NotBlank(message = "주소록 명칭은 필수입니다.")
    @Size(max = 200, message = "주소록 명칭은 200자 이내여야 합니다.")
    @Schema(description = "주소록 명칭", example = "마케팅팀 주소록")
    private String adbkNm;

    @NotBlank(message = "공개 범위 설정은 필수입니다.")
    @Size(max = 12, message = "공개 범위 코드는 12자 이내여야 합니다.")
    @Schema(description = "공개 범위 코드 — 저장만 하며 열람 범위에는 쓰지 않는다(주소록은 만든 사람과 ADBK_READ_ALL 관리자만 본다)", example = "PUB")
    private String rlsScopeCd;

    @Size(max = 20, message = "대상 조직 ID는 20자 이내여야 합니다.")
    @Schema(description = "대상 조직 ID", example = "ORGNZT_0000000000001")
    private String trgetOgnzId;

    @Size(max = 1)
    @Pattern(regexp = "^(?:Y|N)$", message = "사용 여부는 Y 또는 N이어야 합니다.")
    @Schema(description = "사용 여부", example = "Y", allowableValues = {"Y", "N"})
    private String useYn;

    @Schema(description = "작성자 ID", example = "USRCNFRM_00000000001")
    private String wrterId;

    @Schema(description = "주소록 내 연락처 목록. 수정 시 생략/null은 보존, 명시적인 빈 목록은 전체 제거입니다.")
    private List<@NotNull @Valid AddressBookUserDto> adbkMan;

    @Schema(description = "최초 등록자 ID")
    private String frstRgtrId;
    @Schema(description = "최초 등록 일시")
    private LocalDateTime crtDt;
    @Schema(description = "최종 수정자 ID")
    private String lastMdfrId;
    @Schema(description = "최종 수정 일시")
    private LocalDateTime mdfcnDt;

}

