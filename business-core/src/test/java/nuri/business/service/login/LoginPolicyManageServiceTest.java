package nuri.business.service.login;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.login.LoginPolicy;
import nuri.business.domain.login.LoginPolicyListFilter;
import nuri.business.domain.login.LoginPolicySearchResult;
import nuri.business.domain.login.LoginPolicyRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.exception.UserErrorCode;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.login.dto.LoginPolicyDto;
import nuri.business.domain.common.BaseSearchDto;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("LoginPolicyManageService 단위 테스트")
class LoginPolicyManageServiceTest {

    @Mock
    private LoginPolicyRepository loginPolicyRepository;

    @Mock
    private UserRepository userRepository;

    /** 보호 계정 가드(GAP-SEC-006). 보호 여부 판정 자체는 AuthorizationAdministrationServiceTest·통합 테스트의 몫이다. */
    @Mock
    private ProtectedAccountChangeGuard protectedAccountGuard;

    /** 접속 조건이 바뀌면 그 사용자의 refresh token 을 지운다(세션차수는 UserRepository). */
    @Mock
    private nuri.business.domain.auth.RefreshTokenRepository refreshTokenRepository;

    /** 등록·변경·삭제의 커밋 사실을 대상과 함께 남긴다(2026-11-25, ADR-0025 D13). */
    @Mock
    private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;

    @InjectMocks
    private LoginPolicyManageService loginPolicyManageService;

    @BeforeEach
    void clearAuthenticationBeforeTest() {
        SecurityContextHolder.clearContext();
    }

    @AfterEach
    void clearAuthenticationAfterTest() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("로그인 정책 목록 조회 테스트 - 정책 있음/없음 믹스")
    void pageIncludesRegisteredAndUnregisteredUsers() {
        BaseSearchDto searchVO = new BaseSearchDto();
        searchVO.setPageIndex(1);
        searchVO.setPageUnit(10);

        var registered = LoginPolicySearchResult.builder()
                .userId("USER1").userNm("Name1").regYn("Y").lmtYn("Y").otpUseYn("Y")
                .bgngTm("090000").endTm("180000").version(7).build();
        var unregistered = LoginPolicySearchResult.builder()
                .userId("USER2").userNm("Name2").regYn("N").build();
        given(loginPolicyRepository.searchLoginPolicies(any(), eq(LoginPolicyListFilter.empty()), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(registered, unregistered)));

        List<LoginPolicyDto> result = loginPolicyManageService
                .selectLoginPolicyPage(searchVO, LoginPolicyListFilter.empty(), Sort.unsorted()).getContent();

        assertEquals(2, result.size());
        assertEquals("Y", result.get(0).getRegYn());
        assertEquals("Y", result.get(0).getLmtYn());
        assertEquals("Y", result.get(0).getOtpUseYn());
        assertEquals("090000", result.get(0).getBgngTm());
        assertEquals("180000", result.get(0).getEndTm());
        assertEquals(7, result.get(0).getVersion());
        assertNull(result.get(1).getVersion());
        assertEquals("N", result.get(1).getRegYn());
    }

