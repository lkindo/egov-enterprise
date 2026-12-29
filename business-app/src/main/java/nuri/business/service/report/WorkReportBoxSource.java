package nuri.business.service.report;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.report.WorkReport;
import nuri.business.domain.report.WorkReportReceiver;
import nuri.business.domain.report.WorkReportReceiverRepository;
import nuri.business.domain.report.WorkReportRepository;
import nuri.business.domain.report.WorkReportTally;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileService;
import nuri.business.service.file.dto.FileReadSnapshot;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxDetail.Attachment;
import nuri.foundation.core.report.ReportBoxDetail.Receiver;
import nuri.foundation.core.report.ReportBoxItem;
import nuri.foundation.core.report.ReportBoxKey;
import nuri.foundation.core.report.ReportBoxKind;
import nuri.foundation.core.report.ReportBoxQuery;
import nuri.foundation.core.report.ReportBoxSource;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.orm.ObjectRetrievalFailureException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 받는 사람을 정한 업무 보고를 보고함에 내준다. 작성자는 등록자의 로그인 ID 로, 받는 사람은 내부 번호로 가린다. */
@Component
@RequiredArgsConstructor
@Transactional(propagation = Propagation.MANDATORY)
public class WorkReportBoxSource implements ReportBoxSource {

    private final WorkReportRepository reportRepository;
    private final WorkReportReceiverRepository receiverRepository;
    private final UserRepository userRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final FileService fileService;
    private final ApplicationEventPublisher eventPublisher;

    @Override
    public ReportBoxKind kind() {
        return ReportBoxKind.WORK;
    }

    @Override
    public boolean readable() {
        return SecurityUtil.hasPermission(WorkReportNotices.READ_PERMISSION);
    }

    @Override
    public long count(ReportBoxQuery query) {
        String answeredFilter = answeredFilter(query.answered());
        return query.received() ? reportRepository.countReceived(me(), query.unread(), answeredFilter, query.titlePattern())
                : reportRepository.countSent(myLoginId(), answeredFilter, query.titlePattern());
    }

    @Override
    public List<ReportBoxKey> newest(ReportBoxQuery query, int limit) {
        String answeredFilter = answeredFilter(query.answered());
        return query.received() ? reportRepository.findReceivedKeys(me(), query.unread(), answeredFilter, query.titlePattern(), Limit.of(limit))
                : reportRepository.findSentKeys(myLoginId(), answeredFilter, query.titlePattern(), Limit.of(limit));
    }

    private static String answeredFilter(Boolean answered) {
        return answered == null ? "ALL" : (answered ? "Y" : "N");
    }

    @Override
    public List<ReportBoxItem> describe(ReportBoxQuery query, Collection<Long> reportSns) {
        List<WorkReport> reports = reportRepository.findAllById(reportSns);
        Map<Long, WorkReportTally> tallies = reportRepository.tally(reportSns).stream()
                .collect(Collectors.toMap(WorkReportTally::rptpSn, Function.identity()));
        Map<Long, WorkReportReceiver> people = new HashMap<>();
        (query.received() ? receiverRepository.findByRptpSnInAndRcvrId(reportSns, me()) : receiverRepository.findFirstReceivers(reportSns))
                .forEach(receiver -> people.put(receiver.getRptpSn(), receiver));
        Map<String, String> names = query.received() ? namesByLoginId(reports)
                : namesByEsntlId(people.values().stream().map(WorkReportReceiver::getRcvrId).filter(Objects::nonNull).collect(Collectors.toSet()));
        return reports.stream().map(report -> {
            WorkReportTally tally = tallies.getOrDefault(report.getRptpSn(), WorkReportTally.none(report.getRptpSn()));
            WorkReportReceiver person = people.get(report.getRptpSn());
            String name = query.received() ? names.get(report.getFrstRgtrId()) : person == null ? null : names.get(person.getRcvrId());
            boolean read = query.received() ? person != null && person.getInqDt() != null : tally.receivers() > 0 && tally.reads() == tally.receivers();
            boolean answered = query.received() ? person != null && person.answered() : tally.opinions() > 0;
            return new ReportBoxItem(ReportBoxKind.WORK, report.getRptpSn(), report.getRptTtl(), report.getRptYmd(), report.getCrtDt(),
                    name, Math.toIntExact(tally.receivers()), read, answered);
        }).toList();
    }

