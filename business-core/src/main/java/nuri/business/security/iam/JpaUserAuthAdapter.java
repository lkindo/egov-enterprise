package nuri.business.security.iam;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.auth.mfa.MfaCredential;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.AuthorizationSnapshotService;
import nuri.business.security.authorization.ProtectedPermissions;
import nuri.foundation.security.iam.UserAuthPort;
import nuri.foundation.security.service.CustomUserDetails;
import org.jspecify.annotations.Nullable;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.stream.Collectors;

@Component
@RequiredArgsConstructor
public class JpaUserAuthAdapter implements UserAuthPort {
    private final UserRepository userRepository;
    private final AuthorizationSnapshotService snapshots;
    private final nuri.business.domain.auth.mfa.MfaCredentialRepository mfaCredentials;
    private final nuri.business.service.auth.mfa.MfaSettings mfaSettings;
    private final nuri.business.service.auth.mfa.MfaSitePolicy mfaSitePolicy;
    private final nuri.business.service.user.PasswordExpiryPolicy passwordExpiry;

    @Override
    @Transactional(readOnly = true)
    public UserDetails loadUserByUsername(String username) {
        // 모든 호출자는 검증한 내부 subject를 전달한다. 로그인 ID와의 별칭 조회는 다른 계정을 선택할 수 있다.
        var user = userRepository.findByEsntlId(Objects.requireNonNull(username)).orElse(null);
        if (user == null) return null;
        var snapshot = snapshots.load(user.getEsntlId());
        var mfa = mfaCredentials.findBySubject(user.getEsntlId()).orElse(null);
        return buildUserDetails(user, snapshot, mfa, mfaSitePolicy::enabled);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<String, UserDetails> loadUsersByUsernames(Collection<String> usernames) {
        if (usernames == null || usernames.isEmpty()) {
            return Map.of();
        }
        LinkedHashSet<String> uniqueIds = new LinkedHashSet<>();
        for (String username : usernames) {
            if (username != null) {
                uniqueIds.add(username);
            }
        }
        if (uniqueIds.isEmpty()) {
            return Map.of();
        }
        List<User> users = userRepository.findByEsntlIdIn(uniqueIds);
        if (users.isEmpty()) {
            return Map.of();
        }
        List<String> foundIds = users.stream().map(User::getEsntlId).toList();
        Map<String, AuthorizationSnapshotService.Snapshot> snapshotMap = snapshots.loadAll(foundIds);
        Map<String, MfaCredential> mfaMap = mfaCredentials.findBySubjectIn(foundIds).stream()
                .collect(Collectors.toMap(MfaCredential::getSubject, Function.identity(), (first, second) -> first));
        Boolean[] siteMfaCache = new Boolean[1];
        BooleanSupplier siteMfaEnabled = () -> {
            if (siteMfaCache[0] == null) {
                siteMfaCache[0] = mfaSitePolicy.enabled();
            }
            return siteMfaCache[0];
        };
        Map<String, UserDetails> result = new LinkedHashMap<>();
        for (User user : users) {
            AuthorizationSnapshotService.Snapshot snapshot = snapshotMap.get(user.getEsntlId());
            if (snapshot == null) {
                continue;
            }
            result.put(user.getEsntlId(),
                    buildUserDetails(user, snapshot, mfaMap.get(user.getEsntlId()), siteMfaEnabled));
        }
        return result;
    }

    private CustomUserDetails buildUserDetails(
            User user,
            AuthorizationSnapshotService.Snapshot snapshot,
            @Nullable MfaCredential mfa,
            BooleanSupplier siteMfaEnabled) {
        boolean protectedAccount = snapshot.permissions().stream()
                .anyMatch(ProtectedPermissions.CODES::contains);
        return CustomUserDetails.builder()
                .userId(user.getUserId()).esntlId(user.getEsntlId()).userNm(user.getUserNm())
                .password(user.getPswd())
                // 세션 주체에는 연속 실패 잠금(lck_yn)을 싣지 않는다. 그 잠금은 비밀번호·MFA 대조만
                //   막으며 EgovAuthenticationProvider·UserService·MfaService 가 저장 행으로 직접 판정한다. 여기 실으면 요청마다 토큰 검증·
                //   재발급·웹소켓·권한 판정이 잠긴 계정을 거부해, 남이 낸 로그인 실패만으로 이미 로그인한 사람이 잠금 시간
                //   내내 쫓겨난다. 세션을 끊어야 하는 잠금은 세션차수로 끊는다(비밀번호 변경 실패).
                .lockAt("N")
                .enabled("P".equals(user.getUserSttsCd()))
                .authorCode(snapshot.groups().stream().findFirst().orElse(null))
                .groups(snapshot.groups()).permissions(snapshot.permissions())
                .authorizationVersion(snapshot.authorizationVersion())
                .mfaCredentialVersion(mfa == null ? null : mfa.sessionVersion())
                // 사이트 정책은 필수 대상일 때만 읽는다. 꺼져 있으면 비밀번호만으로 받은 세션이 통과하고, 다시 켜면 그 세션은
                //   여기서 필수로 판정돼 인증 필터가 거부한다 — 켠 뒤 따로 세션을 지우지 않아도 다시 로그인하게 된다.
                .mfaRequired(((mfa != null && (mfa.isActive() || mfa.requiresEnrollment()))
                        || (mfaSettings.requireProtected() && protectedAccount)) && siteMfaEnabled.getAsBoolean())
                // 임시 비밀번호이거나 로그인 정책의 사용 기간이 지났다(기본 꺼짐) — 바꾸기 전까지 변경 밖의 API 를 거부한다.
                .passwordChangeRequired(passwordExpiry.changeRequired(user))
                // 저장 시각은 LocalDateTime.now()(JVM 기본 시간대)이므로 같은 기준으로 되돌린다.
                .credentialsChangedAt(user.getChgPswdLastDt() == null ? null
                        : user.getChgPswdLastDt().atZone(java.time.ZoneId.systemDefault()).toInstant())
                // 로그아웃 시각도 같은 기준(JVM 기본 시간대의 LocalDateTime.now())으로 되돌린다.
                .lastLogoutAt(user.getLastLgtDt() == null ? null
                        : user.getLastLgtDt().atZone(java.time.ZoneId.systemDefault()).toInstant())
                // [V2_153] 세션차수 — 토큰이 담은 차수와 다르면 인증 필터가 거부한다.
                .sessionCycle(user.getSessionCycle())
                .build();
    }
}
