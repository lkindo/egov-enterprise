package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.warrenstrange.googleauth.GoogleAuthenticator;
import java.net.URI;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import nuri.business.service.auth.AuthService;
import nuri.business.service.auth.LoginRejectedException;
import nuri.business.service.auth.dto.LoginRequest;
import nuri.business.service.auth.dto.TokenResponse;
import nuri.business.service.auth.mfa.MfaRejectedException;
import nuri.business.service.auth.mfa.MfaService;
import nuri.business.service.auth.sso.SsoService;
import nuri.business.service.auth.sso.dto.SsoDto.SsoComplete;
import nuri.business.service.auth.sso.dto.SsoDto.SsoConfirm;
import nuri.business.service.auth.sso.dto.SsoDto.SsoStart;
import nuri.business.service.log.UserActivityLogAggregator;
import nuri.business.service.user.UserService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.foundation.security.oidc.OidcProvider;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.CredentialsExpiredException;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;

/** 통합로그인의 계정 판정(ADR-0086). 인증 서버와의 통신과 토큰 확인은 foundation 의 시험이 본다. */
@Tag("schema-validation")
@SpringBootTest
@org.springframework.context.annotation.Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@AutoConfigureMockMvc
@DisplayName("통합로그인 — 이은 계정으로만 들어온다")
class SsoLoginIntegrationTest {

    private static final String PASSWORD = "Sso-fixture-only-482!";
    private static final String IP = "127.0.0.1";
    private static final String ISSUER = "https://sso.example.invalid";
    private static final SsoConfirm OWNER = new SsoConfirm(PASSWORD, null);

    @DynamicPropertySource
    static void isolatedConfiguration(DynamicPropertyRegistry registry) {
        byte[] key = new byte[32];
        new java.security.SecureRandom().nextBytes(key);
        registry.add("nuri.security.mfa.active-key-id", () -> "isolated");
        registry.add("nuri.security.mfa.keys-json", () -> "{\"isolated\":\"" + Base64.getEncoder().encodeToString(key) + "\"}");
        registry.add("nuri.security.oidc.enabled", () -> "true");
        registry.add("nuri.security.oidc.issuer", () -> ISSUER);
        registry.add("nuri.security.oidc.client-id", () -> "nuri-test");
        registry.add("nuri.security.oidc.client-secret", () -> UUID.randomUUID().toString());
        registry.add("nuri.security.oidc.redirect-uri", () -> "https://work.example.invalid/login");
    }

    @Autowired private SsoService sso;
    @Autowired private AuthService auth;
    @Autowired private MfaService mfa;
    @Autowired private UserService users;
    @Autowired private UserActivityLogAggregator activityLogs;
    @Autowired private JwtTokenProvider jwt;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private MockMvc mvc;
    @Autowired @Qualifier("passwordEncoder") private PasswordEncoder passwords;
    @MockitoSpyBean private OidcProvider provider;
    private String first;
    private String second;
    private String group;

