package nuri.business.service.memoreport;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.memoreport.MemoReport;
import nuri.business.domain.memoreport.MemoReportParties;
import nuri.business.domain.memoreport.MemoReportRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.memoreport.dto.MemoReportDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxItem;
import nuri.foundation.core.report.ReportBoxKey;
import nuri.foundation.core.report.ReportBoxKind;
import nuri.foundation.core.report.ReportBoxQuery;
import nuri.foundation.core.report.ReportBoxSource;
import nuri.foundation.core.user.UserDisplayNameLookup;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 메모 보고를 보고함에 내준다(ADR-0073). 상세와 지시는 {@link MemoReportService} 가 그대로 처리한다 — 열람 기록·첨부 확인·확인값·수신자만
 * 지시한다는 규칙을 두 벌로 만들지 않는다.
 *
 * <p>그 서비스는 전체 조회 권한자에게도 상세를 열고 기능 권한은 컨트롤러가 본다. 보고함은 당사자에게만 열고 업무 보고의 권한만 묻는
 * 주소이므로, 당사자인지와 메모 보고의 기능 권한을 여기서 먼저 본다.</p>
 */
@Component
@RequiredArgsConstructor
@Transactional(propagation = Propagation.MANDATORY)
public class MemoReportBoxSource implements ReportBoxSource {

    private final MemoReportRepository memoReportRepository;
    private final MemoReportService memoReportService;
    private final UserDisplayNameLookup displayNames;

    @Override
    public ReportBoxKind kind() {
        return ReportBoxKind.MEMO;
    }

    @Override
    public boolean readable() {
        return SecurityUtil.hasPermission("MEMO_RPT_READ");
    }

    @Override
    public long count(ReportBoxQuery query) {
        String answeredFilter = answeredFilter(query.answered());
        return query.received() ? memoReportRepository.countReceived(me(), query.unread(), answeredFilter, query.titlePattern())
                : memoReportRepository.countSent(me(), answeredFilter, query.titlePattern());
    }

    @Override
    public List<ReportBoxKey> newest(ReportBoxQuery query, int limit) {
        String answeredFilter = answeredFilter(query.answered());
        return query.received() ? memoReportRepository.findReceivedKeys(me(), query.unread(), answeredFilter, query.titlePattern(), Limit.of(limit))
                : memoReportRepository.findSentKeys(me(), answeredFilter, query.titlePattern(), Limit.of(limit));
    }

    private static String answeredFilter(Boolean answered) {
        return answered == null ? "ALL" : (answered ? "Y" : "N");
    }

    @Override
    public List<ReportBoxItem> describe(ReportBoxQuery query, Collection<Long> reportSns) {
        List<MemoReport> reports = memoReportRepository.findAllById(reportSns);
        Map<String, String> names = displayNames.findDisplayNames(reports.stream()
                .map(report -> query.received() ? report.getUserId() : report.getRptrId()).filter(Objects::nonNull).collect(Collectors.toSet()));
        return reports.stream().map(report -> new ReportBoxItem(ReportBoxKind.MEMO, report.getMemoRptSn(), report.getRptTtl(),
                report.getMemoRptYmd(), report.getCrtDt(), names.get(query.received() ? report.getUserId() : report.getRptrId()), 1,
                report.getRptrInqDt() != null, report.getDrctnMttr() != null && !report.getDrctnMttr().isBlank())).toList();
    }

    @Override
    public Optional<ReportBoxDetail> open(Long reportSn) {
        MemoReportParties parties = memoReportRepository.findParties(reportSn).filter(MemoReportBoxSource::includesMe).orElse(null);
        if (parties == null) {
            return Optional.empty();
        }
        MemoReportDto memo = memoReportService.getMemoReport(reportSn);
        boolean received = me().equals(parties.recipientId());
        // 보고함의 의견 권한과 메모 자체의 지시 조건을 모두 만족할 때만 확인값을 제공한다.
        boolean answerable = received && SecurityUtil.hasPermission("WORK_RPT_UPDATE")
                && Boolean.TRUE.equals(memo.getInstructable()) && memo.getInstructionReadToken() != null;
        List<ReportBoxDetail.Attachment> attachments = memo.getAttachments() == null ? null : memo.getAttachments().stream()
                .map(file -> new ReportBoxDetail.Attachment(file.getFileSn(), file.getOrignlFileNm(), file.getFileMg())).toList();
        return Optional.of(new ReportBoxDetail(ReportBoxKind.MEMO, reportSn, memo.getRptTtl(), memo.getMemoRptYmd(), memo.getRptCn(),
                memo.getCrtDt(), memo.getWrterNm(), me().equals(parties.authorId()), 1,
                List.of(new ReportBoxDetail.Receiver(memo.getRptrNm(), received, memo.getRptrInqDt(), memo.getDrctnMttr(), memo.getDrctnMttrRegDt())),
                memo.getAtchFileSn(), attachments, answerable, answerable ? memo.getInstructionReadToken() : null));
    }

    @Override
    public boolean leaveOpinion(Long reportSn, String opinion, String readToken) {
        SecurityUtil.assertPermission("MEMO_RPT_INSTRUCT");
        if (memoReportRepository.findParties(reportSn).filter(parties -> me().equals(parties.recipientId())).isEmpty()) {
            return false;
        }
        memoReportService.updateDrctMatter(reportSn, opinion, readToken);
        return true;
    }

    private static boolean includesMe(MemoReportParties parties) {
        return me().equals(parties.authorId()) || me().equals(parties.recipientId());
    }

    private static String me() {
        return SecurityUtil.getCurrentEsntlId().orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
    }
}
