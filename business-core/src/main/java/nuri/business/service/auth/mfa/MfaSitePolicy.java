package nuri.business.service.auth.mfa;

import java.util.Optional;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.auth.AuthSiteSetting;
import nuri.business.domain.auth.AuthSiteSettingRepository;
import org.springframework.stereotype.Component;

/**
 * 사이트 전체 2단계 인증 사용 여부. 꺼져 있으면 등록한 자격이 있어도 비밀번호만으로 로그인한다 — 자격과 복구 코드는 지우지 않는다.
 * 켜져 있을 때 누가 필수인지는 배포 설정({@link MfaSettings#requireProtected()})이 정한다.
 *
 * <p>판정은 호출마다 저장 행을 읽는다. 값을 기억해 두면 다시 켠 뒤에도 그 노드가 비밀번호만으로 받은 세션을 계속 받아들인다.
 */
@Component
@RequiredArgsConstructor
public class MfaSitePolicy {
    private final AuthSiteSettingRepository settings;

    public boolean enabled() {
        return current().map(AuthSiteSetting::isUsed).orElse(true);
    }

    /** 한 번도 바꾸지 않았으면 비어 있다. */
    Optional<AuthSiteSetting> current() {
        return settings.findByStngCd(AuthSiteSetting.MFA);
    }

    /** 호출자가 관리 직렬화 잠금을 잡은 쓰기 트랜잭션 안에서 부른다 — 첫 행을 두 요청이 함께 만들지 않는다. */
    AuthSiteSetting change(boolean enabled) {
        AuthSiteSetting setting = settings.findByStngCdForUpdate(AuthSiteSetting.MFA).orElse(null);
        if (setting == null) return settings.saveAndFlush(AuthSiteSetting.create(AuthSiteSetting.MFA, enabled));
        setting.use(enabled);
        return settings.saveAndFlush(setting);
    }
}