    @BeforeEach
    void seed() {
        String prefix = "SSO" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        first = prefix + "A";
        second = prefix + "B";
        group = prefix + "G";
        String hash = passwords.encode(PASSWORD);
        for (String id : List.of(first, second)) {
            jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn,sbscrb_ymd) "
                    + "VALUES(?,?,?,'SSO fixture','P','N',to_char(CURRENT_DATE,'YYYYMMDD'))"), id, loginId(id), hash);
        }
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_authrt_info(authrt_cd,authrt_nm,authrt_crt_ymd,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) "
                + "VALUES(?,'SSO fixture',to_char(CURRENT_DATE,'YYYYMMDD'),CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')"), group);
        jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id,authrt_cd,mbr_type_cd,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) "
                + "VALUES(?,?,'USR03',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')", second, group);
        doReturn(URI.create(ISSUER + "/authorize")).when(provider).authorizationUri(any());
        returnsPerson("person-" + first);
    }

    @AfterEach
    void clean() {
        SecurityContextHolder.clearContext();
        ReflectionTestUtils.invokeMethod(mfa, "useClock", Clock.systemUTC());
        activityLogs.flush();
        for (String id : List.of(first, second)) {
            jdbc.update("DELETE FROM tb_user_log WHERE dmnd_user_id=?", id);
            jdbc.update("DELETE FROM tb_user_otsd_idnt WHERE user_insd_idntfr=?", id);
            jdbc.update("DELETE FROM tb_login_policy WHERE user_id=?", loginId(id));
            jdbc.update("DELETE FROM tb_auth_rfsh_tk WHERE user_id=?", id);
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id=?", id);
        }
        jdbc.update("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd=?", group);
        jdbc.update("DELETE FROM tb_authrt_info WHERE authrt_cd=?", group);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?,?)", first, second);
    }

    @Test
    @DisplayName("본인이 이은 신원으로만 들어오고, 앞의 세션은 끊긴다")
    void onlyALinkedIdentityOpensASession() throws Exception {
        assertThatThrownBy(this::ssoLogin).isInstanceOf(LoginRejectedException.class);
        TokenResponse byPassword = passwordLogin(first);
        authenticate(byPassword);
        assertThat(sso.link().linked()).isFalse();
        assertThat(link().linked()).isTrue();
        assertThat(sso.link().linked()).isTrue();
        SecurityContextHolder.clearContext();

        jdbc.update("UPDATE tb_user_info SET last_lgn_dt=NULL WHERE esntl_id=?", first);
        TokenResponse bySso = ssoLogin();
        assertThat(jwt.getAuthentication(bySso.getAccessToken()).getName()).isEqualTo(first);
        assertThatThrownBy(() -> jwt.getAuthentication(byPassword.getAccessToken())).isInstanceOf(CredentialsExpiredException.class);
        assertThat(jdbc.queryForObject("SELECT last_lgn_dt IS NOT NULL FROM tb_user_info WHERE esntl_id=?", Boolean.class, first)).isTrue();
        awaitLoginLog("OIDC", "N", null);

        returnsPerson("someone-else");
        assertThatThrownBy(this::ssoLogin).isInstanceOf(LoginRejectedException.class);
        assertThat(jwt.getAuthentication(bySso.getAccessToken()).isAuthenticated()).as("남의 실패가 세션을 끊지 않는다").isTrue();
    }

    @Test
    @DisplayName("이어지지 않은 신원, 사용 중지, 잠금, 접속 제한의 응답이 모두 같다")
    void everyRejectionLooksTheSame() throws Exception {
        String unlinked = rejection();
        authenticate(passwordLogin(first));
        link();
        SecurityContextHolder.clearContext();
        jdbc.update("UPDATE tb_user_info SET user_stts_cd='D' WHERE esntl_id=?", first);
        assertThat(rejection()).isEqualTo(unlinked);
        jdbc.update("UPDATE tb_user_info SET user_stts_cd='P',lck_yn='Y',lck_last_pnttm=CURRENT_TIMESTAMP WHERE esntl_id=?", first);
        assertThat(rejection()).isEqualTo(unlinked);
        jdbc.update("UPDATE tb_user_info SET lck_yn='N',lck_last_pnttm=NULL WHERE esntl_id=?", first);
        jdbc.update("INSERT INTO tb_login_policy(user_id,lmt_yn,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) VALUES(?,'Y',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')", loginId(first));
        assertThat(rejection()).isEqualTo(unlinked);
        jdbc.update("DELETE FROM tb_login_policy WHERE user_id=?", loginId(first));
        assertThat(ssoLogin().getAccessToken()).isNotBlank();
    }

    @Test
    @DisplayName("2단계 인증을 쓰는 계정은 통합로그인 뒤에도 인증앱 코드를 넣어야 들어온다")
    void multiFactorStillApplies() throws Exception {
        Instant now = Instant.ofEpochSecond((Instant.now().getEpochSecond() / 30 - 120) * 30);
        clock(now);
        authenticate(passwordLogin(first));
        link();
        var enrollment = mfa.startEnrollment(PASSWORD);
        SecurityContextHolder.clearContext();
        TokenResponse enrolled = auth.confirmMfaEnrollment(enrollment.challengeToken(), code(enrollment.secret(), now), IP);

        int oidcBefore = loginLogCount("OIDC", "N", null);
        awaitLoginLogCount("WEB", "N", null, 2);
        int webBefore = loginLogCount("WEB", "N", null);

        TokenResponse challenged = ssoLogin();
        assertThat(challenged.getAuthenticationStage()).isEqualTo("MFA_REQUIRED");
        assertThat(challenged.getAccessToken()).isNull();
        Instant later = now.plusSeconds(30);
        clock(later);
        assertThat(auth.verifyMfaLogin(challenged.getMfaChallenge(), code(enrollment.secret(), later), null, IP).getAccessToken()).isNotBlank();
        awaitLoginLogCount("OIDC", "N", null, oidcBefore + 1);
        assertThat(loginLogCount("WEB", "N", null)).isEqualTo(webBefore);

        Instant passwordAt = later.plusSeconds(30);
        clock(passwordAt);
        TokenResponse passwordChallenged = passwordLogin(first);
        assertThat(auth.verifyMfaLogin(passwordChallenged.getMfaChallenge(), code(enrollment.secret(), passwordAt), null, IP).getAccessToken()).isNotBlank();
        awaitLoginLogCount("WEB", "N", null, webBefore + 1);

        assertThatThrownBy(() -> jwt.getAuthentication(enrolled.getAccessToken())).isInstanceOf(CredentialsExpiredException.class);
    }

    @Test
    @DisplayName("잠금 기간이 지난 계정이 통합로그인에 성공하면 DB 잠금 상태도 함께 해제된다")
    void expiredLockIsClearedOnOidcLogin() throws Exception {
        authenticate(passwordLogin(first));
        link();
        SecurityContextHolder.clearContext();

        jdbc.update("UPDATE tb_user_info SET lck_yn='Y',lck_cnt=5,lck_last_pnttm=CURRENT_TIMESTAMP WHERE esntl_id=?", first);
        assertThatThrownBy(this::ssoLogin).isInstanceOf(LoginRejectedException.class);

        jdbc.update(VendorTestSql.sql(jdbc,
                "UPDATE tb_user_info SET lck_yn='Y',lck_cnt=5,lck_last_pnttm=CURRENT_TIMESTAMP - INTERVAL '20 minutes' WHERE esntl_id=?"),
                first);
        TokenResponse session = ssoLogin();
        assertThat(jwt.getAuthentication(session.getAccessToken()).getName()).isEqualTo(first);
        var state = jdbc.queryForMap("SELECT lck_yn, lck_cnt, lck_last_pnttm FROM tb_user_info WHERE esntl_id=?", first);
        assertThat(state.get("lck_yn")).isEqualTo("N");
        assertThat(((Number) state.get("lck_cnt")).intValue()).isZero();
        assertThat(state.get("lck_last_pnttm")).isNull();
    }

    @Test
    @DisplayName("끊으려면 비밀번호와, 인증앱을 쓰면 그 코드도 맞아야 한다. 끊으면 세션도 끊긴다")
    void unlinkingNeedsTheOwner() {
        Instant now = Instant.ofEpochSecond((Instant.now().getEpochSecond() / 30 - 120) * 30);
        clock(now);
        authenticate(passwordLogin(first));
        assertThatThrownBy(() -> sso.startLink(new SsoConfirm("Wrong-fixture-482!", null))).isInstanceOf(MfaRejectedException.class);
        assertThat(jdbc.queryForObject("SELECT fail_nmtm FROM tb_auth_otp_cert WHERE user_insd_idntfr=?", Integer.class, first)).as("거절해도 실패 횟수는 남는다").isEqualTo(1);
        link();
        var enrollment = mfa.startEnrollment(PASSWORD);
        SecurityContextHolder.clearContext();
        TokenResponse session = auth.confirmMfaEnrollment(enrollment.challengeToken(), code(enrollment.secret(), now), IP);
        authenticate(session);
        assertThat(sso.link().codeRequired()).isTrue();
        assertThatThrownBy(() -> sso.unlink(OWNER)).as("코드가 없다").isInstanceOf(MfaRejectedException.class);
        Instant later = now.plusSeconds(30);
        clock(later);
        sso.unlink(new SsoConfirm(PASSWORD, code(enrollment.secret(), later)));
        assertThat(linkCount()).isZero();
        assertThatThrownBy(() -> jwt.getAuthentication(session.getAccessToken())).isInstanceOf(CredentialsExpiredException.class);
        SecurityContextHolder.clearContext();
        assertThatThrownBy(this::ssoLogin).isInstanceOf(LoginRejectedException.class);
    }

    @Test
    @DisplayName("잇기를 시작한 계정과 세션이 아니면 끝내지 못하고, 로그인 표와 잇기 표를 바꿔 쓰지 못한다")
    void linkingIsBoundToTheAccountThatStartedIt() {
        authenticate(passwordLogin(first));
        SsoStart started = sso.startLink(OWNER);
        authenticate(passwordLogin(second));
        invalid(() -> sso.completeLink(complete(started)));
        authenticate(passwordLogin(first));
        invalid(() -> sso.completeLink(complete(started)));
        SsoStart login = sso.startLogin();
        invalid(() -> sso.completeLink(complete(login)));
        SsoStart again = sso.startLink(OWNER);
        SecurityContextHolder.clearContext();
        assertThatThrownBy(() -> sso.completeLogin(complete(again), IP)).isInstanceOf(LoginRejectedException.class);
        assertThat(linkCount()).isZero();
    }

    @Test
    @DisplayName("한 신원을 두 계정이 동시에 이으면 하나만 이어지고, 이미 이은 계정은 먼저 끊어야 한다")
    void oneIdentityBelongsToOneAccount() throws Exception {
        var barrier = new CyclicBarrier(2);
        Callable<String> linking = () -> {
            String id = Thread.currentThread().getName().endsWith("first") ? first : second;
            try {
                authenticate(passwordLogin(id));
                SsoStart started = sso.startLink(OWNER);
                barrier.await(30, TimeUnit.SECONDS);
                sso.completeLink(complete(started));
                return "linked";
            } catch (BusinessException refused) {
                return refused.getErrorCode().getCode();
            } finally {
                SecurityContextHolder.clearContext();
            }
        };
        var names = new java.util.concurrent.atomic.AtomicInteger();
        try (var pool = Executors.newFixedThreadPool(2, task -> new Thread(task, names.getAndIncrement() == 0 ? "sso-first" : "sso-second"))) {
            var one = pool.submit(linking);
            var two = pool.submit(linking);
            assertThat(List.of(one.get(60, TimeUnit.SECONDS), two.get(60, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder("linked", CommonErrorCode.RESOURCE_IN_USE.getCode());
        }
        assertThat(linkCount()).isEqualTo(1);
        String owner = jdbc.queryForObject("SELECT user_insd_idntfr FROM tb_user_otsd_idnt WHERE ispr_nm=? AND user_insd_idntfr IN (?,?)", String.class, ISSUER, first, second);
        authenticate(passwordLogin(owner));
        returnsPerson("another-person");
        assertThatThrownBy(this::link).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("관리자는 사용자 수정 권한으로 끊고, 계정을 지우면 이은 것도 지운다")
    void administratorsUnlinkAndDeletionCleansUp() {
        authenticate(passwordLogin(first));
        link();
        authenticate(passwordLogin(second));
        assertThatThrownBy(() -> sso.unlinkOf(loginId(first))).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        for (String permission : List.of("USER_READ", "USER_UPDATE", "USER_DELETE")) {
            jdbc.update("INSERT INTO tb_authrt_grnt_map(authrt_cd,authrt_type_cd,authrt_grnt_cd,crt_dt,mdfcn_dt,frst_rgtr_id,last_mdfr_id) "
                    + "VALUES(?,'OPERATION',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'SYSTEM','SYSTEM')", group, permission);
        }
        authenticate(passwordLogin(second));
        assertThat(sso.linkOf(loginId(first)).linked()).isTrue();
        sso.unlinkOf(loginId(first));
        assertThat(sso.linkOf(loginId(first)).linked()).isFalse();
        assertThatThrownBy(() -> sso.unlinkOf(loginId(first))).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        authenticate(passwordLogin(first));
        link();
        authenticate(passwordLogin(second));
        users.deleteUser(loginId(first));
        assertThat(linkCount()).isZero();
    }

    @Test
    @DisplayName("시작 응답에는 저장하지 말라는 표시가 있고, 로그인하지 않으면 이은 상태를 볼 수 없다")
    void publicAndPrivateEndpoints() throws Exception {
        String started = mvc.perform(post("/api/v1/auth/login/sso/start").contentType("application/json")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.authorizationUrl").value(ISSUER + "/authorize")).andReturn().getResponse().getHeader("Cache-Control");
        assertThat(started).contains("no-store");
        mvc.perform(get("/api/v1/auth/sso/link")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/auth/login/sso/link/start").contentType("application/json").content("{\"password\":\"x\"}")).andExpect(status().isUnauthorized());
    }

    private String rejection() throws Exception {
        SsoStart started = sso.startLogin();
        return mvc.perform(post("/api/v1/auth/login/sso/complete").contentType("application/json")
                        .content("{\"ticket\":\"" + started.ticket() + "\",\"code\":\"c\",\"state\":\"s\"}"))
                .andExpect(status().isUnauthorized()).andReturn().getResponse().getContentAsString().replaceAll("\"(timestamp|traceId|requestId)\":\"[^\"]*\"", "");
    }

    private int loginLogCount(String method, String failed, String reason) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_login_log WHERE user_id=? AND cntn_mthd_cd=? AND err_ocrn_yn=? AND coalesce(err_cd,'-')=coalesce(?,'-')",
                Integer.class, loginId(first), method, failed, reason);
    }

    private void awaitLoginLog(String method, String failed, String reason) throws InterruptedException {
        awaitLoginLogCount(method, failed, reason, 1);
    }

    private void awaitLoginLogCount(String method, String failed, String reason, int expected) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        int found = 0;
        while (found < expected && System.nanoTime() < deadline) {
            found = loginLogCount(method, failed, reason);
            if (found < expected) TimeUnit.MILLISECONDS.sleep(50);
        }
        assertThat(found).as("접속 방법이 남는다").isEqualTo(expected);
    }

    private nuri.business.service.auth.sso.dto.SsoDto.SsoLink link() {
        return sso.completeLink(complete(sso.startLink(OWNER)));
    }

    private TokenResponse ssoLogin() {
        SecurityContextHolder.clearContext();
        return sso.completeLogin(complete(sso.startLogin()), IP);
    }

    private static SsoComplete complete(SsoStart started) {
        return new SsoComplete(started.ticket(), "code", "state");
    }

    private void returnsPerson(String person) {
        doReturn(person).when(provider).subjectOf(any(), any(), any());
    }

    private int linkCount() {
        return jdbc.queryForObject("SELECT count(*) FROM tb_user_otsd_idnt WHERE user_insd_idntfr IN (?,?)", Integer.class, first, second);
    }

    private static void invalid(org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    private void clock(Instant at) {
        ReflectionTestUtils.invokeMethod(mfa, "useClock", Clock.fixed(at, ZoneOffset.UTC));
    }

    private static String code(String secret, Instant at) {
        return String.format("%06d", new GoogleAuthenticator().getTotpPassword(secret, at.toEpochMilli()));
    }

    private static String loginId(String esntlId) {
        return "l" + esntlId.toLowerCase(java.util.Locale.ROOT);
    }

    private TokenResponse passwordLogin(String id) {
        SecurityContextHolder.clearContext();
        return auth.login(LoginRequest.builder().userId(loginId(id)).password(PASSWORD).build(), IP);
    }

    private void authenticate(TokenResponse session) {
        SecurityContextHolder.getContext().setAuthentication(jwt.getAuthentication(session.getAccessToken()));
    }
}
