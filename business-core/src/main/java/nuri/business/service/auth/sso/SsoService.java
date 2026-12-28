package nuri.business.service.auth.sso;

import java.util.List;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.auth.sso.UserExternalIdentity;
import nuri.business.domain.auth.sso.UserExternalIdentityRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.auth.AuthService;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.auth.LoginFailureReason;
import nuri.business.service.auth.LoginRejectedException;
import nuri.business.service.auth.dto.TokenResponse;
import nuri.business.service.auth.mfa.MfaService;
import nuri.business.service.auth.sso.dto.SsoDto.SsoComplete;
import nuri.business.service.auth.sso.dto.SsoDto.SsoConfirm;
import nuri.business.service.auth.sso.dto.SsoDto.SsoLink;
import nuri.business.service.auth.sso.dto.SsoDto.SsoStart;
import nuri.business.service.log.LogService;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.oidc.OidcException;
import nuri.foundation.security.oidc.OidcProvider;
import nuri.foundation.security.oidc.OidcTicket;
import nuri.foundation.security.oidc.OidcTicket.Purpose;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 통합로그인으로 들어오기, 내 계정에 잇기와 끊기(ADR-0086).
 *
 * <p>인증 서버와의 통신은 트랜잭션 밖에서 한다. 인증 서버가 느릴 때 DB 연결을 쥐고 기다리면 비밀번호 로그인까지 함께 멈춘다. 그래서 통신하는
 * 메서드는 트랜잭션을 열지 않고({@code NEVER}), 쓰는 자리에서만 짧게 연다.</p>
 */
@Slf4j
@Service
@Transactional(readOnly = true)
public class SsoService {

    static final String METHOD = "OIDC";

    private final OidcProvider provider;
    private final UserExternalIdentityRepository identities;
    private final UserRepository users;
    private final RefreshTokenRepository refreshTokens;
    private final AuthService authService;
    private final MfaService mfaService;
    private final AuthorizationAdministrationService administration;
    private final SensitiveAuditPort audit;
    private final LogService logService;
    private final TransactionTemplate transaction;

    public SsoService(ObjectProvider<OidcProvider> provider, UserExternalIdentityRepository identities, UserRepository users,
                      RefreshTokenRepository refreshTokens, AuthService authService, MfaService mfaService,
                      AuthorizationAdministrationService administration, SensitiveAuditPort audit, LogService logService,
                      PlatformTransactionManager transactionManager) {
        this.provider = provider.getIfAvailable();
        this.identities = identities;
        this.users = users;
        this.refreshTokens = refreshTokens;
        this.authService = authService;
        this.mfaService = mfaService;
        this.administration = administration;
        this.audit = audit;
        this.logService = logService;
        this.transaction = new TransactionTemplate(transactionManager);
    }

    @Transactional(propagation = Propagation.NEVER)
    public SsoStart startLogin() {
        OidcProvider active = enabled();
        try {
            return start(active, active.tickets().issue(Purpose.LOGIN, null, null));
        } catch (OidcException failed) {
            throw rejectedLogin("start", failed);
        }
    }

    /** 실패는 모두 같은 응답으로 끝난다. 이어지지 않았는지, 사용 중지인지, 잠겼는지를 다르게 답하면 계정의 상태가 드러난다. */
    @Transactional(propagation = Propagation.NEVER)
    public TokenResponse completeLogin(SsoComplete request, String clientIp) {
        OidcProvider active = enabled();
        String subject;
        try {
            subject = active.subjectOf(active.tickets().open(request.ticket(), Purpose.LOGIN), request.code(), request.state());
        } catch (OidcException failed) {
            recordUnknown(clientIp, LoginFailureReason.SSO_REJECTED);
            throw rejectedLogin("complete", failed);
        }
        String account = identities.findAccount(active.issuer(), subject).orElse(null);
        if (account == null) {
            recordUnknown(clientIp, LoginFailureReason.SSO_UNLINKED);
            throw new LoginRejectedException(LoginFailureReason.SSO_UNLINKED);
        }
        return authService.loginWithExternalIdentity(account, clientIp);
    }

    public SsoLink link() {
        OidcProvider active = enabled();
        Optional<UserExternalIdentity> linked = identities.findByUserInsdIdntfrAndIsprNm(currentAccount(), active.issuer());
        return new SsoLink(linked.isPresent(), linked.map(UserExternalIdentity::getLnkgDt).orElse(null), mfaService.status().enabled());
    }

    /** 본인을 확인하고 잇기를 시작한다. 시작한 계정과 세션을 표에 묶어, 그사이 계정을 바꾸면 끝내지 못한다. */
    @Transactional(propagation = Propagation.NEVER)
    public SsoStart startLink(SsoConfirm confirm) {
        OidcProvider active = enabled();
        mfaService.confirmOwner(confirm.password(), confirm.code());
        try {
            return start(active, active.tickets().issue(Purpose.LINK, currentAccount(), currentCycle()));
        } catch (OidcException failed) {
            throw rejectedLink("start", failed);
        }
    }

