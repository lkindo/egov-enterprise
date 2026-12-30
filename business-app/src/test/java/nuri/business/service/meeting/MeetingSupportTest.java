package nuri.business.service.meeting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import nuri.business.domain.meeting.MeetingAttendeeRepository;
import nuri.business.domain.meeting.MeetingChangeRepository;
import nuri.business.domain.meeting.MeetingRepository;
import nuri.business.domain.meeting.MeetingTodoRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.file.AttachmentSource;
import nuri.business.service.meeting.attachment.MeetingAttachmentSourceContributor;
import nuri.business.service.meeting.dto.MeetingDto;
import nuri.business.service.meeting.listener.MeetingUserDeletionListener;
import nuri.business.service.user.event.UserDeletionEvent;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;

class MeetingSupportTest {

    @Test
    @DisplayName("MeetingJobs 는 null·공개·비공개·삭제된 업무를 구분한다")
    void meetingJobsDescribesVisibility() {
        DeptJobService deptJobs = mock(DeptJobService.class);
        given(deptJobs.visibleStatuses(List.of(1L, 2L)))
                .willReturn(Map.of(1L, Optional.of("DONE"), 2L, Optional.empty()));

        MeetingJobs jobs = MeetingJobs.of(deptJobs, List.of(1L, 2L, 1L));

        assertThat(jobs.describe(null)).isNull();
        assertThat(jobs.describe(1L)).isEqualTo(new MeetingDto.MeetingTodoJob(true, 1L, "DONE"));
        assertThat(jobs.describe(2L)).isEqualTo(new MeetingDto.MeetingTodoJob(true, null, null));
        assertThat(jobs.describe(3L)).isEqualTo(new MeetingDto.MeetingTodoJob(false, null, null));
        assertThat(jobs.present(null)).isFalse();
        assertThat(jobs.present(3L)).isFalse();
    }

    @Test
    @DisplayName("필터·알림 주제·첨부 기여자·계정 삭제 리스너 메타가 계약과 일치한다")
    void supportEnumsTopicsContributorAndDeletionListenerWork() {
        assertThat(MeetingFilter.ALL.code()).isNull();
        assertThat(MeetingFilter.DRAFT.code()).isEqualTo("DRAFT");
        assertThat(MeetingFilter.CFMTN.code()).isEqualTo("CFMTN");
        assertThat(MeetingTodoFilter.values()).containsExactly(
                MeetingTodoFilter.ALL, MeetingTodoFilter.OPEN, MeetingTodoFilter.JOB, MeetingTodoFilter.DONE);

        MeetingNotificationTopics topics = new MeetingNotificationTopics();
        assertThat(topics.category()).isEqualTo("MEETING");
        assertThat(topics.categoryName()).isEqualTo("회의록");
        assertThat(topics.topics()).extracting(nuri.foundation.core.notification.NotificationTopic::code)
                .containsExactly("MTG_CFMTN", "MTG_REOPEN", "MTG_TODO");
        assertThat(new MeetingAttachmentSourceContributor().sources()).containsExactly(AttachmentSource.MEETING);

        MeetingRepository meetings = mock(MeetingRepository.class);
        MeetingAttendeeRepository attendees = mock(MeetingAttendeeRepository.class);
        MeetingTodoRepository todos = mock(MeetingTodoRepository.class);
        MeetingChangeRepository changes = mock(MeetingChangeRepository.class);
        MeetingUserDeletionListener listener = new MeetingUserDeletionListener(meetings, attendees, todos, changes);

        listener.onUserDeletion(new UserDeletionEvent(List.of()));
        verifyNoInteractions(meetings, attendees, todos, changes);

        try (MockedStatic<SecurityUtil> securityUtil = mockStatic(SecurityUtil.class)) {
            securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("admin"));
            listener.onUserDeletion(new UserDeletionEvent(List.of("U_1")));
        }
        verify(meetings).releaseAuthors(eq(List.of("U_1")), eq("admin"), any());
        verify(attendees).removeEverywhere(List.of("U_1"));
        verify(todos).releaseAssignees(eq(List.of("U_1")), eq("admin"), any());
        verify(changes).releaseActors(eq(List.of("U_1")), eq("admin"), any());
    }
}
