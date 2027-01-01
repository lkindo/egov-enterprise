package nuri.business.domain.login;

import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("로그인 정책 리포지토리 테스트")
class LoginPolicyRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private LoginPolicyRepository loginPolicyRepository;

    @Autowired
    private UserRepository userRepository;

    @Test
    @DisplayName("로그인 정책 저장 및 조회")
    void saveAndFind() {
        // given
        LoginPolicy policy = LoginPolicy.builder()
                .userId("user01")
                .ipAddr("127.0.0.1")
                .dpcnPrmYn("Y")
                .lmtYn("N")
                .build();

        // when
        loginPolicyRepository.save(policy);
        Optional<LoginPolicy> result = loginPolicyRepository.findById("user01");

        // then
        assertThat(result).isPresent();
        assertThat(result.get().getIpAddr()).isEqualTo("127.0.0.1");
    }

    @Test
    @DisplayName("로그인 정책 검색 - 이름 조건")
    void searchByName() {
        // given
        User user1 = User.builder()
                .userId("tester01")
                .userNm("홍길동")
                .esntlId("USR_001")
                .pswd("pass")
                .build();
        userRepository.save(user1);

        LoginPolicy policy = LoginPolicy.builder()
                .userId("tester01")
                .ipAddr("192.168.0.1")
                .lmtYn("Y")
                .bgngTm("090000")
                .endTm("180000")
                .otpUseYn("Y")
                .build();
        loginPolicyRepository.save(policy);

        // when
        Page<LoginPolicySearchResult> result = loginPolicyRepository.searchLoginPolicies(
                "홍길동", LoginPolicyListFilter.empty(), PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getUserNm()).isEqualTo("홍길동");
        assertThat(result.getContent().get(0).getRegYn()).isEqualTo("Y");

        /*
         * [2026-08-29] 목록이 보안 값을 실제로 실어 오는지 확인한다.
         *
         * projection 은 bgngTm·endTm 을 이미 select 하고 있었지만 LoginPolicySearchResult 에
         * 대응 필드가 없어 QueryDSL 이 조용히 버렸고(값이 결과 객체에 도달조차 못 했다),
         * otpUseYn 은 select 자체가 없었다. 그 결과 목록 화면의 네 보안 열이 **전 사용자에게**
         * '제한 없음'·'24시간'·'정상'·'DISABLED' 로 보였다 — 관리자는 그 화면을 보고
         * "아무도 IP 제한이 없고 MFA 도 꺼져 있다" 고 결론 내린다.
         */
        LoginPolicySearchResult row = result.getContent().get(0);
        assertThat(row.getIpAddr()).isEqualTo("192.168.0.1");
        assertThat(row.getLmtYn()).isEqualTo("Y");
        assertThat(row.getBgngTm())
                .as("허용 시간이 결과에 없으면 목록이 전 사용자를 '24시간' 으로 보여 준다")
                .isEqualTo("090000");
        assertThat(row.getEndTm()).isEqualTo("180000");
        assertThat(row.getOtpUseYn())
                .as("OTP 여부가 결과에 없으면 목록이 전 사용자를 'DISABLED' 로 보여 준다")
                .isEqualTo("Y");
        // [2026-11-25 V2_155] 목록이 버전을 실어야 화면이 수정 요청에 그대로 보낼 수 있다(빠지면 모든 수정이 400).
        assertThat(row.getVersion()).as("등록된 정책의 버전").isZero();
    }

    @Test
    @DisplayName("로그인 정책 검색 - 등록되지 않은 사용자 포함")
    void searchIncludingUnregistered() {
        // given
        User user1 = User.builder()
                .userId("tester02")
                .userNm("이순신")
                .esntlId("USR_002")
                .pswd("pass")
                .build();
        userRepository.save(user1);

        // when
        Page<LoginPolicySearchResult> result = loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.empty(), PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).anyMatch(r -> r.getUserId().equals("tester02") && r.getRegYn().equals("N"));
        // 정책이 없는 사용자는 버전도 없다(등록은 버전을 보지 않는다).
        assertThat(result.getContent()).filteredOn(r -> r.getUserId().equals("tester02"))
                .singleElement().extracting(LoginPolicySearchResult::getVersion).isNull();
    }

    @Test
    @DisplayName("로그인 정책 검색은 ID 또는 성명에 일치하는 사용자만 한 번씩 세고 페이지를 나눈다")
    void searchByIdOrNameAcrossPages() {
        saveUser("a_match", "첫 사용자");
        saveUser("b_other", "match 사용자");
        saveUser("c_match", "match 사용자");
        saveUser("d_other", "제외 대상");

        Page<LoginPolicySearchResult> first = loginPolicyRepository.searchLoginPolicies(
                "match", LoginPolicyListFilter.empty(), PageRequest.of(0, 2));
        Page<LoginPolicySearchResult> second = loginPolicyRepository.searchLoginPolicies(
                "match", LoginPolicyListFilter.empty(), PageRequest.of(1, 2));

        assertThat(first.getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("a_match", "b_other");
        assertThat(first.getTotalElements()).isEqualTo(3);
        assertThat(second.getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("c_match");
        assertThat(second.getTotalElements()).isEqualTo(3);
    }

    @Test
    @DisplayName("대소문자 무시 검색·정책 상태(regYn)·접속 제한(lmtYn)·허용목록 정렬(userId/userNm)과 타이브레이커가 목록과 건수에 함께 적용된다")
    void filtersAndSortsWithTieBreaker() {
        saveUser("u_b", "김민수");
        saveUser("u_a", "김민수");
        saveUser("u_c", "박지영");
        saveUser("u_d", "안영희");
        loginPolicyRepository.save(LoginPolicy.builder().userId("u_b").lmtYn("Y").build());
        loginPolicyRepository.save(LoginPolicy.builder().userId("u_a").lmtYn("N").build());
        loginPolicyRepository.save(LoginPolicy.builder().userId("u_c").lmtYn(null).build());

        // 대소문자 무시 검색
        Page<LoginPolicySearchResult> caseInsensitive = loginPolicyRepository.searchLoginPolicies(
                "U_A", LoginPolicyListFilter.empty(), PageRequest.of(0, 10));
        assertThat(caseInsensitive.getContent()).extracting(LoginPolicySearchResult::getUserId).containsExactly("u_a");

        // regYn=Y / N
        Page<LoginPolicySearchResult> registered = loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.of("Y", null), PageRequest.of(0, 10));
        assertThat(registered.getTotalElements()).isEqualTo(3);
        assertThat(registered.getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("u_a", "u_b", "u_c");

        Page<LoginPolicySearchResult> unregistered = loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.of("N", null), PageRequest.of(0, 10));
        assertThat(unregistered.getTotalElements()).isEqualTo(1);
        assertThat(unregistered.getContent()).extracting(LoginPolicySearchResult::getUserId).containsExactly("u_d");

        // lmtYn=Y / N (미등록 사용자 및 lmtYn NULL 포함)
        Page<LoginPolicySearchResult> limited = loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.of(null, "Y"), PageRequest.of(0, 10));
        assertThat(limited.getTotalElements()).isEqualTo(1);
        assertThat(limited.getContent()).extracting(LoginPolicySearchResult::getUserId).containsExactly("u_b");

        Page<LoginPolicySearchResult> normal = loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.of(null, "N"), PageRequest.of(0, 10));
        assertThat(normal.getTotalElements()).isEqualTo(3);
        assertThat(normal.getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("u_a", "u_c", "u_d");

        // 조합 모순(미등록 + 제한됨) = 0건
        Page<LoginPolicySearchResult> impossible = loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.of("N", "Y"), PageRequest.of(0, 10));
        assertThat(impossible.getTotalElements()).isZero();
        assertThat(impossible.getContent()).isEmpty();

        // userId ASC vs DESC 반전
        assertThat(loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.empty(), PageRequest.of(0, 10, Sort.by(Sort.Direction.ASC, "userId")))
                .getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("u_a", "u_b", "u_c", "u_d");
        assertThat(loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.empty(), PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "userId")))
                .getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("u_d", "u_c", "u_b", "u_a");

        // userNm ASC vs DESC 반전 + 동명 타이브레이커(userId ASC)
        assertThat(loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.empty(), PageRequest.of(0, 10, Sort.by(Sort.Direction.ASC, "userNm")))
                .getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("u_a", "u_b", "u_c", "u_d");
        assertThat(loginPolicyRepository.searchLoginPolicies(
                null, LoginPolicyListFilter.empty(), PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "userNm")))
                .getContent()).extracting(LoginPolicySearchResult::getUserId)
                .containsExactly("u_d", "u_c", "u_a", "u_b");
    }

    private void saveUser(String id, String name) {
        userRepository.save(User.builder()
                .userId(id)
                .userNm(name)
                .esntlId("USR_" + id)
                .pswd(UUID.randomUUID().toString())
                .build());
    }
}