    @Transactional(propagation = Propagation.NEVER)
    public SsoLink completeLink(SsoComplete request) {
        OidcProvider active = enabled();
        String account = currentAccount();
        String subject;
        try {
            OidcTicket ticket = active.tickets().open(request.ticket(), Purpose.LINK);
            if (!account.equals(ticket.subject()) || !currentCycle().equals(ticket.sessionCycle())) throw invalidLink();
            subject = active.subjectOf(ticket, request.code(), request.state());
        } catch (OidcException failed) {
            throw rejectedLink("complete", failed);
        }
        int cycle = currentCycle();
        UserExternalIdentity linked;
        try {
            linked = transaction.execute(status -> {
                User user = users.findByEsntlIdForUpdate(account).orElseThrow(SsoService::invalidLink);
                users.refreshForUpdate(user);
                // 인증 서버에 다녀오는 사이 비밀번호를 바꾸거나 세션이 끊겼으면 앞의 본인 확인은 더 쓰지 못한다.
                if (user.getSessionCycle() != cycle) throw invalidLink();
                if (identities.findByUserInsdIdntfrAndIsprNm(account, active.issuer()).isPresent()) {
                    throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "이미 통합로그인을 이었습니다. 바꾸려면 먼저 끊어 주세요.");
                }
                UserExternalIdentity saved = identities.saveAndFlush(UserExternalIdentity.link(account, active.issuer(), subject, ServiceTime.now()));
                audit.recordMutation("SSO_LINK", account);
                return saved;
            });
        } catch (DataIntegrityViolationException taken) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "다른 사용자가 이미 이은 통합로그인 계정입니다. 관리자에게 문의해 주세요.");
        }
        return new SsoLink(true, linked.getLnkgDt(), mfaService.status().enabled());
    }

    /** 본인이 끊는다. 이 계정의 세션도 함께 끊는다. 틀린 비밀번호의 기록은 끊기와 따로 저장돼야 하므로 한 트랜잭션으로 묶지 않는다. */
    @Transactional(propagation = Propagation.NEVER)
    public void unlink(SsoConfirm confirm) {
        enabled();
        mfaService.confirmOwner(confirm.password(), confirm.code());
        String account = currentAccount();
        transaction.executeWithoutResult(status -> cut(account, "SSO_UNLINK"));
    }

    /** 관리자가 사용자 상세에서 보는 상태. 외부 식별자는 보이지 않는다. */
    public SsoLink linkOf(String userId) {
        SecurityUtil.assertPermission("USER_READ");
        User target = users.findByUserId(userId).orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        Optional<UserExternalIdentity> linked = provider == null ? Optional.empty()
                : identities.findByUserInsdIdntfrAndIsprNm(target.getEsntlId(), provider.issuer());
        return new SsoLink(linked.isPresent(), linked.map(UserExternalIdentity::getLnkgDt).orElse(null), false);
    }

    /** 관리자가 끊는다. 통합로그인을 꺼 둔 동안에도 남은 짝을 지울 수 있다. */
    @Transactional
    public void unlinkOf(String userId) {
        SecurityUtil.assertPermission("USER_UPDATE");
        administration.lockAndAuthorize("USER_UPDATE");
        User target = users.findByUserId(userId).orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        administration.authorizeProtectedAccountChange(target.getEsntlId());
        cut(target.getEsntlId(), "ADMIN_SSO_UNLINK");
    }

    private void cut(String account, String event) {
        users.findByEsntlIdForUpdate(account).orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        if (identities.deleteByAccounts(List.of(account)) == 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "이은 통합로그인이 없습니다.");
        }
        users.advanceSessionCycle(List.of(account));
        refreshTokens.deleteAllByEsntlIdIn(List.of(account));
        audit.recordMutation(event, account);
    }

    private static SsoStart start(OidcProvider active, OidcTicket ticket) {
        return new SsoStart(active.authorizationUri(ticket).toString(), active.tickets().seal(ticket), ticket.expiresAt());
    }

    /** 꺼져 있으면 이 기능이 없는 것과 같다. */
    private OidcProvider enabled() {
        if (provider == null) throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        return provider;
    }

    /** 사람을 정하지 못한 실패. 외부 식별자는 적지 않는다. */
    private void recordUnknown(String clientIp, LoginFailureReason reason) {
        logService.logLogin(null, clientIp, METHOD, "Y", reason.code());
    }

    private static LoginRejectedException rejectedLogin(String step, OidcException failed) {
        log.warn("[SSO] login {} failed ({}): {}", step, failed.kind(), failed.getMessage());
        return new LoginRejectedException(LoginFailureReason.SSO_REJECTED);
    }

    private static BusinessException rejectedLink(String step, OidcException failed) {
        log.warn("[SSO] link {} failed ({}): {}", step, failed.kind(), failed.getMessage());
        return invalidLink();
    }

    private static BusinessException invalidLink() {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "통합로그인을 잇지 못했습니다. 처음부터 다시 시도해 주세요.");
    }

    private static String currentAccount() {
        return SecurityUtil.getCurrentEsntlId().orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    private static Integer currentCycle() {
        return SecurityUtil.getCurrentSessionCycle().orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }
}
