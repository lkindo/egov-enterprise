package nuri.business.service.informalsanction;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.informalsanction.InformalSanction;
import nuri.business.domain.informalsanction.InformalSanctionRepository;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import org.mockito.MockedStatic;
import org.springframework.context.ApplicationEventPublisher;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;
import nuri.business.domain.informalsanction.SanctionStatus;
import nuri.business.security.util.SecurityUtil;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;

@ExtendWith(MockitoExtension.class)
@DisplayName("InformalSanctionService 테스트")
class InformalSanctionServiceTest {

    @Mock
    private InformalSanctionRepository informalSanctionRepository;

    @Mock
    private nuri.business.domain.informalsanction.InformalSanctionDetailRepository detailRepository;

    @Mock
    private nuri.business.domain.informalsanction.InformalSanctionHistoryRepository historyRepository;
    @org.mockito.Mock
    private nuri.business.domain.informalsanction.InformalSanctionProcessRepository processRepository;
    /** [D4] 참조자 저장소 — 없으면 @InjectMocks 가 null 을 넣어 열람·목록 경로가 NPE 로 끝난다. */
    @org.mockito.Mock
    private nuri.business.domain.informalsanction.InformalSanctionReferenceRepository referenceRepository;

    @Mock
    private CommonCodeService commonCodeService;

    @Mock
    private ApplicationEventPublisher eventPublisher;

    @Mock
    private nuri.business.domain.user.repository.UserRepository userRepository;
    @org.mockito.Mock
    private ApprovalRecipients approvalRecipients;

    @org.mockito.Spy
    nuri.business.service.informalsanction.dto.InformalSanctionMapper informalSanctionMapper = new nuri.business.service.informalsanction.dto.InformalSanctionMapperImpl();

    /** [V2_151] 첨부 할당·대리결재·민감 감사 — 없으면 @InjectMocks 가 null 을 넣어 열람·목록·결정 경로가 NPE 로 끝난다. */
    @org.mockito.Mock private nuri.business.domain.user.repository.UserAbsenceRepository userAbsenceRepository;
    @org.mockito.Mock private nuri.business.service.file.AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    @org.mockito.Mock private nuri.business.service.informalsanction.form.ApprovalForms approvalForms;
    @org.mockito.Mock private nuri.business.service.system.user.UserAbsencePeriodService absencePeriods;
    @org.mockito.Mock private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;
    @InjectMocks
    private InformalSanctionService informalSanctionService;

    private void approverStatus(String esntlId, String userSttsCd) {
        given(userRepository.findAllById(any())).willReturn(List.of(nuri.business.domain.user.entity.User.builder()
                .esntlId(esntlId).userId(esntlId).userNm("결재자").pswd("{bcrypt}x").userSttsCd(userSttsCd).build()));
        // 결재선 검증은 결재자의 결재 권한(APPROVAL_APPROVE)도 본다.
        org.mockito.Mockito.lenient().when(userRepository.findActiveEsntlIdsHoldingPermissionAmong(org.mockito.ArgumentMatchers.eq("APPROVAL_APPROVE"), org.mockito.ArgumentMatchers.anyCollection()))
                .thenAnswer(holdersAmong(List.of(esntlId)));
    }

    private MockedStatic<SecurityUtil> securityUtilMock;

    @BeforeEach
    void setUp() {
        // 알림 받는 사람은 기본으로 모두 있는 계정이다 — 지워진 계정은 그 시험에서만 따로 정한다(2026-11-19 결재 알림 필터).
        org.mockito.Mockito.lenient().when(approvalRecipients.existing(org.mockito.ArgumentMatchers.any())).thenAnswer(call ->
                call.<java.util.Collection<String>>getArgument(0).stream().filter(java.util.Objects::nonNull).distinct().sorted().toList());
        securityUtilMock = mockStatic(SecurityUtil.class);
    }

    @AfterEach
    void tearDown() {
        securityUtilMock.close();
    }