    @Override
    public Optional<ReportBoxDetail> open(Long reportSn) {
        WorkReport report = reportRepository.findById(reportSn).orElse(null);
        if (report == null) {
            return Optional.empty();
        }
        boolean mine = writtenByMe(report);
        // 받는 사람이 없는 내 기록은 업무 보고 화면에만 있다.
        boolean party = mine ? receiverRepository.existsByRptpSn(reportSn) : receiverRepository.existsByRptpSnAndRcvrId(reportSn, me());
        // 본문·첨부·의견을 한 시점의 것으로 준다. 받은 사람에게는 그 상태를 읽은 것으로 적고, 작성자에게는 고치기 전의 본문에 새 의견이
        // 섞이지 않게 한다.
        if (!party || !lock(report)) {
            return Optional.empty();
        }
        Optional<WorkReportReceiver> received = mine ? Optional.empty() : receiverRepository.findByRptpSnAndRcvrId(reportSn, me());
        List<WorkReportReceiver> receivers = receiverRepository.findByRptpSnOrderByRcvrSnAsc(reportSn);
        if (!mine && received.isEmpty()) {
            return Optional.empty();
        }
        // 첨부를 볼 수 없으면 내용을 다 본 것이 아니므로 의견을 받지 않는다. 파일 목록의 권한은 본문의 권한과 따로 본다.
        FileReadSnapshot snapshot = canReadAttachments(report) ? snapshotOf(report) : null;
        boolean answerable = !mine && SecurityUtil.hasPermission("WORK_RPT_UPDATE") && snapshot != null;
        String readToken = answerable ? readToken(report, snapshot) : null;
        String authorNm = namesByLoginId(List.of(report)).get(report.getFrstRgtrId());
        int receiverCount = Math.toIntExact(receivers.stream().filter(receiver -> receiver.getRcvrId() != null).count());
        String rptTtl = report.getRptTtl();
        String rptYmd = report.getRptYmd();
        String rptCn = report.getRptCn();
        LocalDateTime crtDt = report.getCrtDt();
        Long atchFileSn = report.getAtchFileSn();
        List<Attachment> attachments = snapshot == null ? null : attachmentsOf(snapshot);
        LocalDateTime recordedReadAt = null;
        if (!mine) {
            WorkReportReceiver target = received.orElseThrow();
            if (target.getInqDt() == null) {
                LocalDateTime now = ServiceTime.now();
                int updated = receiverRepository.recordFirstRead(target.getRcvrSn(), now);
                recordedReadAt = updated > 0
                        ? now
                        : receiverRepository.findByRptpSnAndRcvrId(reportSn, me())
                                .map(WorkReportReceiver::getInqDt)
                                .orElse(null);
            }
        }
        List<Receiver> shown = describe(mine ? receivers : List.of(received.orElseThrow()), recordedReadAt);
        ReportBoxDetail detail = new ReportBoxDetail(ReportBoxKind.WORK, reportSn, rptTtl, rptYmd, rptCn,
                crtDt, authorNm, mine, receiverCount, shown, atchFileSn, attachments, answerable, readToken);
        return Optional.of(detail);
    }

