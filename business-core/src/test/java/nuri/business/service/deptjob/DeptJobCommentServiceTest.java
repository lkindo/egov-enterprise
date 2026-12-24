package nuri.business.service.deptjob;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.deptjob.DeptJobComment;
import nuri.business.domain.deptjob.DeptJobCommentRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.deptjob.dto.DeptJobCommentDto;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

@ExtendWith(MockitoExtension.class)
@DisplayName("부서 업무 댓글")
class DeptJobCommentServiceTest {

    private static final long TASK = 1L;

    @Mock private DeptJobService deptJobService;
    @Mock private DeptJobCommentRepository commentRepository;
    @Mock private UserRepository userRepository;
    @Mock private ApplicationEventPublisher eventPublisher;

    private DeptJobCommentService service;
    private DeptJob job;

    @BeforeEach
    void setUp() {
        service = new DeptJobCommentService(deptJobService, commentRepository, userRepository, eventPublisher);
        job = DeptJob.builder().deptTaskSn(TASK).deptTaskNm("점검").picId("PIC").build();
        ReflectionTestUtils.setField(job, "frstRgtrId", "registrar");
        lenient().when(userRepository.findEsntlIdByUserId("registrar")).thenReturn(Optional.of("REGISTRAR"));
        lenient().when(userRepository.findActiveEsntlIdsHoldingPermissionAmong(eq("DEPT_JOB_READ"), anyCollection()))
                .thenAnswer(invocation -> List.copyOf(invocation.<Collection<String>>getArgument(1)));
        lenient().when(deptJobService.findViewable(TASK)).thenReturn(job);
        for (String id : List.of("AUTHOR", "PIC", "REGISTRAR")) {
            lenient().when(userRepository.findByEsntlIdForUpdate(id)).thenReturn(Optional.of(user(id, "P")));
        }
        lenient().when(commentRepository.saveAndFlush(any())).thenAnswer(invocation -> {
            DeptJobComment saved = invocation.getArgument(0);
            ReflectionTestUtils.setField(saved, "deptTaskCmntSn", 7L);
            return saved;
        });
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    private static User user(String esntlId, String status) {
        return User.builder().userId(esntlId.toLowerCase()).pswd("x").esntlId(esntlId).userNm(esntlId + " 이름")
                .userSttsCd(status).build();
    }

    private static void authenticate(String esntlId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId)
                .userNm(esntlId).password("test").permissions(List.of(permissions)).enabled(true).lockAt("N")
                .authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static DeptJobComment comment(long sn, String authorEsntlId) {
        DeptJobComment comment = DeptJobComment.create(TASK, "댓글 " + sn, "ANY");
        ReflectionTestUtils.setField(comment, "deptTaskCmntSn", sn);
        ReflectionTestUtils.setField(comment, "userInsdIdntfr", authorEsntlId);
        return comment;
    }

    private static void assertDenied(ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
    }

    private List<NotificationRequestedEvent> notices(int count) {
        ArgumentCaptor<Object> events = ArgumentCaptor.forClass(Object.class);
        verify(eventPublisher, org.mockito.Mockito.times(count)).publishEvent(events.capture());
        List<NotificationRequestedEvent> sent = events.getAllValues().stream().map(NotificationRequestedEvent.class::cast).toList();
        assertThat(sent).allSatisfy(notice -> assertThat(notice.topic().code()).isEqualTo("JOB_COMMENT"));
        return sent;
    }

    @Test
    @DisplayName("쓴 사람과 받을 사람을 내부 번호 순으로 함께 잠근 뒤 저장하고, 본문 없이 등록자와 담당자에게 알린다")
    void createLocksEveryoneThenNotifies() {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");

        assertThat(service.createComment(TASK, "비밀스러운 내용")).isEqualTo(7L);

        InOrder order = inOrder(userRepository, commentRepository);
        order.verify(userRepository).findByEsntlIdForUpdate("AUTHOR");
        order.verify(userRepository).findByEsntlIdForUpdate("PIC");
        order.verify(userRepository).findByEsntlIdForUpdate("REGISTRAR");
        ArgumentCaptor<DeptJobComment> saved = ArgumentCaptor.forClass(DeptJobComment.class);
        order.verify(commentRepository).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getUserInsdIdntfr()).isEqualTo("AUTHOR");
        assertThat(saved.getValue().getDeptTaskSn()).isEqualTo(TASK);
        assertThat(notices(2)).allSatisfy(event -> {
            assertThat(event.title()).isEqualTo("업무에 댓글이 등록되었습니다");
            assertThat(event.content()).isEqualTo("점검");
            assertThat(event.linkUrl()).isEqualTo("/smart-toolkit/dept-job/1");
        }).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactlyInAnyOrder("PIC", "REGISTRAR");
    }

