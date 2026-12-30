package nuri.business.service.report;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxItem;
import nuri.foundation.core.report.ReportBoxKey;
import nuri.foundation.core.report.ReportBoxKind;
import nuri.foundation.core.report.ReportBoxQuery;
import nuri.foundation.core.report.ReportBoxSource;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 보고함(ADR-0073). 기능마다 앞에서부터 필요한 만큼의 번호를 받아 합치고, 그 쪽에 들 것만 내용을 읽는다. 자료를 한곳에 복사하지 않으므로
 * 어느 화면에서 고쳐도 같은 것이 보인다.
 */
@Service
@Transactional(readOnly = true)
public class ReportBoxService {

    /** 앞에서부터 이만큼까지만 넘겨 본다. 두 기능의 번호를 합치려면 그 앞을 모두 읽어야 하므로 끝없이 받지 않는다. */
    static final int MAX_DEPTH = 10_000;

    private final List<ReportBoxSource> sources;

    public ReportBoxService(List<ReportBoxSource> sources) {
        this.sources = List.copyOf(sources);
    }

    public Page<ReportBoxItem> getReports(boolean received, boolean unread, String keyword, Pageable pageable) {
        return getReports(received, unread, null, null, keyword, pageable);
    }

    public Page<ReportBoxItem> getReports(boolean received, boolean unread, ReportBoxKind kind, Boolean answered,
            String keyword, Pageable pageable) {
        ReportBoxQuery query = new ReportBoxQuery(received, received && unread, answered, titlePattern(keyword));
        List<ReportBoxSource> readable = sources.stream()
                .filter(ReportBoxSource::readable)
                .filter(source -> kind == null || source.kind() == kind)
                .toList();
        long total = readable.stream().mapToLong(source -> source.count(query)).sum();
        if (pageable.getOffset() >= total) {
            return new PageImpl<>(List.of(), pageable, total);
        }
        // 앞에서부터 이 쪽의 끝까지가 필요하다.
        long end = Math.min(total, pageable.getOffset() + pageable.getPageSize());
        if (end > MAX_DEPTH) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "최근 1만 건까지만 넘겨 볼 수 있습니다. 제목으로 검색해 주세요.");
        }
        int needed = Math.toIntExact(end);
        List<ReportBoxKey> keys = readable.stream().flatMap(source -> source.newest(query, needed).stream())
                .sorted(ReportBoxKey.NEWEST_FIRST).skip(pageable.getOffset()).limit(pageable.getPageSize()).toList();
        Map<Reference, ReportBoxItem> items = readable.stream()
                .flatMap(source -> {
                    List<Long> mine = keys.stream().filter(key -> key.kind() == source.kind()).map(ReportBoxKey::reportSn).toList();
                    return mine.isEmpty() ? Stream.empty() : source.describe(query, mine).stream();
                })
                .collect(Collectors.toMap(item -> new Reference(item.kind(), item.reportSn()), Function.identity()));
        // 번호를 받은 뒤 지워진 보고는 빠진다.
        return new PageImpl<>(keys.stream().map(key -> items.get(new Reference(key.kind(), key.reportSn()))).filter(Objects::nonNull).toList(), pageable, total);
    }

    /** 번호는 종류 안에서만 하나다. */
    private record Reference(ReportBoxKind kind, Long reportSn) {
    }

    /** 받은 사람이 처음 열면 읽은 때를 적으므로 쓰기 트랜잭션이다. */
    @Transactional
    public ReportBoxDetail openReport(ReportBoxKind kind, Long reportSn) {
        ReportBoxDetail detail = sourceOf(kind).open(reportSn).orElseThrow(ReportBoxService::notFound);
        // 의견을 저장하는 주소와 같은 권한을 본다. 원천은 자기 기능의 권한만 안다.
        return SecurityUtil.hasPermission("WORK_RPT_UPDATE") ? detail : detail.withoutAnswer();
    }

    @Transactional
    public void leaveOpinion(ReportBoxKind kind, Long reportSn, String opinion, String readToken) {
        // 주소는 업무 보고의 수정 권한만 묻는다. 메모 보고의 지시도 보고함에 들어올 수 있는 사람만 여기서 남긴다.
        SecurityUtil.assertPermission("WORK_RPT_READ");
        SecurityUtil.assertPermission("WORK_RPT_UPDATE");
        if (!sourceOf(kind).leaveOpinion(reportSn, opinion, readToken)) {
            throw notFound();
        }
    }

    private ReportBoxSource sourceOf(ReportBoxKind kind) {
        return sources.stream().filter(source -> source.kind() == kind && source.readable()).findFirst().orElseThrow(ReportBoxService::notFound);
    }

    /** 볼 수 없는 보고와 없는 보고를 가려 말하지 않는다. */
    private static BusinessException notFound() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "없거나 볼 수 없는 보고입니다.");
    }

    /** 검색어가 없으면 null 로 두어 빈 LIKE '%%' 조건을 건너뛴다. */
    private static String titlePattern(String keyword) {
        if (keyword == null) {
            return null;
        }
        String trimmed = keyword.trim().toLowerCase(Locale.ROOT);
        if (trimmed.isEmpty()) {
            return null;
        }
        return "%" + trimmed.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }
}
