package nuri.business.service.survey;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.domain.survey.*;
import nuri.business.domain.survey.exception.PollErrorCode;
import nuri.business.service.survey.dto.OnlinePollArticleDto;
import nuri.business.service.survey.dto.OnlinePollManageDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.domain.Pageable;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.mockStatic;

@ExtendWith(MockitoExtension.class)
@org.mockito.junit.jupiter.MockitoSettings(strictness = org.mockito.quality.Strictness.LENIENT)
@DisplayName("OnlinePollService 단위 테스트")
class OnlinePollServiceTest {

    /** 정렬 없는 목록 요청은 최신순(일련번호 역순)으로 저장소에 간다(2026-11-21). */
    private static final Pageable NEWEST = PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "pollSn"));


    @org.junit.jupiter.api.AfterEach
    void clearPrincipal() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    private static void authenticatePermissions(List<String> permissions) {
        var principal = nuri.foundation.security.service.CustomUserDetails.builder()
                .userId("poll-editor").esntlId("poll-editor-id").enabled(true).lockAt("N")
                .groups(List.of("ROLE_ADMIN")).permissions(permissions).authorizationVersion("poll-v1").build();
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        principal, null, principal.getAuthorities()));
    }

    @Test
    void managementWritesRequireBothReadsAndTheirOwnOperationBeforeRepositoryAccess() {
        var operations = List.<Runnable>of(
                () -> onlinePollService.insertPoll(OnlinePollManageDto.builder().build()),
                () -> onlinePollService.updatePoll(OnlinePollManageDto.builder().build()),
                () -> onlinePollService.deletePoll(1L, 0));
        var operationPermissions = List.of("POLL_CREATE", "POLL_UPDATE", "POLL_DELETE");
        for (int index = 0; index < operations.size(); index++) {
            String operation = operationPermissions.get(index);
            for (var permissions : List.of(List.<String>of(), List.of(operation),
                    List.of("POLL_READ", operation), List.of("POLL_READ_ALL", operation),
                    List.of("POLL_READ", "POLL_READ_ALL"), List.of("SURVEY_READ", "SURVEY_READ_ALL", operation))) {
                authenticatePermissions(permissions);
                assertThatThrownBy(operations.get(index)::run).isInstanceOf(BusinessException.class)
                        .extracting("errorCode").isEqualTo(CommonErrorCode.ACCESS_DENIED);
            }
        }
        org.mockito.Mockito.verifyNoInteractions(pollManageRepository, pollResultRepository);
        org.mockito.Mockito.verify(pollItemRepository, org.mockito.Mockito.never()).findById(any());
        org.mockito.Mockito.verify(pollItemRepository, org.mockito.Mockito.never()).deleteById(any());
    }

    @org.mockito.Spy
    nuri.business.service.survey.dto.OnlinePollArticleMapper onlinePollArticleMapper = new nuri.business.service.survey.dto.OnlinePollArticleMapperImpl();

    @InjectMocks
    private OnlinePollService onlinePollService;

    @Mock
    private OnlinePollManageRepository pollManageRepository;
    @Mock
    private OnlinePollArticleRepository pollItemRepository;
    @Mock
    private OnlinePollResultRepository pollResultRepository;

    @BeforeEach
    void setUpPollArticleOwnership() {
        given(pollItemRepository.existsByPollArtclSnAndPollManagePollSn(any(), any())).willReturn(true);
    }

    @Test
    @DisplayName("설문 목록 조회 - 키워드 없음")
    void getPollList_NoKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).pollNm("Poll 1").build();
        given(pollManageRepository.findAll(NEWEST)).willReturn(new PageImpl<>(List.of(entity)));

        Page<OnlinePollManageDto> result = onlinePollService.getPollList(null, null, pageable);

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("정렬 없는 요청은 쪽 번호·크기를 지킨 채 최신순으로, 정렬을 준 요청은 그 정렬 그대로 저장소에 간다")
    void getPollList_defaultsToNewestButKeepsRequestedSort() {
        given(pollManageRepository.findAll(any(Pageable.class))).willReturn(new PageImpl<>(List.of()));

        onlinePollService.getPollList(null, null, PageRequest.of(2, 20));
        Pageable byName = PageRequest.of(1, 5, Sort.by("pollNm"));
        onlinePollService.getPollList(null, null, byName);

        verify(pollManageRepository).findAll(PageRequest.of(2, 20, Sort.by(Sort.Direction.DESC, "pollSn")));
        verify(pollManageRepository).findAll(byName);
    }

    @Test
    @DisplayName("설문 목록 조회 - 키워드 있음")
    void getPollList_WithKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).pollNm("Poll 1").build();
        given(pollManageRepository.findByPollNmContaining(eq("Keyword"), eq(NEWEST))).willReturn(new PageImpl<>(List.of(entity)));

        Page<OnlinePollManageDto> result = onlinePollService.getPollList("Keyword", null, pageable);

        assertThat(result.getContent()).hasSize(1);
        verify(pollManageRepository).findByPollNmContaining(eq("Keyword"), eq(NEWEST));
    }

    @Test
    @DisplayName("🚨 종류 조건은 만족도 조사·온라인 투표를 따로 고르고, 어휘 밖 값은 400 이다 (2026-10-01 결정 21)")
    void getPollList_byKind() {
        Pageable pageable = PageRequest.of(0, 10);
        given(pollManageRepository.findByKind(eq(true), eq(List.of("001", "002")), eq(""), eq(NEWEST)))
                .willReturn(new PageImpl<>(List.of(OnlinePollManage.builder().pollSn(1L).pollNm("만족도").build())));
        given(pollManageRepository.findByKind(eq(false), eq(List.of("001", "002")), eq("투표"), eq(NEWEST)))
                .willReturn(new PageImpl<>(List.of()));

        assertThat(onlinePollService.getPollList(null, "SATISFACTION", pageable).getContent()).hasSize(1);
        assertThat(onlinePollService.getPollList("투표", "POLL", pageable).getContent()).isEmpty();
        assertThatThrownBy(() -> onlinePollService.getPollList(null, "SURVEY", pageable))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        verify(pollManageRepository, org.mockito.Mockito.never()).findAll(any(Pageable.class));
    }

    @Test
    @DisplayName("설문 목록 조회 - 빈 키워드")
    void getPollList_EmptyKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).build();
        given(pollManageRepository.findAll(NEWEST)).willReturn(new PageImpl<>(List.of(entity)));

        Page<OnlinePollManageDto> result = onlinePollService.getPollList("", null, pageable);

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("설문 목록 조회 - 설문 항목 없는 경우")
    void getPollList_NoPollArticles() {
        Pageable pageable = PageRequest.of(0, 10);
        OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).build(); // No pollArticles
        given(pollManageRepository.findAll(NEWEST)).willReturn(new PageImpl<>(List.of(entity)));

        Page<OnlinePollManageDto> result = onlinePollService.getPollList("", null, pageable);

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("설문 상세 조회 - 성공")
    void getPoll_Success() {
        OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).pollNm("Poll 1").build();
        given(pollManageRepository.findById(1L)).willReturn(Optional.of(entity));
        
        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollManage(entity).pollArtclNm("Item 1").build();
        given(pollItemRepository.findByPollManagePollSn(1L)).willReturn(List.of(item));

        OnlinePollManageDto result = onlinePollService.getPoll(1L);

        assertThat(result.getPollSn()).isEqualTo(1L);
        assertThat(result.getPollArticles()).hasSize(1);
    }

    // ---------- 득표수 은닉 (2026-09-07) ----------
    //
    // 규칙: 진행 중 + 관리자 아님 + 미참여 일 때만 숨기고, 숨김은 0 이 아니라 null 이다.
    // 0 은 "아무도 안 골랐다" 는 사실 주장이라 은닉을 0 으로 쓰면 화면이 거짓말한다(GAP-API-001 선례).
    // 종료된 투표는 미참여자도 결과를 볼 수 있어야 하므로 숨기지 않는다.

    /** SecurityUtil static 을 로그인 사용자·관리자 여부로 고정한다. */
    private static org.mockito.MockedStatic<nuri.business.security.util.SecurityUtil> mockSecurity(String loginId, boolean admin) {
        org.mockito.MockedStatic<nuri.business.security.util.SecurityUtil> mocked =
                mockStatic(nuri.business.security.util.SecurityUtil.class);
        mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                .thenReturn(Optional.ofNullable(loginId));
        mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(admin);
        return mocked;
    }

    private OnlinePollManage openPoll() {
        return OnlinePollManage.builder().pollSn(1L).pollNm("Poll 1").build();
    }

    /**
     * 기간 판정 기준일('yyyyMMdd', Asia/Seoul).
     *
     * <p>build.gradle 은 CI 패리티를 위해 테스트 JVM 을 <b>UTC</b> 로 고정한다. 반면 이 도메인의
     * 기간 판정은 설문(SurveyResultService)과 같은 Asia/Seoul 이다 — 테스트가 JVM 기본 시간대로
     * 기준일을 만들면 00:00~09:00 KST 구간에서만 하루가 어긋나 붉어지는 시한폭탄이 된다.
     */
    private static String seoulToday(int plusDays) {
        return java.time.LocalDate.now(java.time.ZoneId.of("Asia/Seoul")).plusDays(plusDays)
                .format(java.time.format.DateTimeFormatter.BASIC_ISO_DATE);
    }

    @Test
    @DisplayName("설문 상세 조회 - 진행 중 미투표 일반 사용자에게는 득표수를 null 로 숨기고 hasVoted는 false")
    void getPoll_HidesVoteCountsForUnvotedUser() {
        OnlinePollManage entity = openPoll();
        given(pollManageRepository.findById(1L)).willReturn(Optional.of(entity));

        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollManage(entity).pollArtclNm("Item 1").build();
        given(pollItemRepository.findByPollManagePollSn(1L)).willReturn(List.of(item));
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);

        try (var ignored = mockSecurity("user1", false)) {
            OnlinePollManageDto result = onlinePollService.getPoll(1L);

            assertThat(result.getPollSn()).isEqualTo(1L);
            assertThat(result.getHasVoted()).isFalse();
            assertThat(result.getPollArticles().get(0).getPollIemCo()).isNull();
        }
    }

    @Test
    @DisplayName("설문 상세 조회 - 이미 투표한 사용자에게는 실제 득표수를 보여 준다")
    void getPoll_ShowsVoteCountsForVotedUser() {
        OnlinePollManage entity = openPoll();
        given(pollManageRepository.findById(1L)).willReturn(Optional.of(entity));

        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollManage(entity).pollArtclNm("Item 1").build();
        given(pollItemRepository.findByPollManagePollSn(1L)).willReturn(List.of(item));
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(1L);

        try (var ignored = mockSecurity("user1", false)) {
            OnlinePollManageDto result = onlinePollService.getPoll(1L);

            assertThat(result.getHasVoted()).isTrue();
            assertThat(result.getPollArticles().get(0).getPollIemCo()).isEqualTo(42L);
        }
    }

    @Test
    @DisplayName("설문 상세 조회 - 관리자는 미투표여도 득표수를 보고, hasVoted 는 사실대로 false 다")
    void getPoll_ShowsVoteCountsForAdmin() {
        OnlinePollManage entity = openPoll();
        given(pollManageRepository.findById(1L)).willReturn(Optional.of(entity));

        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollManage(entity).pollArtclNm("Item 1").build();
        given(pollItemRepository.findByPollManagePollSn(1L)).willReturn(List.of(item));
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "admin1")).willReturn(0L);

        try (var ignored = mockSecurity("admin1", true)) {
            OnlinePollManageDto result = onlinePollService.getPoll(1L);

            assertThat(result.getHasVoted()).isFalse();
            assertThat(result.getPollArticles().get(0).getPollIemCo()).isEqualTo(42L);
        }
    }

    @Test
    @DisplayName("설문 상세 조회 - 종료된 투표는 미참여자에게도 결과를 공개한다")
    void getPoll_ShowsVoteCountsAfterPollEnded() {
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L).pollNm("Poll 1").pollBgngYmd("20200101").pollEndYmd("20200102").build();
        given(pollManageRepository.findById(1L)).willReturn(Optional.of(entity));

        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollManage(entity).pollArtclNm("Item 1").build();
        given(pollItemRepository.findByPollManagePollSn(1L)).willReturn(List.of(item));
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);

        try (var ignored = mockSecurity("user1", false)) {
            OnlinePollManageDto result = onlinePollService.getPoll(1L);

            assertThat(result.getPollArticles().get(0).getPollIemCo()).isEqualTo(42L);
        }
    }

    @Test
    @DisplayName("🔒 항목 목록 조회 - 투표 화면이 실제로 쓰는 경로에도 같은 은닉이 걸린다")
    void getPollItemList_HidesVoteCountsForUnvotedUser() {
        OnlinePollManage entity = openPoll();
        given(pollManageRepository.findById(1L)).willReturn(Optional.of(entity));

        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollManage(entity).pollArtclNm("Item 1").build();
        given(pollItemRepository.findByPollManagePollSn(1L)).willReturn(List.of(item));
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));

        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);
        try (var ignored = mockSecurity("user1", false)) {
            assertThat(onlinePollService.getPollItemList(1L).get(0).getPollIemCo()).isNull();
        }

        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(1L);
        try (var ignored = mockSecurity("user1", false)) {
            assertThat(onlinePollService.getPollItemList(1L).get(0).getPollIemCo()).isEqualTo(42L);
        }
    }

    @Test
    @DisplayName("설문 목록 조회 - 진행 중 미투표 일반 사용자에게는 목록 내 항목 득표수를 null 로 숨긴다")
    void getPollList_HidesVoteCountsForUnvotedUser() {
        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollArtclNm("Item 1").build();
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L).pollNm("Poll 1").pollArticles(List.of(item)).build();
        Page<OnlinePollManage> page = new org.springframework.data.domain.PageImpl<>(List.of(entity));
        given(pollManageRepository.findAll(any(Pageable.class))).willReturn(page);
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));
        given(pollResultRepository.findVotedPollSnsByLoginId(List.of(1L), "user1")).willReturn(List.of());

        try (var ignored = mockSecurity("user1", false)) {
            Page<OnlinePollManageDto> result = onlinePollService.getPollList("", null, Pageable.unpaged());

            assertThat(result.getContent()).hasSize(1);
            OnlinePollManageDto pollDto = result.getContent().get(0);
            assertThat(pollDto.getHasVoted()).isFalse();
            assertThat(pollDto.getPollArticles().get(0).getPollIemCo()).isNull();
        }
    }

    @Test
    @DisplayName("설문 목록 조회 - 관리자에게도 hasVoted 는 사실대로 채우고 득표수는 숨기지 않는다")
    void getPollList_KeepsHasVotedTruthfulForAdmin() {
        OnlinePollArticle item = OnlinePollArticle.builder().pollArtclSn(11L).pollArtclNm("Item 1").build();
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L).pollNm("Poll 1").pollArticles(List.of(item)).build();
        given(pollManageRepository.findAll(any(Pageable.class)))
                .willReturn(new org.springframework.data.domain.PageImpl<>(List.of(entity)));
        given(pollResultRepository.countByPollArtclSnIn(List.of(11L))).willReturn(List.<Object[]>of(new Object[]{11L, 42L}));
        given(pollResultRepository.findVotedPollSnsByLoginId(List.of(1L), "admin1")).willReturn(List.of(1L));

        try (var ignored = mockSecurity("admin1", true)) {
            OnlinePollManageDto pollDto = onlinePollService.getPollList("", null, Pageable.unpaged()).getContent().get(0);

            assertThat(pollDto.getHasVoted()).isTrue();
            assertThat(pollDto.getPollArticles().get(0).getPollIemCo()).isEqualTo(42L);
        }
    }

    @Test
    @DisplayName("설문 상세 조회 - 실패")
    void getPoll_Fail() {
        given(pollManageRepository.findById(99L)).willReturn(Optional.empty());
        assertThrows(BusinessException.class, () -> onlinePollService.getPoll(99L));
    }

    @Test
    @DisplayName("설문 등록 - 성공 (모든 조건 및 길이 초과)")
    void insertPoll() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_CREATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.getCurrentLoginId()).thenReturn(Optional.of("VeryLongUserIdExceeding20Chars"));

            OnlinePollArticleDto itemDto = OnlinePollArticleDto.builder()
                    .pollArtclNm("A".repeat(150)) // Exceed 100 chars
                    .build();
            
            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollNm("P".repeat(150)) // Exceed 100 chars
                    .pollKndCd("K".repeat(20)) // Exceed 12 chars
                    .pollBgngYmd("2024-01-01") // validate normalizeDate with '-'
                    .pollEndYmd("2024.12.31")  // validate normalizeDate with '.'
                    .pollDsuseYn(null)         // fallback to "N"
                    .pollAtmcDsuseYn(null)     // fallback to "N"
                    .pollArticles(List.of(itemDto))
                    .build();

            onlinePollService.insertPoll(dto);

            verify(pollManageRepository, times(1)).save(any(OnlinePollManage.class));
        }
    }

    @Test
    @DisplayName("설문 등록 - 실패 (시작일 > 종료일)")
    void insertPoll_Fail_InvalidDates() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_CREATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollNm("New Poll")
                    .pollBgngYmd("2024-12-31")
                    .pollEndYmd("2024-01-01")
                    .build();

            assertThat(assertThrows(BusinessException.class, () -> onlinePollService.insertPoll(dto))
                    .getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    @Test
    @DisplayName("설문 등록 - 실패 (권한 없음)")
    void insertPoll_Fail_NoAdmin() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_CREATE")).thenReturn(false);
            OnlinePollManageDto dto = OnlinePollManageDto.builder().build();

            assertThat(assertThrows(BusinessException.class, () -> onlinePollService.insertPoll(dto))
                    .getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED);
        }
    }

    @Test
    void updatePollMatchesRetainedItemsByIdWhenTheRequestOrderChanges() {
        OnlinePollManage poll = editablePoll();
        OnlinePollArticle first = poll.getPollArticles().get(0);
        OnlinePollArticle second = poll.getPollArticles().get(1);

        onlinePollService.updatePoll(pollUpdate(List.of(
                pollItem(12L, "둘째"), pollItem(11L, "첫째"), pollItem(null, "추가"))));

        assertThat(first.getPollArtclNm()).isEqualTo("첫째");
        assertThat(second.getPollArtclNm()).isEqualTo("둘째");
        assertThat(poll.getPollArticles()).containsExactly(first, second, poll.getPollArticles().get(2));
        assertThat(poll.getPollArticles().get(2).getPollArtclSn()).isNull();
        assertThat(poll.getPollArticles().get(2).getPollManage()).isSameAs(poll);
        org.mockito.Mockito.verify(pollResultRepository).existsByPollSn(1L);
    }

    @Test
    void updatePollRejectsDeletingOrRenamingTheVotedItemRegardlessOfItsPosition() {
        OnlinePollManage poll = editablePoll();
        given(pollResultRepository.existsByPollSn(1L)).willReturn(true);

        for (List<OnlinePollArticleDto> incoming : List.of(
                List.of(pollItem(12L, "둘째")),
                List.of(pollItem(12L, "둘째"), pollItem(11L, "다른 의미")))) {
            assertThatThrownBy(() -> onlinePollService.updatePoll(pollUpdate(incoming)))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
            assertThat(poll.getPollArticles()).extracting(OnlinePollArticle::getPollArtclSn).containsExactly(11L, 12L);
            assertThat(poll.getPollArticles()).extracting(OnlinePollArticle::getPollArtclNm).containsExactly("첫째", "둘째");
        }
    }

    @Test
    void firstResponseFreezesEvenUnselectedItemsAndAdditions() {
        OnlinePollManage poll = editablePoll();
        given(pollResultRepository.existsByPollSn(1L)).willReturn(true);
        for (List<OnlinePollArticleDto> incoming : List.of(
                List.of(pollItem(11L, "첫째"), pollItem(12L, "변경")),
                List.of(pollItem(11L, "첫째")),
                List.of(pollItem(11L, "첫째"), pollItem(12L, "둘째"), pollItem(null, "추가")))) {
            assertThatThrownBy(() -> onlinePollService.updatePoll(pollUpdate(incoming)))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
            assertThat(poll.getPollArticles()).extracting(OnlinePollArticle::getPollArtclNm).containsExactly("첫째", "둘째");
        }
        onlinePollService.updatePoll(pollUpdate(List.of(pollItem(11L, "첫째"), pollItem(12L, "둘째"))));
        assertThat(poll.getPollNm()).isEqualTo("투표 수정");
    }

    @Test
    void updatePollRejectsDuplicateForeignAndMissingExistingItemIdentities() {
        OnlinePollManage poll = editablePoll();
        OnlinePollArticleDto foreignParent = pollItem(11L, "첫째");
        foreignParent.setPollSn(99L);
        for (List<OnlinePollArticleDto> incoming : List.of(
                List.of(pollItem(11L, "첫째"), pollItem(11L, "중복")),
                List.of(pollItem(99L, "다른 투표")),
                List.of(foreignParent), List.of(pollItem(null, "순서만 전달")))) {
            assertThatThrownBy(() -> onlinePollService.updatePoll(pollUpdate(incoming)))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
            assertThat(poll.getPollArticles()).extracting(OnlinePollArticle::getPollArtclNm).containsExactly("첫째", "둘째");
        }
        org.mockito.Mockito.verifyNoInteractions(pollResultRepository);
    }

    private OnlinePollManage editablePoll() {
        authenticatePermissions(List.of("POLL_READ", "POLL_READ_ALL", "POLL_UPDATE"));
        OnlinePollManage poll = OnlinePollManage.builder().pollSn(1L).pollNm("투표")
                .pollArticles(new ArrayList<>(List.of(
                        OnlinePollArticle.builder().pollArtclSn(11L).pollArtclNm("첫째").build(),
                        OnlinePollArticle.builder().pollArtclSn(12L).pollArtclNm("둘째").build())))
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(poll, "version", 0);
        given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(poll));
        return poll;
    }

    private static OnlinePollArticleDto pollItem(Long id, String name) {
        return OnlinePollArticleDto.builder().pollArtclSn(id).pollArtclNm(name).build();
    }

    private static OnlinePollManageDto pollUpdate(List<OnlinePollArticleDto> items) {
        return OnlinePollManageDto.builder().pollSn(1L).pollNm("투표 수정")
                .pollBgngYmd("20000101").pollEndYmd("29991231").pollArticles(items).version(0).build();
    }

    @Test
    @DisplayName("설문 수정 - 버전 누락(400)·낡은 버전(409)은 거부한다")
    void updatePoll_RejectsMissingOrStaleVersion() {
        OnlinePollManage poll = editablePoll();
        org.springframework.test.util.ReflectionTestUtils.setField(poll, "version", 3);

        assertThatThrownBy(() -> onlinePollService.updatePoll(
                OnlinePollManageDto.builder().pollSn(1L).pollNm("NoVer")
                        .pollBgngYmd("20240101").pollEndYmd("20241231").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThatThrownBy(() -> onlinePollService.updatePoll(
                OnlinePollManageDto.builder().pollSn(1L).pollNm("Stale").version(2)
                        .pollBgngYmd("20240101").pollEndYmd("20241231").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(poll.getPollNm()).isEqualTo("투표");
    }

    @Test
    @DisplayName("설문 수정 - 성공 (모든 조건 및 길이 초과)")
    void updatePoll_Success() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.getCurrentLoginId()).thenReturn(Optional.of("VeryLongUserIdExceeding20Chars"));

            OnlinePollManage entity = OnlinePollManage.builder()
                    .pollSn(1L)
                    .pollNm("Old")
                    .pollArticles(new ArrayList<>())
                    .build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("P".repeat(150))
                    .pollKndCd("K".repeat(20))
                    .pollBgngYmd("2024/01/01")
                    .pollEndYmd("2024/12/31")
                    .pollArticles(List.of(OnlinePollArticleDto.builder().pollArtclNm("New Item").build()))
                    .version(0)
                    .build();

            onlinePollService.updatePoll(dto);

            assertThat(entity.getPollNm()).isEqualTo("P".repeat(100));
            assertThat(entity.getPollArticles()).hasSize(1);
        }
    }

    @Test
    @DisplayName("설문 수정 - 기존 항목은 PK(pollArtclSn)를 유지한 채 제자리 갱신하고, 투표 결과가 있는 항목 삭제는 409로 거부한다")
    void updatePoll_UpdatesArticlesInPlaceAndRejectsDeletingVotedArticle() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("admin"));

            OnlinePollArticle first = OnlinePollArticle.builder().pollArtclSn(11L).pollArtclNm("기존 1").build();
            OnlinePollArticle second = OnlinePollArticle.builder().pollArtclSn(12L).pollArtclNm("기존 2").build();
            OnlinePollManage entity = OnlinePollManage.builder()
                    .pollSn(1L)
                    .pollNm("투표")
                    .pollArticles(new ArrayList<>(List.of(first, second)))
                    .build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            // 1) 같은 개수로 수정 시 기존 엔티티(PK 11, 12)가 유지된 채 이름만 갱신된다
            OnlinePollManageDto inPlaceDto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("투표 수정")
                    .pollBgngYmd("20260101")
                    .pollEndYmd("20261231")
                    .pollArticles(List.of(
                            OnlinePollArticleDto.builder().pollArtclSn(11L).pollArtclNm("변경 1").build(),
                            OnlinePollArticleDto.builder().pollArtclSn(12L).pollArtclNm("변경 2").build()))
                    .version(0)
                    .build();
            onlinePollService.updatePoll(inPlaceDto);
            assertThat(entity.getPollArticles()).hasSize(2);
            assertThat(entity.getPollArticles().get(0).getPollArtclSn()).isEqualTo(11L);
            assertThat(entity.getPollArticles().get(0).getPollArtclNm()).isEqualTo("변경 1");
            assertThat(entity.getPollArticles().get(1).getPollArtclSn()).isEqualTo(12L);
            assertThat(entity.getPollArticles().get(1).getPollArtclNm()).isEqualTo("변경 2");

            // 2) 이미 득표가 있는 2번 항목(12L)을 줄이려 하면 RESOURCE_IN_USE 로 거부한다
            given(pollResultRepository.existsByPollSn(1L)).willReturn(true);
            OnlinePollManageDto shrinkDto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("투표 수정")
                    .pollBgngYmd("20260101")
                    .pollEndYmd("20261231")
                    .pollArticles(List.of(OnlinePollArticleDto.builder().pollArtclSn(11L).pollArtclNm("변경 1").build()))
                    .version(0)
                    .build();
            assertThatThrownBy(() -> onlinePollService.updatePoll(shrinkDto))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
            assertThat(entity.getPollArticles()).hasSize(2);
        }
    }

    /*
     * GAP-POLL-001 — 자동폐기 여부는 이 필드를 묻는 화면이 하나도 없어 요청에 언제나 빠져 있다.
     * update 가 전체 치환이므로 그대로 넘기면 저장할 때마다 NULL 이 되는데, 컬럼이 NULL 을 받고
     * CHECK(IN ('Y','N')) 도 NULL 은 통과시켜 아무것도 실패하지 않는다 — 조용한 소실이다.
     *
     * 두 방향을 함께 고정한다. 유지만 검사하면 "항상 기존 값을 쓴다" 는 구현도 통과하고,
     * 변경만 검사하면 종전의 NULL 소실이 그대로 통과한다.
     */
    @Test
    @DisplayName("설문 수정 - 요청에 자동폐기 여부가 없으면 기존 값을 유지한다")
    void updatePoll_KeepsAutoDisposeWhenAbsent() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.getCurrentLoginId()).thenReturn(Optional.of("admin"));

            OnlinePollManage entity = OnlinePollManage.builder()
                    .pollSn(1L)
                    .pollNm("자동폐기 설정된 설문")
                    .pollAtmcDsuseYn("Y")
                    .pollArticles(new ArrayList<>())
                    .build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            // 화면이 보내는 실제 모양 — 제목만 고치고 자동폐기 여부는 싣지 않는다.
            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("제목만 고친 설문")
                    .pollBgngYmd("20240101")
                    .pollEndYmd("20241231")
                    .version(0)
                    .build();

            onlinePollService.updatePoll(dto);

            assertThat(entity.getPollNm()).isEqualTo("제목만 고친 설문");
            assertThat(entity.getPollAtmcDsuseYn()).isEqualTo("Y");
        }
    }

    @Test
    @DisplayName("설문 수정 - 자동폐기 여부를 명시하면 그 값으로 바뀐다")
    void updatePoll_AppliesExplicitAutoDispose() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.getCurrentLoginId()).thenReturn(Optional.of("admin"));

            OnlinePollManage entity = OnlinePollManage.builder()
                    .pollSn(1L)
                    .pollNm("자동폐기 설정된 설문")
                    .pollAtmcDsuseYn("Y")
                    .pollArticles(new ArrayList<>())
                    .build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("자동폐기 설정된 설문")
                    .pollBgngYmd("20240101")
                    .pollEndYmd("20241231")
                    .pollAtmcDsuseYn("N")
                    .version(0)
                    .build();

            onlinePollService.updatePoll(dto);

            assertThat(entity.getPollAtmcDsuseYn()).isEqualTo("N");
        }
    }

    @Test
    @DisplayName("설문 수정 - 성공 (Articles null)")
    void updatePoll_Success_NullArticles() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);

            OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).pollNm("Old").build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("New")
                    .pollBgngYmd("20240101").pollEndYmd("20241231")
                    .pollArticles(null)
                    .version(0)
                    .build();

            onlinePollService.updatePoll(dto);

            assertThat(entity.getPollNm()).isEqualTo("New");
        }
    }

    @Test
    @DisplayName("설문 수정 - 실패 (데이터 없음)")
    void updatePoll_Fail() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            given(pollManageRepository.findByIdForUpdate(99L)).willReturn(Optional.empty());
            OnlinePollManageDto dto = OnlinePollManageDto.builder().pollSn(99L)
                    .pollBgngYmd("20240101").pollEndYmd("20241231").build();
            assertThat(assertThrows(BusinessException.class, () -> onlinePollService.updatePoll(dto))
                    .getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }
    
    @Test
    @DisplayName("설문 수정 - 실패 (권한 없음)")
    void updatePoll_Fail_NoAdmin() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(false);
            OnlinePollManageDto dto = OnlinePollManageDto.builder().build();

            assertThat(assertThrows(BusinessException.class, () -> onlinePollService.updatePoll(dto))
                    .getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED);
        }
    }

    @Test
    @DisplayName("설문 삭제 - 성공")
    void deletePoll() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_DELETE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            OnlinePollManage poll = OnlinePollManage.builder().pollSn(1L).build();
            org.springframework.test.util.ReflectionTestUtils.setField(poll, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(poll));
            onlinePollService.deletePoll(1L, 0);
            var order = org.mockito.Mockito.inOrder(pollManageRepository, pollResultRepository);
            order.verify(pollManageRepository).findByIdForUpdate(1L);
            order.verify(pollResultRepository).deleteByPollSn(1L);
            order.verify(pollManageRepository).deleteById(1L);
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @org.junit.jupiter.params.provider.ValueSource(ints = 1)
    @DisplayName("투표 삭제 - 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않는다")
    void deletePoll_rejectsMissingOrStaleVersion(Integer read) {
        authenticatePermissions(List.of("POLL_DELETE", "POLL_READ", "POLL_READ_ALL"));
        OnlinePollManage poll = OnlinePollManage.builder().pollSn(1L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(poll, "version", 0);
        given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(poll));

        assertThatThrownBy(() -> onlinePollService.deletePoll(1L, read))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? CommonErrorCode.INVALID_INPUT_VALUE : CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(pollManageRepository, org.mockito.Mockito.never()).deleteById(any());
        org.mockito.Mockito.verifyNoInteractions(pollResultRepository);
    }

    @Test
    void deletingAnAbsentPollRemainsAnIdempotentNoOp() {
        authenticatePermissions(List.of("POLL_DELETE", "POLL_READ", "POLL_READ_ALL"));
        given(pollManageRepository.findByIdForUpdate(99L)).willReturn(Optional.empty());

        onlinePollService.deletePoll(99L, 0);

        verify(pollManageRepository).findByIdForUpdate(99L);
        org.mockito.Mockito.verifyNoMoreInteractions(pollManageRepository);
        org.mockito.Mockito.verifyNoInteractions(pollResultRepository);
    }
    
    @Test
    @DisplayName("설문 삭제 - 실패 (권한 없음)")
    void deletePoll_Fail_NoAdmin() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_DELETE")).thenReturn(false);
            
            assertThat(assertThrows(BusinessException.class, () -> onlinePollService.deletePoll(1L, 0))
                    .getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED);
        }
    }

    @Test
    void voteRejectsAnOlderBallotEvenWhenTheSelectedIdStillExists() {
        OnlinePollManage poll = OnlinePollManage.builder().pollSn(1L).pollDsuseYn("N")
                .pollBgngYmd(seoulToday(0)).pollEndYmd(seoulToday(0)).build();
        org.springframework.test.util.ReflectionTestUtils.setField(poll, "version", 4);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(poll));
        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 3))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        org.mockito.Mockito.verifyNoInteractions(pollResultRepository);
    }

    @Test
    @DisplayName("설문 투표 - 성공")
    void vote_Success() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);

        onlinePollService.vote(1L, 11L, "user1", 0);

        // 저장 엔티티의 poll_sn/poll_artcl_sn 이 입력과 정확히 일치(필드 스왑 뮤턴트 킬).
        ArgumentCaptor<OnlinePollResult> captor = ArgumentCaptor.forClass(OnlinePollResult.class);
        verify(pollResultRepository, times(1)).saveAndFlush(captor.capture());
        assertThat(captor.getValue().getPollSn()).isEqualTo(1L);
        assertThat(captor.getValue().getPollArtclSn()).isEqualTo(11L);
        // 투표는 공유 잠금만 잡는다 — 배타 잠금이면 같은 투표의 투표자끼리 줄을 선다.
        verify(pollManageRepository, org.mockito.Mockito.never()).findByIdForUpdate(any());
    }

    @Test
    @DisplayName("설문 투표 - 실패 (선택 항목이 다른 설문 소속)")
    void vote_Fail_ArticleBelongsToDifferentPoll() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollItemRepository.existsByPollArtclSnAndPollManagePollSn(22L, 1L)).willReturn(false);

        assertThatThrownBy(() -> onlinePollService.vote(1L, 22L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("투표 항목을 찾을 수 없습니다");
        verify(pollResultRepository, times(0)).saveAndFlush(any(OnlinePollResult.class));
    }

    @Test
    @DisplayName("설문 투표 - 성공 (긴 유저 ID → frst_rgtr_id 20자 절단)")
    void vote_Success_LongUserId() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "VeryLongUserIdExceeding20Chars")).willReturn(0L);

        onlinePollService.vote(1L, 11L, "VeryLongUserIdExceeding20Chars", 0);

        // frst_rgtr_id 컬럼 길이(20) 초과분은 절단되어야 한다(절단 로직·경계 20 뮤턴트 킬).
        ArgumentCaptor<OnlinePollResult> captor = ArgumentCaptor.forClass(OnlinePollResult.class);
        verify(pollResultRepository, times(1)).saveAndFlush(captor.capture());
        assertThat(captor.getValue().getFrstRgtrId()).hasSize(20);
        assertThat(captor.getValue().getFrstRgtrId()).isEqualTo("VeryLongUserIdExceed");
    }

    @Test
    @DisplayName("설문 투표 - 실패 (중지됨)")
    void vote_Fail_Disabled() {
        OnlinePollManage entity = OnlinePollManage.builder().pollSn(1L).pollDsuseYn("Y").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        // [DIP V7] 참여 화면의 오류는 '투표' 로 말한다 — '설문' 은 문항형 설문조사의 이름이다.
        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasMessage("종료되었거나 폐기된 투표입니다.");
    }

    @Test
    @DisplayName("손상된 투표 기간은 문자열 순서상 진행 중이어도 참여할 수 없다")
    void voteRejectsMalformedPeriod() {
        for (String start : List.of("2000-01-", "20010229")) {
            OnlinePollManage poll = OnlinePollManage.builder().pollSn(1L).pollDsuseYn("N")
                    .pollBgngYmd(start).pollEndYmd(seoulToday(1)).build();
            org.springframework.test.util.ReflectionTestUtils.setField(poll, "version", 0);
            given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(poll));
            assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                    .isInstanceOfSatisfying(BusinessException.class, e ->
                            assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
        }
        org.mockito.Mockito.verifyNoInteractions(pollResultRepository);
    }

    @Test
    @DisplayName("설문 투표 - 실패 (기간 전)")
    void vote_Fail_BeforeStart() {
        String tomorrow = seoulToday(1);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(tomorrow)
                .pollEndYmd(tomorrow)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasMessage("투표 시작 전입니다.");
    }

    @Test
    @DisplayName("설문 투표 - 실패 (기간 후)")
    void vote_Fail_AfterEnd() {
        String yesterday = seoulToday(-1);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(yesterday)
                .pollEndYmd(yesterday)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasMessage("이미 종료된 투표입니다.");
    }

    @Test
    @DisplayName("설문 투표 - 실패 (중복 투표)")
    void vote_Fail_Duplicate() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(1L);

        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", PollErrorCode.ALREADY_VOTED)
                .hasMessage("이미 참여한 투표입니다.");
    }

    @Test
    @DisplayName("설문 투표 - 실패 (경합: pre-check 통과 후 유니크 제약 위반 → 이미 참여)")
    void vote_Fail_ConcurrentDuplicate_ConstraintViolation() {
        // 동시 요청 경합(TOCTOU): pre-check 는 0(통과)이지만 saveAndFlush 에서 (poll_sn, frst_rgtr_id)
        // 유니크 제약(V2_4)이 두 번째 INSERT 를 거부한다. 서비스는 이를 멱등하게 "이미 참여"로 변환해야 한다.
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);
        given(pollResultRepository.saveAndFlush(any(OnlinePollResult.class)))
                .willThrow(new DataIntegrityViolationException("duplicate key value violates unique constraint \"uk_tb_onln_poll_rslt_poll_voter\""));

        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", PollErrorCode.ALREADY_VOTED)
                .hasMessageContaining("이미 참여");
    }

    @Test
    @DisplayName("설문 투표 - 제약 이름을 대문자로 돌려주는 DB 의 이중투표 오류도 '이미 참여'로 안내한다")
    void vote_UppercaseConstraintName_ThrowsAlreadyVoted() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);
        given(pollResultRepository.saveAndFlush(any(OnlinePollResult.class)))
                .willThrow(new DataIntegrityViolationException("ORA-00001: unique constraint (APP.UK_TB_ONLN_POLL_RSLT_POLL_VOTER) violated"));

        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", PollErrorCode.ALREADY_VOTED)
                .hasMessageContaining("이미 참여");
    }

    @Test
    @DisplayName("설문 투표 - 무결성 오류지만 이중투표 제약이 아니면 '이미 참여'로 오분류하지 않고 그대로 전파")
    void vote_NonDuplicateIntegrityError_Propagates() {
        // 이중투표 유니크 제약(uk_tb_onln_poll_rslt_poll_voter) 이외의 무결성 오류(예: value too long)는
        // "이미 참여" 로 은폐되면 안 된다 → 원 예외가 그대로 전파되어야 한다(catch 한정 뮤턴트 킬).
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);
        given(pollResultRepository.saveAndFlush(any(OnlinePollResult.class)))
                .willThrow(new DataIntegrityViolationException("ERROR: value too long for type character varying(20)"));

        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("설문 등록 - 빈 문자열에 대한 fallback 검증 및 빈항목 무시")
    void insertPoll_EmptyStringsFallback() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_CREATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.getCurrentLoginId()).thenReturn(Optional.of("user"));

            // 비정상적이거나 빈 값을 넣었을 때 분기를 탄다
            OnlinePollArticleDto emptyItem = OnlinePollArticleDto.builder().pollArtclNm("").build();
            OnlinePollArticleDto normalItem = OnlinePollArticleDto.builder().pollArtclNm("Valid").build();

            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollNm("P")
                    .pollKndCd("")
                    .pollBgngYmd("20240101")
                    .pollEndYmd("20241231")
                    .pollDsuseYn("")
                    .pollAtmcDsuseYn("  ")
                    .pollArticles(List.of(emptyItem, normalItem))
                    .build();

            onlinePollService.insertPoll(dto);

            // save 호출 검증
            verify(pollManageRepository, times(1)).save(any(OnlinePollManage.class));
        }
    }

    @Test
    @DisplayName("설문 수정 - 기존 항목과 새 항목 병합")
    void updatePoll_MergeArticles() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.getCurrentLoginId()).thenReturn(Optional.of("user"));

            OnlinePollArticle oldItem1 = OnlinePollArticle.builder().pollArtclSn(11L).pollArtclNm("Old1").build();
            OnlinePollArticle oldItem2 = OnlinePollArticle.builder().pollArtclSn(12L).pollArtclNm("Old2").build();
            List<OnlinePollArticle> existingArticles = new ArrayList<>(List.of(oldItem1, oldItem2));
            
            OnlinePollManage entity = OnlinePollManage.builder()
                    .pollSn(1L)
                    .pollNm("Old")
                    .pollArticles(existingArticles)
                    .build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
                    
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            // I1은 유지, I2는 삭제(전달안됨), I3은 신규
            OnlinePollArticleDto keepItem = OnlinePollArticleDto.builder().pollArtclSn(11L).pollArtclNm("Updated1").build();
            OnlinePollArticleDto newItem = OnlinePollArticleDto.builder().pollArtclNm("New3").build();
            OnlinePollArticleDto emptyItem = OnlinePollArticleDto.builder().pollArtclNm("").build();

            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("New")
                    .pollBgngYmd("20240101").pollEndYmd("20241231")
                    .pollDsuseYn("")
                    .pollAtmcDsuseYn(" ")
                    .pollArticles(List.of(keepItem, newItem, emptyItem))
                    .version(0)
                    .build();

            onlinePollService.updatePoll(dto);

            // updatePoll 은 clear-and-recreate: 기존 항목(I1/I2)을 전량 clear 후 dto 3항목을 신규 ID로 재생성한다
            // (I1 '보존'이 아니라 재생성이므로 크기·순서·이름으로 검증). 빈 이름 항목도 스킵 없이 재생성됨.
            assertThat(entity.getPollArticles()).hasSize(3);
            assertThat(entity.getPollArticles())
                    .extracting(art -> art.getPollArtclNm())
                    .containsExactly("Updated1", "New3", "");
        }
    }

    @Test
    @DisplayName("vote - 사용자 ID가 없는 경우 익명 ID 생성")
    void vote_Anonymous() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        
        // user 파라미터가 null일 때 NullPointerException 이 발생하는 분기 (saveAndFlush 이전에 터짐)
        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, null, 0))
                .isInstanceOf(NullPointerException.class);

        // userId가 빈 문자열이면 예외 없이 저장이 시도된다 — 거동을 pin(무어서션 swallow 제거).
        onlinePollService.vote(1L, 11L, "", 0);
        verify(pollResultRepository, times(1)).saveAndFlush(any(OnlinePollResult.class));
    }
    
    @Test
    @DisplayName("투표 기간이 없으면 등록하지 않는다")
    void insertPoll_DatesNull() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_CREATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            OnlinePollManageDto dto = OnlinePollManageDto.builder()
                    .pollNm("New Poll")
                    .pollBgngYmd(null)
                    .pollEndYmd(null)
                    .build();

            assertThatThrownBy(() -> onlinePollService.insertPoll(dto)).isInstanceOf(BusinessException.class);
            org.mockito.Mockito.verifyNoInteractions(pollManageRepository);
        }
    }

    @Test
    @DisplayName("설문 등록 - 설문종류코드(pollKndCd)가 null 또는 짧은 경우")
    void insertPoll_PollKndCd_NullOrShort() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_CREATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);
            
            // Null case
            OnlinePollManageDto dto1 = OnlinePollManageDto.builder()
                    .pollNm("P1")
                    .pollBgngYmd("20240101").pollEndYmd("20241231")
                    .pollKndCd(null)
                    .build();
            onlinePollService.insertPoll(dto1);

            // Short case
            OnlinePollManageDto dto2 = OnlinePollManageDto.builder()
                    .pollNm("P2")
                    .pollBgngYmd("20240101").pollEndYmd("20241231")
                    .pollKndCd("SHORT")
                    .build();
            onlinePollService.insertPoll(dto2);

            verify(pollManageRepository, times(2)).save(any(OnlinePollManage.class));
        }
    }

    @Test
    @DisplayName("설문 투표 - 오늘과 날짜가 정확히 일치하는 경우")
    void vote_Success_ExactToday() {
        String today = seoulToday(0);
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(today)
                .pollEndYmd(today)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        given(pollResultRepository.countByPollSnAndFrstRegisterId(1L, "user1")).willReturn(0L);

        onlinePollService.vote(1L, 11L, "user1", 0);
        verify(pollResultRepository, times(1)).saveAndFlush(any(OnlinePollResult.class));
    }

    @Test
    @DisplayName("기간이 없는 기존 투표는 참여할 수 없다")
    void voteRejectsMissingDates() {
        OnlinePollManage entity = OnlinePollManage.builder()
                .pollSn(1L)
                .pollDsuseYn("N")
                .pollBgngYmd(null)
                .pollEndYmd(null)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(pollManageRepository.findByIdForShare(1L)).willReturn(Optional.of(entity));
        assertThatThrownBy(() -> onlinePollService.vote(1L, 11L, "user1", 0))
                .isInstanceOfSatisfying(BusinessException.class, e ->
                        assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
        org.mockito.Mockito.verifyNoInteractions(pollResultRepository);
    }

    @Test
    @DisplayName("투표 수정 - pollDsuseYn이 null이면 기존 폐기 상태(Y)를 보존하고 명시적 N은 반영한다")
    void updatePollPreservesDiscardFlagWhenOmitted() {
        try (var mockedSecurity = mockStatic(nuri.business.security.util.SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_UPDATE")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ")).thenReturn(true);
            mockedSecurity.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("POLL_READ_ALL")).thenReturn(true);

            OnlinePollManage entity = OnlinePollManage.builder()
                    .pollSn(1L)
                    .pollNm("폐기 투표")
                    .pollBgngYmd("20260101")
                    .pollEndYmd("20261231")
                    .pollDsuseYn("Y")
                    .pollAtmcDsuseYn("Y")
                    .build();
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
            given(pollManageRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

            onlinePollService.updatePoll(OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("폐기 투표 수정")
                    .pollBgngYmd("20260101")
                    .pollEndYmd("20261231")
                    .pollDsuseYn(null)
                    .pollAtmcDsuseYn(null)
                    .version(0)
                    .build());

            assertThat(entity.getPollDsuseYn()).isEqualTo("Y");
            assertThat(entity.getPollAtmcDsuseYn()).isEqualTo("Y");

            onlinePollService.updatePoll(OnlinePollManageDto.builder()
                    .pollSn(1L)
                    .pollNm("재개방 투표")
                    .pollBgngYmd("20260101")
                    .pollEndYmd("20261231")
                    .pollDsuseYn("N")
                    .pollAtmcDsuseYn("N")
                    .version(0)
                    .build());

            assertThat(entity.getPollDsuseYn()).isEqualTo("N");
            assertThat(entity.getPollAtmcDsuseYn()).isEqualTo("N");
        }
    }

    @Test
    @DisplayName("투표 목록 상태 필터 — 어휘 밖 값은 400이고, 비관리자가 ACTIVE 로 조회해도 미투표 득표수는 null 로 은닉된다 (H3)")
    void getPollList_statusValidationAndMasksVotesForActiveFilter() {
        Pageable pageable = PageRequest.of(0, 10);

        assertThatThrownBy(() -> onlinePollService.getPollList(null, "POLL", "UNKNOWN", pageable))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        authenticatePermissions(List.of("POLL_READ"));
        OnlinePollManage activePoll = OnlinePollManage.builder()
                .pollSn(77L)
                .pollNm("진행 중 투표")
                .pollBgngYmd("20000101")
                .pollEndYmd("29991231")
                .pollKndCd("POLL01")
                .pollDsuseYn("N")
                .pollArticles(List.of(OnlinePollArticle.builder().pollArtclSn(701L).pollArtclNm("찬성").build()))
                .build();
        given(pollManageRepository.findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<OnlinePollManage>>any(),
                eq(NEWEST)))
                .willReturn(new PageImpl<>(List.of(activePoll), NEWEST, 1));
        given(pollResultRepository.countByPollArtclSnIn(List.of(701L)))
                .willReturn(List.<Object[]>of(new Object[]{701L, 5L}));
        given(pollResultRepository.findVotedPollSnsByLoginId(List.of(77L), "poll-editor"))
                .willReturn(List.of());

        Page<OnlinePollManageDto> result = onlinePollService.getPollList("투표", "POLL", "active", pageable);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getHasVoted()).isFalse();
        assertThat(result.getContent().get(0).getPollArticles().get(0).getPollIemCo()).isNull();
        verify(pollManageRepository).findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<OnlinePollManage>>any(),
                eq(NEWEST));
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("투표 목록 상태 Specification — LIKE 와일드카드 이스케이프와 손상 날짜 차단 조건이 Criteria 에 실린다")
    void buildPollSpec_likeEscapeAndValidDateChecks() {
        var cb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Root<OnlinePollManage> root = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.CriteriaQuery<OnlinePollManage> query = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.CriteriaQuery.class);

        OnlinePollService.buildPollSpec("100%_test\\x", "POLL", "ACTIVE", "20261227")
                .toPredicate(root, query, cb);

        verify(cb).like(any(), eq("%100!%!_test\\x%"), eq('!'));
        // 8자리 숫자 검증(1..8) + 월(5,2) + 일(7,2) = 시작일·종료일 각각 10회 between 호출
        verify(cb, times(20)).between(
                org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                any(String.class),
                any(String.class));

        for (String status : List.of("SCHEDULED", "CLOSED", "SUSPENDED")) {
            var branchCb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                    org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.Root<OnlinePollManage> branchRoot = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.CriteriaQuery<OnlinePollManage> branchQuery = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.CriteriaQuery.class);
            assertThat(OnlinePollService.buildPollSpec(null, "SATISFACTION", status, "20261227")
                    .toPredicate(branchRoot, branchQuery, branchCb)).isNotNull();
            if ("SCHEDULED".equals(status)) {
                verify(branchCb).greaterThan(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        eq("20261227"));
            }
            if ("CLOSED".equals(status)) {
                verify(branchCb).lessThan(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        eq("20261227"));
            }
            if ("SUSPENDED".equals(status)) {
                verify(branchCb).equal(branchRoot.get("pollDsuseYn"), "Y");
            }
        }
        // 상태 미지정이어도 LIKE 와일드카드(%, _, \) 검색어는 buildPollSpec 이스케이프 경로를 탄다.
        authenticatePermissions(List.of("POLL_READ", "POLL_READ_ALL"));
        given(pollManageRepository.findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<OnlinePollManage>>any(),
                eq(NEWEST)))
                .willReturn(new PageImpl<>(List.of(), NEWEST, 0));
        assertThat(onlinePollService.getPollList("100%_test", "POLL", null, PageRequest.of(0, 10)).getContent()).isEmpty();
    }
}