    @Test
    @DisplayName("담당자가 쓰면 등록자에게만, 사용 중이 아닌 등록자에게는 알리지 않는다")
    void createSkipsAuthorAndInactive() {
        authenticate("PIC", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");
        service.createComment(TASK, "확인");
        assertThat(notices(1)).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactly("REGISTRAR");

        org.mockito.Mockito.clearInvocations(eventPublisher);
        when(userRepository.findByEsntlIdForUpdate("REGISTRAR")).thenReturn(Optional.of(user("REGISTRAR", "D")));
        service.createComment(TASK, "확인");
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("업무 조회 권한을 회수한 사람에게는 새 댓글을 알리지 않는다")
    void createSkipsReceiverWithoutReadPermission() {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");
        when(userRepository.findActiveEsntlIdsHoldingPermissionAmong(eq("DEPT_JOB_READ"), anyCollection()))
                .thenReturn(List.of("REGISTRAR"));

        service.createComment(TASK, "확인");

        assertThat(notices(1)).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactly("REGISTRAR");
    }

    @ParameterizedTest
    @ValueSource(strings = {"DEPT_JOB_READ", "DEPT_JOB_UPDATE"})
    @DisplayName("조회와 수정 기능 권한 가운데 하나만 있으면 쓰거나 지울 수 없다")
    void writeNeedsBothPermissions(String only) {
        authenticate("AUTHOR", only);

        assertDenied(() -> service.createComment(TASK, "확인"));
        assertDenied(() -> service.deleteComment(TASK, 7L));
        verifyNoInteractions(deptJobService, commentRepository, eventPublisher);
    }

    @Test
    @DisplayName("업무를 볼 수 없으면 조회·등록·삭제가 모두 막힌다")
    void hiddenTaskBlocksEverything() {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE", "DEPT_JOB_DELETE_ALL");
        when(deptJobService.findViewable(TASK)).thenThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED));

        assertDenied(() -> service.getComments(TASK, PageRequest.of(0, 20)));
        assertDenied(() -> service.createComment(TASK, "확인"));
        assertDenied(() -> service.deleteComment(TASK, 7L));
        verifyNoInteractions(commentRepository, eventPublisher);
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", " \n\t"})
    @DisplayName("비어 있거나 공백뿐인 댓글은 저장하지 않는다")
    void rejectsBlank(String content) {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");

        assertThatThrownBy(() -> service.createComment(TASK, content)).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
        verifyNoInteractions(commentRepository);
    }

    @Test
    @DisplayName("4,000자까지 저장하고 그보다 길면 거부한다")
    void enforcesLength() {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");

        assertThat(service.createComment(TASK, "가".repeat(4000))).isEqualTo(7L);
        assertThatThrownBy(() -> service.createComment(TASK, "가".repeat(4001))).isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("쓰는 사이 업무가 지워지면 404 이고 알리지 않는다. 쓴 사람의 계정이 지워졌으면 저장하지 않는다")
    void createWhileTaskOrAuthorDisappears() {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");
        org.mockito.Mockito.doThrow(new DataIntegrityViolationException("fk")).when(commentRepository).saveAndFlush(any());
        assertThatThrownBy(() -> service.createComment(TASK, "확인")).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND));

        org.mockito.Mockito.clearInvocations(commentRepository);
        when(userRepository.findByEsntlIdForUpdate("AUTHOR")).thenReturn(Optional.empty());
        assertDenied(() -> service.createComment(TASK, "확인"));
        verify(commentRepository, never()).saveAndFlush(any());
        verifyNoInteractions(eventPublisher);
    }

