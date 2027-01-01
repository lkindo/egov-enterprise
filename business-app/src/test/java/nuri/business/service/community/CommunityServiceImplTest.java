package nuri.business.service.community;

import nuri.business.domain.community.Community;
import nuri.business.domain.community.CommunityRepository;
import nuri.business.domain.community.QCommunity;
import nuri.business.service.community.dto.CommunityDto;
import com.querydsl.jpa.impl.JPAQueryFactory;
import com.querydsl.jpa.impl.JPAQuery;
import com.querydsl.core.types.Expression;
import com.querydsl.core.BooleanBuilder;
import com.querydsl.core.types.OrderSpecifier;
import com.querydsl.core.types.dsl.BooleanExpression;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;

@ExtendWith(MockitoExtension.class)
@org.mockito.junit.jupiter.MockitoSettings(strictness = org.mockito.quality.Strictness.LENIENT)
@DisplayName("CommunityService 단위 테스트")
class CommunityServiceImplTest {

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
    private CommunityService communityService;

    @Mock
    private CommunityRepository communityRepository;

    /** 템플릿은 선택 연동이다 — 서비스는 포트를 선택 주입으로 받는다. 기본은 템플릿 기능이 있는 구성이다. */
    @Mock
    private org.springframework.beans.factory.ObjectProvider<nuri.foundation.core.template.TemplateAssignmentPolicy> templateAssignmentPolicyProvider;

    @Mock
    private nuri.foundation.core.template.TemplateAssignmentPolicy templateAssignmentPolicy;

    @org.junit.jupiter.api.BeforeEach
    void templateFeaturePresent() {
        given(templateAssignmentPolicyProvider.getIfAvailable()).willReturn(templateAssignmentPolicy);
    }

    @Mock
    private JPAQueryFactory queryFactory;

    @Mock
    private org.springframework.context.ApplicationEventPublisher eventPublisher;
    
    @Mock
    private JPAQuery<Community> jpaQuery;

