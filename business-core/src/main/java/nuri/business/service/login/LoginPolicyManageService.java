package nuri.business.service.login;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.domain.user.exception.UserErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.security.net.IpAddressCanonicalizer;
import nuri.business.domain.login.LoginPolicy;
import nuri.business.domain.login.LoginPolicyRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.login.dto.LoginPolicyDto;
import nuri.business.domain.common.BaseSearchDto;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.ZoneId;
import java.util.List;
import java.util.Objects;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true) // 조회 기본 read-only; 쓰기(insert/update/delete)는 메서드 @Transactional 이 오버라이드
public class LoginPolicyManageService {

    private final LoginPolicyRepository loginPolicyRepository;
    private final UserRepository userRepository;
    /** 접속 조건을 걸거나 바꿀 때 그 전에 발급된 세션을 끊는다(refresh token 삭제, 세션차수는 {@link UserRepository}). */
    private final nuri.business.domain.auth.RefreshTokenRepository refreshTokenRepository;

    /**
     * 보호 계정 가드(GAP-SEC-006, 2026-10-03).
     *
     * <p>로그인 정책 쓰기는 접속 제한(lmtYn)·IP·허용 시간대로 계정의 로그인을 막거나 그 제한을 푼다. 같은 효과의
     * 계정 상태 변경·잠금 해제·관리자 비밀번호 초기화({@code UserService})는 대상이 보호 계정(권한 설정·배정·비밀번호
     * 초기화 권한 보유)이면 호출자에게 권한 설정(AUTHRT_GRANT)·권한 배정(AUTHRT_ASSIGN)을 함께 요구하는데, 로그인 정책
     * 쓰기에는 그 가드가 없어 LOGIN_POL_UPDATE 만 가진 관리자가 권한관리자의 로그인을 막을 수 있었다. 세 쓰기
     * 메서드가 대상 로그인 ID 를 사용자 식별자(esntlId)로 풀어 같은 가드를 부른다. 판정은 공유 직렬화 잠금 뒤 DB
     * 권한으로 하므로 호출 트랜잭션이 필요하다(가드가 MANDATORY) — 세 메서드는 모두 {@code @Transactional} 이다.
     * 구현은 {@code AuthorizationAdministrationService} 이며, 패키지 순환을 피하려고 포트로 받는다({@link ProtectedAccountChangeGuard}).
     *
     * <p>등록·수정은 마지막 활성 권한관리자 보호도 함께 지난다(계정 상태 변경과 같은 앞뒤 관리자 수 비교). 보호 계정
     * 가드는 '누가' 바꿀 수 있는지를, 이 보호는 그 사람이 바꿔도 되는 '결과'인지를 본다 — 권한 설정·배정을 가진 사람도
     * 마지막 권한관리자(자기 자신 포함)에게 접속 제한(lmtYn='Y')을 걸어 아무도 권한을 관리할 수 없게 만들 수는 없다.
     * IP·허용 시간대 제한은 그 조건에서는 로그인할 수 있으므로 관리자를 줄이지 않는다(관리자 접속을 사무실 IP 로 묶는
     * 정상적인 강화 수단이다). 삭제는 제한을 푸는 일이라 관리자를 줄이지 않는다.
     */
    private final ProtectedAccountChangeGuard protectedAccountGuard;

    /**
     * 민감 작업 감사(2026-11-25). 등록·변경·삭제 엔드포인트의 표지(@SensitiveOperation)는 시도와 HTTP 결과를 남기고, 이 기록은 실제
     * 변경과 같은 트랜잭션에서 대상(esntlId)과 함께 커밋된 사실을 남긴다(ADR-0025 D13) — 강제 로그아웃·비밀번호 초기화와 같다.
     */
    private final nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;

    /**
     * 접속 허용 시간창 판정의 기준 시계. 운영에서는 항상 Asia/Seoul 시스템 시계다.
     *
     * <p>[2026-09-13] 종전에는 판정이 {@code LocalTime.now(Asia/Seoul)} 를 직접 불러 테스트가 고정 시각을
     * 넣을 수 없었다. 그래서 시간창 테스트들이 현재 시각 기준 상대 창을 만들고 자정 부근·저녁 시간대에는
     * {@code assumeTrue} 로 <b>건너뛰었다</b> — 필수 mutation 게이트(business-core-auth)가 실행하는 테스트 집합이
     * CI 실행 시각에 따라 달라졌다(실측: KST 19:04 에 'HHmm' 차단 테스트 1건이 skip, 자정 부근에는 더 많은 창 테스트가 skip).
     * 생성자 주입으로 바꾸면 스프링 빈 구성과 기존 생성 경로가 함께 흔들리므로, 기본값을 둔 필드와
     * 같은 패키지 전용 교체 지점만 연다.
     */
    private Clock clock = Clock.system(ZoneId.of("Asia/Seoul"));