    @Test
    @DisplayName("로그인 정책 상세 조회 테스트 - 정책 있음")
    void selectLoginPolicyPresentTest() {
        User user = User.builder().userId("USER1").esntlId("USR1").userNm("Name1").pswd("pass").build();
        given(userRepository.findByUserId("USER1")).willReturn(Optional.of(user));
        
        LoginPolicy policy = LoginPolicy.builder().userId("USER1").ipAddr("127.0.0.1").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));

        LoginPolicyDto result = loginPolicyManageService.selectLoginPolicy("USER1");

        assertNotNull(result);
        assertEquals("Y", result.getRegYn());
        assertEquals("127.0.0.1", result.getIpAddr());
    }

    @Test
    @DisplayName("로그인 정책 상세 조회 테스트 - 정책 없음")
    void selectLoginPolicyEmptyTest() {
        User user = User.builder().userId("USER1").esntlId("USR1").userNm("Name1").pswd("pass").build();
        given(userRepository.findByUserId("USER1")).willReturn(Optional.of(user));
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.empty());

        LoginPolicyDto result = loginPolicyManageService.selectLoginPolicy("USER1");

        assertNotNull(result);
        assertEquals("N", result.getRegYn());
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - 정책 없음")
    void validateLoginPolicyNoPolicyTest() {
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.empty());
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - 제한 여부 Y")
    void validateLoginPolicyLimitedTest() {
        LoginPolicy policy = LoginPolicy.builder().userId("USER1").lmtYn("Y").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));

        BusinessException ex = assertThrows(BusinessException.class, 
            () -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_LIMITED, ex.getErrorCode());
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - IP 불일치")
    void validateLoginPolicyIpMismatchTest() {
        LoginPolicy policy = LoginPolicy.builder().userId("USER1").ipAddr("192.168.0.1").lmtYn("N").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));

        BusinessException ex = assertThrows(BusinessException.class, 
            () -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_IP_MISMATCH, ex.getErrorCode());
    }

    @Test
    @DisplayName("로그인 정책 IP 비교 - IPv6 확장·압축·대소문자 표기는 같은 주소로 본다")
    void validateLoginPolicyTreatsEquivalentIpv6FormsAsEqual() {
        LoginPolicy expandedUppercase = LoginPolicy.builder()
                .userId("USER1")
                .ipAddr("2001:0DB8:0000:0000:0000:0000:0000:0001")
                .lmtYn("N")
                .build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(expandedUppercase)));

        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "2001:db8::1"));

        LoginPolicy compressedLowercase = LoginPolicy.builder()
                .userId("USER1")
                .ipAddr("2001:db8::1")
                .lmtYn("N")
                .build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(compressedLowercase)));

        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy(
                "USER1", "2001:0DB8:0000:0000:0000:0000:0000:0001"));
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - 시간 불일치 (이전)")
    void validateLoginPolicyTimeBeforeTest() {
        // [2026-09-13] 판정 시계를 고정한다. 종전의 "현재 시각(Asia/Seoul) 기준 상대 창" 은 UTC 러너
        //   9시간 어긋남(2026-07-26 CI 실패)을 피하려던 우회였고, 시계 주입으로 그 원인 자체가 사라졌다.
        fixClockAt(12, 0);
        LoginPolicy policy = LoginPolicy.builder()
                .userId("USER1")
                .lmtYn("N")
                .bgngTm("13:00")
                .endTm("14:00")
                .build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));

        BusinessException ex = assertThrows(BusinessException.class, 
            () -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED, ex.getErrorCode());
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - 성공")
    void validateLoginPolicySuccessTest() {
        // [2026-09-13] 판정 시계를 고정한다. 종전의 상대 창은 UTC 러너 9시간 어긋남(2026-07-26)과
        //   "HH:mm" 절단으로 KST 23:59 한 분 동안만 실패하던 플레이크(2026-08-09)를 차례로 겪었다 —
        //   둘 다 테스트가 실제 시계를 읽었기 때문이며, 시계 주입으로 원인 자체가 사라졌다.
        fixClockAt(12, 0);
        LoginPolicy policy = LoginPolicy.builder()
                .userId("USER1")
                .lmtYn("N")
                .ipAddr("127.0.0.1")
                .bgngTm("11:00")
                .endTm("13:00")
                .build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));

        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"0900,", ",1800"})
    @DisplayName("[DIP B4 P8] 접속 허용 시간은 시작·종료가 짝이다 — 한쪽만 있으면 등록·수정 모두 400 이고 저장하지 않는다")
    void timeWindowMustBePaired(String start, String end) {
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setBgngTm(start);
        dto.setEndTm(end);

        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        BusinessException update = assertThrows(BusinessException.class, () -> updateVersioned(dto));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, update.getErrorCode());
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        BusinessException insert = assertThrows(BusinessException.class, () -> loginPolicyManageService.insertLoginPolicy(dto));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, insert.getErrorCode());
        // 짝 검사는 저장소를 건드리기 전에 끝난다 — 한쪽만 있는 시간창은 조회도 저장도 하지 않는다.
        verify(loginPolicyRepository, never()).findById(any());
        verify(loginPolicyRepository, never()).save(any());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"9:00,18:00", "24:00,18:00", "09:00,18:60", "ab:cd,18:00", "'09:00 ',18:00", "09001,1800"})
    @DisplayName("접속 허용 시간은 HH:mm 또는 HHmm 의 실제 시각만 저장한다 — 형식이 깨지면 그 사용자의 로그인이 막힌다")
    void timeWindowMustBeRealClockTime(String start, String end) {
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setBgngTm(start);
        dto.setEndTm(end);

        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        BusinessException update = assertThrows(BusinessException.class, () -> updateVersioned(dto));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, update.getErrorCode());
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        BusinessException insert = assertThrows(BusinessException.class, () -> loginPolicyManageService.insertLoginPolicy(dto));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, insert.getErrorCode());
        verify(loginPolicyRepository, never()).findById(any());
        verify(loginPolicyRepository, never()).save(any());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"09:00,09:00", "0900,09:00", "00:00,0000"})
    @DisplayName("접속 허용 시간은 시작과 종료가 같으면 등록·수정 모두 400 이고 저장하지 않는다")
    void timeWindowMustNotHaveEqualStartAndEnd(String start, String end) {
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setBgngTm(start);
        dto.setEndTm(end);

        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        BusinessException update = assertThrows(BusinessException.class, () -> updateVersioned(dto));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, update.getErrorCode());
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        BusinessException insert = assertThrows(BusinessException.class, () -> loginPolicyManageService.insertLoginPolicy(dto));
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, insert.getErrorCode());
        verify(loginPolicyRepository, never()).findById(any());
        verify(loginPolicyRepository, never()).save(any());
    }

    @Test
    @DisplayName("로그인 정책 수정 테스트 - 성공")
    void updateLoginPolicySuccessTest() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setIpAddr("2001:0DB8:0000:0000:0000:0000:0000:0001");

        LoginPolicy entity = mock(LoginPolicy.class);

        org.mockito.Mockito.lenient().when(entity.getVersion()).thenReturn(0);
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(entity)));
        givenPolicyUser("USER1");

        updateVersioned(dto);

        verify(entity).update(eq("2001:db8::1"), any(), any(), any(), any(), any());
    }

    /*
      GAP-POLICY-001 — 화면 폼은 다섯 필드만 보내는데(loginPolicySchema 의 .pick) 엔티티 update 는
      전체 치환이라, 중복 로그인 허용 여부가 저장할 때마다 null 로 덮어써졌다. CHECK 제약은
      PostgreSQL 규칙상 NULL 을 통과시켜 아무것도 실패하지 않았다.

      두 방향을 함께 고정한다 — 유지 분기가 과해서 "명시해도 안 바뀐다" 가 되면 그것도 결함이다.
    */
    @Test
    @DisplayName("수정: 중복 허용 여부가 요청에 없으면 기존 값을 유지한다")
    void updateKeepsDuplicateFlagWhenRequestOmitsIt() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setIpAddr("192.168.0.1");
        dto.setLmtYn("N");
        // dpcnPrmYn 은 설정하지 않는다 — 화면이 보내지 않는 그대로다.

        LoginPolicy entity = LoginPolicy.builder()
                .userId("USER1").ipAddr("10.0.0.1").dpcnPrmYn("Y").lmtYn("Y")
                .bgngTm("0900").endTm("1800").otpUseYn("N").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(entity)));
        givenPolicyUser("USER1");

        updateVersioned(dto);

        // ⚠ 이 단언이 red 가 되면 관리자가 IP 하나를 고칠 때마다 중복 로그인 설정이 사라진다.
        assertEquals("Y", entity.getDpcnPrmYn());
        // 보낸 필드는 정상 반영된다 — 유지 분기가 다른 필드까지 얼리지 않는다.
        assertEquals("192.168.0.1", entity.getIpAddr());
        assertEquals("N", entity.getLmtYn());
    }

    @Test
    @DisplayName("수정: 중복 허용 여부를 명시하면 그 값으로 바뀐다")
    void updateAppliesDuplicateFlagWhenRequestSpecifiesIt() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setIpAddr("192.168.0.1");
        dto.setDpcnPrmYn("N");

        LoginPolicy entity = LoginPolicy.builder()
                .userId("USER1").ipAddr("10.0.0.1").dpcnPrmYn("Y").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(entity)));
        givenPolicyUser("USER1");

        updateVersioned(dto);

        // 과잉 교정("항상 기존 값을 쓴다")을 막는 대조군이다.
        assertEquals("N", entity.getDpcnPrmYn());
    }

    /*
      [2026-11-24] 접속 조건을 걸거나 바꾸면 그 사용자의 기존 세션을 끊는다 — 로그인 정책은 로그인·재발급 때만 판정해, 종전에는
      이미 받은 access token 이 만료까지 통과했다. 조건을 모두 풀거나 같은 조건을 다시 저장하면 끊지 않는다.
    */
    @Test
    @DisplayName("[2026-11-24] 접속 조건을 거는 등록은 대상의 세션을 끊고, 조건 없는 등록은 끊지 않는다")
    void insertRevokesSessionsOnlyWhenItRestrictsLogin() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        givenPolicyUser("USER1");
        LoginPolicyDto restricted = new LoginPolicyDto();
        restricted.setUserId("USER1");
        restricted.setLmtYn("Y");

        loginPolicyManageService.insertLoginPolicy(restricted);

        verify(userRepository).advanceSessionCycle(List.of("ESNTL_USER1"));
        verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("ESNTL_USER1"));

        org.mockito.Mockito.clearInvocations(userRepository);
        org.mockito.Mockito.clearInvocations(refreshTokenRepository);
        givenPolicyUser("USER2");
        LoginPolicyDto open = new LoginPolicyDto();
        open.setUserId("USER2");
        open.setLmtYn("N");

        loginPolicyManageService.insertLoginPolicy(open);

        verify(userRepository, never()).advanceSessionCycle(any());
        org.mockito.Mockito.verifyNoInteractions(refreshTokenRepository);
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "{0}")
    @org.junit.jupiter.params.provider.CsvSource(delimiter = '|', value = {
            "허용 IP 를 바꾸면 끊는다|10.0.0.1|N|0900|1800|10.0.0.2|N|0900|1800|true",
            "접속 제한을 걸면 끊는다|10.0.0.1|N|0900|1800|10.0.0.1|Y|0900|1800|true",
            "허용 시간을 바꾸면 끊는다|10.0.0.1|N|0900|1800|10.0.0.1|N|1000|1800|true",
            "조건 없던 정책에 IP 를 걸면 끊는다|''|N|''|''|10.0.0.1|N|''|''|true",
            "같은 조건을 다시 저장하면 끊지 않는다|10.0.0.1|N|0900|1800|10.0.0.1|N|0900|1800|false",
            "조건을 모두 풀면 끊지 않는다|10.0.0.1|Y|0900|1800|''|N|''|''|false",
            // [2026-11-25] 비교는 로그인 판정과 같은 뜻이다 — 표기만 다른 같은 조건은 같다.
            "표기만 다른 같은 시간창이면 끊지 않는다|10.0.0.1|N|0900|1800|10.0.0.1|N|09:00|18:00|false",
            "정규화 전 IPv6 표기의 같은 주소면 끊지 않는다|2001:0DB8:0:0:0:0:0:0001|N|''|''|2001:db8::1|N|''|''|false",
            "공백 시각은 시간창이 아니다 — 조건을 푸는 것과 같다|10.0.0.1|N|0900|1800|''|N|' '|' '|false",
            "판정이 읽지 못해 막던 시간창을 고치면 끊는다|10.0.0.1|N|' '|' '|10.0.0.1|N|09:00|18:00|true",
            "판정이 24시간 허용하던 같은 시각 창에 시간을 걸면 끊는다|''|N|0900|0900|''|N|09:00|18:00|true",
    })
    void updateRevokesSessionsWhenTheRestrictionChanges(String scenario, String ip, String lmt, String bgng, String end,
            String newIp, String newLmt, String newBgng, String newEnd, boolean revokes) {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicy entity = LoginPolicy.builder().userId("USER1").ipAddr(ip).dpcnPrmYn("N").lmtYn(lmt)
                .bgngTm(bgng).endTm(end).otpUseYn("N").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(entity)));
        givenPolicyUser("USER1");
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setIpAddr(newIp);
        dto.setLmtYn(newLmt);
        dto.setBgngTm(newBgng);
        dto.setEndTm(newEnd);
        dto.setOtpUseYn("N");

        updateVersioned(dto);

        if (revokes) {
            verify(userRepository).advanceSessionCycle(List.of("ESNTL_USER1"));
            verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("ESNTL_USER1"));
        } else {
            verify(userRepository, never()).advanceSessionCycle(any());
            org.mockito.Mockito.verifyNoInteractions(refreshTokenRepository);
        }
    }

    @Test
    @DisplayName("[2026-11-25 V2_155] 로그인 정책 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부하고 조건·세션을 건드리지 않는다")
    void updateRejectsMissingOrStaleVersion() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicy entity = LoginPolicy.builder().userId("USER1").ipAddr("10.0.0.1").dpcnPrmYn("N").lmtYn("N").otpUseYn("N").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 3);
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(entity));
        givenPolicyUser("USER1");

        BusinessException missing = assertThrows(BusinessException.class, () -> loginPolicyManageService.updateLoginPolicy(
                LoginPolicyDto.builder().userId("USER1").lmtYn("Y").otpUseYn("N").build()));
        BusinessException stale = assertThrows(BusinessException.class, () -> loginPolicyManageService.updateLoginPolicy(
                LoginPolicyDto.builder().userId("USER1").lmtYn("Y").otpUseYn("N").version(2).build()));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, missing.getErrorCode());
        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, stale.getErrorCode());
        assertEquals("N", entity.getLmtYn());
        verify(userRepository, never()).advanceSessionCycle(any());
        verifyNoInteractions(sensitiveAudit);
    }

    @Test
    @DisplayName("[2026-11-25] 접속 허용 시각은 판정이 읽는 HH:mm 으로 저장하고, 공백뿐인 값은 시간창 없음으로 저장해 로그인을 막지 않는다")
    void storesCanonicalClockTimesAndBlankAsNoWindow() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicy entity = LoginPolicy.builder().userId("USER1").dpcnPrmYn("N").lmtYn("N").otpUseYn("N").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(entity)));
        givenPolicyUser("USER1");
        LoginPolicyDto legacy = LoginPolicyDto.builder().userId("USER1").lmtYn("N").bgngTm("0900").endTm("1800").otpUseYn("N").build();

        updateVersioned(legacy);

        assertEquals("09:00", entity.getBgngTm());
        assertEquals("18:00", entity.getEndTm());

        LoginPolicyDto blank = LoginPolicyDto.builder().userId("USER1").lmtYn("N").bgngTm(" ").endTm(" ").otpUseYn("N").build();
        updateVersioned(blank);

        assertNull(entity.getBgngTm());
        assertNull(entity.getEndTm());
        // 종전에는 공백이 그대로 저장돼 판정이 시각으로 읽다 실패하고 그 사용자의 로그인을 막았다.
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "10.0.0.1"));
    }

    @Test
    @DisplayName("[2026-11-25] 등록·변경·삭제는 대상 계정(esntlId)과 함께 커밋 감사를 같은 트랜잭션에 남긴다 — 없는 사용자의 삭제는 남길 변경이 없다")
    void recordsCommittedAuditWithTheTargetAccount() {
        authenticate("policy-manager", "LOGIN_POL_CREATE", "LOGIN_POL_UPDATE", "LOGIN_POL_DELETE");
        givenPolicyUser("USER1");
        loginPolicyManageService.insertLoginPolicy(LoginPolicyDto.builder().userId("USER1").lmtYn("N").otpUseYn("N").build());
        verify(sensitiveAudit).recordMutation("LOGIN_POLICY_CREATE", "ESNTL_USER1");

        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(
                LoginPolicy.builder().userId("USER1").dpcnPrmYn("N").lmtYn("N").otpUseYn("N").build())));
        updateVersioned(LoginPolicyDto.builder().userId("USER1").lmtYn("N").otpUseYn("N").build());
        verify(sensitiveAudit).recordMutation("LOGIN_POLICY_UPDATE", "ESNTL_USER1");

        loginPolicyManageService.deleteLoginPolicy(LoginPolicyDto.builder().userId("USER1").version(0).build());
        verify(sensitiveAudit).recordMutation("LOGIN_POLICY_DELETE", "ESNTL_USER1");

        // 사용자는 있지만 정책이 이미 없는 멱등 삭제(두 관리자가 함께 해제한 경우)는 변경이 아니다.
        givenPolicyUser("USER2");
        loginPolicyManageService.deleteLoginPolicy(LoginPolicyDto.builder().userId("USER2").build());
        // 없는 사용자의 삭제도 남길 변경이 없다.
        loginPolicyManageService.deleteLoginPolicy(LoginPolicyDto.builder().userId("nobody").build());
        verifyNoMoreInteractions(sensitiveAudit);
    }

    @Test
    @DisplayName("[2026-11-25] 수정은 관리 잠금(보호 계정 가드)을 얻은 뒤에 정책 행을 처음 읽는다 — 함께 저장한 다른 관리자의 변경 전 값을 쓰지 않는다")
    void updateReadsThePolicyRowAfterTheAdministrationLock() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicy entity = LoginPolicy.builder().userId("USER1").dpcnPrmYn("N").lmtYn("N").otpUseYn("N").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(entity)));
        givenPolicyUser("USER1");

        updateVersioned(
                LoginPolicyDto.builder().userId("USER1").ipAddr("10.0.0.1").lmtYn("N").otpUseYn("N").build());

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(protectedAccountGuard, loginPolicyRepository);
        order.verify(protectedAccountGuard).authorizeProtectedAccountChange("ESNTL_USER1");
        order.verify(loginPolicyRepository).findById("USER1");
    }

    @Test
    @DisplayName("로그인 정책 등록 테스트")
    void insertLoginPolicyTest() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        // [V2_13] 등록 전 실존 사용자 검증이 추가됨 (fk_tb_login_policy_tb_user_info 선차단)
        User user = User.builder().userId("USER1").esntlId("USR1").userNm("Name1").pswd("pass").build();
        given(userRepository.findByUserId("USER1")).willReturn(Optional.of(user));
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");

        loginPolicyManageService.insertLoginPolicy(dto);

        verify(loginPolicyRepository).save(any(LoginPolicy.class));
    }

    @Test
    @DisplayName("등록: 중복 허용 여부가 요청에 없으면 'N' 으로 저장한다(GAP-POLICY-001 종료)")
    void insertDefaultsDuplicateLoginToN() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        // 화면 폼(loginPolicySchema 의 .pick)은 dpcnPrmYn 을 보내지 않는다 — 종전에는 새 행이 NULL 로 시작했고
        // CHECK (dpcn_prm_yn IN ('Y','N'))(V2_24)는 PostgreSQL 규칙상 NULL 을 통과시켜 아무것도 실패하지 않았다.
        User user = User.builder().userId("USER1").esntlId("USR1").userNm("Name1").pswd("pass").build();
        given(userRepository.findByUserId("USER1")).willReturn(Optional.of(user));
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");

        loginPolicyManageService.insertLoginPolicy(dto);

        verify(loginPolicyRepository).save(argThat((LoginPolicy saved) -> "N".equals(saved.getDpcnPrmYn())));
    }

    @Test
    @DisplayName("등록: 중복 허용 여부를 명시하면 그대로 저장한다")
    void insertKeepsExplicitDuplicateLogin() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        // "항상 'N'" 과잉 교정을 막는 대조군이다.
        User user = User.builder().userId("USER1").esntlId("USR1").userNm("Name1").pswd("pass").build();
        given(userRepository.findByUserId("USER1")).willReturn(Optional.of(user));
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setDpcnPrmYn("Y");

        loginPolicyManageService.insertLoginPolicy(dto);

        verify(loginPolicyRepository).save(argThat((LoginPolicy saved) -> "Y".equals(saved.getDpcnPrmYn())));
    }

    @Test
    @DisplayName("[2026-11-14] 이미 정책이 있는 사용자의 등록은 409 이고 기존 정책을 덮어쓰지 않는다")
    void insertRejectsAnExistingPolicyInsteadOfOverwritingIt() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        User user = User.builder().userId("USER1").esntlId("USR1").userNm("Name1").pswd("pass").build();
        given(userRepository.findByUserId("USER1")).willReturn(Optional.of(user));
        given(loginPolicyRepository.existsById("USER1")).willReturn(true);
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("USER1");
        dto.setLmtYn("N");

        BusinessException duplicate = assertThrows(BusinessException.class, () -> loginPolicyManageService.insertLoginPolicy(dto));
        assertEquals(CommonErrorCode.DUPLICATE_RESOURCE, duplicate.getErrorCode());
        verify(loginPolicyRepository, org.mockito.Mockito.never()).save(any(LoginPolicy.class));
    }

    @Test
    @DisplayName("로그인 정책 등록 실패 - 존재하지 않는 사용자 (유령 loginId 차단, V2_13 결속)")
    void insertLoginPolicyUserNotFoundTest() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        given(userRepository.findByUserId("ghost")).willReturn(Optional.empty());
        LoginPolicyDto dto = new LoginPolicyDto();
        dto.setUserId("ghost");

        BusinessException missingUser = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.insertLoginPolicy(dto));
        assertEquals(UserErrorCode.USER_NOT_FOUND, missingUser.getErrorCode());
        verify(loginPolicyRepository, org.mockito.Mockito.never()).save(any(LoginPolicy.class));
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - IP 빈 문자열")
    void validateLoginPolicyIpEmptyTest() {
        LoginPolicy policy = LoginPolicy.builder().userId("USER1").ipAddr("").lmtYn("N").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));

        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - BgngTm, EndTm 빈 문자열 및 null")
    void validateLoginPolicyTimeEmptyNullTest() {
        LoginPolicy policy = LoginPolicy.builder().userId("USER1").lmtYn("N").bgngTm("").endTm("12:00").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
        
        policy = LoginPolicy.builder().userId("USER1").lmtYn("N").bgngTm("12:00").endTm("").build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
    }

    @Test
    @DisplayName("로그인 정책 유효성 검증 - 콜론 없는 4자리 시간 처리")
    void validateLoginPolicyTimeNoColonTest() {
        // [2026-09-13] 판정 시계 고정 — validateLoginPolicySuccessTest 와 같은 이유.
        fixClockAt(12, 0);
        LoginPolicy policy = LoginPolicy.builder()
                .userId("USER1")
                .lmtYn("N")
                .bgngTm("1100")
                .endTm("1300")
                .build();
        given(loginPolicyRepository.findById("USER1")).willReturn(Optional.of(versioned(policy)));
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("USER1", "127.0.0.1"));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [2026-08-09 뮤테이션 보강] LoginPolicyManageService 에서 20개가 살아남았다.
    //   그중 6개가 **로그인 시간 제한 창** 판정이다.
    //
    //   이 분기가 뒤집히면 **제한 시간에 로그인이 허용되거나, 정상 시간에 차단**된다.
    //   자정을 넘는 창(예: 22:00~06:00)은 start > end 라 판정식이 반대가 되는데,
    //   그 갈림길이 검증된 적이 없었다.
    //
    //   [2026-09-13] 종전에는 서비스가 LocalTime.now(Asia/Seoul) 를 직접 불러 고정 시각을 넣을 수 없었고,
    //   현재 시각 기준 상대 창 + assumeTrue(자정 부근·저녁 skip)로 우회했다. 그래서 필수 mutation 게이트가
    //   죽이는 뮤턴트가 CI 실행 시각에 따라 달라졌다. 이제 서비스의 판정 시계를 고정해 **어느 시각에 돌려도
    //   같은 판정**을 검증한다. 기준 시각은 KST 12:00 이며, 경계(정확히 시작·끝 시각)도 함께 고정한다.
    // ─────────────────────────────────────────────────────────────────────────

    private static final java.time.ZoneId SEOUL = java.time.ZoneId.of("Asia/Seoul");

    /** 서비스의 판정 시계를 KST 기준 특정 시각으로 고정한다. */
    private void fixClockAt(int hour, int minute) {
        loginPolicyManageService.useClock(java.time.Clock.fixed(
                java.time.LocalDate.of(2026, 9, 13).atTime(hour, minute).atZone(SEOUL).toInstant(), SEOUL));
    }

    private LoginPolicy policyWithWindow(String bgng, String end) {
        return LoginPolicy.builder().userId("U1").lmtYn("N").bgngTm(bgng).endTm(end).build();
    }

    @Test
    @DisplayName("시간창: 현재가 창 안이면 통과한다 (정상 순서 창)")
    void timeWindow_insideNormalWindow_passes() {
        fixClockAt(12, 0);
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow("10:00", "14:00"))));

        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
    }

    @Test
    @DisplayName("시간창: 현재가 창 밖이면 차단한다 (정상 순서 창)")
    void timeWindow_outsideNormalWindow_blocks() {
        fixClockAt(12, 0);
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow("08:00", "09:00"))));

        // 조건을 뒤집은 뮤턴트는 통과시켜 여기서 죽는다.
        BusinessException ex = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
        assertTrue(ex.getMessage().contains("제한된 접속 시간"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED, ex.getErrorCode());
    }

    @Test
    @DisplayName("시간창: 시작·끝 시각과 정확히 같은 순간은 창 안이다 (양끝 포함)")
    void timeWindow_boundariesAreInclusive() {
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow("10:00", "14:00"))));

        // `!now.isBefore(start)` / `!now.isAfter(end)` 의 경계 뮤턴트(isBefore↔isAfter, 부정 제거)가 여기서 죽는다.
        fixClockAt(10, 0);
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
        fixClockAt(14, 0);
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));

        fixClockAt(9, 59);
        assertThrows(BusinessException.class, () -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
        fixClockAt(14, 1);
        assertThrows(BusinessException.class, () -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
    }

    @Test
    @DisplayName("시간창: 자정을 넘는 창(start > end)도 현재가 안이면 통과한다")
    void timeWindow_insideOvernightWindow_passes() {
        fixClockAt(12, 0);
        // 13:00~12:30 은 start > end 인 '자정 넘는 창' 이고, 12:00 은 [00:00, 12:30] 구간에 든다.
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow("13:00", "12:30"))));

        // startTime.isBefore(endTime) 분기 선택이 틀리면 여기서 차단되어 죽는다.
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
    }

    @Test
    @DisplayName("시간창: 자정을 넘는 창의 바깥(end 와 start 사이)은 차단한다")
    void timeWindow_outsideOvernightWindow_blocks() {
        fixClockAt(12, 0);
        // 22:00~06:00 창에서 12:00 은 두 구간 모두 밖이다. 이 케이스는 OR↔AND 나 분기 선택 뮤턴트와는
        // 결과가 같아 그것들을 죽이지 못한다(그 몫은 자정 넘김 '안' 테스트들이다). 여기서 죽는 것은
        // 자정 넘김 창에서 차단 자체를 없애는 뮤턴트(`!withinWindow` 부정·throw 제거)다.
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow("22:00", "06:00"))));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED, ex.getErrorCode());
    }

    @Test
    @DisplayName("시간창: HHmm(콜론 없음) 형식도 파싱한다")
    void timeWindow_acceptsCompactFormat() {
        fixClockAt(12, 0);
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow("1000", "1400"))));

        // `!bgng.contains(":") && length >= 4` 조건을 뒤집으면 파싱이 깨져 catch 로 빠진다.
        // 2026-08-09 fail-closed 전환 이후 catch 는 형식 오류로 **차단**하므로, 허용이어야 할 이 케이스가
        // 예외를 던져 변환 분기 뮤턴트가 여기서 죽는다.
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
    }

    @Test
    @DisplayName("시간창 미설정이면 시간 검사를 건너뛴다")
    void timeWindow_absentSkipsCheck() {
        given(loginPolicyRepository.findById("U1"))
                .willReturn(Optional.of(versioned(policyWithWindow(null, null))));
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));

        given(loginPolicyRepository.findById("U2"))
                .willReturn(Optional.of(versioned(LoginPolicy.builder().userId("U2").lmtYn("N").bgngTm("").endTm("").build())));
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U2", "127.0.0.1"));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"09:00,09:00", "0900,0900", "0900,09:00"})
    @DisplayName("기존에 저장된 시작·종료 동일 시간창 정책은 GAP-SEC-006 managerCounts() 및 업그레이드 호환을 위해 허용을 유지한다")
    void timeWindow_legacyEqualStartAndEndRemainsCompatibleWithManagerCount(String start, String end) {
        given(loginPolicyRepository.findById("U1")).willReturn(Optional.of(versioned(policyWithWindow(start, end))));

        for (int hour : new int[] { 9, 12 }) {
            fixClockAt(hour, 0);
            assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("U1", "127.0.0.1"));
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [2026-08-09 뮤테이션 보강] PIT 이 이 클래스에서 19개를 살려 보냈다.
    //
    //   가장 위험한 것은 validateLoginPolicy 의 **시간 형식 변환 분기**(L118·L121)다.
    //   기존 테스트는 전부 "HH:mm" 형식을 넣어서, "HHmm"(콜론 없음) 을 받아
    //   "HH:mm" 으로 재조립하는 분기에 **닿은 적이 없었다**.
    //   그 분기를 뒤집으면 parse 가 실패하고 → 당시의 `catch (Exception)` 이 삼켜서
    //   → **접속 시간 제한이 통째로 무력화된 채 로그인이 성공했다**(같은 날 fail-closed 로 전환).
    //   지금은 catch 가 같은 에러 코드(LOGIN_POLICY_TIME_RESTRICTED)의 **형식 오류 메시지**로 차단하므로,
    //   차단 테스트는 코드만이 아니라 메시지로 '정상 시간 제한' 과 '형식 오류' 를 구분해야 뮤턴트를 죽인다.
    // ─────────────────────────────────────────────────────────────────────────

    /** 콜론 없는 "HHmm" 형식의 시간창 정책을 만든다. */
    private static LoginPolicy policyWithCompactTimeWindow(LocalTime start, LocalTime end) {
        DateTimeFormatter compact = DateTimeFormatter.ofPattern("HHmm");
        return LoginPolicy.create("tester", null, "Y", "N",
                start.format(compact), end.format(compact), "N");
    }

    @Test
    @DisplayName("시간정책: 'HHmm'(콜론 없음) 형식도 해석해 제한 시간을 실제로 차단한다")
    void compactTimeFormatIsParsedAndEnforced() {
        // 12:00 을 확실히 벗어난 창 [14:00, 16:00]. 종전에는 상대 창이라 KST 19시 이후 skip 됐다.
        fixClockAt(12, 0);
        LoginPolicy policy = policyWithCompactTimeWindow(LocalTime.of(14, 0), LocalTime.of(16, 0));
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(versioned(policy)));

        // 변환 분기(!contains(":") / length >= 4)를 뒤집은 뮤턴트는 parse 실패 → catch 가 형식 오류로 차단한다.
        // 에러 코드는 같으므로, 정상적인 '시간 밖' 차단임을 메시지로 확인해야 이 테스트가 그 뮤턴트를 죽인다.
        BusinessException ex = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.validateLoginPolicy("tester", "127.0.0.1"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED, ex.getErrorCode());
        assertTrue(ex.getMessage().contains("제한된 접속 시간"), ex.getMessage());
    }

    @Test
    @DisplayName("시간정책: 'HHmm' 형식이 허용 창일 때는 통과한다 (변환이 양방향으로 옳다)")
    void compactTimeFormatAllowsWithinWindow() {
        fixClockAt(12, 0);
        LoginPolicy policy = policyWithCompactTimeWindow(LocalTime.of(11, 0), LocalTime.of(13, 0));
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(versioned(policy)));

        // 통과가 '검증이 없어서'가 아니라 '창 안이라서'임을 확인한다.
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("tester", "127.0.0.1"));
    }


    // ── 조회/DTO 매핑 ─────────────────────────────────────────────────────────

    @Test
    @DisplayName("목록 총건수는 저장소의 totalElements 를 그대로 돌려준다")
    void totalCountReflectsRepositoryTotal() {
        BaseSearchDto vo = new BaseSearchDto();
        given(loginPolicyRepository.searchLoginPolicies(any(), eq(LoginPolicyListFilter.empty()), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(), PageRequest.of(0, 10), 42));

        var page = loginPolicyManageService.selectLoginPolicyPage(vo, LoginPolicyListFilter.empty(), Sort.unsorted());
        assertEquals(42, page.getTotalElements());
        verify(loginPolicyRepository).searchLoginPolicies(any(), any(), any(Pageable.class));
        verifyNoMoreInteractions(loginPolicyRepository);
    }

    @Test
    @DisplayName("단건 조회: 정책이 없으면 regYn='N' 이고 정책 필드는 비어 있다")
    void selectLoginPolicyWithoutPolicyReturnsUnregistered() {
        User user = User.builder().esntlId("ESNTL01").userId("tester").userNm("테스터").build();
        given(userRepository.findByUserId("tester")).willReturn(Optional.of(user));
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.empty());

        LoginPolicyDto dto = loginPolicyManageService.selectLoginPolicy("tester");

        assertNotNull(dto);
        // 키는 loginId 여야 한다 — esntlId 를 돌려주면 클라이언트가 그 값으로 재기록해 정책이 무력화된다.
        assertEquals("tester", dto.getUserId());
        assertEquals("테스터", dto.getUserNm());
        assertEquals("N", dto.getRegYn());
        assertNull(dto.getIpAddr());
        assertNull(dto.getOtpUseYn());
    }

    @Test
    @DisplayName("단건 조회: 정책이 있으면 6개 필드가 모두 DTO 로 옮겨지고 regYn='Y' 가 된다")
    void selectLoginPolicyCopiesEveryPolicyField() {
        User user = User.builder().esntlId("ESNTL01").userId("tester").userNm("테스터").build();
        given(userRepository.findByUserId("tester")).willReturn(Optional.of(user));
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(versioned(
                LoginPolicy.create("tester", "10.0.0.1", "Y", "N", "0900", "1800", "Y"))));

        LoginPolicyDto dto = loginPolicyManageService.selectLoginPolicy("tester");

        // setter 6종을 각각 지운 뮤턴트가 여기서 하나씩 죽는다.
        // 한 필드라도 누락되면 관리 화면이 **빈 값을 저장해 정책을 지운다**.
        assertEquals("10.0.0.1", dto.getIpAddr());
        assertEquals("Y", dto.getDpcnPrmYn());
        assertEquals("N", dto.getLmtYn());
        assertEquals("0900", dto.getBgngTm());
        assertEquals("1800", dto.getEndTm());
        assertEquals("Y", dto.getOtpUseYn());
        assertEquals("Y", dto.getRegYn());
    }

    @Test
    @DisplayName("단건 조회: 사용자가 없으면 USER_NOT_FOUND 로 끝난다")
    void selectLoginPolicyThrowsWhenUserMissing() {
        given(userRepository.findByUserId("ghost")).willReturn(Optional.empty());

        // orElseThrow 람다의 `replaced return value with null` 뮤턴트가 여기서 죽는다.
        assertThrows(BusinessException.class, () -> loginPolicyManageService.selectLoginPolicy("ghost"));
    }

    // ── 쓰기 경로 ─────────────────────────────────────────────────────────────

    @Test
    @DisplayName("등록: 최초등록자를 SYSTEM 으로 남기고 저장한다")
    void insertStampsSystemRegistrar() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        User user = User.builder().esntlId("ESNTL01").userId("tester").userNm("테스터").build();
        given(userRepository.findByUserId("tester")).willReturn(Optional.of(user));
        LoginPolicyDto dto = LoginPolicyDto.builder()
                .userId("tester").ipAddr("2001:0DB8:0000:0000:0000:0000:0000:0001")
                .dpcnPrmYn("Y").lmtYn("N")
                .bgngTm("0900").endTm("1800").otpUseYn("N").build();

        loginPolicyManageService.insertLoginPolicy(dto);

        org.mockito.ArgumentCaptor<LoginPolicy> saved =
                org.mockito.ArgumentCaptor.forClass(LoginPolicy.class);
        verify(loginPolicyRepository).save(saved.capture());
        // `removed call to setFrstRgtrId` 뮤턴트가 여기서 죽는다(감사 컬럼 NOT NULL 위반 경로).
        assertEquals("SYSTEM", saved.getValue().getFrstRgtrId());
        assertEquals("tester", saved.getValue().getUserId());
        assertEquals("2001:db8::1", saved.getValue().getIpAddr());
        assertEquals("N", saved.getValue().getOtpUseYn());
    }

    @Test
    @DisplayName("🔐 등록·수정은 2단계 인증(OTP) 켜기를 400 으로 거부한다 — 입력 경로가 없어 켜면 로그인 불가 (DIP D6)")
    void rejectsEnablingOtpBecauseNoEnrollmentPathExists() {
        LoginPolicyDto enable = LoginPolicyDto.builder().userId("tester").otpUseYn("Y").build();

        authenticate("policy-manager", "LOGIN_POL_CREATE");
        BusinessException onInsert = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.insertLoginPolicy(enable));
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        BusinessException onUpdate = assertThrows(BusinessException.class,
                () -> updateVersioned(enable));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, onInsert.getErrorCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, onUpdate.getErrorCode());
        verifyNoInteractions(userRepository, loginPolicyRepository, protectedAccountGuard);
    }

    @Test
    @DisplayName("등록: 유효한 IP 리터럴이 아닌 값은 C001/400으로 거부한다")
    void insertRejectsInvalidIpAddress() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        LoginPolicyDto dto = LoginPolicyDto.builder()
                .userId("tester")
                .ipAddr("attacker.example")
                .build();

        BusinessException ex = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.insertLoginPolicy(dto));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        assertEquals(org.springframework.http.HttpStatus.BAD_REQUEST, ex.getErrorCode().getStatus());
        verifyNoInteractions(userRepository, loginPolicyRepository);
    }

    @Test
    @DisplayName("수정: 잘못된 IPv6 리터럴은 C001/400으로 거부한다")
    void updateRejectsInvalidIpAddress() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicyDto dto = LoginPolicyDto.builder()
                .userId("tester")
                .ipAddr("2001:db8::zz")
                .build();

        BusinessException ex = assertThrows(BusinessException.class,
                () -> updateVersioned(dto));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        assertEquals(org.springframework.http.HttpStatus.BAD_REQUEST, ex.getErrorCode().getStatus());
        verifyNoInteractions(loginPolicyRepository);
    }

    @Test
    @DisplayName("등록: 존재하지 않는 로그인 ID 는 거부한다 (유령 정책 차단)")
    void insertRejectsUnknownLoginId() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        given(userRepository.findByUserId("ghost")).willReturn(Optional.empty());
        LoginPolicyDto dto = LoginPolicyDto.builder().userId("ghost").build();

        BusinessException missingUser = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.insertLoginPolicy(dto));
        assertEquals(UserErrorCode.USER_NOT_FOUND, missingUser.getErrorCode());
        verify(loginPolicyRepository, never()).save(any());
        // 없는 사용자는 보호 여부를 따질 대상이 없다 — 가드에 닿기 전에 종전 거부(USER_NOT_FOUND)로 끝난다.
        verifyNoInteractions(protectedAccountGuard);
    }

    @Test
    @DisplayName("수정: 사용자는 있지만 대상 정책이 없으면 RESOURCE_NOT_FOUND 로 끝난다")
    void updateThrowsWhenPolicyMissing() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        // [2026-11-25] 정책 행은 관리 잠금 뒤에 읽으므로 사용자 확인이 먼저다 — 없는 사용자는 USER_NOT_FOUND 로 먼저 끝난다.
        givenPolicyUser("ghost");
        given(loginPolicyRepository.findById("ghost")).willReturn(Optional.empty());
        LoginPolicyDto dto = LoginPolicyDto.builder().userId("ghost").build();

        // orElseThrow 람다의 `replaced return value with null` 뮤턴트가 여기서 죽는다.
        BusinessException ex = assertThrows(BusinessException.class,
                () -> updateVersioned(dto));
        assertEquals(CommonErrorCode.RESOURCE_NOT_FOUND, ex.getErrorCode());
    }

    @Test
    @DisplayName("삭제: 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않고, 지금 버전이면 지운다")
    void deleteRemovesOnlyTheVersionTheOperatorSaw() {
        authenticate("policy-manager", "LOGIN_POL_DELETE");
        givenPolicyUser("tester");
        LoginPolicy policy = versioned(LoginPolicy.builder().userId("tester").lmtYn("Y").otpUseYn("N").build());
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(policy));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, assertThrows(BusinessException.class, () -> loginPolicyManageService
                .deleteLoginPolicy(LoginPolicyDto.builder().userId("tester").build())).getErrorCode());
        assertEquals(CommonErrorCode.CONCURRENT_MODIFICATION, assertThrows(BusinessException.class, () -> loginPolicyManageService
                .deleteLoginPolicy(LoginPolicyDto.builder().userId("tester").version(1).build())).getErrorCode());
        verify(loginPolicyRepository, never()).delete(any());
        verifyNoInteractions(sensitiveAudit);

        loginPolicyManageService.deleteLoginPolicy(LoginPolicyDto.builder().userId("tester").version(0).build());
        verify(loginPolicyRepository).delete(policy);
    }

    @ParameterizedTest
    @ValueSource(strings = {"LOGIN_POL_CREATE", "LOGIN_POL_UPDATE", "LOGIN_POL_DELETE"})
    @DisplayName("관리 쓰기는 미인증 호출을 저장소 접근 전에 거부한다")
    void writesDenyMissingAuthentication(String permission) {
        assertWriteDenied(permission, "policy-target");
    }

    @ParameterizedTest
    @ValueSource(strings = {"LOGIN_POL_CREATE", "LOGIN_POL_UPDATE", "LOGIN_POL_DELETE"})
    @DisplayName("관리 쓰기는 정확한 authority가 있어도 익명 토큰을 거부한다")
    void writesDenyAnonymousAuthentication(String permission) {
        CustomUserDetails principal = principal("policy-target", permission);
        SecurityContextHolder.getContext().setAuthentication(new AnonymousAuthenticationToken(
                "fixture-anonymous", principal, principal.getAuthorities()));

        assertWriteDenied(permission, "policy-target");
    }

    @ParameterizedTest
    @ValueSource(strings = {"LOGIN_POL_CREATE", "LOGIN_POL_UPDATE", "LOGIN_POL_DELETE"})
    @DisplayName("자신의 로그인 정책이어도 관리 permission 없이는 쓰기를 허용하지 않는다")
    void writesDenyPolicyUserWithoutPermission(String permission) {
        authenticate("policy-target");

        assertWriteDenied(permission, "policy-target");
    }

    @ParameterizedTest
    @CsvSource({
            "LOGIN_POL_CREATE, LOGIN_POL_UPDATE", "LOGIN_POL_CREATE, LOGIN_POL_DELETE",
            "LOGIN_POL_CREATE, LOGIN_POL_READ", "LOGIN_POL_UPDATE, LOGIN_POL_CREATE",
            "LOGIN_POL_UPDATE, LOGIN_POL_DELETE", "LOGIN_POL_UPDATE, LOGIN_POL_READ",
            "LOGIN_POL_DELETE, LOGIN_POL_CREATE", "LOGIN_POL_DELETE, LOGIN_POL_UPDATE",
            "LOGIN_POL_DELETE, LOGIN_POL_READ"
    })
    @DisplayName("다른 로그인 정책 CRUD permission으로 관리 쓰기를 허용하지 않는다")
    void writesDenyDifferentOperationPermission(String requiredPermission, String grantedPermission) {
        authenticate("policy-manager", grantedPermission);

        assertWriteDenied(requiredPermission, "policy-target");
    }

    @ParameterizedTest
    @ValueSource(strings = {"LOGIN_POL_CREATE", "LOGIN_POL_UPDATE", "LOGIN_POL_DELETE"})
    @DisplayName("관리 role과 group 표시값만으로 로그인 정책 쓰기를 허용하지 않는다")
    void writesDenyRoleAndGroupWithoutPermission(String permission) {
        CustomUserDetails principal = CustomUserDetails.builder()
                .userId("policy-manager").esntlId("ESNTL_policy-manager").enabled(true)
                .groups(List.of("ROLE_ADMIN", "ROLE_SYSTEM"))
                .roleName("ADMIN").authorCode("ROLE_ADMIN")
                .permissions(List.of()).authorizationVersion("fixture").build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                principal, null, List.of(new SimpleGrantedAuthority("ROLE_ADMIN"),
                        new SimpleGrantedAuthority("ROLE_SYSTEM"))));

        assertWriteDenied(permission, "policy-target");
    }

    @ParameterizedTest
    @ValueSource(strings = {"LOGIN_POL_UPDATE", "LOGIN_POL_DELETE"})
    @DisplayName("다른 사용자의 로그인 정책은 무권한 호출이 조회·변경할 수 없다")
    void foreignUserPolicyWritesDenyMissingPermission(String permission) {
        authenticate("policy-manager");

        assertWriteDenied(permission, "policy-target");
    }

    @Test
    @DisplayName("정확한 수정 permission은 다른 사용자의 로그인 정책 수정을 허용한다")
    void updateAllowsExactPermissionForAnotherUsersPolicy() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicy entity = LoginPolicy.builder().userId("policy-target")
                .ipAddr("10.0.0.1").dpcnPrmYn("Y").lmtYn("Y").otpUseYn("N").build();
        given(loginPolicyRepository.findById("policy-target")).willReturn(Optional.of(versioned(entity)));
        LoginPolicyDto dto = LoginPolicyDto.builder().userId("policy-target")
                .ipAddr("192.168.0.1").lmtYn("N").otpUseYn("N").build();

        given(userRepository.findByUserId("policy-target")).willReturn(Optional.of(
                User.builder().userId("policy-target").esntlId("ESNTL_policy-target").userNm("대상").build()));

        updateVersioned(dto);

        assertEquals("policy-target", entity.getUserId());
        assertEquals("192.168.0.1", entity.getIpAddr());
        assertEquals("Y", entity.getDpcnPrmYn());
        assertEquals("N", entity.getLmtYn());
        assertEquals("N", entity.getOtpUseYn());
        verify(loginPolicyRepository).findById("policy-target");
        // [GAP-SEC-006] 마지막 관리자 보호가 바뀐 제한을 JDBC 로 세므로 쓰기를 flush 한다.
        verify(loginPolicyRepository).flush();
        verifyNoMoreInteractions(loginPolicyRepository);
        // [GAP-SEC-006] 종전에는 사용자 저장소를 건드리지 않았다. 이제 대상 로그인 ID 를 사용자 식별자로 풀어
        //   보호 계정 가드를 부른다 — 호출자(ESNTL_policy-manager)가 아니라 대상의 esntlId 로.
        verify(userRepository).findByUserId("policy-target");
        // [2026-11-24] 허용 IP 가 바뀌었다(접속 제한을 풀어도 IP 조건은 따로 판정된다) — 대상의 기존 세션을 끊어 새 조건으로
        //   다시 로그인하게 한다. 호출자가 아니라 대상의 esntlId 다.
        verify(userRepository).advanceSessionCycle(List.of("ESNTL_policy-target"));
        verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("ESNTL_policy-target"));
        verifyNoMoreInteractions(userRepository);
        verify(protectedAccountGuard).authorizeProtectedAccountChange("ESNTL_policy-target");
        verify(protectedAccountGuard).managerCounts();
        verify(protectedAccountGuard).protectLastManager(null);
        verifyNoMoreInteractions(protectedAccountGuard);
    }

    @Test
    @DisplayName("정확한 삭제 permission은 다른 사용자의 로그인 정책 삭제를 허용한다")
    void deleteAllowsExactPermissionForAnotherUsersPolicy() {
        authenticate("policy-manager", "LOGIN_POL_DELETE");
        LoginPolicyDto dto = LoginPolicyDto.builder().userId("policy-target").version(0).build();
        given(userRepository.findByUserId("policy-target")).willReturn(Optional.of(
                User.builder().userId("policy-target").esntlId("ESNTL_policy-target").userNm("대상").build()));
        LoginPolicy policy = versioned(LoginPolicy.builder().userId("policy-target").lmtYn("Y").otpUseYn("N").build());
        given(loginPolicyRepository.findById("policy-target")).willReturn(Optional.of(policy));

        loginPolicyManageService.deleteLoginPolicy(dto);

        // 실제로 지운 경우만 커밋 감사를 남기므로 지우기 전에 행을 읽는다.
        verify(loginPolicyRepository).findById("policy-target");
        verify(loginPolicyRepository).delete(policy);
        verifyNoMoreInteractions(loginPolicyRepository);
        // [GAP-SEC-006] 대상 사용자가 있으면 그 사용자 식별자로 보호 계정 가드를 부른다. 삭제는 제한을 풀 뿐이라
        //   활성 권한관리자를 줄이지 않으므로 마지막 관리자 보호(managerCount)는 부르지 않는다.
        verify(userRepository).findByUserId("policy-target");
        verifyNoMoreInteractions(userRepository);
        verify(protectedAccountGuard).authorizeProtectedAccountChange("ESNTL_policy-target");
        verifyNoMoreInteractions(protectedAccountGuard);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [GAP-SEC-006, 2026-10-03] 보호 계정 가드.
    //
    //   로그인 정책 쓰기는 접속 제한·IP·시간대로 계정의 로그인을 막거나 그 제한을 푼다. 같은 효과의 계정 상태
    //   변경·잠금 해제·관리자 비밀번호 초기화는 대상이 보호 계정이면 권한 설정·배정을 함께 요구하는데, 로그인 정책
    //   쓰기에는 그 가드가 없어 LOGIN_POL_UPDATE 만 가진 관리자가 권한관리자의 로그인을 막을 수 있었다.
    //
    //   여기서는 서비스가 (1) 대상 로그인 ID 를 사용자 식별자로 풀어 (2) 저장·수정·삭제 **전에** 가드를 부르고
    //   (3) 가드가 거부하면 아무것도 바꾸지 않는지를 고정한다. 가드는 보호 계정에만 ACCESS_DENIED 를 던지도록
    //   흉내 낸다 — 실제 DB 권한 합집합으로 보호 여부를 가르는 판정은 ProtectedAccountAdministrationIntegrationTest
    //   (실 PostgreSQL)가 검증한다.
    // ─────────────────────────────────────────────────────────────────────────

    private static final String PROTECTED_LOGIN = "rights-admin";
    private static final String PROTECTED_ESNTL = "ESNTL_RIGHTS_ADMIN";
    private static final String ORDINARY_LOGIN = "ordinary";
    private static final String ORDINARY_ESNTL = "ESNTL_ORDINARY";

    /** 수정 경로가 보호 여부를 판정하려고 대상 사용자를 찾는다 — 그 사용자를 둔다. esntlId 는 로그인 ID 와 다르게 둔다. */
    private void givenPolicyUser(String loginId) {
        given(userRepository.findByUserId(loginId)).willReturn(Optional.of(
                User.builder().userId(loginId).esntlId("ESNTL_" + loginId).userNm("대상").build()));
    }

    /** 보호 계정·일반 계정 두 사용자를 두고, 가드는 보호 계정의 esntlId 에만 거부를 던진다(권한 설정·배정이 없는 호출자). */
    private void givenProtectedAndOrdinaryTargets() {
        given(userRepository.findByUserId(PROTECTED_LOGIN)).willReturn(Optional.of(
                User.builder().userId(PROTECTED_LOGIN).esntlId(PROTECTED_ESNTL).userNm("권한관리자").build()));
        given(userRepository.findByUserId(ORDINARY_LOGIN)).willReturn(Optional.of(
                User.builder().userId(ORDINARY_LOGIN).esntlId(ORDINARY_ESNTL).userNm("일반 사용자").build()));
        lenient().doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(protectedAccountGuard).authorizeProtectedAccountChange(PROTECTED_ESNTL);
    }

    @Test
    @DisplayName("🔐 등록: 보호 계정 대상이면 가드가 거부하고 정책을 저장하지 않는다 — 일반 계정은 통과한다")
    void insertGuardsProtectedTargetsOnly() {
        authenticate("policy-manager", "LOGIN_POL_CREATE");
        givenProtectedAndOrdinaryTargets();

        BusinessException denied = assertThrows(BusinessException.class, () -> loginPolicyManageService.insertLoginPolicy(
                LoginPolicyDto.builder().userId(PROTECTED_LOGIN).lmtYn("Y").otpUseYn("N").build()));
        assertEquals(CommonErrorCode.ACCESS_DENIED, denied.getErrorCode());
        verify(loginPolicyRepository, never()).save(any());

        loginPolicyManageService.insertLoginPolicy(
                LoginPolicyDto.builder().userId(ORDINARY_LOGIN).lmtYn("Y").otpUseYn("N").build());

        // 가드는 로그인 ID 도, 호출자 식별자도 아니라 **대상의 esntlId** 로 불린다 — 키를 잘못 넘기면 보호 계정도
        //   '멤버십 없음' 으로 읽혀 조용히 통과한다(커뮤니티 멤버십에서 확인된 조용한 0건 함정과 같은 모양).
        var order = inOrder(protectedAccountGuard, loginPolicyRepository);
        order.verify(protectedAccountGuard).authorizeProtectedAccountChange(ORDINARY_ESNTL);
        order.verify(loginPolicyRepository).save(argThat((LoginPolicy saved) -> ORDINARY_LOGIN.equals(saved.getUserId())));
        verify(protectedAccountGuard).authorizeProtectedAccountChange(PROTECTED_ESNTL);
        // 거부된 보호 계정 등록은 관리자 수를 세기 전에 끝난다 — 통과한 일반 계정 등록만 앞뒤를 센다.
        verify(protectedAccountGuard, times(1)).managerCounts();
        verify(protectedAccountGuard, times(1)).protectLastManager(null);
        verifyNoMoreInteractions(protectedAccountGuard);
    }

    @Test
    @DisplayName("🔐 수정: 보호 계정 대상이면 가드가 거부하고 걸린 제한을 바꾸지 않는다 — 일반 계정은 통과한다")
    void updateGuardsProtectedTargetsOnly() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        givenProtectedAndOrdinaryTargets();
        LoginPolicy protectedPolicy = LoginPolicy.builder().userId(PROTECTED_LOGIN)
                .ipAddr("10.0.0.1").dpcnPrmYn("N").lmtYn("N").otpUseYn("N").build();
        // [2026-11-25] 정책 행은 가드(관리 잠금) 뒤에 읽으므로 거부된 수정은 행을 읽지도 않는다 — 아래에서 고정한다.
        lenient().when(loginPolicyRepository.findById(PROTECTED_LOGIN)).thenReturn(Optional.of(versioned(protectedPolicy)));
        LoginPolicy ordinaryPolicy = mock(LoginPolicy.class);
        org.mockito.Mockito.lenient().when(ordinaryPolicy.getVersion()).thenReturn(0);
        given(loginPolicyRepository.findById(ORDINARY_LOGIN)).willReturn(Optional.of(versioned(ordinaryPolicy)));

        // 접속 제한을 걸어 권한관리자의 로그인을 막으려는 수정이다.
        BusinessException denied = assertThrows(BusinessException.class, () -> updateVersioned(
                LoginPolicyDto.builder().userId(PROTECTED_LOGIN).ipAddr("192.0.2.9").lmtYn("Y").otpUseYn("N").build()));
        assertEquals(CommonErrorCode.ACCESS_DENIED, denied.getErrorCode());
        assertEquals("N", protectedPolicy.getLmtYn(), "거부된 수정이 엔티티를 바꾸면 커밋 경로에 따라 제한이 저장된다");
        assertEquals("10.0.0.1", protectedPolicy.getIpAddr());
        verify(loginPolicyRepository, never()).findById(PROTECTED_LOGIN);

        updateVersioned(
                LoginPolicyDto.builder().userId(ORDINARY_LOGIN).lmtYn("Y").otpUseYn("N").build());

        var order = inOrder(protectedAccountGuard, ordinaryPolicy);
        order.verify(protectedAccountGuard).authorizeProtectedAccountChange(ORDINARY_ESNTL);
        order.verify(ordinaryPolicy).update(any(), any(), eq("Y"), any(), any(), eq("N"));
        verify(protectedAccountGuard).authorizeProtectedAccountChange(PROTECTED_ESNTL);
        verify(protectedAccountGuard, times(1)).managerCounts();
        verify(protectedAccountGuard, times(1)).protectLastManager(null);
        verifyNoMoreInteractions(protectedAccountGuard);
    }

    @Test
    @DisplayName("🔐 삭제: 보호 계정 대상이면 가드가 거부하고 걸린 제한을 지우지 않는다 — 일반 계정은 통과한다")
    void deleteGuardsProtectedTargetsOnly() {
        authenticate("policy-manager", "LOGIN_POL_DELETE");
        givenProtectedAndOrdinaryTargets();

        BusinessException denied = assertThrows(BusinessException.class, () -> loginPolicyManageService.deleteLoginPolicy(
                LoginPolicyDto.builder().userId(PROTECTED_LOGIN).build()));
        assertEquals(CommonErrorCode.ACCESS_DENIED, denied.getErrorCode());
        verifyNoInteractions(loginPolicyRepository);

        LoginPolicy ordinary = versioned(LoginPolicy.builder().userId(ORDINARY_LOGIN).lmtYn("Y").otpUseYn("N").build());
        given(loginPolicyRepository.findById(ORDINARY_LOGIN)).willReturn(Optional.of(ordinary));
        loginPolicyManageService.deleteLoginPolicy(LoginPolicyDto.builder().userId(ORDINARY_LOGIN).version(0).build());

        var order = inOrder(protectedAccountGuard, loginPolicyRepository);
        order.verify(protectedAccountGuard).authorizeProtectedAccountChange(ORDINARY_ESNTL);
        order.verify(loginPolicyRepository).delete(ordinary);
        verify(protectedAccountGuard).authorizeProtectedAccountChange(PROTECTED_ESNTL);
        verifyNoMoreInteractions(protectedAccountGuard);
    }

    @Test
    @DisplayName("수정: 정책은 있는데 사용자를 찾지 못하면 보호 여부를 판정할 수 없으므로 바꾸지 않고 거부한다(fail-closed)")
    void updateRejectsPolicyWhoseUserCannotBeResolved() {
        authenticate("policy-manager", "LOGIN_POL_UPDATE");
        LoginPolicy entity = LoginPolicy.builder().userId("orphan").lmtYn("N").otpUseYn("N").build();
        lenient().when(loginPolicyRepository.findById("orphan")).thenReturn(Optional.of(versioned(entity)));
        given(userRepository.findByUserId("orphan")).willReturn(Optional.empty());

        BusinessException missingUser = assertThrows(BusinessException.class, () -> updateVersioned(
                LoginPolicyDto.builder().userId("orphan").lmtYn("Y").otpUseYn("N").build()));

        assertEquals(UserErrorCode.USER_NOT_FOUND, missingUser.getErrorCode());
        assertEquals("N", entity.getLmtYn());
        verifyNoInteractions(protectedAccountGuard);
        // [2026-11-25] 사용자 확인·관리 잠금이 정책 행 읽기보다 먼저다.
        verify(loginPolicyRepository, never()).findById("orphan");
    }

    @Test
    @DisplayName("삭제: 없는 사용자의 정책 삭제는 가드 없이 종전처럼 멱등이다 — FK 때문에 지울 행도, 보호할 계정도 없다")
    void deleteForUnknownUserStaysIdempotentWithoutGuard() {
        authenticate("policy-manager", "LOGIN_POL_DELETE");
        given(userRepository.findByUserId("ghost")).willReturn(Optional.empty());

        assertDoesNotThrow(() -> loginPolicyManageService.deleteLoginPolicy(LoginPolicyDto.builder().userId("ghost").build()));

        verifyNoInteractions(loginPolicyRepository);
        verifyNoInteractions(protectedAccountGuard);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [GAP-SEC-006, 2026-10-03] 마지막 활성 권한관리자 보호.
    //
    //   보호 계정 가드는 '누가' 바꿀 수 있는지를 본다. 권한 설정·배정을 가진 사람이라도 마지막 권한관리자(자기 자신 포함)에게
    //   접속 제한을 걸면 아무도 권한을 관리할 수 없게 된다 — 같은 결과의 계정 상태 변경(updateUsersStatus)은 앞뒤 관리자 수를
    //   비교해 막는다. 여기서는 서비스가 (1) 가드 뒤·쓰기 전에 관리자 수를 읽고 (2) 쓰기를 flush 한 뒤 (3) 앞뒤를 비교하며
    //   (4) 거부되면 이 화면의 말로 알리는지를 고정한다. 접속 제한이 관리자 수에서 빠지는지(SQL)는 통합 테스트가 본다.
    // ─────────────────────────────────────────────────────────────────────────

    private static final String LAST_MANAGER_MESSAGE =
            "마지막 활성 권한관리자의 접속은 제한할 수 없습니다. 다른 권한관리자가 로그인할 수 있게 한 뒤 다시 시도해 주세요.";

    /** 공용 판정은 앞서 관리자가 1명 있었는데 이제 0명이면 권한·그룹 회수 문구로 거부한다 — 그 동작을 흉내 낸다. */
    private void givenLastManagerWouldBeLost() {
        given(protectedAccountGuard.managerCounts()).willReturn(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1"), java.util.Set.of("M1")));
        doThrow(new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "마지막 활성 권한관리자의 기능 권한 또는 그룹을 회수할 수 없습니다."))
                .when(protectedAccountGuard).protectLastManager(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1"), java.util.Set.of("M1")));
    }

    @Test
    @DisplayName("🔐 등록: 마지막 활성 권한관리자에게 거는 정책은 저장 후 앞뒤 관리자 수를 비교해 거부한다")
    void insertProtectsTheLastActiveManager() {
        authenticate("rights-admin", "LOGIN_POL_CREATE");
        givenPolicyUser("rights-admin");
        givenLastManagerWouldBeLost();

        BusinessException lastManager = assertThrows(BusinessException.class, () -> loginPolicyManageService.insertLoginPolicy(
                LoginPolicyDto.builder().userId("rights-admin").lmtYn("Y").otpUseYn("N").build()));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, lastManager.getErrorCode());
        assertEquals(LAST_MANAGER_MESSAGE, lastManager.getMessage(), "로그인 정책 화면에 권한·그룹 회수 문구를 보이지 않는다");
        // 관리자 수는 가드(직렬화 잠금) 뒤·쓰기 전에 읽고, JDBC 로 다시 세기 전에 쓰기를 flush 한다 — 순서가 어긋나면
        //   새 제한이 보이지 않아 '관리자가 그대로' 로 읽힌다. 예외가 트랜잭션을 되돌린다.
        var order = inOrder(protectedAccountGuard, loginPolicyRepository);
        order.verify(protectedAccountGuard).authorizeProtectedAccountChange("ESNTL_rights-admin");
        order.verify(protectedAccountGuard).managerCounts();
        order.verify(loginPolicyRepository).save(any(LoginPolicy.class));
        order.verify(loginPolicyRepository).flush();
        order.verify(protectedAccountGuard).protectLastManager(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1"), java.util.Set.of("M1")));
    }

    @Test
    @DisplayName("🔐 수정: 마지막 활성 권한관리자에게 접속 제한을 거는 수정은 앞뒤 관리자 수를 비교해 거부한다")
    void updateProtectsTheLastActiveManager() {
        authenticate("rights-admin", "LOGIN_POL_UPDATE");
        givenPolicyUser("rights-admin");
        LoginPolicy entity = LoginPolicy.builder().userId("rights-admin").lmtYn("N").otpUseYn("N").build();
        given(loginPolicyRepository.findById("rights-admin")).willReturn(Optional.of(versioned(entity)));
        givenLastManagerWouldBeLost();

        BusinessException lastManager = assertThrows(BusinessException.class, () -> updateVersioned(
                LoginPolicyDto.builder().userId("rights-admin").lmtYn("Y").otpUseYn("N").build()));

        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE, lastManager.getErrorCode());
        assertEquals(LAST_MANAGER_MESSAGE, lastManager.getMessage());
        var order = inOrder(protectedAccountGuard, loginPolicyRepository);
        order.verify(protectedAccountGuard).authorizeProtectedAccountChange("ESNTL_rights-admin");
        order.verify(protectedAccountGuard).managerCounts();
        order.verify(loginPolicyRepository).flush();
        order.verify(protectedAccountGuard).protectLastManager(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1"), java.util.Set.of("M1")));
    }

    @Test
    @DisplayName("관리자 수 비교가 통과하면(다른 활성 권한관리자가 남는다) 등록·수정은 종전대로 저장된다")
    void restrictionPassesWhenAnotherActiveManagerRemains() {
        authenticate("rights-admin", "LOGIN_POL_CREATE", "LOGIN_POL_UPDATE");
        givenPolicyUser("rights-admin");
        given(protectedAccountGuard.managerCounts()).willReturn(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1", "M2"), java.util.Set.of("M1", "M2")));

        assertDoesNotThrow(() -> loginPolicyManageService.insertLoginPolicy(
                LoginPolicyDto.builder().userId("rights-admin").lmtYn("Y").otpUseYn("N").build()));
        LoginPolicy entity = LoginPolicy.builder().userId("rights-admin").lmtYn("N").otpUseYn("N").build();
        given(loginPolicyRepository.findById("rights-admin")).willReturn(Optional.of(versioned(entity)));
        assertDoesNotThrow(() -> updateVersioned(
                LoginPolicyDto.builder().userId("rights-admin").lmtYn("Y").otpUseYn("N").build()));

        assertEquals("Y", entity.getLmtYn());
        verify(protectedAccountGuard, times(2)).protectLastManager(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1", "M2"), java.util.Set.of("M1", "M2")));
    }

    private void assertWriteDenied(String permission, String userId) {
        LoginPolicyDto dto = LoginPolicyDto.builder().userId(userId).build();
        BusinessException denied = assertThrows(BusinessException.class, () -> {
            switch (permission) {
                case "LOGIN_POL_CREATE" -> loginPolicyManageService.insertLoginPolicy(dto);
                case "LOGIN_POL_UPDATE" -> updateVersioned(dto);
                case "LOGIN_POL_DELETE" -> loginPolicyManageService.deleteLoginPolicy(dto);
                default -> throw new IllegalArgumentException("Unknown test operation: " + permission);
            }
        });
        assertEquals(CommonErrorCode.ACCESS_DENIED, denied.getErrorCode());
        verifyNoInteractions(userRepository, loginPolicyRepository, protectedAccountGuard);
    }

    private static void authenticate(String loginId, String... permissions) {
        CustomUserDetails principal = principal(loginId, permissions);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                principal, null, principal.getAuthorities()));
    }

    private static CustomUserDetails principal(String loginId, String... permissions) {
        return CustomUserDetails.builder().userId(loginId).esntlId("ESNTL_" + loginId).enabled(true)
                .permissions(List.of(permissions)).authorizationVersion("fixture").build();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 자정 넘김 창의 허용식은 `(now ≥ start) || (now ≤ end)` 두 항의 OR 다.
    //   한 항만 검증하면 **다른 항을 뒤집은 뮤턴트가 단축평가로 살아남는다** —
    //   실제로 첫 시도에서 그랬다. 그래서 두 항을 각각 고립시키는 테스트를 나눠 둔다.
    //
    //   ⚠ 창을 now 기준 상대시각으로 잡으면 자정 부근에서 자동 스킵(assumeTrue)이 걸려
    //   CI 실행 시각에 따라 뮤턴트가 살았다 죽었다 한다 — 게이트가 흔들린다.
    //   종전에는 창을 하루 양 끝의 고정 시각으로 두어 스킵 구간을 1~2분으로 줄였고,
    //   [2026-09-13] 판정 시계를 고정해 스킵 자체를 없앴다.
    // ─────────────────────────────────────────────────────────────────────────

    @Test
    @DisplayName("자정 넘김 창: 자정 이후 구간(now ≤ end)만으로 허용된다")
    void overnightWindowAllowsViaEndBoundaryAlone() {
        fixClockAt(12, 0);
        // start(23:59) > end(23:58) → 자정 넘김 창. now 는 start 이전이므로 첫 항은 false.
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(versioned(
                LoginPolicy.create("tester", null, "Y", "N", "23:59", "23:58", "N"))));

        // `now ≤ end` 를 뒤집은 뮤턴트는 두 항 모두 false 가 되어 차단 → 죽는다.
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("tester", "127.0.0.1"));
    }

    @Test
    @DisplayName("자정 넘김 창: 자정 이전 구간(now ≥ start)만으로 허용된다")
    void overnightWindowAllowsViaStartBoundaryAlone() {
        fixClockAt(12, 0);
        // start(00:01) > end(00:00) → 자정 넘김 창. now 는 end 이후이므로 둘째 항은 false.
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(versioned(
                LoginPolicy.create("tester", null, "Y", "N", "00:01", "00:00", "N"))));

        // `now ≥ start` 를 뒤집은 뮤턴트는 두 항 모두 false 가 되어 차단 → 죽는다.
        // (첫 시도에서 이 항만 검증되지 않아 뮤턴트가 단축평가로 살아남았다.)
        assertDoesNotThrow(() -> loginPolicyManageService.validateLoginPolicy("tester", "127.0.0.1"));
    }

    @Test
    @DisplayName("시간 형식이 깨져 있으면 통과시키지 않고 차단한다 (fail-closed)")
    void malformedTimeIsRejected() {
        // [2026-08-09 fail-open → fail-closed 전환]
        //   종전에는 파싱 실패를 삼키고 **제한이 걸리지 않은 채 통과**시켰다 —
        //   시간 형식이 깨지면 접속시간 제한이 통째로 무력화됐다.
        //   그때의 근거("전원 차단은 더 나쁘다")는 틀렸다. tb_login_policy 는 userId 로 키잉되므로
        //   파손된 정책의 영향 범위는 **그 사용자 한 명**이다.
        //   제한을 걸어 둔 데에는 이유가 있고, 규칙을 해석할 수 없을 때
        //   "모르겠으니 통과" 는 규칙을 없애는 것과 같다.
        //
        //   "abcd" → 콜론 없음·길이 4 → "ab:cd" 로 재조립 → parse 실패(DateTimeParseException).
        given(loginPolicyRepository.findById("tester")).willReturn(Optional.of(versioned(
                LoginPolicy.create("tester", null, "Y", "N", "abcd", "efgh", "N"))));

        BusinessException ex = assertThrows(BusinessException.class,
                () -> loginPolicyManageService.validateLoginPolicy("tester", "127.0.0.1"));
        assertEquals(CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED, ex.getErrorCode());
        // 메시지는 정상적인 시간 제한과 구분돼야 한다 — 사용자가 "지금은 안 되는 시간" 으로
        //   오해하면 관리자에게 문의하지 않아 파손이 방치된다.
        assertTrue(ex.getMessage().contains("올바르지 않습니다"),
                "설정 오류임이 드러나는 메시지여야 한다: " + ex.getMessage());
    }

    @Test
    @DisplayName("목록 조회: 1-based pageIndex 변환과 기본 페이지 크기가 적용된다")
    void listAppliesPagingRules() {
        BaseSearchDto vo = new BaseSearchDto();
        vo.setPageIndex(3);
        vo.setPageUnit(0);
        given(loginPolicyRepository.searchLoginPolicies(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));

        loginPolicyManageService.selectLoginPolicyPage(vo, LoginPolicyListFilter.empty(), Sort.unsorted());

        org.mockito.ArgumentCaptor<Pageable> captor = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        verify(loginPolicyRepository).searchLoginPolicies(any(), any(), captor.capture());
        assertEquals(2, captor.getValue().getPageNumber(), "1-based 3페이지는 0-based 2");
        assertEquals(10, captor.getValue().getPageSize(), "pageUnit 0 이면 기본 10");
    }

    @Test
    @DisplayName("목록 조회: 필터와 허용목록 정렬을 저장소에 그대로 전달한다")
    void selectLoginPolicyPagePassesFilterAndSort() {
        BaseSearchDto vo = new BaseSearchDto();
        vo.setPage(2);
        vo.setSize(20);
        vo.setSearchKeyword("kim");
        var filter = LoginPolicyListFilter.of("Y", "N");
        var sort = Sort.by(Sort.Direction.DESC, "userNm");
        given(loginPolicyRepository.searchLoginPolicies(eq("kim"), eq(filter), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));

        loginPolicyManageService.selectLoginPolicyPage(vo, filter, sort);

        org.mockito.ArgumentCaptor<Pageable> captor = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        verify(loginPolicyRepository).searchLoginPolicies(eq("kim"), eq(filter), captor.capture());
        assertEquals(1, captor.getValue().getPageNumber());
        assertEquals(20, captor.getValue().getPageSize());
        assertEquals(sort, captor.getValue().getSort());
    }

    /** [V2_155] 버전을 싣지 않은 수정 요청에 저장된 행과 같은 버전(0)을 싣는다 — 버전 대조는 전용 시험이 본다. */
    private void updateVersioned(nuri.business.service.login.dto.LoginPolicyDto dto) {
        if (dto.getVersion() == null) dto.setVersion(0);
        loginPolicyManageService.updateLoginPolicy(dto);
    }

    /** [V2_155] 저장된 행처럼 버전(0)을 가진 엔티티. mock 은 선언 직후에 getVersion() 을 따로 스텁한다(다른 스텁 안에서 스텁하지 않는다). */
    private static <T> T versioned(T entity) {
        if (!org.mockito.Mockito.mockingDetails(entity).isMock() || org.mockito.Mockito.mockingDetails(entity).isSpy()) {
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        }
        return entity;
    }
}
