package nuri.business.service.deptjob.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.*;

import lombok.*;
import java.time.LocalDateTime;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DeptJobDto {
    @Schema(nullable = true, types = {"integer", "null"}, format = "int64",
            accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Long deptTaskSn;
    private Long deptTaskBoxSn;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String deptTaskBoxNm;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Size(max = 20)
    private String deptId;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String deptNm;
    @Size(max = 100)
    private String deptTaskNm;
    @Size(max = 4000)
    private String deptTaskCn;
    @Size(max = 20)
    private String picId;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String picNm;
    @Size(max = 12)
    private String prrtyRnk;
    private Long atchFileSn;
    @Schema(description = "상태. TODO(할 일)·DOING(진행 중)·DONE(완료)", allowableValues = {"TODO", "DOING", "DONE"},
            accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String deptTaskSttsCd;
    @Schema(description = "마감일(yyyyMMdd). 없으면 null 입니다.", nullable = true, types = {"string", "null"})
    @Size(max = 8)
    private String ddlnYmd;
    @Schema(description = "완료일시. 완료 상태일 때만 있습니다.", nullable = true, types = {"string", "null"},
            format = "date-time", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private LocalDateTime cmptnDt;
    @Schema(description = "미완료 업무의 기한 판정(한국 날짜). OVERDUE(지남)·TODAY(오늘)·TOMORROW(내일), 그 밖에는 null 입니다.",
            nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String dueState;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String frstRgtrId;
    @Schema(nullable = true, types = {"string", "null"}, format = "date-time",
            accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private LocalDateTime crtDt;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String lastMdfrId;
    @Schema(nullable = true, types = {"string", "null"}, format = "date-time",
            accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private LocalDateTime mdfcnDt;

    /**
     * 현재 사용자가 이 업무를 고칠 수 있는가(서버 판정, 2026-09-26 DIP B4 P5). 화면은 이 값으로 버튼을 가린다 —
     * 인가 자체는 쓰기 경로의 담당자·관리자 가드가 그대로 집행한다.
     */
    @Schema(description = "현재 사용자가 수정할 수 있는지(서버 판정)", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Boolean editable;

    @Schema(description = "현재 사용자가 삭제할 수 있는지(서버 판정)", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Boolean deletable;

    /** [2026-10-01 결정 22] 담당자를 다시 지정할 수 있는지 — 담당자·등록자·전체 수정 권한자(수정 기능 권한 필요). */
    @Schema(description = "현재 사용자가 담당자를 다시 지정할 수 있는지(서버 판정)", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Boolean reassignable;

    @Schema(description = "현재 사용자가 댓글을 쓸 수 있는지(서버 판정)", accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private Boolean commentable;

    @Schema(description = "낙관적 잠금 버전(V2_133). 조회한 값을 수정 요청에 그대로 돌려보내며 수정할 때 필수다 — 다르면 409. 등록에서는 무시한다.")
    @Min(0)
    private Integer version;
}