    @Test
    @DisplayName("쓴 사람과 전체 삭제 권한자만 지운다. 담당자도 남의 댓글은 지우지 못한다")
    void deleteOnlyByAuthorOrOverride() {
        DeptJobComment target = comment(7L, "AUTHOR");
        when(commentRepository.findByDeptTaskCmntSnAndDeptTaskSn(7L, TASK)).thenReturn(Optional.of(target));

        authenticate("PIC", "DEPT_JOB_READ", "DEPT_JOB_UPDATE", "DEPT_JOB_DELETE");
        assertDenied(() -> service.deleteComment(TASK, 7L));
        verify(commentRepository, never()).delete(any());

        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");
        service.deleteComment(TASK, 7L);
        authenticate("MANAGER", "DEPT_JOB_READ", "DEPT_JOB_UPDATE", "DEPT_JOB_DELETE_ALL");
        service.deleteComment(TASK, 7L);
        verify(commentRepository, org.mockito.Mockito.times(2)).delete(target);
    }

    @Test
    @DisplayName("경로의 업무에 달린 댓글이 아니면 404 이고, 계정이 삭제된 사람의 댓글은 전체 삭제 권한자만 지운다")
    void deleteChecksTaskAndVacantAuthor() {
        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");
        when(commentRepository.findByDeptTaskCmntSnAndDeptTaskSn(anyLong(), anyLong())).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.deleteComment(TASK, 8L)).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND));

        when(commentRepository.findByDeptTaskCmntSnAndDeptTaskSn(9L, TASK)).thenReturn(Optional.of(comment(9L, null)));
        assertDenied(() -> service.deleteComment(TASK, 9L));
    }

    @Test
    @DisplayName("조회는 이름만 붙이고 삭제된 계정은 이름 없이 돌려주며, 지울 수 있는 댓글만 표시한다")
    void readCarriesNamesAndDeletable() {
        PageRequest page = PageRequest.of(0, 20);
        when(commentRepository.findByDeptTaskSnOrderByDeptTaskCmntSnDesc(TASK, page)).thenReturn(
                new PageImpl<>(List.of(comment(9L, null), comment(8L, "AUTHOR"), comment(7L, "PIC")), page, 3));
        when(userRepository.findByEsntlIdIn(Set.of("AUTHOR", "PIC")))
                .thenReturn(List.of(user("AUTHOR", "P"), user("PIC", "P")));

        authenticate("AUTHOR", "DEPT_JOB_READ", "DEPT_JOB_UPDATE");
        assertThat(service.getComments(TASK, page).getContent())
                .extracting(DeptJobCommentDto::deptTaskCmntSn, DeptJobCommentDto::userNm, DeptJobCommentDto::deletable)
                .containsExactly(org.assertj.core.groups.Tuple.tuple(9L, null, false),
                        org.assertj.core.groups.Tuple.tuple(8L, "AUTHOR 이름", true),
                        org.assertj.core.groups.Tuple.tuple(7L, "PIC 이름", false));

        // 수정 기능 권한이 없으면 자기 댓글이라도 지울 수 없으므로 단추도 보이지 않는다.
        authenticate("AUTHOR", "DEPT_JOB_READ");
        assertThat(service.getComments(TASK, page).getContent()).noneMatch(DeptJobCommentDto::deletable);

        authenticate("AUTHOR", "DEPT_JOB_UPDATE");
        assertDenied(() -> service.getComments(TASK, page));
    }
}
