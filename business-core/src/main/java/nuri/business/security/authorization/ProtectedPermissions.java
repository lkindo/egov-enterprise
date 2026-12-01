package nuri.business.security.authorization;

import java.util.Set;

/**
 * 보호 계정을 가르는 권한 코드. 하나라도 가진 계정은 MFA 강제({@code MfaService}), 세션 주체의 보호 표시
 * ({@code JpaUserAuthAdapter}), 보호 권한을 바꿀 때 설정·배정 권한을 함께 요구하는 판정
 * ({@code AuthorizationAdministrationService})의 대상이다. 세 판정이 같은 집합을 봐야 어긋나지 않으므로 이 한 곳에 둔다.
 */
public final class ProtectedPermissions {

    public static final Set<String> CODES = Set.of(
            PermissionCodes.USER_PASSWORD, PermissionCodes.AUTHRT_GRANT, PermissionCodes.AUTHRT_ASSIGN);

    private ProtectedPermissions() {
    }
}
