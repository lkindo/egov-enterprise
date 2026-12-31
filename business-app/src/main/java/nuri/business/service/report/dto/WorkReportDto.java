package nuri.business.service.report.dto;

import nuri.foundation.core.validation.Ymd;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.*;
import java.util.List;
import lombok.*;

@Getter
@Setter
@NoArgsConstructor(onConstructor_ = @JsonCreator)
// ConstructorProperties must not turn READ_ONLY fields into JSON creator inputs.
@AllArgsConstructor(onConstructor_ = @JsonCreator(mode = JsonCreator.Mode.DISABLED))
@Builder
public class WorkReportDto {
    @Schema(nullable = true, types = {"integer", "null"}, format = "int64",
            accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Long rptpSn;
    @NotBlank
    @Size(max = 100)
    private String rptTtl;
    @Size(max = 4000)
    private String rptCn;
    @Size(max = 12)
    private String rptSeCd;
    /**
     * 작성자 로그인 ID.
     *
     * <p>[2026-08-29] {@code @Size(max = 1)} 오기를 물리 스키마에 맞춘다 —
     * {@code tb_rpt_info.user_id} 는 {@code varchar(20)} 이고 엔티티도 {@code length = 20} 이다.
     * 로그인 ID 가 1자인 경우는 없으므로 종전 값이면 요청 본문에 이 필드를 실은 순간 400 이었다
     * (지금은 서버가 인증 주체로 채우므로 잠재 결함에 머물러 있었다).
     */
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Size(max = 20)
    private String userId;

    /**
     * 작성자 이름. **서버가 채우는 읽기 전용 표시값**이며 요청 본문의 값은 무시된다.
     *
     * <p>종전에는 목록의 '작성자' 열이 {@code userId} 원문(로그인 ID)을 그대로 보여 줬다.
     * 사람 이름이 아니라 계정 문자열이라, 누가 쓴 보고인지 화면만 보고는 알 수 없었다.
     */
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String userNm;
    private Long atchFileSn;
    // [2026-10-19] 보고 상태(rptSttsCd)를 걷었다 — 상태를 정하거나 바꾸는 처리 흐름이 없어 늘 비어 있었다.
    @Size(max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    private String rptYmd;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String rptTypeCd;

    @Schema(description = "낙관적 잠금 버전(V2_133). 조회한 값을 수정 요청에 그대로 돌려보내며 수정할 때 필수다 — 다르면 409. 등록에서는 무시한다.")
    @Min(0)
    private Integer version;

    /**
     * 현재 사용자가 이 보고를 고칠 수 있는가(서버 판정, 2026-11-24). 수정 기능 권한과 작성자 본인 또는 전체 수정 권한을 함께 본다 —
     * 일정의 같은 힌트와 같은 규칙이다. 표시용이고 인가는 쓰기 경로가 그대로 집행한다.
     */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "현재 사용자가 수정할 수 있는지(서버 판정)", accessMode = Schema.AccessMode.READ_ONLY)
    private Boolean editable;

    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "현재 사용자가 삭제할 수 있는지(서버 판정)", accessMode = Schema.AccessMode.READ_ONLY)
    private Boolean deletable;

    /**
     * 받는 사람의 esntlId(ADR-0073). 등록할 때만 정한다. 수정할 때는 화면이 본 받는 사람을 그대로 돌려보낸다 — 받는 사람이 있는데
     * 비어 있으면 서버가 거절한다.
     */
    @Schema(description = "받는 사람의 내부 번호. 등록할 때 정하고 수정할 때는 상세에서 받은 값을 그대로 보낸다", accessMode = Schema.AccessMode.WRITE_ONLY)
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    @Size(max = 20, message = "받는 사람은 20명까지 정할 수 있습니다.")
    private List<@NotBlank @Size(max = 20) String> receiverIds;

    @Schema(description = "받는 사람. 작성자가 연 상세에만 싣는다", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private List<WorkReportReceiverDto> receivers;

    @Schema(description = "받는 사람의 수", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Integer receiverCount;

    @Schema(description = "의견이 하나라도 달렸는지. 달리면 작성자도 고치거나 지우지 못한다", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Boolean answered;

}