    @Mock
    private JPAQuery<Long> countQuery;

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({
            "owner-login, false, true, false",
            "different-login, false, false, false",
            "different-login, true, false, true"
    })
    @DisplayName("개설자 표시와 관리자 전용 수정·삭제 권한을 혼동하지 않는다")
    void communityFlagsPreserveAdminOnlyWrites(String loginId, boolean adminPermission, boolean owner, boolean writable) {
        Community community = Community.builder().cmntySn(101L).cmntyNm("커뮤니티").build();
        community.setFrstRgtrId("owner-login");
        given(communityRepository.findById(101L)).willReturn(Optional.of(community));
        try (var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            security.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(Optional.of(loginId));
            security.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("COMMUNITY_UPDATE_ALL")).thenReturn(adminPermission);
            security.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("COMMUNITY_DELETE_ALL")).thenReturn(adminPermission);
            CommunityDto dto = communityService.getCommunity(101L);
            assertThat(dto.isCreatedByMe()).isEqualTo(owner);
            assertThat(dto.isEditable()).isEqualTo(writable);
            assertThat(dto.isDeletable()).isEqualTo(writable);
            assertThat(community.getFrstRgtrId()).isEqualTo("owner-login");
        }
    }

    @Test
    @DisplayName("커뮤니티 생성 - 성공")
    void createCommunity() throws Exception {
        // given
        String userId = "user1";
        CommunityDto dto = CommunityDto.builder()
                .cmntyNm("Test Community")
                .cmntyIntroCn("Description")
                .tmpltId("TMP_01")
                .build();

        given(communityRepository.save(any(Community.class))).willAnswer(inv -> {
            Community saved = inv.getArgument(0);
            ReflectionTestUtils.setField(saved, "cmntySn", 101L);
            return saved;
        });

        // when
        CommunityDto created = communityService.createCommunity(userId, dto);

        // then
        assertThat(created).isNotNull();
        assertThat(created.getCmntySn()).isEqualTo(101L);
        assertThat(created.getCmntyNm()).isEqualTo("Test Community");
        verify(communityRepository, times(1)).save(any(Community.class));
    }

    @Test
    @DisplayName("커뮤니티 단건 조회 - 성공")
    void getCommunity() {
        // given
        Community community = Community.builder()
                .cmntySn(101L)
                .cmntyNm("Test Community")
                .build();
        given(communityRepository.findById(101L)).willReturn(Optional.of(community));

        // when
        CommunityDto found = communityService.getCommunity(101L);
        
        // then
        assertThat(found).isNotNull();
        assertThat(found.getCmntyNm()).isEqualTo("Test Community");
    }

    @Test
    @DisplayName("커뮤니티 상세 미존재는 404 도메인 오류")
    void getCommunityNotFound() {
        given(communityRepository.findById(404L)).willReturn(Optional.empty());

        nuri.foundation.core.exception.BusinessException error =
                org.junit.jupiter.api.Assertions.assertThrows(
                        nuri.foundation.core.exception.BusinessException.class,
                        () -> communityService.getCommunity(404L));

        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND,
                error.getErrorCode());
    }

    @Test
    @DisplayName("커뮤니티 목록 조회 - 성공")
    void getCommunityList() {
        // given
        Community community = Community.builder().cmntySn(101L).cmntyNm("Comm A").build();
        Pageable pageable = PageRequest.of(0, 10);

        given(queryFactory.<Community>selectFrom(any())).willReturn(jpaQuery);
        given(jpaQuery.where(any(BooleanBuilder.class))).willReturn(jpaQuery);
        given(jpaQuery.offset(any(Long.class))).willReturn(jpaQuery);
        given(jpaQuery.limit(any(Long.class))).willReturn(jpaQuery);
        given(jpaQuery.orderBy(any(OrderSpecifier[].class))).willReturn(jpaQuery);
        given(jpaQuery.fetch()).willReturn(List.of(community));
        given(queryFactory.select(org.mockito.ArgumentMatchers.<Expression<Long>>any())).willReturn(countQuery);
        given(countQuery.from(QCommunity.community)).willReturn(countQuery);
        given(countQuery.where(any(BooleanBuilder.class))).willReturn(countQuery);
        given(countQuery.fetchOne()).willReturn(1L);

        // when
        Page<CommunityDto> result = communityService.getCommunityList("0", "Comm", pageable);

        // then
        assertThat(result).isNotNull();
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getCmntySn()).isEqualTo(101L);
        assertThat(result.getTotalElements()).isEqualTo(1);
        verify(countQuery).fetchOne();
        verify(countQuery, never()).fetch();
        verify(jpaQuery, times(1)).fetch();
        // 신청이 없는 커뮤니티는 null 이 아니라 0 이다(2026-10-01 결정 20).
        assertThat(result.getContent().get(0).getPendingMemberCount()).isZero();
    }

    @Test
    @DisplayName("🚨 관리 목록은 커뮤니티마다 승인 대기 가입 신청 수를 한 번의 집계로 싣는다 (2026-10-01 결정 20)")
    void getCommunityList_carriesPendingMemberCount() {
        given(queryFactory.<Community>selectFrom(any())).willReturn(jpaQuery);
        given(jpaQuery.where(any(BooleanBuilder.class))).willReturn(jpaQuery);
        given(jpaQuery.offset(any(Long.class))).willReturn(jpaQuery);
        given(jpaQuery.limit(any(Long.class))).willReturn(jpaQuery);
        given(jpaQuery.orderBy(any(OrderSpecifier[].class))).willReturn(jpaQuery);
        given(jpaQuery.fetch()).willReturn(List.of(
                Community.builder().cmntySn(101L).cmntyNm("A").build(),
                Community.builder().cmntySn(102L).cmntyNm("B").build()));
        given(queryFactory.select(org.mockito.ArgumentMatchers.<Expression<Long>>any())).willReturn(countQuery);
        given(countQuery.from(QCommunity.community)).willReturn(countQuery);
        given(countQuery.where(any(BooleanBuilder.class))).willReturn(countQuery);
        given(countQuery.fetchOne()).willReturn(2L);
        given(communityUserRepository.countByStatusForCommunities("A", List.of(101L, 102L))).willReturn(List.of(
                new nuri.business.domain.community.CommunityUserRepository.StatusCount() {
                    @Override public Long getCmntySn() { return 102L; }
                    @Override public long getCnt() { return 3L; }
                }));

        Page<CommunityDto> result = communityService.getCommunityList(null, null, PageRequest.of(0, 10));

        assertThat(result.getContent()).extracting(CommunityDto::getPendingMemberCount).containsExactly(0L, 3L);
        verify(communityUserRepository, times(1)).countByStatusForCommunities(any(), any());
    }

    /*
     * [2026-09-02] 관리자 목록과 사용자 목록의 필터가 갈린다.
     *
     * 종전에는 두 컨트롤러가 같은 메서드를 불렀고 regSeCd 만 걸려서, 관리자가 논리 삭제(useYn='N')한
     * 커뮤니티가 일반 사용자 목록에 그대로 남았다. 저장소가 목이라 실행 결과로는 검증할 수 없으므로
     * 질의에 실린 술어(BooleanBuilder)를 붙잡아 문자열로 대조한다 — QueryDSL 은
     * "community.useYn = Y" 형태로 직렬화한다.
     */
    private String capturedWherePredicate(Runnable call) {
        org.mockito.Mockito.clearInvocations((Object) jpaQuery);
        given(queryFactory.<Community>selectFrom(any())).willReturn(jpaQuery);
        given(jpaQuery.where(any(BooleanBuilder.class))).willReturn(jpaQuery);
        given(jpaQuery.offset(any(Long.class))).willReturn(jpaQuery);
        given(jpaQuery.limit(any(Long.class))).willReturn(jpaQuery);
        given(jpaQuery.orderBy(any(OrderSpecifier[].class))).willReturn(jpaQuery);
        given(jpaQuery.fetch()).willReturn(List.of());
        given(queryFactory.select(org.mockito.ArgumentMatchers.<Expression<Long>>any())).willReturn(countQuery);
        given(countQuery.from(QCommunity.community)).willReturn(countQuery);
        given(countQuery.where(any(BooleanBuilder.class))).willReturn(countQuery);
        given(countQuery.fetchOne()).willReturn(0L);

        call.run();

        org.mockito.ArgumentCaptor<BooleanBuilder> captor = org.mockito.ArgumentCaptor.forClass(BooleanBuilder.class);
        verify(jpaQuery).where(captor.capture());
        return describeExpression(captor.getValue().getValue());
    }

    private static String describeExpression(Expression<?> expr) {
        if (expr == null) {
            return "";
        }
        if (expr instanceof com.querydsl.core.types.SubQueryExpression<?> subQuery) {
            var meta = subQuery.getMetadata();
            return "SUBQUERY(from=" + meta.getJoins() + ", where=" + describeExpression(meta.getWhere()) + ")";
        }
        if (expr instanceof com.querydsl.core.types.Operation<?> operation) {
            return operation.getOperator() + "(" + operation.getArgs().stream()
                    .map(CommunityServiceImplTest::describeExpression)
                    .collect(java.util.stream.Collectors.joining(", ")) + ")";
        }
        return String.valueOf(expr);
    }

    @Test
    @DisplayName("사용자 목록은 사용 중(useYn='Y')인 커뮤니티만 조회한다")
    void getActiveCommunityList_filtersOutLogicallyDeleted() {
        String predicate = capturedWherePredicate(
                () -> communityService.getActiveCommunityList(null, null, PageRequest.of(0, 10)));

        assertThat(predicate).contains("community.useYn, Y");
    }

    /** 관리자는 중지된 커뮤니티를 되살리거나 정리해야 하므로 전체를 본다(H3 — 의미 보존). */
    @Test
    @DisplayName("관리자 목록은 사용 중지된 커뮤니티도 포함한다 — useYn 술어가 없다")
    void getCommunityList_keepsLogicallyDeletedForAdmin() {
        String predicate = capturedWherePredicate(
                () -> communityService.getCommunityList(null, null, PageRequest.of(0, 10)));

        assertThat(predicate).doesNotContain("useYn");
    }

    @Test
    @DisplayName("커뮤니티 검색은 searchCnd 가 null·빈 값이면 이름으로, 1 이면 소개로 필터링한다")
    void getCommunityList_defaultsNullSearchCndToNameAndSupportsIntro() {
        String namePredicate = capturedWherePredicate(
                () -> communityService.getCommunityList(null, "복지", PageRequest.of(0, 10)));
        assertThat(namePredicate).contains("cmntyNm").contains("복지");

        String introPredicate = capturedWherePredicate(
                () -> communityService.getCommunityList("1", "소통", PageRequest.of(0, 10)));
        assertThat(introPredicate).contains("cmntyIntroCn").contains("소통");
    }

    @Test
    @DisplayName("managed=true 는 활성·정식 커뮤니티 안에서 개설자 또는 승인 운영자 조건을 적용한다")
    void getActiveCommunityList_managedFiltersByCreatorOrActiveOperator() {
        String predicate = capturedWherePredicate(
                () -> communityService.getActiveCommunityList(null, null, false, true, PageRequest.of(0, 10)));

        assertThat(predicate)
                .contains("community.regSeCd, REGC01")
                .contains("community.useYn, Y")
                .contains("OR(EQ(community.frstRgtrId, fixture), IN(community.cmntySn, SUBQUERY(")
                .contains("operatorMembership.id.userId, FIXTURE_ESNTL")
                .contains("operatorMembership.mbrSttsCd, P")
                .contains("operatorMembership.mngrYn, Y");
    }

    @Test
    @DisplayName("managed=true 와 joined=true 를 함께 쓰면 서로 다른 별칭으로 두 서브쿼리 조건을 모두 건다")
    void getActiveCommunityList_joinedAndManagedUseDistinctAliases() {
        String predicate = capturedWherePredicate(
                () -> communityService.getActiveCommunityList(null, null, true, true, PageRequest.of(0, 10)));

        assertThat(predicate)
                .contains("communityUser.id.userId, FIXTURE_ESNTL")
                .contains("communityUser.mbrSttsCd, P")
                .contains("operatorMembership.id.userId, FIXTURE_ESNTL")
                .contains("operatorMembership.mngrYn, Y");
    }

    @Test
    @DisplayName("managed=true 는 미인증 주체에서 질의 없이 빈 페이지를 반환한다(fail-closed)")
    void getActiveCommunityList_managedWithoutAuthenticationReturnsEmpty() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();

        Page<CommunityDto> result = communityService.getActiveCommunityList(
                null, null, false, true, PageRequest.of(0, 10));

        assertThat(result.getContent()).isEmpty();
        assertThat(result.getTotalElements()).isZero();
        org.mockito.Mockito.verifyNoInteractions(queryFactory);
    }

    @Test
    @DisplayName("커뮤니티 검색어는 %, _, ! 를 이스케이프하고 공백만 있는 검색어는 무시한다")
    void getActiveCommunityList_escapesLikeWildcardsAndIgnoresBlankKeyword() {
        String escaped = capturedWherePredicate(
                () -> communityService.getActiveCommunityList("0", " 100%_! ", false, false, PageRequest.of(0, 10)));
        assertThat(escaped).contains("LIKE_ESCAPE").contains("%100!%!_!!%").contains(", !");

        String blank = capturedWherePredicate(
                () -> communityService.getActiveCommunityList("1", "   ", false, false, PageRequest.of(0, 10)));
        assertThat(blank).doesNotContain("cmntyIntroCn").doesNotContain("cmntyNm");
    }
    
    @Test
    @DisplayName("커뮤니티 수정 - 성공")
    void updateCommunity() {
        // given
        Community community = Community.builder()
                .cmntySn(101L)
                .cmntyNm("Comm A")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(community, "version", 0);
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(community));

        CommunityDto updateDto = CommunityDto.builder()
                .cmntySn(101L)
                .cmntyNm("Updated Comm")
                .version(0)
                .build();

        // when
        communityService.updateCommunity("user1", updateDto);

        // then
        assertThat(community.getCmntyNm()).isEqualTo("Updated Comm");
    }

    @Test
    @DisplayName("커뮤니티 수정 - 버전 누락(400)·낡은 버전(409)은 거부한다")
    void updateCommunity_RejectsMissingOrStaleVersion() {
        Community community = Community.builder().cmntySn(101L).cmntyNm("Comm A").build();
        org.springframework.test.util.ReflectionTestUtils.setField(community, "version", 2);
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(community));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.updateCommunity("user1",
                CommunityDto.builder().cmntySn(101L).cmntyNm("NoVer").build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.updateCommunity("user1",
                CommunityDto.builder().cmntySn(101L).cmntyNm("Stale").version(1).build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(community.getCmntyNm()).isEqualTo("Comm A");
    }

    @Test
    void newTemplateIsValidatedBeforeCreateOrUpdateAndOldSelectionCanBeKept() {
        var rejected = new nuri.foundation.core.exception.BusinessException(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        org.mockito.Mockito.doThrow(rejected).when(templateAssignmentPolicy).assertActiveForAssignment("missing");
        var request = CommunityDto.builder().cmntySn(101L).cmntyNm("정정").tmpltId("missing").version(0).build();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.createCommunity("writer", request)).isSameAs(rejected);
        verify(communityRepository, never()).save(any());
        var existing = Community.builder().cmntySn(101L).cmntyNm("원래").tmpltId("retired").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(existing));
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.updateCommunity("writer", request)).isSameAs(rejected);
        assertThat(existing.getCmntyNm()).isEqualTo("원래");
        communityService.updateCommunity("writer", CommunityDto.builder().cmntySn(101L).cmntyNm("정정").tmpltId("retired").version(0).build());
        assertThat(existing.getTmpltId()).isEqualTo("retired");
        assertThat(existing.getCmntyNm()).isEqualTo("정정");
        verify(templateAssignmentPolicy, never()).assertActiveForAssignment("retired");
        communityService.updateCommunity("writer", CommunityDto.builder().cmntySn(101L).cmntyNm("정정").tmpltId(null).version(0).build());
        assertThat(existing.getTmpltId()).isNull();
    }

    @Test
    @DisplayName("템플릿 기능이 없는 구성은 새 템플릿 지정을 거부하고, 기존 값 유지와 템플릿 없음은 받는다(fail-closed)")
    void withoutTheTemplateFeatureANewTemplateIsRefusedButKeepingAndClearingPass() {
        given(templateAssignmentPolicyProvider.getIfAvailable()).willReturn(null);
        var request = CommunityDto.builder().cmntySn(101L).cmntyNm("새 커뮤니티").tmpltId("TMPL01").version(0).build();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.createCommunity("writer", request))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE)
                .hasMessageContaining("템플릿 기능이 없어");
        verify(communityRepository, never()).save(any());

        var existing = Community.builder().cmntySn(101L).cmntyNm("원래").tmpltId("KEPT").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(existing));
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.updateCommunity("writer", request))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessageContaining("템플릿 기능이 없어");
        assertThat(existing.getCmntyNm()).isEqualTo("원래");

        communityService.updateCommunity("writer", CommunityDto.builder().cmntySn(101L).cmntyNm("정정").tmpltId("KEPT").version(0).build());
        assertThat(existing.getCmntyNm()).isEqualTo("정정");
        assertThat(existing.getTmpltId()).isEqualTo("KEPT");
        communityService.updateCommunity("writer", CommunityDto.builder().cmntySn(101L).cmntyNm("정정").tmpltId(null).version(0).build());
        assertThat(existing.getTmpltId()).isNull();
        given(communityRepository.save(any(Community.class))).willAnswer(invocation -> invocation.getArgument(0));
        communityService.createCommunity("writer", CommunityDto.builder().cmntyNm("템플릿 없음").build());
        verify(communityRepository).save(any(Community.class));
        verify(templateAssignmentPolicy, never()).assertActiveForAssignment(any());
    }

    @Test
    @DisplayName("관리 창 템플릿 후보는 템플릿 기능이 주고, 기능이 없으면 없다고 말한다")
    void templateOptionsComeFromTheTemplateFeatureOrSayItIsAbsent() {
        given(templateAssignmentPolicy.assignableTemplates()).willReturn(List.of(
                new nuri.foundation.core.template.AssignableTemplate("TMPL01", "기본 템플릿")));
        var options = communityService.getTemplateOptions();
        assertThat(options.available()).isTrue();
        assertThat(options.templates()).containsExactly(
                new nuri.business.service.community.dto.CommunityTemplateOptionsDto.CommunityTemplateOptionDto("TMPL01", "기본 템플릿"));

        given(templateAssignmentPolicyProvider.getIfAvailable()).willReturn(null);
        var absent = communityService.getTemplateOptions();
        assertThat(absent.available()).isFalse();
        assertThat(absent.templates()).isEmpty();
    }

    @Test
    @DisplayName("커뮤니티 삭제 (논리 삭제) - 성공")
    void deleteCommunity() {
        // given
        Community community = Community.builder()
                .cmntySn(101L)
                .useYn("Y")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(community, "version", 0);
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(community));
        
        // when
        communityService.deleteCommunity(101L, "user1", 0);
        
        // then
        assertThat(community.getUseYn()).isEqualTo("N");
        verify(communityRepository, never()).findById(any());
    }
    
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @org.junit.jupiter.params.provider.ValueSource(ints = 1)
    @DisplayName("커뮤니티 삭제 - 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않는다")
    void deleteCommunity_rejectsMissingOrStaleVersion(Integer read) {
        Community community = Community.builder().cmntySn(101L).useYn("Y").build();
        org.springframework.test.util.ReflectionTestUtils.setField(community, "version", 0);
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(community));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> communityService.deleteCommunity(101L, "user1", read))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE : nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(community.getUseYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("포틀릿용 커뮤니티 목록 조회 - 활성 정규 커뮤니티만 최대 10건 조회한다")
    void getCommunityListPortlet() {
        // given
        Community community = Community.builder().cmntySn(101L).build();
        given(queryFactory.<Community>selectFrom(any())).willReturn(jpaQuery);
        given(jpaQuery.where(any(BooleanExpression.class))).willReturn(jpaQuery);
        given(jpaQuery.orderBy(any(OrderSpecifier[].class))).willReturn(jpaQuery);
        given(jpaQuery.limit(10L)).willReturn(jpaQuery);
        given(jpaQuery.fetch()).willReturn(List.of(community));
        
        // when
        List<CommunityDto> list = communityService.getCommunityListPortlet();
        
        // then
        assertThat(list).hasSize(1);
        assertThat(list.get(0).getCmntySn()).isEqualTo(101L);
        verify(jpaQuery).limit(10L);
    }

    @Mock
    private nuri.business.domain.community.CommunityUserRepository communityUserRepository;

    @Test
    @DisplayName("커뮤니티 가입 신청 - 성공")
    void joinCommunity() {
        // given
        Long cmntySn = 101L;
        String userId = "user1";
        Community community = Community.builder()
                .cmntySn(cmntySn).regSeCd("REGC01")
                .useYn("Y")
                .build();
        given(communityRepository.findById(cmntySn)).willReturn(Optional.of(community));
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.empty());

        // when
        communityService.joinCommunity(cmntySn, userId);

        // then
        var saved = org.mockito.ArgumentCaptor.forClass(nuri.business.domain.community.CommunityUser.class);
        verify(communityUserRepository, times(1)).save(saved.capture());
        assertThat(saved.getValue().isRequested()).isTrue();
        assertThat(saved.getValue().getJoinYmd()).matches("\\d{8}");
    }

    /**
     * 중복 가입 안내가 진행 중인 절차를 지어내지 않는다.
     *
     * <p>종전 문구는 "이미 가입했거나 가입 요청이 <b>처리 중</b>입니다" 였다. 처리하는 주체가
     * 없다 — 가입이 만드는 {@code mbrSttsCd='A'}(Requested) 를 읽거나 다른 상태로 옮기는
     * 코드가 저장소 전체에 없고, 승인 엔드포인트·화면·회원 목록 API 도 없다. 진행 중인
     * 절차가 있는 것처럼 말하면 사용자는 기다리다 다시 눌러 같은 409 를 받는다.
     */
    @Test
    @DisplayName("커뮤니티 가입 신청 - 중복은 409 이고, 없는 처리 절차를 지어내지 않는다")
    void joinCommunityRejectsDuplicateWithoutInventingProcess() {
        Long cmntySn = 101L;
        Community community = Community.builder()
                .cmntySn(cmntySn).regSeCd("REGC01")
                .useYn("Y")
                .build();
        given(communityRepository.findById(cmntySn)).willReturn(Optional.of(community));

        // 신청·회원·어휘 밖 상태는 모두 중복이다. 탈퇴(W)만 다시 신청할 수 있다(아래 별도 테스트).
        for (String status : List.of("A", "P", "Z")) {
            var existing = membership(cmntySn, "user1", status);
            given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(existing));

            nuri.foundation.core.exception.BusinessException thrown =
                    org.junit.jupiter.api.Assertions.assertThrows(
                            nuri.foundation.core.exception.BusinessException.class,
                            () -> communityService.joinCommunity(cmntySn, "user1"));

            org.junit.jupiter.api.Assertions.assertEquals(nuri.foundation.core.exception.CommonErrorCode.DUPLICATE_RESOURCE, thrown.getErrorCode());
            org.junit.jupiter.api.Assertions.assertFalse(thrown.getMessage().contains("처리 중"),
                    "아무도 처리하지 않는 상태를 '처리 중'이라고 부르면 안 된다");
            assertThat(existing.getMbrSttsCd()).isEqualTo(status);
        }
        verify(communityUserRepository, org.mockito.Mockito.never()).save(any());
    }

    /**
     * [2026-09-25] 탈퇴한 사용자가 다시 가입하면 종전에는 행이 남아 있다는 이유로 409 였다 — 탈퇴는 되는데
     * 돌아올 길이 없었다. 복합 PK 라 새 행을 만들 수 없으므로 같은 행을 신청 상태로 되돌리며, 승인 없이
     * 회원으로 되살리지 않는다.
     */
    @Test
    @DisplayName("탈퇴한 사용자의 재가입은 같은 행을 새 신청(A)으로 되돌린다 — 회원으로 바로 되살리지 않는다")
    void joinCommunityAfterWithdrawalStartsNewRequest() {
        Long cmntySn = 101L;
        given(communityRepository.findById(cmntySn)).willReturn(Optional.of(Community.builder().cmntySn(cmntySn).regSeCd("REGC01").useYn("Y").build()));
        var withdrawn = nuri.business.domain.community.CommunityUser.builder()
                .id(new nuri.business.domain.community.CommunityUserId(cmntySn, "user1"))
                .mbrSttsCd("W").mngrYn("N").joinYmd("20260101").whdwlYmd("20260301").useYn("N")
                .build();
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(withdrawn));

        communityService.joinCommunity(cmntySn, "user1");

        assertThat(withdrawn.isRequested()).isTrue();
        assertThat(withdrawn.getUseYn()).isEqualTo("Y");
        assertThat(withdrawn.getWhdwlYmd()).isNull();
        assertThat(withdrawn.getJoinYmd()).matches("\\d{8}").isNotEqualTo("20260101");
        verify(communityUserRepository, org.mockito.Mockito.never()).save(any());
    }

    /**
     * 🔒 <b>상세도 목록과 같은 규칙 — 사용자에게는 감추고, 관리자에게는 보인다.</b>
     *
     * <p>[2026-09-05] 7ec5e25fd 가 목록에서 고친 결함(관리자·사용자가 같은 메서드 → 논리 삭제된
     * 커뮤니티가 사용자에게 노출)이 <b>상세에는 그대로 남아 있었다.</b> 사용자 상세가 무필터
     * {@code getCommunity} 를 불러 cmntySn 직접 지정으로 열렸고 개설자 loginId 가 실렸다.
     *
     * <p>목록 때와 같은 이유로 {@code getCommunity} 에 필터를 넣지 않고 사용자용
     * {@code getActiveCommunity} 를 분리했다 — 관리자는 중지된 커뮤니티를 되살리려면 열 수 있어야
     * 한다(H3). 그래서 두 방향을 함께 고정한다: 사용자 메서드는 감추고, 관리자 메서드는 그대로.
     */
    @Test
    @DisplayName("🔒 사용자 상세는 논리 삭제(useYn='N')된 커뮤니티를 없는 것으로 답한다")
    void getActiveCommunity_hidesLogicallyDeleted() {
        Community deleted = Community.builder().cmntySn(101L).cmntyNm("중지됨").regSeCd("REGC01").useYn("N").build();
        given(communityRepository.findById(101L)).willReturn(Optional.of(deleted));

        nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.getActiveCommunity(101L));

        // 없는 것과 감춰진 것을 구분하지 않는다 — 존재 여부 자체가 정보가 되면 안 된다.
        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, thrown.getErrorCode());
    }

    @Test
    @DisplayName("🔒 정식 등록(REGC01)이 아닌 커뮤니티에는 가입 신청을 받지 않고, 사용자 상세와 같이 없는 것으로 답한다")
    void joinCommunity_rejectsNonRegisteredKind() {
        Community other = Community.builder().cmntySn(102L).cmntyNm("임시").regSeCd("REGC02").useYn("Y").build();
        given(communityRepository.findById(102L)).willReturn(Optional.of(other));

        var thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.joinCommunity(102L, "user1"));

        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, thrown.getErrorCode());
        verify(communityUserRepository, never()).save(any());
    }

    @Test
    @DisplayName("🔒 사용자 상세는 정식 등록(REGC01)이 아닌 커뮤니티도 없는 것으로 답한다")
    void getActiveCommunity_hidesNonRegisteredKind() {
        Community other = Community.builder().cmntySn(102L).cmntyNm("임시").regSeCd("REGC02").useYn("Y").build();
        given(communityRepository.findById(102L)).willReturn(Optional.of(other));

        org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.getActiveCommunity(102L));
    }

    @Test
    @DisplayName("사용 중인 정식 커뮤니티는 사용자 상세로 정상 조회된다 — 필터가 과잉이면 여기가 red")
    void getActiveCommunity_returnsActiveRegistered() {
        Community active = Community.builder().cmntySn(103L).cmntyNm("활성").regSeCd("REGC01").useYn("Y").build();
        given(communityRepository.findById(103L)).willReturn(Optional.of(active));

        assertThat(communityService.getActiveCommunity(103L).getCmntySn()).isEqualTo(103L);
    }

    @Test
    @DisplayName("관리자 상세(getCommunity)는 논리 삭제된 커뮤니티도 그대로 연다 — 되살리기 경로 보존")
    void getCommunity_keepsLogicallyDeletedForAdmin() {
        Community deleted = Community.builder().cmntySn(101L).cmntyNm("중지됨").regSeCd("REGC01").useYn("N").build();
        given(communityRepository.findById(101L)).willReturn(Optional.of(deleted));

        // 이 단언이 깨지면 누군가 getCommunity 안에 필터를 넣은 것이다 — 그러면 관리자가 중지된
        // 커뮤니티를 되살릴 수 없게 된다. 사용자 경로는 getActiveCommunity 로 분리돼 있다.
        assertThat(communityService.getCommunity(101L).getCmntySn()).isEqualTo(101L);
    }

    // ─── 멤버십 전이 (GAP-CMTY-001) ─────────────────────────────────────
    //   종전에는 가입이 만드는 mbrSttsCd='A' 를 읽거나 옮기는 코드가 없었다. 여기서는 승인·반려가
    //   '신청' 상태에서만 일어나고, 회원 행을 반려로 조용히 지우지 않으며, 관리자 아닌 주체는 세 경로
    //   전부에서 거부됨을 고정한다.

    @Mock
    private nuri.business.domain.user.repository.UserRepository userRepository;

    @org.junit.jupiter.api.AfterEach
    void clearSecurityContext() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    private static void authenticateWithRole(String role) {
        org.springframework.security.core.context.SecurityContext context =
                org.springframework.security.core.context.SecurityContextHolder.createEmptyContext();
        context.setAuthentication(nuri.business.support.AuthorizationTestPrincipal.authentication("principal", "ESNTL_principal", role));
        org.springframework.security.core.context.SecurityContextHolder.setContext(context);
    }

    private static nuri.business.domain.community.CommunityUser membership(Long cmntySn, String userId, String status) {
        return nuri.business.domain.community.CommunityUser.builder()
                .id(new nuri.business.domain.community.CommunityUserId(cmntySn, userId))
                .mbrSttsCd(status)
                .mngrYn("N")
                .joinYmd("20260906")
                .useYn("Y")
                .build();
    }

    @Test
    @DisplayName("[DIP B5 F1] 가입 신청은 승인 권한자에게 알리고 신청자 자신은 빼며, 결과는 신청자에게 알린다")
    void joinAndDecisionNotify() {
        Community community = Community.builder().cmntySn(101L).cmntyNm("사진 동호회").regSeCd("REGC01").useYn("Y").build();
        given(communityRepository.findById(101L)).willReturn(Optional.of(community));
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.empty());
        // 보유자는 알림 상한(20) + 1 까지만 읽는다 — 상한이 바뀌거나 전체를 읽으면 이 스텁이 맞지 않아 알림이 비고 시험이 붉어진다.
        given(userRepository.findActiveEsntlIdsHoldingPermission("COMMUNITY_APPROVE", org.springframework.data.domain.Limit.of(21)))
                .willReturn(List.of("ADMIN_1", "user1", "ADMIN_2"));
        given(userRepository.findByEsntlIdForUpdate(any())).willAnswer(call ->
                Optional.of(nuri.business.domain.user.entity.User.builder().esntlId(call.getArgument(0)).build()));

        communityService.joinCommunity(101L, "user1");

        org.mockito.InOrder joinOrder = org.mockito.Mockito.inOrder(userRepository, communityUserRepository);
        joinOrder.verify(userRepository).findByEsntlIdForUpdate("ADMIN_1");
        joinOrder.verify(userRepository).findByEsntlIdForUpdate("ADMIN_2");
        joinOrder.verify(userRepository).findByEsntlIdForUpdate("user1");
        joinOrder.verify(communityUserRepository).findByIdForUpdate(any());
        var events = org.mockito.ArgumentCaptor.forClass(Object.class);
        verify(eventPublisher, times(2)).publishEvent(events.capture());
        var receivers = events.getAllValues().stream()
                .map(e -> ((nuri.foundation.core.event.NotificationRequestedEvent) e).receiverEsntlId()).toList();
        assertThat(receivers).containsExactly("ADMIN_1", "ADMIN_2");
        var first = (nuri.foundation.core.event.NotificationRequestedEvent) events.getAllValues().get(0);
        assertThat(first.topic().code()).isEqualTo("CMNTY_APPLY");
        assertThat(first.linkUrl()).isEqualTo("/admin/help?tab=COMMUNITY");
        assertThat(first.content()).contains("사진 동호회");

        org.mockito.Mockito.clearInvocations(eventPublisher, userRepository, communityUserRepository);
        authenticateWithRole("ROLE_ADMIN");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(membership(101L, "user1", "A")));
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(community));
        communityService.approveMember(101L, "user1");
        org.mockito.InOrder approveOrder = org.mockito.Mockito.inOrder(userRepository, communityUserRepository);
        approveOrder.verify(userRepository).findByEsntlIdForUpdate("user1");
        approveOrder.verify(communityUserRepository).findByIdForUpdate(any());
        verify(eventPublisher, times(1)).publishEvent(events.capture());
        var approved = (nuri.foundation.core.event.NotificationRequestedEvent) events.getValue();
        assertThat(approved.topic().code()).isEqualTo("CMNTY_RESULT");
        assertThat(approved.receiverEsntlId()).isEqualTo("user1");
        assertThat(approved.title()).isEqualTo("커뮤니티 가입이 승인되었습니다");
        assertThat(approved.linkUrl()).isEqualTo("/cop/cmy/selectCommunityDetail/101");

        org.mockito.Mockito.clearInvocations(eventPublisher, userRepository, communityUserRepository);
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(membership(101L, "user2", "A")));
        communityService.rejectMember(101L, "user2");
        org.mockito.InOrder rejectOrder = org.mockito.Mockito.inOrder(userRepository, communityUserRepository);
        rejectOrder.verify(userRepository).findByEsntlIdForUpdate("user2");
        rejectOrder.verify(communityUserRepository).findByIdForUpdate(any());
        verify(eventPublisher, times(1)).publishEvent(events.capture());
        var rejected = (nuri.foundation.core.event.NotificationRequestedEvent) events.getValue();
        assertThat(rejected.topic().code()).isEqualTo("CMNTY_RESULT");
        assertThat(rejected.receiverEsntlId()).isEqualTo("user2");
        assertThat(rejected.title()).isEqualTo("커뮤니티 가입 신청이 반려되었습니다");
    }

    @Test
    @DisplayName("가입 승인 — 신청(A) 행만 회원(P)으로 옮긴다")
    void approveMember_movesRequestedToApproved() {
        authenticateWithRole("ROLE_ADMIN");
        var member = membership(101L, "user1", "A");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));
        given(communityRepository.findByIdForUpdate(101L))
                .willReturn(Optional.of(Community.builder().cmntySn(101L).regSeCd("REGC01").useYn("Y").build()));

        communityService.approveMember(101L, "user1");

        assertThat(member.getMbrSttsCd()).isEqualTo("P");
        assertThat(member.isRequested()).isFalse();
        verify(communityUserRepository, never()).findById(any());
        // 사용 여부는 잠그고 읽은 행으로 판정한다 — 잠그지 않은 읽기는 닫는 처리와 겹치면 닫히기 전 값을 본다.
        verify(communityRepository).findByIdForUpdate(101L);
    }

    @Test
    @DisplayName("가입 승인 — 사용 안 함(폐쇄) 커뮤니티의 신청은 409 이고 신청·알림을 건드리지 않는다. 반려는 닫힌 동안에도 된다")
    void approveMember_rejectsClosedCommunityButRejectStillWorks() {
        authenticateWithRole("ROLE_ADMIN");
        var member = membership(101L, "user1", "A");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));
        // 승인의 잠금 읽기와 반려 알림의 일반 읽기 모두 같은 닫힌 커뮤니티를 본다.
        Community closed = Community.builder().cmntySn(101L).cmntyNm("중지됨").regSeCd("REGC01").useYn("N").build();
        given(communityRepository.findByIdForUpdate(101L)).willReturn(Optional.of(closed));
        given(communityRepository.findById(101L)).willReturn(Optional.of(closed));

        nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.approveMember(101L, "user1"));

        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE, thrown.getErrorCode());
        assertThat(thrown.getMessage()).contains("사용 안 함(폐쇄)").contains("반려");
        assertThat(member.getMbrSttsCd()).isEqualTo("A");
        verify(eventPublisher, never()).publishEvent(any(Object.class));

        communityService.rejectMember(101L, "user1");

        verify(communityUserRepository).delete(member);
    }

    @Test
    @DisplayName("가입 승인 — 이미 회원이거나 어휘 밖 상태면 400(INVALID_STATE) 이고 상태를 바꾸지 않는다")
    void approveMember_rejectsNonRequested() {
        authenticateWithRole("ROLE_ADMIN");
        var member = membership(101L, "user1", "P");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));

        nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.approveMember(101L, "user1"));

        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.INVALID_STATE, thrown.getErrorCode());
        assertThat(member.getMbrSttsCd()).isEqualTo("P");
    }

    @Test
    @DisplayName("가입 반려 — 신청(A) 행을 지워 다시 신청할 수 있게 한다")
    void rejectMember_deletesRequestedRow() {
        authenticateWithRole("ROLE_ADMIN");
        var member = membership(101L, "user1", "A");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));

        communityService.rejectMember(101L, "user1");

        verify(communityUserRepository).delete(member);
        verify(communityUserRepository, never()).findById(any());
    }

    @Test
    @DisplayName("🔒 가입 반려는 회원(P) 행을 지우지 않는다 — 탈퇴 처리는 별도 절차다(H3)")
    void rejectMember_doesNotDeleteApprovedMember() {
        authenticateWithRole("ROLE_ADMIN");
        var member = membership(101L, "user1", "P");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));

        nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.rejectMember(101L, "user1"));

        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.INVALID_STATE, thrown.getErrorCode());
        verify(communityUserRepository, never()).delete(any());
    }

    @Test
    @DisplayName("멤버십 전이 — 없는 신청은 404")
    void approveMember_notFound() {
        authenticateWithRole("ROLE_ADMIN");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.empty());

        nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.approveMember(101L, "nobody"));

        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, thrown.getErrorCode());
    }

    @Test
    @DisplayName("🔒 목록·승인·반려는 관리자(ADMIN/SYSTEM) 전용 — 일반 사용자는 세 경로 전부 거부되고 아무것도 쓰지 않는다")
    void membershipTransitions_requireAdmin() {
        authenticateWithRole("ROLE_USER");
        var member = membership(101L, "user1", "A");
        org.mockito.Mockito.lenient().when(communityUserRepository.findByIdForUpdate(any())).thenReturn(Optional.of(member));
        org.mockito.Mockito.lenient().when(communityRepository.findById(101L))
                .thenReturn(Optional.of(Community.builder().cmntySn(101L).useYn("Y").build()));

        for (Runnable call : List.<Runnable>of(
                () -> communityService.approveMember(101L, "user1"),
                () -> communityService.rejectMember(101L, "user1"),
                () -> communityService.getMembers(101L, null, PageRequest.of(0, 20)))) {
            nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                    nuri.foundation.core.exception.BusinessException.class, call::run);
            org.junit.jupiter.api.Assertions.assertEquals(
                    nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, thrown.getErrorCode());
        }
        assertThat(member.getMbrSttsCd()).isEqualTo("A");
        verify(communityUserRepository, never()).delete(any());
        verify(communityUserRepository, never()).findByIdForUpdate(any());
        verify(communityUserRepository, never()).findByIdCmntySn(any(), any());
    }

    @Test
    @DisplayName("내 멤버십 — 행이 없으면 NONE, 신청 행은 REQUESTED, 회원 행은 MEMBER, 어휘 밖 코드는 UNKNOWN")
    void getMembership_mapsRowToStatus() {
        given(communityUserRepository.findById(any())).willReturn(Optional.empty());
        assertThat(communityService.getMembership(101L, "user1").status())
                .isEqualTo(nuri.business.service.community.dto.CommunityMembershipDto.Status.NONE);

        given(communityUserRepository.findById(any())).willReturn(Optional.of(membership(101L, "user1", "A")));
        var requested = communityService.getMembership(101L, "user1");
        assertThat(requested.status())
                .isEqualTo(nuri.business.service.community.dto.CommunityMembershipDto.Status.REQUESTED);
        assertThat(requested.joinYmd()).isEqualTo("20260906");

        given(communityUserRepository.findById(any())).willReturn(Optional.of(membership(101L, "user1", "P")));
        assertThat(communityService.getMembership(101L, "user1").status())
                .isEqualTo(nuri.business.service.community.dto.CommunityMembershipDto.Status.MEMBER);

        given(communityUserRepository.findById(any())).willReturn(Optional.of(membership(101L, "user1", "Z")));
        assertThat(communityService.getMembership(101L, "user1").status())
                .isEqualTo(nuri.business.service.community.dto.CommunityMembershipDto.Status.UNKNOWN);
    }

    @Test
    @DisplayName("회원 목록 — esntlId 를 이름으로 해석하되 찾지 못한 사용자는 null 로 두고 목록을 죽이지 않는다; 상태 필터는 코드로 내려간다")
    void getMembers_resolvesNamesLeniently() {
        authenticateWithRole("ROLE_ADMIN");
        given(communityRepository.findById(101L)).willReturn(Optional.of(Community.builder().cmntySn(101L).useYn("N").build()));
        var requested = membership(101L, "esntl-1", "A");
        var orphan = membership(101L, "esntl-gone", "P");
        given(communityUserRepository.findByIdCmntySnAndMbrSttsCd(org.mockito.ArgumentMatchers.eq(101L),
                org.mockito.ArgumentMatchers.eq("A"), any()))
                .willReturn(new org.springframework.data.domain.PageImpl<>(List.of(requested, orphan)));
        given(userRepository.findRecordedNames(List.of("esntl-1", "esntl-gone")))
                .willReturn(java.util.Map.of("esntl-1", "홍길동"));

        var page = communityService.getMembers(101L,
                nuri.business.domain.community.CommunityMemberStatus.REQUESTED, PageRequest.of(0, 20));

        assertThat(page.getContent()).hasSize(2);
        assertThat(page.getContent().get(0).userNm()).isEqualTo("홍길동");
        assertThat(page.getContent().get(0).status())
                .isEqualTo(nuri.business.domain.community.CommunityMemberStatus.REQUESTED);
        assertThat(page.getContent().get(1).userNm()).isNull();
        assertThat(page.getContent().get(1).status())
                .isEqualTo(nuri.business.domain.community.CommunityMemberStatus.APPROVED);
        // 폐쇄된(useYn='N') 커뮤니티의 회원도 관리자는 본다 — 정리·복구 경로 보존.
        verify(communityUserRepository, never()).findByIdCmntySn(any(), any());
    }

    @Test
    @DisplayName("강제 탈퇴 — 승인된 회원(P)을 탈퇴(W)로 옮기고 사용 여부·운영자 표시를 끄며 탈퇴일을 남긴다")
    void withdrawMember_movesApprovedToWithdrawn() {
        authenticateWithRole("ROLE_ADMIN");
        var member = membership(101L, "user1", "P");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));

        communityService.withdrawMember(101L, "user1");

        assertThat(member.getMbrSttsCd()).isEqualTo("W");
        assertThat(member.isWithdrawn()).isTrue();
        assertThat(member.getUseYn()).isEqualTo("N");
        assertThat(member.getMngrYn()).isEqualTo("N");
        assertThat(member.getWhdwlYmd()).matches("\\d{8}");
        verify(communityUserRepository, never()).findById(any());
    }

    @Test
    @DisplayName("탈퇴 — 신청(A)·이미 탈퇴(W) 상태면 400(INVALID_STATE) 이고 상태를 바꾸지 않는다")
    void withdrawMember_rejectsInvalidState() {
        authenticateWithRole("ROLE_ADMIN");
        for (String status : List.of("A", "W")) {
            var member = membership(101L, "user1", status);
            given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));

            nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                    nuri.foundation.core.exception.BusinessException.class,
                    () -> communityService.withdrawMember(101L, "user1"));

            org.junit.jupiter.api.Assertions.assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_STATE, thrown.getErrorCode());
            assertThat(member.getMbrSttsCd()).isEqualTo(status);
        }
    }

    @Test
    @DisplayName("본인 탈퇴 — 일반 사용자는 자기 멤버십을 끝낼 수 있다")
    void withdrawMember_allowsSelf() {
        authenticateWithRole("ROLE_USER");
        var member = membership(101L, "ESNTL_principal", "P");
        given(communityUserRepository.findByIdForUpdate(any())).willReturn(Optional.of(member));

        communityService.withdrawMember(101L, "ESNTL_principal");

        assertThat(member.isWithdrawn()).isTrue();
    }

    @Test
    @DisplayName("🔒 일반 사용자는 다른 사람을 탈퇴시킬 수 없다 — 조회 전에 거부하고 상태를 건드리지 않는다")
    void withdrawMember_deniesOtherUserWithoutOverridePermission() {
        authenticateWithRole("ROLE_USER");

        nuri.foundation.core.exception.BusinessException thrown = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> communityService.withdrawMember(101L, "someone-else"));

        org.junit.jupiter.api.Assertions.assertEquals(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, thrown.getErrorCode());
        verify(communityUserRepository, never()).findByIdForUpdate(any());
    }

    @Test
    @DisplayName("내 멤버십 — 탈퇴 행은 WITHDRAWN 이다(재가입 가능 상태)")
    void getMembership_mapsWithdrawnRow() {
        given(communityUserRepository.findById(any())).willReturn(Optional.of(membership(101L, "user1", "W")));

        assertThat(communityService.getMembership(101L, "user1").status()).isEqualTo(nuri.business.service.community.dto.CommunityMembershipDto.Status.WITHDRAWN);
    }
}
