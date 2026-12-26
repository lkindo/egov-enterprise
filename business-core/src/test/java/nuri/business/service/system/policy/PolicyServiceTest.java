package nuri.business.service.system.policy;

import nuri.business.domain.system.policy.SystemPolicy;
import nuri.business.domain.system.policy.SystemPolicyRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
@DisplayName("PolicyService 단위 테스트")
class PolicyServiceTest {

    /** 쓰기 서비스는 현재 권한을 다시 본다(백엔드 헌법 제8조). 권한을 따로 쥐지 않은 시험은 관리자로 돈다. */
    @org.junit.jupiter.api.BeforeEach
    void authorizeServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }

    @org.junit.jupiter.api.AfterEach
    void clearServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @InjectMocks
    private PolicyService policyService;

    @Mock
    private SystemPolicyRepository systemPolicyRepository;

    @Mock
    private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;

    @Mock
    private nuri.business.domain.system.policy.SystemPolicyRevisionRepository revisionRepository;

    @Test
    @DisplayName("등록·수정은 저장한 판(정제한 본문·저장한 관리자)을 개정 이력에 더하고, 거부된 수정은 판을 남기지 않는다")
    void savesEachStoredVersionAsRevision() {
        String raw = "<p>본문</p><script>alert(1)</script>";
        policyService.createPolicy("PRIVACY", "개인정보 처리방침", raw);

        SystemPolicy existing = SystemPolicy.builder().plcyTypeCd("PRIVACY").plcyTtl("개인정보 처리방침").plcyCn("<p>본문</p>").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 2);
        given(systemPolicyRepository.findById("PRIVACY")).willReturn(Optional.of(existing));
        policyService.updatePolicy("PRIVACY", "개정 제목", "<p>개정 본문</p>", 2);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> policyService.updatePolicy("PRIVACY", "낡은 화면", "덮어쓰기", 1))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);

        var saved = org.mockito.ArgumentCaptor.forClass(nuri.business.domain.system.policy.SystemPolicyRevision.class);
        verify(revisionRepository, org.mockito.Mockito.times(2)).save(saved.capture());
        var created = saved.getAllValues().get(0);
        assertThat(created.getPlcyTypeCd()).isEqualTo("PRIVACY");
        assertThat(created.getPlcyNm()).isEqualTo("개인정보 처리방침");
        assertThat(created.getPlcyCn()).contains("<p>본문</p>").doesNotContain("<script");
        assertThat(created.getFrstRgtrId()).isEqualTo("fixture");
        assertThat(created.getRvsnDt()).isNotNull().isEqualTo(created.getCrtDt());
        var updated = saved.getAllValues().get(1);
        assertThat(updated.getPlcyNm()).isEqualTo("개정 제목");
        assertThat(updated.getPlcyCn()).isEqualTo("<p>개정 본문</p>");
    }

    @Test
    @DisplayName("제목·본문이 그대로인 저장은 새 판이 아니라 판을 더하지 않는다 — 지금 정책과 같은 '이전 방침'이 생기지 않는다")
    void unchangedSaveAddsNoRevision() {
        SystemPolicy existing = SystemPolicy.builder().plcyTypeCd("PRIVACY").plcyTtl("개인정보 처리방침").plcyCn("<p>본문</p>").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 2);
        given(systemPolicyRepository.findById("PRIVACY")).willReturn(Optional.of(existing));

        policyService.updatePolicy("PRIVACY", "개인정보 처리방침", "<p>본문</p>", 2);
        verify(revisionRepository, org.mockito.Mockito.never()).save(any());
        verify(sensitiveAudit).recordMutation("POLICY_UPDATE", "PRIVACY");

        policyService.updatePolicy("PRIVACY", "개인정보 처리방침", "<p>본문</p><p>추가</p>", 2);
        verify(revisionRepository).save(any());
    }

    @Test
    @DisplayName("이전 판은 가장 최근 판(지금 정책)을 빼고 최근 것부터, 다음 판의 개정 시각을 끝으로 싣는다 — 미등록·비정규 유형은 빈 값")
    void previousRevisionsSkipCurrentAndCarryTheirPeriod() {
        java.time.LocalDateTime first = java.time.LocalDateTime.of(2025, 1, 1, 9, 0);
        java.time.LocalDateTime second = java.time.LocalDateTime.of(2025, 7, 1, 9, 0);
        java.time.LocalDateTime third = java.time.LocalDateTime.of(2026, 1, 1, 9, 0);
        var current = nuri.business.domain.system.policy.SystemPolicyRevision.create("PRIVACY", "3판", "<p>3</p>", "admin", third);
        var middle = nuri.business.domain.system.policy.SystemPolicyRevision.create("PRIVACY", "2판", "<p>2</p><script>x</script>", "admin", second);
        var oldest = nuri.business.domain.system.policy.SystemPolicyRevision.create("PRIVACY", "1판", "<p>1</p>", "admin", first);
        org.springframework.test.util.ReflectionTestUtils.setField(middle, "plcyRvsnSn", 2L);
        given(systemPolicyRepository.existsById("PRIVACY")).willReturn(true);
        given(revisionRepository.findByPlcyTypeCdOrderByPlcyRvsnSnDesc(org.mockito.ArgumentMatchers.eq("PRIVACY"), any()))
                .willReturn(List.of(current, middle, oldest));

        List<PolicyService.PublicPolicyRevision> previous = policyService.getPublicPolicyRevisions(" privacy ").orElseThrow();

        assertThat(previous).extracting(PolicyService.PublicPolicyRevision::getPlcyTtl).containsExactly("2판", "1판");
        assertThat(previous.get(0).getPlcyRvsnSn()).isEqualTo(2L);
        assertThat(previous.get(0).getRvsnDt()).isEqualTo(second);
        assertThat(previous.get(0).getReplacedDt()).isEqualTo(third);
        assertThat(previous.get(0).getPlcyCn()).contains("<p>2</p>").doesNotContain("<script");
        assertThat(previous.get(1).getReplacedDt()).isEqualTo(second);
        var page = org.mockito.ArgumentCaptor.forClass(org.springframework.data.domain.Pageable.class);
        verify(revisionRepository).findByPlcyTypeCdOrderByPlcyRvsnSnDesc(org.mockito.ArgumentMatchers.eq("PRIVACY"), page.capture());
        assertThat(page.getValue().getPageSize()).isEqualTo(PolicyService.MAX_PREVIOUS_REVISIONS + 1);

        assertThat(policyService.getPublicPolicyRevisions("COPYRIGHT")).as("미등록 정책은 404").isEmpty();
        assertThat(policyService.getPublicPolicyRevisions("../ETC")).as("비정규 유형은 조회 없이 404").isEmpty();
        verify(systemPolicyRepository, org.mockito.Mockito.never()).existsById("../ETC");
        verify(revisionRepository, org.mockito.Mockito.times(1)).findByPlcyTypeCdOrderByPlcyRvsnSnDesc(any(), any());
    }

    @Test
    @DisplayName("판이 하나뿐이면(지금 판) 이전 판은 빈 목록이다")
    void onlyCurrentRevisionMeansNoPreviousVersions() {
        given(systemPolicyRepository.existsById("PRIVACY")).willReturn(true);
        given(revisionRepository.findByPlcyTypeCdOrderByPlcyRvsnSnDesc(org.mockito.ArgumentMatchers.eq("PRIVACY"), any()))
                .willReturn(List.of(nuri.business.domain.system.policy.SystemPolicyRevision.create(
                        "PRIVACY", "1판", "<p>1</p>", null, java.time.LocalDateTime.of(2026, 1, 1, 0, 0))));

        assertThat(policyService.getPublicPolicyRevisions("PRIVACY")).hasValue(List.of());
    }

    @Test
    void createInsertsNewPolicyAndRejectsExistingCodeWithoutMerge() {
        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            policyService.createPolicy("NEW_POLICY", "제목", "본문");
            var inserted = org.mockito.ArgumentCaptor.forClass(SystemPolicy.class);
            verify(systemPolicyRepository).insert(inserted.capture());
            assertThat(inserted.getValue().getPlcyTypeCd()).isEqualTo("NEW_POLICY");
            assertThat(inserted.getValue().getPlcyCn()).isEqualTo("본문");
            verify(sensitiveAudit).recordMutation("POLICY_CREATE", "NEW_POLICY");
            given(systemPolicyRepository.existsById("NEW_POLICY")).willReturn(true);
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> policyService.createPolicy("NEW_POLICY", "다른 제목", "다른 본문"))
                    .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.DUPLICATE_RESOURCE);
            verify(systemPolicyRepository, org.mockito.Mockito.never()).save(any());
            verify(systemPolicyRepository, org.mockito.Mockito.times(1)).insert(any());
            org.mockito.Mockito.verifyNoMoreInteractions(sensitiveAudit);
        }
    }

    @Test
    void createRequiresPolicyWritePermission() {
        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            security.when(() -> nuri.business.security.util.SecurityUtil.assertPermission("POLICY_UPDATE"))
                    .thenThrow(new nuri.foundation.core.exception.BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED));
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> policyService.createPolicy("NEW_POLICY", "제목", "본문"))
                    .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);
            org.mockito.Mockito.verifyNoInteractions(systemPolicyRepository);
        }
    }

    @Test
    @DisplayName("정책 목록 조회 성공")
    void getPolicies_Success() {
        // given
        org.springframework.data.domain.Sort expectedSort = org.springframework.data.domain.Sort.by(
                org.springframework.data.domain.Sort.Direction.ASC, "plcyTypeCd");
        SystemPolicy policy = SystemPolicy.builder().plcyTypeCd("COPYRIGHT").plcyTtl("Title").build();
        given(systemPolicyRepository.findAll(expectedSort)).willReturn(List.of(policy));

        // when
        List<PolicyService.Policy> result = policyService.getPolicies();

        // then
        assertThat(result).hasSize(1);
        assertThat(result.get(0).getPlcyTypeCd()).isEqualTo("COPYRIGHT");
        verify(systemPolicyRepository).findAll(expectedSort);
    }

    @Test
    @DisplayName("정책 상세 조회 성공")
    void getPolicy_Success() {
        // given
        SystemPolicy policy = SystemPolicy.builder().plcyTypeCd("COPYRIGHT").plcyTtl("Title").build();
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.of(policy));

        // when
        Optional<PolicyService.Policy> result = policyService.getPolicy("COPYRIGHT");

        // then
        assertThat(result).isPresent();
        assertThat(result.get().getPlcyTtl()).isEqualTo("Title");
    }

    @Test
    @DisplayName("정책 수정 성공 - 기존 데이터 있음")
    void updatePolicy_Existing() {
        // given
        SystemPolicy policy = SystemPolicy.builder().plcyTypeCd("COPYRIGHT").build();
        org.springframework.test.util.ReflectionTestUtils.setField(policy, "version", 3);
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.of(policy));

        // when
        policyService.updatePolicy("COPYRIGHT", "New Title", "New Content", 3);

        // then
        assertThat(policy.getPlcyTtl()).isEqualTo("New Title");
        verify(systemPolicyRepository).saveAndFlush(policy);
        verify(sensitiveAudit).recordMutation("POLICY_UPDATE", "COPYRIGHT");
    }

    @Test
    @DisplayName("[2026-11-25 V2_155] 이미 있는 정책 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부하고 본문을 바꾸지 않는다")
    void updatePolicy_RejectsMissingOrStaleVersion() {
        SystemPolicy policy = SystemPolicy.builder().plcyTypeCd("COPYRIGHT").plcyTtl("원래 제목").plcyCn("원래 본문").build();
        org.springframework.test.util.ReflectionTestUtils.setField(policy, "version", 4);
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.of(policy));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> policyService.updatePolicy("COPYRIGHT", "T", "C", null))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> policyService.updatePolicy("COPYRIGHT", "T", "C", 3))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(policy.getPlcyTtl()).isEqualTo("원래 제목");
        verify(systemPolicyRepository, org.mockito.Mockito.never()).saveAndFlush(any());
        org.mockito.Mockito.verifyNoInteractions(sensitiveAudit);
    }

    @Test
    @DisplayName("정책 유형이 없고 버전을 생략하면 처음 저장한다")
    void updatePolicy_New() {
        // given
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.empty());

        // when
        policyService.updatePolicy("COPYRIGHT", "New Title", "New Content", null);

        // then
        verify(systemPolicyRepository).saveAndFlush(any());
    }

    @Test
    @DisplayName("조회한 버전이 있는데 정책이 사라졌으면 최초 저장으로 처리하지 않고 409를 반환한다")
    void updatePolicy_missingWithVersionConflicts() {
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.empty());

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> policyService.updatePolicy("COPYRIGHT", "제목", "본문", 0))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(systemPolicyRepository, org.mockito.Mockito.never()).saveAndFlush(any());
        org.mockito.Mockito.verifyNoInteractions(sensitiveAudit);
    }

    /*
     * [2026-09-02] 경로 변수 type 은 upsert 의 PK 가 된다. 종전에는 아무 검증이 없어 13자 이상은
     * DB 제약 위반으로 500 이 났고, 공백·제어문자는 그대로 PK 가 됐다. 물리 폭(12)과 식별자
     * 문자셋만 강제한다 — 허용 목록은 어디에도 정의돼 있지 않아 지어내지 않는다(H4).
     * 거부는 저장소를 건드리기 전에 일어나야 한다(빈 행이 만들어지면 안 된다).
     */
    @org.junit.jupiter.params.ParameterizedTest(name = "type={0}")
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "",
            "   ",
            "TOO_LONG_TYPE_13",       // 13자 — varchar(12) 초과
            "copyright",              // 소문자
            "COPY RIGHT",             // 공백
            "COPY\nRIGHT",            // 제어문자
            "../ETC",                 // 경로 문자
    })
    @DisplayName("정책 유형 코드가 물리 계약(12자·영대문자/숫자/밑줄)을 어기면 저장 전에 거부한다")
    void updatePolicy_rejectsInvalidType(String type) {
        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> policyService.updatePolicy(type, "T", "C", 0))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        verify(systemPolicyRepository, org.mockito.Mockito.never()).findById(any());
        verify(systemPolicyRepository, org.mockito.Mockito.never()).saveAndFlush(any());
    }

    @Test
    @DisplayName("정책 유형 코드 12자 경계값은 허용된다")
    void updatePolicy_acceptsMaxLengthType() {
        String twelve = "PRIVACY_P_12";
        assertThat(twelve).hasSize(12);
        given(systemPolicyRepository.findById(twelve)).willReturn(Optional.empty());

        policyService.updatePolicy(twelve, "T", "C", null);

        verify(systemPolicyRepository).saveAndFlush(any());
        verify(sensitiveAudit).recordMutation("POLICY_UPDATE", twelve);
    }

    @Test
    @DisplayName("버전을 실어 보낸 수정은 대상 정책이 사라졌을 때 새 행으로 되살리지 않고 409 로 거부한다")
    void updatePolicy_RejectsMissingPolicyWhenVersionProvided() {
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.empty());

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> policyService.updatePolicy("COPYRIGHT", "T", "C", 0))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);

        verify(systemPolicyRepository, org.mockito.Mockito.never()).saveAndFlush(any());
        org.mockito.Mockito.verifyNoInteractions(sensitiveAudit);
    }

    @Test
    @DisplayName("정책 수정은 감사 기록 전에 flush 해 낙관적 잠금 예외를 503 대신 409 경로로 보존한다")
    void updatePolicy_FlushesBeforeAuditAndPropagatesOptimisticLockFailure() {
        SystemPolicy policy = SystemPolicy.builder().plcyTypeCd("COPYRIGHT").plcyTtl("원래 제목").plcyCn("원래 본문").build();
        org.springframework.test.util.ReflectionTestUtils.setField(policy, "version", 1);
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.of(policy));

        policyService.updatePolicy("COPYRIGHT", "수정 제목", "수정 본문", 1);
        var order = org.mockito.Mockito.inOrder(systemPolicyRepository, sensitiveAudit);
        order.verify(systemPolicyRepository).saveAndFlush(policy);
        order.verify(sensitiveAudit).recordMutation("POLICY_UPDATE", "COPYRIGHT");

        org.mockito.Mockito.reset(sensitiveAudit);
        given(systemPolicyRepository.saveAndFlush(policy))
                .willThrow(new org.springframework.orm.ObjectOptimisticLockingFailureException(SystemPolicy.class, "COPYRIGHT"));

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> policyService.updatePolicy("COPYRIGHT", "경합 제목", "경합 본문", 1))
                .isInstanceOf(org.springframework.dao.OptimisticLockingFailureException.class);
        org.mockito.Mockito.verifyNoInteractions(sensitiveAudit);
    }

    @Test
    @DisplayName("일반 열람 조회는 유형 코드를 대문자 정규화해 공개 필드만 돌려주고 비정규 입력은 저장소 조회 없이 거부한다")
    void getPublicPolicy_NormalizesAndRejectsMalformedCodes() {
        java.time.LocalDateTime modifiedAt = java.time.LocalDateTime.of(2026, 11, 28, 9, 0);
        SystemPolicy entity = SystemPolicy.builder().plcyTypeCd("PRIVACY").plcyTtl("개인정보 처리방침").plcyCn("<p>본문</p>").build();
        entity.setMdfcnDt(modifiedAt);
        entity.setLastMdfrId("admin01");
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 7);
        given(systemPolicyRepository.findById("PRIVACY")).willReturn(Optional.of(entity));

        Optional<PolicyService.PublicPolicy> found = policyService.getPublicPolicy(" privacy ");
        assertThat(found).isPresent();
        assertThat(found.get().getPlcyTypeCd()).isEqualTo("PRIVACY");
        assertThat(found.get().getPlcyTtl()).isEqualTo("개인정보 처리방침");
        assertThat(found.get().getMdfcnDt()).isEqualTo(modifiedAt);

        assertThat(policyService.getPublicPolicy("../ETC")).isEmpty();
        assertThat(policyService.getPublicPolicy("TOO_LONG_TYPE_13")).isEmpty();
        assertThat(policyService.getPublicPolicy("  ")).isEmpty();
        verify(systemPolicyRepository, org.mockito.Mockito.times(1)).findById("PRIVACY");
        org.mockito.Mockito.verifyNoMoreInteractions(systemPolicyRepository);
    }

    @Test
    @DisplayName("정책 등록·수정·조회 경계에서 위험 HTML/CSS/폼을 제거하고 안전한 서식만 보존한다")
    void sanitizesPolicyContentOnWriteAndReadBoundaries() {
        String malicious = "<style>body{display:none}</style>"
                + "<h2>약관</h2><p style=\"text-align: center\">본문</p>"
                + "<a href=\"https://example.com\" style=\"position:fixed;inset:0;z-index:9999\">링크</a>"
                + "<form action=\"/x\"><input name=\"pw\"></form><script>alert(1)</script>";

        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            policyService.createPolicy("PRIVACY", "개인정보", malicious);
            var inserted = org.mockito.ArgumentCaptor.forClass(SystemPolicy.class);
            verify(systemPolicyRepository).insert(inserted.capture());
            assertThat(inserted.getValue().getPlcyCn())
                    .contains("<h2>약관</h2>")
                    .contains("text-align: center")
                    .contains("href=\"https://example.com\"")
                    .doesNotContain("<style")
                    .doesNotContain("position:fixed")
                    .doesNotContain("<form")
                    .doesNotContain("<input")
                    .doesNotContain("<script");

            SystemPolicy existing = SystemPolicy.builder().plcyTypeCd("PRIVACY").plcyTtl("개인정보").plcyCn(malicious).build();
            org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
            given(systemPolicyRepository.findById("PRIVACY")).willReturn(Optional.of(existing));

            PolicyService.Policy readAdmin = policyService.getPolicy("PRIVACY").orElseThrow();
            PolicyService.PublicPolicy readPublic = policyService.getPublicPolicy("PRIVACY").orElseThrow();
            for (String rendered : List.of(readAdmin.getPlcyCn(), readPublic.getPlcyCn())) {
                assertThat(rendered)
                        .contains("<h2>약관</h2>")
                        .doesNotContain("<style")
                        .doesNotContain("position:fixed")
                        .doesNotContain("<form")
                        .doesNotContain("<script");
            }

            policyService.updatePolicy("PRIVACY", "개인정보", malicious, 0);
            assertThat(existing.getPlcyCn())
                    .contains("<h2>약관</h2>")
                    .doesNotContain("<style")
                    .doesNotContain("position:fixed")
                    .doesNotContain("<form")
                    .doesNotContain("<script");
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "<p></p>", "<p>&nbsp; </p><br>", "<script>alert(1)</script>", "<form><input name=\"x\"></form>"})
    @DisplayName("정제 뒤 보이는 글자가 없는 본문은 등록·수정 모두 400 이고 아무것도 저장하지 않는다")
    void rejectsContentWithoutVisibleTextAfterSanitizing(String content) {
        SystemPolicy existing = SystemPolicy.builder().plcyTypeCd("PRIVACY").plcyTtl("개인정보").plcyCn("<p>원래 본문</p>").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(systemPolicyRepository.findById("PRIVACY")).willReturn(Optional.of(existing));

        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            for (org.assertj.core.api.ThrowableAssert.ThrowingCallable write : List.<org.assertj.core.api.ThrowableAssert.ThrowingCallable>of(
                    () -> policyService.createPolicy("NEW_POLICY", "제목", content),
                    () -> policyService.updatePolicy("PRIVACY", "개인정보", content, 0))) {
                org.assertj.core.api.Assertions.assertThatThrownBy(write)
                        .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                        .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE)
                        .hasMessage("정책 내용이 비어 있거나 허용되지 않는 태그만 들어 있습니다.");
            }
        }
        verify(systemPolicyRepository, org.mockito.Mockito.never()).insert(org.mockito.ArgumentMatchers.any());
        verify(systemPolicyRepository, org.mockito.Mockito.never()).saveAndFlush(org.mockito.ArgumentMatchers.any());
        assertThat(existing.getPlcyCn()).isEqualTo("<p>원래 본문</p>");
    }

    @Test
    @DisplayName("정제가 속성을 더해 칼럼 폭(4,000자)을 넘으면 등록·수정 모두 DB 오류 대신 400 과 이유로 거부한다")
    void rejectsSanitizedContentLongerThanTheColumn() {
        // 요청 상한(4,000자) 안의 원문이지만 정제가 링크마다 rel="noopener noreferrer" 를 더해 넘친다.
        String link = "<a href=\"https://e.kr\">가</a>";
        String raw = link.repeat(4000 / link.length());
        assertThat(raw.length()).isLessThanOrEqualTo(4000);
        SystemPolicy existing = SystemPolicy.builder().plcyTypeCd("PRIVACY").plcyTtl("개인정보").plcyCn("<p>원래 본문</p>").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(systemPolicyRepository.findById("PRIVACY")).willReturn(Optional.of(existing));

        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            for (org.assertj.core.api.ThrowableAssert.ThrowingCallable write : List.<org.assertj.core.api.ThrowableAssert.ThrowingCallable>of(
                    () -> policyService.createPolicy("NEW_POLICY", "제목", raw),
                    () -> policyService.updatePolicy("PRIVACY", "개인정보", raw, 0))) {
                org.assertj.core.api.Assertions.assertThatThrownBy(write)
                        .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                        .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE)
                        .hasMessage("정책 내용이 허용 길이(4000자)를 넘었습니다.");
            }
        }
        verify(systemPolicyRepository, org.mockito.Mockito.never()).insert(org.mockito.ArgumentMatchers.any());
        verify(systemPolicyRepository, org.mockito.Mockito.never()).saveAndFlush(org.mockito.ArgumentMatchers.any());
        assertThat(existing.getPlcyCn()).isEqualTo("<p>원래 본문</p>");
    }

    @Test
    @DisplayName("정제한 본문이 정확히 칼럼 폭(4,000자)이면 저장한다")
    void acceptsSanitizedContentExactlyAtTheColumnWidth() {
        String content = "<p>" + "가".repeat(PolicyService.POLICY_CONTENT_MAX_LENGTH - "<p></p>".length()) + "</p>";
        assertThat(nuri.foundation.core.util.RichTextHtmlSanitizer.sanitize(content)).hasSize(PolicyService.POLICY_CONTENT_MAX_LENGTH);

        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            policyService.createPolicy("NEW_POLICY", "제목", content);
        }
        verify(systemPolicyRepository).insert(org.mockito.ArgumentMatchers.argThat(
                policy -> policy.getPlcyCn().length() == PolicyService.POLICY_CONTENT_MAX_LENGTH));
    }

    @Test
    @DisplayName("관리용 정책 조회는 유형의 대소문자·공백을 정규화한다 — 설명의 소문자 예시로 불러도 같은 정책을 찾는다")
    void adminLookupNormalizesType() {
        SystemPolicy policy = SystemPolicy.builder().plcyTypeCd("COPYRIGHT").plcyTtl("저작권").plcyCn("<p>본문</p>").build();
        given(systemPolicyRepository.findById("COPYRIGHT")).willReturn(Optional.of(policy));

        assertThat(policyService.getPolicy(" copyright ")).isPresent();
        verify(systemPolicyRepository).findById("COPYRIGHT");
    }
}