    @Override
    public boolean leaveOpinion(Long reportSn, String opinion, String readToken) {
        SecurityUtil.assertPermission("WORK_RPT_UPDATE");
        WorkReport report = reportRepository.findById(reportSn).orElse(null);
        if (report == null || !receiverRepository.existsByRptpSnAndRcvrId(reportSn, me())) {
            return false;
        }
        Long atchFileSn = report.getAtchFileSn();
        attachmentAssignmentPolicy.lockMastersInOrder(atchFileSn);
        WorkReportNotices notices = new WorkReportNotices(userRepository, eventPublisher);
        LockedUsers author = notices.lockAuthor(report);
        if (!lock(report)) {
            return false;
        }
        WorkReportReceiver mine = lockMine(reportSn).orElse(null);
        if (mine == null) {
            return false;
        }
        // 기다리는 사이 첨부 묶음이 바뀌었으면 잠그지 않은 묶음이다. 어차피 읽은 내용이 아니므로 잠그지 않고 거절한다.
        if (!Objects.equals(atchFileSn, report.getAtchFileSn()) || !readToken.equals(readToken(report, snapshotOf(report)))) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "보고의 내용이나 첨부가 그 사이 바뀌었습니다. 저장하지 않았으니 다시 읽은 뒤 의견을 남겨 주세요.");
        }
        if (opinion.equals(mine.getOpnnCn())) {
            return true;
        }
        boolean replacing = mine.answered();
        mine.answer(opinion, ServiceTime.now());
        reportRepository.advanceVersion(report);
        notices.answered(report, replacing, author);
        return true;
    }

    /** 받은 사람 본인의 행만 잠근다. 전체 권한으로도 남의 의견은 쓰지 못한다. */
    private Optional<WorkReportReceiver> lockMine(Long reportSn) {
        return receiverRepository.lockMine(reportSn, me());
    }

    /** 기다리는 사이 지워졌으면 거짓이다. */
    private boolean lock(WorkReport report) {
        try {
            reportRepository.refreshForUpdate(report);
            return true;
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            return false;
        }
    }

    private static String readToken(WorkReport report, FileReadSnapshot snapshot) {
        return snapshot.fingerprint("nuri.workreport.opinion-read.v1", report.getRptpSn(), report.getRptTtl(), report.getRptYmd(),
                report.getRptCn(), report.getAtchFileSn());
    }

    private FileReadSnapshot snapshotOf(WorkReport report) {
        if (report.getAtchFileSn() == null) {
            return FileReadSnapshot.empty();
        }
        if (!canReadAttachments(report)) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "첨부를 볼 권한이 없어 의견을 남길 수 없습니다.");
        }
        return fileService.getReadSnapshot(report.getAtchFileSn());
    }

    private static List<Attachment> attachmentsOf(FileReadSnapshot snapshot) {
        return snapshot.files().stream().map(file -> new Attachment(file.atchFileSeq(), file.orgnlFileNm(), file.fileSz())).toList();
    }

    private static boolean canReadAttachments(WorkReport report) {
        return report.getAtchFileSn() == null || SecurityUtil.hasPermission("FILE_READ") || SecurityUtil.hasPermission("FILE_READ_ALL");
    }

    private List<Receiver> describe(List<WorkReportReceiver> receivers, LocalDateTime recordedMyReadAt) {
        Map<String, String> names = namesByEsntlId(receivers.stream().map(WorkReportReceiver::getRcvrId).filter(Objects::nonNull).collect(Collectors.toSet()));
        String me = me();
        return receivers.stream()
                // 계정이 지워진 사람은 의견을 남겼을 때만 보인다.
                .filter(receiver -> receiver.getRcvrId() != null || receiver.answered())
                .map(receiver -> {
                    boolean isMe = me.equals(receiver.getRcvrId());
                    LocalDateTime inqDt = receiver.getInqDt() != null ? receiver.getInqDt() : (isMe ? recordedMyReadAt : null);
                    return new Receiver(receiver.getRcvrId() == null ? null : names.get(receiver.getRcvrId()), isMe,
                            inqDt, receiver.getOpnnCn(), receiver.getOpnnRegDt());
                }).toList();
    }

    private Map<String, String> namesByLoginId(List<WorkReport> reports) {
        Set<String> loginIds = new HashSet<>();
        reports.stream().map(WorkReport::getFrstRgtrId).filter(Objects::nonNull).forEach(loginIds::add);
        Map<String, String> names = new HashMap<>();
        if (!loginIds.isEmpty()) {
            userRepository.findByUserIdIn(loginIds).forEach(user -> names.put(user.getUserId(), user.getUserNm()));
        }
        return names;
    }

    private Map<String, String> namesByEsntlId(Set<String> esntlIds) {
        Map<String, String> names = new HashMap<>();
        if (!esntlIds.isEmpty()) {
            userRepository.findByEsntlIdIn(esntlIds).forEach(user -> names.put(user.getEsntlId(), user.getUserNm()));
        }
        return names;
    }

    private static boolean writtenByMe(WorkReport report) {
        return myLoginId().equals(report.getFrstRgtrId());
    }

    private static String me() {
        return SecurityUtil.getCurrentEsntlId().orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }

    private static String myLoginId() {
        return SecurityUtil.getCurrentLoginId().orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }
}
