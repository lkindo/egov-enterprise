package nuri.business.service.workrequest;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRecord;
import nuri.business.domain.workrequest.WorkRequestRecordRepository;
import nuri.business.domain.workrequest.WorkRequestRecordType;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.service.workrequest.dto.WorkRequestRecordDto;
import nuri.business.service.workrequest.dto.WorkRequestTalkRequest;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.core.context.SecurityContextHolder;

import static nuri.business.service.workrequest.WorkRequestFixture.MEMBER;
import static nuri.business.service.workrequest.WorkRequestFixture.assertCode;
import static nuri.business.service.workrequest.WorkRequestFixture.signIn;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

@DisplayName("업무 요청의 대화와 처리 기록")
class WorkRequestRecordServiceTest {

    private static final Pageable PAGE = PageRequest.of(0, 20);

    private final WorkRequestFixture given = new WorkRequestFixture();
    private final WorkRequestRecordService service = new WorkRequestRecordService(given.requests, given.records, given.desks, given.handlers,
            given.users, given::publish);
    private final WorkRequest request = given.request;

    @BeforeEach
    void signInAsRequester() {
        signIn("R", MEMBER);
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static WorkRequestTalkRequest say(long desk) {
        return new WorkRequestTalkRequest(desk, "언제 오시나요?");
    }

    @Test
    @DisplayName("요청자가 쓰면 맡은 담당자에게, 맡은 사람이 없거나 처리할 수 없으면 처리할 수 있는 담당자 모두에게 알린다")
    void tellsTheHandlerWhenTheRequesterTalks() {
        service.talk(1L, say(1));
        assertThat(given.told()).containsExactly("DMND_TALK→H1", "DMND_TALK→H2");

        given.taken().events.clear();
        service.talk(1L, say(1));
        assertThat(given.told()).containsExactly("DMND_TALK→H1");

        given.events.clear();
        given.updaters.remove("H1");
        service.talk(1L, say(1));
        assertThat(given.told()).as("볼 수만 있는 담당자에게 보내면 답할 사람이 놓친다").containsExactly("DMND_TALK→H2");

        given.events.clear();
        given.rosters.get(1L).remove("H1");
        given.updaters.add("H1");
        service.talk(1L, say(1));
        assertThat(given.told()).as("창구에서 빠진 사람에게는 보내지 않는다").containsExactly("DMND_TALK→H2");
        assertThat(given.events).allSatisfy(event -> assertThat(event.title() + event.content()).doesNotContain("언제", WorkRequestFixture.TITLE, "이름"));
    }

    @Test
    @DisplayName("담당자가 쓰면 요청자에게만 알린다. 끝난 요청에도 쓸 수 있다")
    void tellsTheRequesterWhenAHandlerTalks() {
        given.completed(ServiceTime.now());
        signIn("H2", MEMBER);
        assertThat(service.talk(1L, say(1))).isEqualTo(100L);
        assertThat(given.told()).containsExactly("DMND_TALK→R");
        assertThat(given.written).singleElement().extracting(WorkRequestRecord::getPrcsSeCd, WorkRequestRecord::getUserInsdIdntfr, WorkRequestRecord::getPrcsCn)
                .containsExactly("TALK", "H2", "언제 오시나요?");
    }

    @Test
    @DisplayName("쓰던 사이 창구가 바뀌면 요청자는 409, 앞 창구의 담당자는 404 다")
    void refusesWordsMeantForAnotherDesk() {
        request.transfer(2L);
        assertCode(() -> service.talk(1L, say(1)), CommonErrorCode.CONCURRENT_MODIFICATION);
        signIn("H1", MEMBER);
        assertCode(() -> service.talk(1L, say(1)), CommonErrorCode.RESOURCE_NOT_FOUND);

        when(given.requests.findReference(1L)).thenReturn(Optional.of(new WorkRequestRepository.Reference(1L, 1L, "R", null, null)));
        assertCode(() -> service.talk(1L, say(1)), CommonErrorCode.RESOURCE_NOT_FOUND);
        signIn("R", MEMBER);
        assertCode(() -> service.talk(1L, say(2)), CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(given.written).isEmpty();
    }

    @Test
    @DisplayName("전체 조회 권한만 있거나 수정 권한이 없으면 말을 남기지 못한다")
    void onlyPartiesTalk() {
        signIn("Z", "TASK_DMND_READ", "TASK_DMND_UPDATE", "TASK_DMND_READ_ALL");
        assertCode(() -> service.talk(1L, say(1)), CommonErrorCode.RESOURCE_NOT_FOUND);
        signIn("H1", "TASK_DMND_READ");
        assertCode(() -> service.talk(1L, say(1)), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("자기가 쓴 말만 지우고, 지우면 내용이 남지 않는다. 처리 기록은 지우지 못한다")
    void erasesOnlyOwnWords() {
        service.talk(1L, say(1));
        WorkRequestRecord mine = given.written.getFirst();
        WorkRequestRecord step = WorkRequestRecord.of(request, WorkRequestRecordType.RQST, "R", null, null);
        when(given.records.findByTaskDmndPrcsHstrySnAndTaskDmndSn(anyLong(), eq(1L))).thenReturn(Optional.empty());
        when(given.records.findByTaskDmndPrcsHstrySnAndTaskDmndSn(100L, 1L)).thenReturn(Optional.of(mine));
        when(given.records.findByTaskDmndPrcsHstrySnAndTaskDmndSn(101L, 1L)).thenReturn(Optional.of(step));

        signIn("H1", MEMBER);
        assertCode(() -> service.eraseTalk(1L, 100L), CommonErrorCode.RESOURCE_NOT_FOUND);
        signIn("R", MEMBER);
        assertCode(() -> service.eraseTalk(1L, 101L), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.eraseTalk(1L, 999L), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(mine.getPrcsCn()).isNotNull();
        service.eraseTalk(1L, 100L);
        assertThat(mine).extracting(WorkRequestRecord::getPrcsCn, record -> record.getDelDt() != null).containsExactly(null, true);
        LocalDateTime first = mine.getDelDt();
        service.eraseTalk(1L, 100L);
        assertThat(mine.getDelDt()).isEqualTo(first);
    }

    @Test
    @DisplayName("기록은 볼 수 있는 사람에게만 싣고, 지울 수 있는 말을 가려 준다")
    void readsRecords() {
        LocalDateTime now = ServiceTime.now();
        when(given.records.findLines(eq(1L), any())).thenReturn(new PageImpl<>(List.of(
                new WorkRequestRecordRepository.Line(4L, "TALK", null, "R", "이름R", null, null, "전산 지원", now, now),
                new WorkRequestRecordRepository.Line(3L, "TALK", "확인하겠습니다.", "H1", "이름H1", null, null, "전산 지원", now, null),
                new WorkRequestRecordRepository.Line(2L, "TALK", "언제 오시나요?", "R", "이름R", null, null, "전산 지원", now, null),
                new WorkRequestRecordRepository.Line(1L, "RQST", null, null, null, null, null, "전산 지원", now, null))));

        assertThat(service.getRecords(1L, PAGE)).extracting(WorkRequestRecordDto::taskDmndPrcsHstrySn, WorkRequestRecordDto::fromRequester,
                        WorkRequestRecordDto::mine, WorkRequestRecordDto::erased, WorkRequestRecordDto::erasable)
                .containsExactly(tuple(4L, true, true, true, false), tuple(3L, false, false, false, false), tuple(2L, true, true, false, true),
                        tuple(1L, false, false, false, false));
        signIn("Z", "TASK_DMND_READ", "TASK_DMND_READ_ALL");
        assertThat(service.getRecords(1L, PAGE)).noneMatch(WorkRequestRecordDto::erasable).hasSize(4);
        signIn("F1", MEMBER);
        assertCode(() -> service.getRecords(1L, PAGE), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.getRecords(5L, PAGE), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("이름이 같은 다른 담당자에게 맡긴 기록을 스스로 맡은 것으로 싣지 않는다")
    void tellsSelfAssignmentByPersonNotByName() {
        LocalDateTime now = ServiceTime.now();
        when(given.records.findLines(eq(1L), any())).thenReturn(new PageImpl<>(List.of(
                new WorkRequestRecordRepository.Line(2L, "ASSIGN", null, "H1", "김담당", "H2", "김담당", "전산 지원", now, null),
                new WorkRequestRecordRepository.Line(1L, "ASSIGN", null, "H1", "김담당", "H1", "김담당", "전산 지원", now, null))));

        assertThat(service.getRecords(1L, PAGE)).extracting(WorkRequestRecordDto::selfAssigned).containsExactly(false, true);
    }
}