    /** 테스트 전용 — 시간창 판정의 기준 시각을 고정한다. */
    void useClock(Clock clock) {
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    public org.springframework.data.domain.Page<LoginPolicyDto> selectLoginPolicyPage(BaseSearchDto searchVO) {
        Pageable pageable = searchVO.toPageable();
        return loginPolicyRepository.searchLoginPolicies(searchVO.getSearchKeyword(), pageable)
                .map(this::toListDto);
    }

    public List<LoginPolicyDto> selectLoginPolicyList(BaseSearchDto searchVO) {
        return selectLoginPolicyPage(searchVO).getContent();
    }

    private LoginPolicyDto toListDto(nuri.business.domain.login.LoginPolicySearchResult res) {
        /*
         * [2026-08-29] 보안 필드를 실제로 실어 보낸다.
         *
         * 종전에는 userId·userNm·regYn 만 채웠다. 그런데 목록 화면은 그 옆에
         * '제한 IP'·'허용 시간'·'계정 제한'·'2FA(OTP)' 네 열을 두고 값을 보여 준다 —
         * 전부 null 이라 **모든 사용자가 '제한 없음'·'24시간'·'정상'·'DISABLED'** 로
         * 보였다. 보안 열이므로 관리자는 그 화면을 보고 "아무도 IP 제한이 없고
         * MFA 도 꺼져 있다" 고 결론 내린다.
         *
         * 값은 이미 projection 이 조회하고 있었다(otpUseYn 만 추가). 상세 조회
         * (selectLoginPolicy)는 처음부터 같은 값을 채우고 있었으므로, 목록과 상세가
         * 같은 사실을 말하게 되는 것이기도 하다.
         */
        return LoginPolicyDto.builder()
                .userId(res.getUserId())
                .userNm(res.getUserNm())
                .regYn(res.getRegYn())
                .ipAddr(res.getIpAddr())
                .dpcnPrmYn(res.getDpcnPrmYn())
                .lmtYn(res.getLmtYn())
                .bgngTm(res.getBgngTm())
                .endTm(res.getEndTm())
                .otpUseYn(res.getOtpUseYn())
                .version(res.getVersion())
                .build();
    }

    public int selectLoginPolicyListTotCnt(BaseSearchDto searchVO) {
        Pageable pageable = PageRequest.of(0, 1);
        return (int) loginPolicyRepository.searchLoginPolicies(searchVO.getSearchKeyword(), pageable).getTotalElements();
    }

    public LoginPolicyDto selectLoginPolicy(String userId) {
        User user = userRepository.findByUserId(userId)
                .orElseThrow(() -> new BusinessException(UserErrorCode.USER_NOT_FOUND));

        // [V2_13 결속] tb_login_policy 의 키는 loginId(userId) — esntlId 를 돌려주던 키 혼용 결함 정정.
        // (esntlId 반환 시 클라이언트가 그 값으로 재기록하여 FK 위반/정책 무력화를 유발)
        LoginPolicyDto dto = LoginPolicyDto.builder()
                .userId(user.getUserId())
                .userNm(user.getUserNm())
                .regYn("N")
                .build();

        loginPolicyRepository.findById(user.getUserId()).ifPresent(policy -> {
            dto.setIpAddr(policy.getIpAddr());
            dto.setDpcnPrmYn(policy.getDpcnPrmYn());
            dto.setLmtYn(policy.getLmtYn());
            dto.setBgngTm(policy.getBgngTm());
            dto.setEndTm(policy.getEndTm());
            dto.setOtpUseYn(policy.getOtpUseYn());
            dto.setVersion(policy.getVersion());
            dto.setRegYn("Y");
        });

        return dto;
    }

    @Transactional
    public void insertLoginPolicy(LoginPolicyDto dto) {
        SecurityUtil.assertPermission("LOGIN_POL_CREATE");
        rejectUnsupportedOtp(dto);
        requireTimePair(dto);
        String canonicalIpAddr = canonicalizeConfiguredIp(dto.getIpAddr());
        // [V2_13 결속] fk_tb_login_policy_tb_user_info(user_id UNIQUE 대상) — 유령 loginId 등록 차단
        User target = userRepository.findByUserId(dto.getUserId())
                .orElseThrow(() -> new BusinessException(UserErrorCode.USER_NOT_FOUND));
        // [GAP-SEC-006] 보호 계정에 정책을 거는 것은 그 계정의 로그인을 막는 일이다 — 저장 전에 가린다.
        protectedAccountGuard.authorizeProtectedAccountChange(target.getEsntlId());
        // [2026-11-14] 정책의 식별자는 사용자 ID 다. 종전(버전 열 전)에는 이미 정책이 있는 사용자에게 save() 하면 등록이 아니라
        //   기존 정책을 조용히 덮어썼다(관리자는 '등록'을 눌렀는데 다른 관리자가 건 제한이 사라진다). V2_155 뒤에는 새 엔티티가
        //   persist 되지만 중복을 PK 위반이 아니라 이 안내로 알리려고 확인을 둔다. 바꾸려면 수정 경로를 쓴다.
        if (loginPolicyRepository.existsById(dto.getUserId())) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 로그인 정책이 등록된 사용자입니다. 수정에서 바꿔 주세요.");
        }
        ProtectedAccountChangeGuard.ManagerCounts managersBefore = protectedAccountGuard.managerCounts();
        LoginPolicy entity = LoginPolicy.builder()
                .userId(dto.getUserId())
                .ipAddr(canonicalIpAddr)
                // 중복 허용 여부는 화면 폼이 보내지 않는다(loginPolicySchema 의 .pick). 요청에 없으면 'N' 으로 시작한다 —
                // 종전에는 새 행이 NULL 로 시작했고 CHECK (dpcn_prm_yn IN ('Y','N'))(V2_24)는 NULL 을 통과시켰다.
                // 온라인 투표 등록(pollAtmcDsuseYn)과 같은 형태다. 수정 경로는 기존 값을 유지한다(아래 참조).
                .dpcnPrmYn(dto.getDpcnPrmYn() != null ? dto.getDpcnPrmYn() : "N")
                .lmtYn(dto.getLmtYn())
                .bgngTm(canonicalClockTime(dto.getBgngTm()))
                .endTm(canonicalClockTime(dto.getEndTm()))
                .otpUseYn(dto.getOtpUseYn())
                .build();
        entity.setFrstRgtrId("SYSTEM"); // 시스템 정책 작성자는 SYSTEM 으로 명시 유지(하위 호환)
        loginPolicyRepository.save(entity);
        keepAnActiveManager(managersBefore);
        revokeSessionsWhenRestrictionChanges(target, null,
                LoginRestriction.of(entity.getLmtYn(), entity.getIpAddr(), entity.getBgngTm(), entity.getEndTm()));
        sensitiveAudit.recordMutation("LOGIN_POLICY_CREATE", target.getEsntlId());
    }

