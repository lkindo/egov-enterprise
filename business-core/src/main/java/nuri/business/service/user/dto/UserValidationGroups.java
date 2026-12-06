package nuri.business.service.user.dto;

/**
 * {@link UserDto} 의 Bean Validation 그룹.
 *
 * <p>비밀번호는 등록({@code POST /admin/system/users}, {@code UserService.registerUser} 가 받아 인코딩·저장)에서만
 * <b>필수</b>다. {@code UserService.updateUser} 는 <b>비밀번호를 읽지 않고</b> 비밀번호 관련 컬럼은 기존 엔티티 값을 그대로
 * 되쓰며({@code user.getPswdHint()}, {@code user.getPswdCrans()}), 비밀번호 변경은 전용 경로({@code PUT /users/me/password},
 * {@code PATCH /admin/system/users/{userId}/password})의 책임이다.
 *
 * <p>그래서 비밀번호 제약을 {@link OnCreate} 그룹에 한정한다. 등록 엔드포인트만
 * {@code @Validated({Default.class, OnCreate.class})} 로 두 그룹을 함께 요구한다. 수정 엔드포인트
 * ({@code PUT /admin/system/users/{userId}}, {@code PUT /users/me})는 전용 요청 DTO 를 {@code @Valid} 로 받아 이 DTO 로
 * 바꿔 넘긴다.
 *
 * <p>⚠ <b>새 '등록' 엔드포인트를 추가할 때 주의</b>: {@code @Valid} 만 붙이면 비밀번호 제약이
 * <b>조용히 적용되지 않는다</b>(기본 그룹에 없으므로). 반드시
 * {@code @Validated({Default.class, UserValidationGroups.OnCreate.class})} 를 쓸 것. 이 규약을 기계적으로 강제하는
 * 린터는 없다 — 기존 등록 엔드포인트만 {@code UserApiControllerTest} 가 지킨다(비밀번호 없는·약한 등록 거부, 기본 그룹 제약 유지).
 */
public final class UserValidationGroups {

    private UserValidationGroups() {
    }

    /** 사용자 '등록' 경로에서만 적용되는 제약(비밀번호 필수·형식). */
    public interface OnCreate {
    }
}
