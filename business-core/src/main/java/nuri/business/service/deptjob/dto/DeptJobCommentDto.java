package nuri.business.service.deptjob.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

/** 업무 댓글 한 건. 쓴 사람의 로그인 ID 와 내부 번호는 싣지 않는다. */
@Schema(description = "부서 업무 댓글")
public record DeptJobCommentDto(
        @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Long deptTaskCmntSn,
        @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String cmntCn,
        @Schema(description = "쓴 사람의 이름. 계정이 삭제됐으면 null 입니다.", nullable = true, types = {"string", "null"})
        String userNm,
        @Schema(requiredMode = Schema.RequiredMode.REQUIRED) LocalDateTime crtDt,
        @Schema(description = "현재 사용자가 지울 수 있는지(서버 판정)", requiredMode = Schema.RequiredMode.REQUIRED)
        boolean deletable) {
}