    /**
     * 로그인을 막을 수 있는 조건 — 접속 제한(lmtYn='Y')·허용 IP·허용 시간창. 셋 다 없으면 {@code null} 이다.
     *
     * <p>[2026-11-25] 비교는 로그인 판정({@link #validateLoginPolicy})과 같은 뜻으로 한다 — 표기만 다른 같은 조건(09:00 과 0900,
     * 정규화 전 IPv6 표기)은 같고, 판정이 읽지 못해 막는 값은 '읽지 못함' 으로 따로 센다. 시간창은 판정처럼 시작·종료가 모두 비어
     * 있지 않을 때만 창이고, 같은 시각은 판정이 24시간 허용하므로 창이 아니다.
     */
    private record LoginRestriction(boolean limited, String ip, String window) {
        static LoginRestriction of(String lmtYn, String ipAddr, String bgngTm, String endTm) {
            boolean limited = "Y".equals(lmtYn);
            String ip = ipAddr == null || ipAddr.isEmpty() ? null : comparableIp(ipAddr);
            String window = comparableWindow(bgngTm, endTm);
            if (!limited && ip == null && window == null) return null;
            return new LoginRestriction(limited, ip, window);
        }

        private static String comparableIp(String raw) {
            try {
                return IpAddressCanonicalizer.canonicalize(raw);
            } catch (IllegalArgumentException unreadable) {
                // 판정은 읽지 못한 IP 와 맞는 접속이 없어 막는다 — 그 상태도 조건이다.
                return "unreadable:" + raw;
            }
        }

