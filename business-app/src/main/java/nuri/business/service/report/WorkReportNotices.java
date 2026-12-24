package nuri.business.service.report;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import nuri.business.domain.report.WorkReport;
import nuri.business.domain.report.WorkReportReceiver;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.NotificationReceivers;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.notification.NotificationTopic;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 업무 보고를 받을 사람을 정하고 보고가 오간 일을 알린다.
 *
 * <p>잠그는 순서는 첨부 → 사용자(내부 번호 오름차순) → 보고 → 받는 사람이다. 부르는 쪽은 잠근 사람({@link LockedUsers})만 넘긴다.</p>
 */
final class WorkReportNotices {

    static final String READ_PERMISSION = "WORK_RPT_READ";
    static final int MAX_RECEIVERS = 20;
    static final String RECEIVED_ROUTE = "/reports";
    static final String SENT_ROUTE = "/reports/sent";

    private final NotificationReceivers receivers;
    private final ApplicationEventPublisher eventPublisher;

    WorkReportNotices(UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.receivers = new NotificationReceivers(userRepository);
        this.eventPublisher = Objects.requireNonNull(eventPublisher, "eventPublisher");
    }

    /** 요청한 받는 사람. 중복과 자기 자신을 뺀다. */
    static List<String> receiversOf(List<String> requested, String author) {
        if (requested == null) {
            return List.of();
        }
        Set<String> ids = new LinkedHashSet<>();
        requested.stream().filter(Objects::nonNull).map(String::trim).filter(id -> !id.isEmpty() && !id.equals(author)).forEach(ids::add);
        if (ids.size() > MAX_RECEIVERS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "받는 사람은 " + MAX_RECEIVERS + "명까지 정할 수 있습니다.");
        }
        return List.copyOf(ids);
    }

    LockedUsers lock(Collection<String> esntlIds) {
        return receivers.lockInOrder(esntlIds);
    }

    LockedUsers lockAuthor(WorkReport report) {
        return lock(authorOf(report));
    }

    /** @param answererIds 의견을 남긴 사람의 번호. 지워진 계정이면 null 이 섞인다 */
    LockedUsers lockThoseWhoAnswered(WorkReport report, List<String> answererIds) {
        return lock(peopleOf(report, answererIds));
    }

    void assertReceivable(List<String> receiverIds, LockedUsers lockedUsers) {
        // 계정이 없는지, 쓰지 않는지, 권한이 없는지를 나누어 말하면 사용자 검색이 보이지 않는 사실이 새로 나간다.
        if (!receivers.selectable(receiverIds, lockedUsers, READ_PERMISSION)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "받는 사람으로 정할 수 없는 사용자가 있습니다. 받는 사람을 다시 골라 주세요.").forField("receiverIds");
        }
    }

    void arrived(WorkReport report, List<String> receiverIds, LockedUsers lockedUsers) {
        send(WorkReportNotificationTopics.ARRIVED, receiverIds, lockedUsers, "업무 보고가 도착했습니다", report, RECEIVED_ROUTE);
    }

    void answered(WorkReport report, boolean replacing, LockedUsers lockedUsers) {
        send(WorkReportNotificationTopics.OPINION, authorOf(report), lockedUsers,
                replacing ? "업무 보고의 의견이 바뀌었습니다" : "업무 보고에 의견이 달렸습니다", report, SENT_ROUTE);
    }

    /** 의견이 달린 보고를 관리자가 지웠다. 잠근 사람 가운데 지금도 의견을 남긴 사람과 작성자에게 알린다. */
    void removed(WorkReport report, List<String> answererIds, LockedUsers lockedUsers) {
        send(WorkReportNotificationTopics.REMOVED, peopleOf(report, answererIds), lockedUsers, "의견이 달린 업무 보고가 삭제되었습니다", report, RECEIVED_ROUTE);
    }

    private List<String> peopleOf(WorkReport report, List<String> answererIds) {
        if (answererIds.isEmpty()) {
            return List.of();
        }
        List<String> people = new ArrayList<>(authorOf(report));
        answererIds.stream().filter(Objects::nonNull).forEach(people::add);
        return people;
    }

    private List<String> authorOf(WorkReport report) {
        return receivers.esntlIdOf(report.getFrstRgtrId()).stream().toList();
    }

    private void send(NotificationTopic topic, List<String> candidates, LockedUsers lockedUsers, String title, WorkReport report,
            String route) {
        String actor = SecurityUtil.getCurrentEsntlId().orElse(null);
        List<String> others = candidates.stream().filter(id -> !id.equals(actor)).distinct().toList();
        receivers.notifiable(others, lockedUsers, READ_PERMISSION).forEach(receiver ->
                eventPublisher.publishEvent(new NotificationRequestedEvent(topic, receiver, title, report.getRptTtl(), route)));
    }
}