    @Test
    @DisplayName("신청 목록 조회 테스트")
    void getInformalSanctionListTest() {
        // Given
        Pageable pageable = PageRequest.of(0, 10);
        InformalSanction sanction = InformalSanction.builder().ifmlAtrzSn(1L)
                .aplcntId("user1").aprvYn("A").build();
        given(informalSanctionRepository.findSubmitted("user1", null, null, null, null, pageable)).willReturn(new PageImpl<>(List.of(sanction)));

        // When
        Page<InformalSanctionDto> result = informalSanctionService.getInformalSanctionList("user1", pageable);

        // Then
        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("상세 조회 테스트 - 성공")
    void getInformalSanction_Success() {
        // Given
        InformalSanction sanction = InformalSanction.builder()
                .ifmlAtrzSn(1L).taskSeCd("C1").aplcntId("user1").aprvrId("boss1").aprvYn("A").build();
        given(informalSanctionRepository.findByIdAndParticipant(1L, "user1"))
                .willReturn(Optional.of(sanction));
        given(commonCodeService.getCodesByGroup("COM075")).willReturn(List.of());

        // When
        InformalSanctionDto result = informalSanctionService.getInformalSanction(1L, "user1");

        // Then
        assertThat(result.getIfmlAtrzSn()).isEqualTo(1L);
    }

    @Test
    @DisplayName("상세 조회 테스트 - 실패")
    void getInformalSanction_NotFound_ThrowsException() {
        // Given
        given(informalSanctionRepository.findByIdAndParticipant(1L, "user1"))
                .willReturn(Optional.empty());

        // When & Then
        assertThatThrownBy(() -> informalSanctionService.getInformalSanction(1L, "user1"))
                .isInstanceOf(BusinessException.class);

        verify(informalSanctionRepository, never()).findById(1L);
    }

    @Test
    @DisplayName("결재 등록 테스트")
    void registerInformalSanctionTest() {
        // Given
        InformalSanctionDto dto = InformalSanctionDto.builder()
                .taskSeCd("C1").aplcntId("user1").aprvrId("boss1")
                .build();
        given(commonCodeService.getCodesByGroup("COM075"))
                .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));
        approverStatus("boss1", "P");
        given(informalSanctionRepository.save(any(InformalSanction.class)))
                .willReturn(InformalSanction.builder().ifmlAtrzSn(1L).build());

        // When
        informalSanctionService.registerInformalSanction(dto);

