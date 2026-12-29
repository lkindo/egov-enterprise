package nuri.business.service.user.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import nuri.business.service.user.UserService;

/**
 * 새 사용자를 한꺼번에 등록하는 요청. 한 사람의 규칙은 단건 등록과 같은 {@link UserDto} 다 — 비밀번호 제약은
 * {@link UserValidationGroups.OnCreate} 그룹이라 받는 쪽이 두 그룹을 함께 요구해야 한다.
 */
@Schema(description = "사용자 일괄 등록 요청")
public record UserBulkRegisterRequest(
        @NotEmpty(message = "등록할 사용자가 없습니다")
        @Size(max = UserService.MAX_BULK_REGISTER_USERS, message = "한 번에 등록할 사용자가 너무 많습니다")
        @Schema(description = "새 사용자") List<@NotNull @Valid UserDto> users) {
}