        private static String comparableWindow(String start, String end) {
            if (start == null || start.isEmpty() || end == null || end.isEmpty()) return null;
            try {
                java.time.LocalTime from = parseClockTime(start);
                java.time.LocalTime to = parseClockTime(end);
                return from.equals(to) ? null : from + "-" + to;
            } catch (RuntimeException unreadable) {
                // 판정은 읽지 못한 시간창을 그 사용자의 로그인 차단으로 처리한다.
                return "unreadable:" + start + "-" + end;
            }
        }
    }

    /**
     * 저장할 접속 허용 시각 — 판정이 읽는 정본 표기(HH:mm)다. 비었거나 공백뿐이면 {@code null}(시간창 없음)이다.
     *
     * <p>[2026-11-25] 종전에는 받은 값을 그대로 저장했다. 공백 한 칸은 저장 검증이 '비어 있음' 으로 보고 통과시켰지만 판정은
     * 그것을 시각으로 읽으려다 실패해 그 사용자의 로그인을 막았다. 형식은 {@link #requireTimePair} 가 먼저 확인한다.
     */
    private static String canonicalClockTime(String raw) {
        if (raw == null || raw.isBlank()) return null;
        return parseClockTime(raw).format(CLOCK_TIME_FORMATTER);
    }

    /**
     * [2026-11-24] 접속 조건을 걸거나 바꾸면 그 사용자의 기존 세션을 끊는다(세션차수 증가 + refresh token 삭제, V2_153).
     *
     * <p>로그인 정책은 로그인·재발급 때만 판정한다. 종전에는 접속 제한·IP·허용 시간을 걸어도 이미 받은 access token 이 만료(기본
     * 1시간)까지 통과했다 — 계정 비활성은 즉시 끊기는데 같은 효과의 접속 제한만 늦게 들었다. 조건이 바뀌면 다시 로그인하게 해 새
     * 조건으로 판정받게 한다. 조건을 모두 푸는 변경(정책 삭제 포함)은 세션을 끊지 않는다. 로그인 실패 잠금이 세션을 끊지 않는
     * 결정은 관리자가 거는 이 제한과 별개다.
     */
    private void revokeSessionsWhenRestrictionChanges(User target, LoginRestriction before, LoginRestriction after) {
        if (after == null || after.equals(before)) {
            return;
        }
        List<String> esntlIds = List.of(target.getEsntlId());
        userRepository.advanceSessionCycle(esntlIds);
        refreshTokenRepository.deleteAllByEsntlIdIn(esntlIds);
    }