        // Then
        verify(informalSanctionRepository).save(any(InformalSanction.class));
    }

    /**
     * 결재자는 신청자와 다른, 존재하는 활성 사용자여야 한다. 자기 자신에게 올리면 스스로
     * 승인할 수 있고, 없거나 비활성인 사용자에게 올리면 처리할 사람이 없어 영원히 대기로 남는다.
     */
    @Test
    @DisplayName("신청자 본인을 결재자로 지정한 상신은 거부한다")
    void registerRejectsSelfApproval() {
        InformalSanctionDto dto = InformalSanctionDto.builder().taskSeCd("C1").aplcntId("user1").aprvrId("user1").build();
        given(commonCodeService.getCodesByGroup("COM075"))
                .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));

        assertThatThrownBy(() -> informalSanctionService.registerInformalSanction(dto))
                .isInstanceOf(BusinessException.class).hasMessageContaining("본인에게 결재를 요청할 수 없습니다");
        verify(informalSanctionRepository, never()).save(any(InformalSanction.class));
    }

    @Test
    @DisplayName("없는 사용자를 결재자로 지정한 상신은 식별자를 되돌려 주지 않고 거부한다")
    void registerRejectsMissingApprover() {
        InformalSanctionDto dto = InformalSanctionDto.builder().taskSeCd("C1").aplcntId("user1").aprvrId("boss1").build();
        given(commonCodeService.getCodesByGroup("COM075"))
                .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));
        given(userRepository.findAllById(any())).willReturn(List.of());

        assertThatThrownBy(() -> informalSanctionService.registerInformalSanction(dto))
                .isInstanceOf(BusinessException.class).hasMessageContaining("결재자로 지정할 수 없는 사용자입니다")
                .hasMessageNotContaining("boss1");
        verify(informalSanctionRepository, never()).save(any(InformalSanction.class));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"A", "D"})
    @DisplayName("[DIP B4 P4] 사용 중이 아닌 계정을 결재자로 지정하면 대상자 이름을 밝혀 거부한다")
    void registerRejectsInactiveApproverByName(String status) {
        InformalSanctionDto dto = InformalSanctionDto.builder().taskSeCd("C1").aplcntId("user1").aprvrId("boss1").build();
        given(commonCodeService.getCodesByGroup("COM075"))
                .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));
        given(userRepository.findAllById(any())).willReturn(List.of(nuri.business.domain.user.entity.User.builder()
                .esntlId("boss1").userId("boss1").userNm("김부장").pswd("{bcrypt}x").userSttsCd(status).build()));

        assertThatThrownBy(() -> informalSanctionService.registerInformalSanction(dto))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("사용 중이 아닌 계정은 결재자로 지정할 수 없습니다: 김부장")
                .hasMessageNotContaining("boss1");
        verify(informalSanctionRepository, never()).save(any(InformalSanction.class));
    }

    @Test
    @DisplayName("재상신에서도 자기 결재를 거절하고 이전 내용을 보존한다")
    void resubmitRejectsSelfApprovalWithoutMutation() {
        InformalSanction entity = InformalSanction.builder().ifmlAtrzSn(1L)
                .aplcntId("owner").taskSeCd("C1").reqYmd("20260908").aprvrId("boss").aprvYn("R").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        given(commonCodeService.getCodesByGroup("COM075"))
                .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));
        InformalSanctionDto dto = InformalSanctionDto.builder().ifmlAtrzSn(1L)
                .taskSeCd("C1").reqYmd("20260909").aprvrId("owner").build();

        assertThatThrownBy(() -> informalSanctionService.resubmitInformalSanction(1L, dto, 0, List.of(
                new nuri.business.service.informalsanction.dto.ApprovalStageRequest(
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, List.of("owner")))))
                .isInstanceOf(BusinessException.class).hasMessageContaining("본인에게 결재를 요청할 수 없습니다");
        assertThat(entity.getAprvrId()).isEqualTo("boss");
        assertThat(entity.getReqYmd()).isEqualTo("20260908");
    }

    /**
     * [2026-09-05] 업무 구분은 COM075 에 등록된 코드여야 한다. 등록되지 않은 코드로 저장되면 목록·상세·
     * 알림이 원시 코드를 노출하고, 그룹이 비어 있을 때 임의 값이 들어가면 PD-DB-003 을 우회한다.
     */
    @Test
    @DisplayName("등록되지 않은 업무 구분 코드로는 결재를 만들 수 없다")
    void registerRejectsUnknownTaskType() {
        InformalSanctionDto dto = InformalSanctionDto.builder().taskSeCd("ZZ").aprvrId("boss").build();
        given(commonCodeService.getCodesByGroup("COM075"))
                .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));

        assertThatThrownBy(() -> informalSanctionService.registerInformalSanction(dto))
                .isInstanceOf(BusinessException.class);

        verify(informalSanctionRepository, never()).save(any(InformalSanction.class));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullAndEmptySource
    @org.junit.jupiter.params.provider.ValueSource(strings = {"ZZ", "RETIRED"})
    @DisplayName("재상신도 사용 중 업무 구분만 허용하며 거절 시 이전 내용을 보존한다")
    void resubmitRejectsUnknownTaskTypeWithoutMutation(String taskType) {
        InformalSanction entity = InformalSanction.builder().ifmlAtrzSn(1L)
                .aplcntId("owner").taskSeCd("C1").reqYmd("20260908").aprvrId("boss").aprvYn("R").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        if (taskType != null) {
            given(commonCodeService.getCodesByGroup("COM075"))
                    .willReturn(List.of(new nuri.business.service.code.dto.CommonCodeDto("COM075", "C1", "일반", null, "Y")));
        }
        InformalSanctionDto dto = InformalSanctionDto.builder().ifmlAtrzSn(1L)
                .taskSeCd(taskType).reqYmd("20260909").aprvrId("new-boss").build();

        assertThatThrownBy(() -> informalSanctionService.resubmitInformalSanction(1L, dto, 0, List.of(
                new nuri.business.service.informalsanction.dto.ApprovalStageRequest(
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, List.of("new-boss")))))
                .isInstanceOf(BusinessException.class).extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(entity.getTaskSeCd()).isEqualTo("C1");
        assertThat(entity.getReqYmd()).isEqualTo("20260908");
        assertThat(entity.getAprvrId()).isEqualTo("boss");
        securityUtilMock.verify(() -> SecurityUtil.assertOwnerByEsntlId("owner"));
    }

    @Test
    @DisplayName("결재 승인 처리 테스트")
    void confirmInformalSanctionTest() {
        // Given
        String sanctionerId = "admin";
        InformalSanction sanction = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("user1")
                .aprvrId(sanctionerId)
                .aprvYn(SanctionStatus.REQUESTED.getCode())
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(sanction, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(sanction));
        given(detailRepository.findRevision(1L, java.math.BigDecimal.ONE)).willReturn(List.of(
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, sanctionerId),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true)));
        given(historyRepository.findById(new nuri.business.domain.informalsanction.InformalSanctionHistoryId(
                1L, java.math.BigDecimal.ONE))).willReturn(Optional.of(
                nuri.business.domain.informalsanction.InformalSanctionHistory.create(sanction)));
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of(sanctionerId));

        // When
        informalSanctionService.confirmInformalSanction(1L, SanctionStatus.APPROVED.getCode(), "Reason", 0);

        // Then
        assertThat(sanction.getAprvYn()).isEqualTo(SanctionStatus.APPROVED.getCode());
        verify(eventPublisher, times(1)).publishEvent(any(Object.class));
    }

    @Test
    @DisplayName("[DIP B5 F1] 회수하면 차례가 와 있던 결재자에게만 알린다 — 아직 차례가 오지 않은 결재자는 알 필요가 없다")
    void withdraw_notifiesActiveApproversOnly() {
        InformalSanction sanction = InformalSanction.builder().ifmlAtrzSn(1L).aplcntId("user1").aprvrId("boss1")
                .aprvYn(SanctionStatus.REQUESTED.getCode()).build();
        org.springframework.test.util.ReflectionTestUtils.setField(sanction, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(sanction));
        given(detailRepository.findRevision(1L, java.math.BigDecimal.ONE)).willReturn(List.of(
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "boss1"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true),
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.valueOf(2), "boss2"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, false)));
        given(historyRepository.findById(new nuri.business.domain.informalsanction.InformalSanctionHistoryId(
                1L, java.math.BigDecimal.ONE))).willReturn(Optional.of(
                nuri.business.domain.informalsanction.InformalSanctionHistory.create(sanction)));

        informalSanctionService.deleteInformalSanction(1L, 0);

        var events = org.mockito.ArgumentCaptor.forClass(Object.class);
        verify(eventPublisher, times(1)).publishEvent(events.capture());
        var event = (nuri.foundation.core.event.NotificationRequestedEvent) events.getValue();
        assertThat(event.receiverEsntlId()).isEqualTo("boss1");
        assertThat(event.topic().code()).isEqualTo("APRV_RESULT");
        assertThat(event.title()).isEqualTo("결재가 회수되었습니다");
        assertThat(event.linkUrl()).isEqualTo("/approvals");
    }

    /**
     * [2026-11-19] 차례인 결재자의 계정이 지워졌어도 기안자가 회수할 수 있다 — 회수 알림을 지워진 사람에게 발행하지 않는다. 종전에는
     * 그 알림이 알림 행의 사용자 FK 로 회수 전체를 되돌려, 차례인 결재자가 지워진 문서는 빠져나갈 길이 없었다.
     */
    @Test
    @DisplayName("차례인 결재자 계정이 지워졌어도 회수는 알림 없이 진행된다")
    void withdraw_skipsDeletedActiveApprover() {
        InformalSanction sanction = InformalSanction.builder().ifmlAtrzSn(1L).aplcntId("user1").aprvrId("gone")
                .aprvYn(SanctionStatus.REQUESTED.getCode()).build();
        org.springframework.test.util.ReflectionTestUtils.setField(sanction, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(sanction));
        given(detailRepository.findRevision(1L, java.math.BigDecimal.ONE)).willReturn(List.of(
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "gone"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true)));
        given(historyRepository.findById(new nuri.business.domain.informalsanction.InformalSanctionHistoryId(
                1L, java.math.BigDecimal.ONE))).willReturn(Optional.of(
                nuri.business.domain.informalsanction.InformalSanctionHistory.create(sanction)));
        org.mockito.Mockito.doAnswer(call -> call.<java.util.Collection<String>>getArgument(0).stream()
                .filter(user -> !"gone".equals(user)).distinct().sorted().toList())
                .when(approvalRecipients).existing(org.mockito.ArgumentMatchers.any());

        informalSanctionService.deleteInformalSanction(1L, 0);

        assertThat(sanction.getAprvYn()).isEqualTo(SanctionStatus.WITHDRAWN.getCode());
        verify(eventPublisher, never()).publishEvent(any(Object.class));
    }

    /**
     * [2026-09-05] 결재함의 '처리 이력' 탭이 신청자 기준 목록을 부르고 있었다. 결재자가
     * 처리 이력은 결재자 축의 승인·반려 라인으로 좁힌다. 다른 결재자가 아직 처리 중이라 문서가
     * A여도 본인이 승인한 라인은 이력에 남아야 한다.
     */
    @Test
    @DisplayName("처리한 결재 목록은 본인의 승인·반려 라인을 조회하며 진행 중 문서도 보존한다")
    void getProcessedApprovalListQueriesApproverWithProcessedStatuses() {
        Pageable pageable = PageRequest.of(0, 10);
        InformalSanction approved = InformalSanction.builder()
                .ifmlAtrzSn(1L).aplcntId("user1").aprvrId("admin")
                .aprvYn(SanctionStatus.REQUESTED.getCode()).build();
        var approvedLine = nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                        1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "admin"),
                nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true);
        approvedLine.decide(true, null, java.time.LocalDateTime.of(2026, 9, 16, 10, 0));
        given(detailRepository.findVisibleForDocuments(any(), eq("admin"))).willReturn(List.of(approvedLine));
        given(informalSanctionRepository.findProcessed(
                eq("admin"), eq(List.of("C", "R")), isNull(), isNull(), isNull(), isNull(), eq(pageable)))
                .willReturn(new PageImpl<>(List.of(approved)));

        Page<InformalSanctionDto> result = informalSanctionService.getProcessedApprovalList("admin", pageable);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getAprvYn()).isEqualTo("A");
        assertThat(result.getContent().get(0).getStages().get(0).approvers().get(0).status())
                .isEqualTo(nuri.business.domain.informalsanction.ApprovalStatus.APPROVED);
        verify(informalSanctionRepository).findProcessed(eq("admin"), eq(List.of("C", "R")), isNull(), isNull(), isNull(), isNull(), eq(pageable));
        verify(informalSanctionRepository, never()).findSubmitted(any(), any(), any(), any(), any(), any());
    }

    @Test
    @DisplayName("목록 항목도 상세처럼 업무 구분 코드명을 해석한다 — 세 탭이 코드 원문(E2ETASK)을 제목으로 보여 주던 결함")
    void listsResolveTaskTypeNamesLikeDetail() {
        Pageable pageable = PageRequest.of(0, 10);
        InformalSanction pending = InformalSanction.builder()
                .ifmlAtrzSn(1L).aplcntId("user1").aprvrId("admin").taskSeCd("E2ETASK")
                .aprvYn(SanctionStatus.REQUESTED.getCode()).build();
        InformalSanction unknownCode = InformalSanction.builder()
                .ifmlAtrzSn(2L).aplcntId("user1").aprvrId("admin").taskSeCd("GONE")
                .aprvYn(SanctionStatus.REQUESTED.getCode()).build();
        given(detailRepository.findVisibleForDocuments(any(), anyString())).willReturn(List.of(
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "admin"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true),
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                2L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "admin"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true)));
        given(informalSanctionRepository.findPending(eq("admin"), isNull(), isNull(), isNull(), isNull(), eq(pageable)))
                .willReturn(new PageImpl<>(List.of(pending, unknownCode)));
        given(informalSanctionRepository.findSubmitted("user1", null, null, null, null, pageable))
                .willReturn(new PageImpl<>(List.of(pending)));
        given(commonCodeService.getCodesByGroup("COM075")).willReturn(List.of(
                new nuri.business.service.code.dto.CommonCodeDto("COM075", "E2ETASK", "E2E 업무", null, "Y")));

        Page<InformalSanctionDto> pendingPage = informalSanctionService.getPendingApprovalList("admin", pageable);
        Page<InformalSanctionDto> submittedPage = informalSanctionService.getInformalSanctionList("user1", pageable);

        assertThat(pendingPage.getContent().get(0).getTaskSeNm()).isEqualTo("E2E 업무");
        // 그룹에 없는 코드는 상세 조회와 같이 빈 문자열이다 — 화면이 코드로 폴백한다.
        assertThat(pendingPage.getContent().get(1).getTaskSeNm()).isEmpty();
        assertThat(submittedPage.getContent().get(0).getTaskSeNm()).isEqualTo("E2E 업무");
        // 페이지당 그룹 조회 1회 — 항목마다 조회하지 않는다.
        verify(commonCodeService, times(2)).getCodesByGroup("COM075");
    }

    @Test
    @DisplayName("빈 목록은 코드 그룹을 조회하지 않는다")
    void emptyListSkipsTaskTypeLookup() {
        Pageable pageable = PageRequest.of(0, 10);
        given(informalSanctionRepository.findPending(eq("admin"), isNull(), isNull(), isNull(), isNull(), eq(pageable)))
                .willReturn(new PageImpl<>(List.of()));

        assertThat(informalSanctionService.getPendingApprovalList("admin", pageable).getContent()).isEmpty();
        verify(commonCodeService, never()).getCodesByGroup(any());
    }

    @Test
    @DisplayName("업무 구분 선택지는 COM075 사용 중 상세코드이며, 없으면 빈 목록을 그대로 돌려준다")
    void getTaskTypesReadsCom075WithoutInventing() {
        given(commonCodeService.getCodesByGroup("COM075")).willReturn(List.of());

        assertThat(informalSanctionService.getTaskTypes()).isEmpty();

        verify(commonCodeService).getCodesByGroup("COM075");
    }

    @Test
    @DisplayName("반려 처리는 병렬 결재자·신청자·참조자를 esntlId 오름차순으로 한 번에 먼저 잠근다")
    void rejectionLocksPeerApplicantAndReferenceInAscendingOrder() {
        InformalSanction sanction = InformalSanction.builder()
                .ifmlAtrzSn(10L).aplcntId("USR_M").aprvrId("USR_Z").taskSeCd("C1")
                .reqYmd("20260908").docTtl("반려 잠금 검증").aprvYn("A").atrzCycl(java.math.BigDecimal.ONE).build();
        org.springframework.test.util.ReflectionTestUtils.setField(sanction, "version", 1);
        nuri.business.domain.informalsanction.InformalSanctionHistory history =
                nuri.business.domain.informalsanction.InformalSanctionHistory.create(sanction);
        nuri.business.domain.informalsanction.InformalSanctionDetail ownLine =
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                10L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "USR_Z"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.AGREEMENT, true);
        nuri.business.domain.informalsanction.InformalSanctionDetail peerLine =
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                10L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "USR_A"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.AGREEMENT, true);
        nuri.business.domain.informalsanction.InformalSanctionReference reference =
                nuri.business.domain.informalsanction.InformalSanctionReference.designate(
                        sanction, "USR_C", "USR_M", "owner-login", java.time.LocalDateTime.of(2026, 9, 8, 9, 0));

        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("USR_Z"));
        given(informalSanctionRepository.findByIdForUpdate(10L)).willReturn(Optional.of(sanction));
        given(detailRepository.findRevision(10L, java.math.BigDecimal.ONE)).willReturn(List.of(ownLine, peerLine));
        given(historyRepository.findById(new nuri.business.domain.informalsanction.InformalSanctionHistoryId(
                10L, java.math.BigDecimal.ONE))).willReturn(Optional.of(history));
        given(referenceRepository.findForDocuments(List.of(10L))).willReturn(List.of(reference));
        given(userRepository.findByEsntlIdForUpdate(anyString())).willReturn(Optional.empty());

        informalSanctionService.confirmInformalSanction(10L, "R", "보완 필요", 1);

        org.mockito.InOrder order = inOrder(userRepository, eventPublisher);
        order.verify(userRepository).findByEsntlIdForUpdate("USR_A");
        order.verify(userRepository).findByEsntlIdForUpdate("USR_C");
        order.verify(userRepository).findByEsntlIdForUpdate("USR_M");
        order.verify(eventPublisher).publishEvent(any(nuri.business.service.informalsanction.event.SanctionStatusChangedEvent.class));
    }

    /** 권한 보유자 조회 스텁 — 실제 저장소처럼 넘긴 후보 가운데 보유자만 돌려준다(후보 인자를 잘못 넘기면 시험이 붉어지게, 2026-11-25 Codex 검토). */
    private static org.mockito.stubbing.Answer<java.util.List<String>> holdersAmong(java.util.Collection<String> holders) {
        return invocation -> {
            java.util.Collection<String> candidates = invocation.getArgument(1);
            return holders.stream().filter(candidates::contains).distinct().sorted().toList();
        };
    }
}