    /**
     * 마지막 활성 권한관리자 보호(GAP-SEC-006). 관리자 수는 JDBC 로 세므로 JPA 쓰기를 먼저 flush 해야 바뀐 제한이 보인다.
     * 거부 사유는 이 화면의 말로 바꾼다 — 공용 판정의 문구는 권한·그룹 회수를 말한다.
     */
    private void keepAnActiveManager(ProtectedAccountChangeGuard.ManagerCounts managersBefore) {
        loginPolicyRepository.flush();
        try {
            protectedAccountGuard.protectLastManager(managersBefore);
        } catch (BusinessException lastManager) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "마지막 활성 권한관리자의 접속은 제한할 수 없습니다. 다른 권한관리자가 로그인할 수 있게 한 뒤 다시 시도해 주세요.");
        }
    }

    /**
     * 접속 허용 시간은 시작·종료가 짝이다(2026-09-26 DIP B4 P8). 한쪽만 있으면 시간창 판정이 어느 쪽도 뜻하지 않으므로
     * 둘 다 넣거나 둘 다 비우게 한다.
     *
     * <p>값은 로그인 판정({@link #validateLoginPolicy})이 읽을 수 있는 실제 시각(HH:mm, 또는 옛 형식 HHmm)이어야 한다.
     * 판정은 읽지 못한 시간창을 그 사용자의 로그인 차단으로 처리하므로, 화면을 거치지 않은 잘못된 값이 저장되면
     * 그 사용자가 이유 없이 로그인하지 못한다. DTO 는 응답에도 쓰여 형식 제약을 서비스에서 판정한다.
     */
    private static void requireTimePair(LoginPolicyDto dto) {
        boolean hasStart = dto.getBgngTm() != null && !dto.getBgngTm().isBlank();
        boolean hasEnd = dto.getEndTm() != null && !dto.getEndTm().isBlank();
        if (hasStart != hasEnd) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "접속 허용 시간은 시작과 종료를 함께 입력하거나 둘 다 비워 주세요.");
        }
        if (hasStart) {
            if (!(CLOCK_TIME.matcher(dto.getBgngTm()).matches() && CLOCK_TIME.matcher(dto.getEndTm()).matches())) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "접속 허용 시간은 HH:mm 형식으로 입력해 주세요.");
            }
            if (parseClockTime(dto.getBgngTm()).equals(parseClockTime(dto.getEndTm()))) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "접속 허용 시작 시간과 종료 시간은 같을 수 없습니다. 24시간 허용하려면 둘 다 비워 주세요.");
            }
        }
    }

    private static final java.util.regex.Pattern CLOCK_TIME = java.util.regex.Pattern.compile("([01]\\d|2[0-3]):?[0-5]\\d");
    private static final java.time.format.DateTimeFormatter CLOCK_TIME_FORMATTER =
            java.time.format.DateTimeFormatter.ofPattern("HH:mm");

    private static java.time.LocalTime parseClockTime(String raw) {
        String normalized = (!raw.contains(":") && raw.length() >= 4)
                ? raw.substring(0, 2) + ":" + raw.substring(2, 4)
                : raw;
        return java.time.LocalTime.parse(normalized, CLOCK_TIME_FORMATTER);
    }

    @Transactional
    public void updateLoginPolicy(LoginPolicyDto dto) {
        SecurityUtil.assertPermission("LOGIN_POL_UPDATE");
        rejectUnsupportedOtp(dto);
        requireTimePair(dto);
        String canonicalIpAddr = canonicalizeConfiguredIp(dto.getIpAddr());
        // [GAP-SEC-006] 정책 행이 있으면 FK(fk_tb_login_policy_tb_user_info)로 사용자도 있다. 그래도 사용자를 찾지 못하면
        //   보호 계정인지 판정할 수 없으므로 바꾸지 않고 거부한다(fail-closed). 수정은 제한을 걸거나 푸는 일이라 가린다.
        User target = userRepository.findByUserId(dto.getUserId())
                .orElseThrow(() -> new BusinessException(UserErrorCode.USER_NOT_FOUND));
        protectedAccountGuard.authorizeProtectedAccountChange(target.getEsntlId());
        // [2026-11-25] 정책 행은 관리 잠금(위 가드) 뒤에 처음 읽는다 — 등록·삭제와 같은 순서다. 잠금 전에 읽으면 같은 정책을 함께
        //   저장한 다른 관리자의 변경 전 값을 '이전 조건' 으로 써서, 이미 반영된 같은 조건에 세션을 한 번 더 끊었다.
        LoginPolicy entity = loginPolicyRepository.findById(dto.getUserId())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // [2026-11-25 V2_155] 화면이 읽은 버전과 대조한다 — 관리 잠금은 같은 순간의 저장만 줄 세우고, 읽은 뒤 다른 관리자가
        //   고친 조건은 이 대조가 지킨다(409).
        nuri.foundation.core.util.EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        ProtectedAccountChangeGuard.ManagerCounts managersBefore = protectedAccountGuard.managerCounts();
        /*
          중복 로그인 허용 여부는 요청에 없으면 기존 값을 유지한다(GAP-POLICY-001).

          엔티티 update 는 전체 치환이고 화면 폼은 다섯 필드(ipAddr·lmtYn·bgngTm·endTm·otpUseYn)만
          보낸다(loginPolicySchema 의 .pick). 그래서 저장할 때마다 dpcn_prm_yn 이 null 로 덮어써졌고,
          CHECK (dpcn_prm_yn IN ('Y','N'))(V2_24)는 PostgreSQL 규칙상 NULL 을 통과시켜 아무것도
          실패하지 않았다.

          ⚠ 수정 경로에는 null→'N' 보정을 두지 않는다 — 화면이 이 값을 보내지 않으므로 저장마다
            'Y'(중복 허용)를 'N' 으로 뒤집게 된다. 소실을 더 나쁜 결함으로 바꾸는 셈이다.
            온라인 투표 수정(OnlinePollService#updatePoll 의 pollAtmcDsuseYn)이 같은 형태에서 같은 해법을 택했다.
            등록 경로(insertLoginPolicy)는 2026-09-22 부터 값이 없으면 'N' 을 저장하므로 새 행은 NULL 로
            시작하지 않는다 — 종전 주석은 등록에 보정이 있다고 전제했으나 실제로는 없었다.

          비대칭은 의도다 — 다섯 필드는 컨트롤이 있고 이 하나는 없다. 컨트롤이 생기면 이 분기를 걷는다.
        */
        String dpcnPrmYn = dto.getDpcnPrmYn() != null ? dto.getDpcnPrmYn() : entity.getDpcnPrmYn();
        LoginRestriction before = LoginRestriction.of(entity.getLmtYn(), entity.getIpAddr(), entity.getBgngTm(), entity.getEndTm());
        entity.update(canonicalIpAddr, dpcnPrmYn, dto.getLmtYn(), canonicalClockTime(dto.getBgngTm()),
                canonicalClockTime(dto.getEndTm()), dto.getOtpUseYn());
        keepAnActiveManager(managersBefore);
        revokeSessionsWhenRestrictionChanges(target, before,
                LoginRestriction.of(entity.getLmtYn(), entity.getIpAddr(), entity.getBgngTm(), entity.getEndTm()));
        sensitiveAudit.recordMutation("LOGIN_POLICY_UPDATE", target.getEsntlId());
    }

    @Transactional
    public void deleteLoginPolicy(LoginPolicyDto dto) {
        SecurityUtil.assertPermission("LOGIN_POL_DELETE");
        // [GAP-SEC-006] 삭제는 보호 계정에 걸린 제한을 푸는 일이다 — 대상 사용자가 있으면 가린다. 사용자가 없으면 FK 때문에
        //   정책 행도 없어 지울 것이 없으므로 종전의 멱등 삭제(없는 행은 아무 일도 하지 않는다)를 그대로 둔다.
        java.util.Optional<User> policyUser = userRepository.findByUserId(dto.getUserId());
        policyUser.ifPresent(target -> protectedAccountGuard.authorizeProtectedAccountChange(target.getEsntlId()));
        // 지울 행이 있었는지는 관리 잠금(위 가드) 뒤에 본다 — 사용자가 없으면 FK 때문에 정책도 없다.
        boolean existed = policyUser.isPresent() && loginPolicyRepository.existsById(dto.getUserId());
        loginPolicyRepository.deleteById(dto.getUserId());
        // [2026-11-25] 실제로 지운 경우만 커밋 감사를 남긴다 — 이미 없는 정책의 멱등 삭제는 변경이 아니다.
        if (existed) {
            policyUser.ifPresent(target -> sensitiveAudit.recordMutation("LOGIN_POLICY_DELETE", target.getEsntlId()));
        }
    }

    /** 로그인할 때마다 인증앱 등록을 요구받는 종전 OTP 표시 계정인지. 로그인이 읽는 것과 같은 표시다. */
    public boolean legacyOtpRequired(String userId) {
        return loginPolicyRepository.findById(userId).map(policy -> "Y".equals(policy.getOtpUseYn())).orElse(false);
    }

    public void validateLoginPolicy(String userId, String clientIp) {
        loginPolicyRepository.findById(userId).ifPresent(policy -> {
            if ("Y".equals(policy.getLmtYn())) {
                throw new BusinessException("접속이 제한된 계정입니다.", CommonErrorCode.LOGIN_POLICY_LIMITED);
            }
            if (policy.getIpAddr() != null && !policy.getIpAddr().isEmpty()
                    && !sameIpAddress(policy.getIpAddr(), clientIp)) {
                throw new BusinessException("허용되지 않은 IP에서의 접속입니다.", CommonErrorCode.LOGIN_POLICY_IP_MISMATCH);
            }
            if (policy.getBgngTm() != null && !policy.getBgngTm().isEmpty() && policy.getEndTm() != null && !policy.getEndTm().isEmpty()) {
                try {
                    java.time.LocalTime now = java.time.LocalTime.now(clock);
                    java.time.LocalTime startTime = parseClockTime(policy.getBgngTm());
                    java.time.LocalTime endTime = parseClockTime(policy.getEndTm());
                    // 새 쓰기는 requireTimePair 에서 동일 시각을 거부하지만, 기존 동일 시각 행은 업그레이드 호환성과
                    // AuthorizationAdministrationService.managerCounts()(GAP-SEC-006) 정합성을 위해 종전 24시간 허용을 유지한다.
                    // 자정 넘는 허용 창(start > end, 예: 22:00~06:00) 처리: 그 경우 [start,24:00) ∪ [00:00,end] 를 허용.
                    boolean withinWindow = startTime.isBefore(endTime)
                            ? (!now.isBefore(startTime) && !now.isAfter(endTime))
                            : (!now.isBefore(startTime) || !now.isAfter(endTime));
                    if (!withinWindow) {
                        throw new BusinessException("제한된 접속 시간입니다.", CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED);
                    }
                } catch (BusinessException ex) {
                    throw ex;
                } catch (Exception e) {
                    // [2026-08-09 fail-open → fail-closed 전환]
                    //
                    //   종전에는 파싱 실패를 삼키고 **제한이 걸리지 않은 채 통과**시켰다.
                    //   즉 시간 형식이 깨지면 접속시간 제한이 통째로 무력화됐다.
                    //   그때의 근거는 "정책 파손으로 전원 로그인 차단은 더 나쁘다" 였는데,
                    //   **그 판단은 틀렸다** — tb_login_policy 는 userId 로 키잉되므로
                    //   파손된 정책의 영향 범위는 **그 사용자 한 명**이다. 전원이 아니다.
                    //
                    //   제한을 걸어 둔 데에는 이유가 있다. 그 규칙을 해석할 수 없을 때
                    //   "모르겠으니 통과" 는 규칙을 없애는 것과 같다. 차단하고 알린다.
                    //   (전환 시점 실측: tb_login_policy 0행 — 현재 영향받는 사용자 없음.)
                    //
                    //   메시지는 정상적인 시간 제한과 구분한다 — 사용자가 "지금은 안 되는 시간"
                    //   으로 오해하면 관리자에게 문의하지 않아 파손이 방치된다.
                    log.warn(">>> [LoginPolicy] 접속시간 정책 형식 오류로 접속을 차단한다.");
                    throw new BusinessException(
                            "접속 시간 정책이 올바르지 않습니다. 관리자에게 문의해 주세요.",
                            CommonErrorCode.LOGIN_POLICY_TIME_RESTRICTED);
                }
            }
        });
    }

    /**
     * 일반 로그인 정책은 MFA 자격을 활성화하지 않는다. MFA 전용 등록·확인 과업을 사용한다.
     * 기존 플래그 N도 신규 자격 저장소의 ACTIVE/RECOVER 상태를 비활성화할 수 없다.
     */
    private static void rejectUnsupportedOtp(LoginPolicyDto dto) {
        if ("Y".equals(dto.getOtpUseYn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "2단계 인증은 내 계정의 인증앱 등록·확인 절차에서 설정해 주세요.");
        }
    }

    /** 빈 값은 IP 제한 없음이며, 비어 있지 않은 값은 DNS 없는 IP 리터럴만 허용한다. */
    private static String canonicalizeConfiguredIp(String ipAddr) {
        if (ipAddr == null || ipAddr.isBlank()) {
            return null;
        }
        try {
            return IpAddressCanonicalizer.canonicalize(ipAddr);
        } catch (IllegalArgumentException invalidAddress) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "IP 주소는 유효한 IPv4 또는 IPv6 리터럴이어야 합니다.");
        }
    }

    /** 저장된 legacy 표기까지 양쪽을 정규화해 비교한다. 파싱 불가 값은 제한을 풀지 않고 불일치로 본다. */
    private static boolean sameIpAddress(String configuredIp, String clientIp) {
        try {
            return IpAddressCanonicalizer.canonicalize(configuredIp)
                    .equals(IpAddressCanonicalizer.canonicalize(clientIp));
        } catch (IllegalArgumentException invalidAddress) {
            return false;
        }
    }
}
