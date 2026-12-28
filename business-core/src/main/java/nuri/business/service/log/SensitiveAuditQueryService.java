package nuri.business.service.log;

import com.querydsl.core.BooleanBuilder;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.log.LogSearchPeriod;
import nuri.business.domain.log.QSensitiveAuditLog;
import nuri.business.domain.log.SensitiveAuditLog;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.log.dto.AuditJournalEntry;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.IntConsumer;
import com.querydsl.core.types.Predicate;

/**
 * 민감 작업 감사 원장({@code tb_sys_adt_log})을 읽는다 — 누가 언제 비밀번호를 초기화하거나 개인정보를 내려받았는지 본다.
 *
 * <p>읽기는 별도 권한 {@code ADT_LOG_READ} 로만 열고 기본 그룹에 배정하지 않는다 —
 * 원장을 보는 사람이 원장에 기록되는 작업을 하는 사람과 같으면 감사의 의미가 약해진다. 원장은 추가만 하는
 * 기록이므로 이 서비스에는 쓰기가 없다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SensitiveAuditQueryService {
    public static final int DEFAULT_MAX_EXPORT_ROWS = 100_000;
    public static final Set<String> ALLOWED_STAGES = Set.of(
            "ATTEMPTED", "PREPARED", "SUCCEEDED", "DENIED",
            "FAILED", "INTERRUPTED", "NOT_MODIFIED", "COMMITTED");
    private static final int MAX_PAGE_SIZE = 100;

    private final SensitiveAuditLogRepository repository;
    private final ObjectMapper objectMapper;

    public Page<AuditJournalEntry> search(String actorId, String operation, String stage,
                                          String fromDate, String toDate, int page, int size, Sort sort) {
        SecurityUtil.assertPermission("ADT_LOG_READ");
        if (page < 0 || size < 1 || size > MAX_PAGE_SIZE) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        return repository.findAll(condition(actorId, operation, stage, fromDate, toDate),
                PageRequest.of(page, size, effectiveSort(sort))).map(this::toEntry);
    }

    /**
     * 목록과 같은 조건의 전체 행(내보내기). 조건 해석·검증은 목록과 한 곳이다 — 둘이 갈라지면 화면에서 좁힌 조건과
     * 다른 파일을 받는다. 행 수를 먼저 세어 {@code withinCap} 이 상한을 판정한 뒤, {@code maxRows + 1} 건까지만
     * 페이지 조회로 읽어 TOCTOU 증가분도 힙 고갈 없이 {@code withinCap} 으로 거부한다.
     */
    public List<AuditJournalEntry> exportEntries(String actorId, String operation, String stage,
                                                 String fromDate, String toDate,
                                                 int maxRows, IntConsumer withinCap) {
        SecurityUtil.assertPermission("ADT_LOG_READ");
        if (maxRows < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        IntConsumer capCheck = Objects.requireNonNull(withinCap, "withinCap");
        Predicate where = condition(actorId, operation, stage, fromDate, toDate);
        long total = repository.count(where);
        capCheck.accept((int) Math.min(total, Integer.MAX_VALUE));
        int readLimit = maxRows == Integer.MAX_VALUE ? Integer.MAX_VALUE : maxRows + 1;
        List<SensitiveAuditLog> slice = repository.findAll(where, PageRequest.of(0, readLimit, NEWEST_FIRST)).getContent();
        capCheck.accept(slice.size());
        List<AuditJournalEntry> rows = new ArrayList<>(slice.size());
        slice.forEach(row -> rows.add(toEntry(row)));
        return rows;
    }

    /**
     * 원장에 남은 작업 종류(작업 이름) — 조건 검색의 '작업 종류' 선택지다. 원장에 실제로 있는 값만 돌려주므로 고르면
     * 언제나 그 행이 있다. 작업 이름은 코드가 정한 값(핸들러 이름·작업 코드)이라 개인정보가 없다.
     */
    public List<String> operations() {
        SecurityUtil.assertPermission("ADT_LOG_READ");
        return repository.findDistinctOperations();
    }

    private static final Sort NEWEST_FIRST = Sort.by(Sort.Direction.DESC, "logSn");

    private static Sort effectiveSort(Sort sort) {
        if (sort == null || sort.isUnsorted()) {
            return NEWEST_FIRST;
        }
        if (sort.getOrderFor("logSn") != null) {
            return sort;
        }
        Sort.Order adtOrder = sort.getOrderFor("adtDt");
        if (adtOrder != null) {
            return sort.and(Sort.by(adtOrder.getDirection(), "logSn"));
        }
        return sort.and(NEWEST_FIRST);
    }

    /** 목록·내보내기 공통 조건. 행위자·작업·단계는 정확히 일치하는 값으로, 기간은 시작·종료를 함께 주어야 거른다. */
    private static Predicate condition(String actorId, String operation, String stage, String fromDate, String toDate) {
        if ((actorId != null && actorId.length() > 20) || (operation != null && operation.length() > 100)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        QSensitiveAuditLog log = QSensitiveAuditLog.sensitiveAuditLog;
        BooleanBuilder where = new BooleanBuilder();
        if (actorId != null && StringUtils.hasText(actorId)) where.and(log.frstRgtrId.eq(actorId.trim()));
        if (operation != null && StringUtils.hasText(operation)) where.and(log.jobNm.eq(operation.trim()));
        if (stage != null && StringUtils.hasText(stage)) {
            String normalizedStage = stage.trim();
            if (!ALLOWED_STAGES.contains(normalizedStage)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "처리 단계가 올바르지 않습니다. 허용: " + String.join(", ", new TreeSet<>(ALLOWED_STAGES)));
            }
            where.and(log.prcsSttsNm.eq(normalizedStage));
        }
        boolean hasFrom = StringUtils.hasText(fromDate);
        boolean hasTo = StringUtils.hasText(toDate);
        if (hasFrom != hasTo) {
            // 한쪽만 주면 기간이 성립하지 않는다 — 조용히 무시하면 좁혔다고 믿고 전체를 본다.
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회 기간은 시작일과 종료일을 함께 입력하세요.");
        }
        if (hasFrom) {
            LogSearchPeriod.requireOrdered(fromDate, toDate, "fromDate", "toDate");
            LocalDateTime start = LogSearchPeriod.toLocalDate(fromDate, "fromDate").atStartOfDay();
            LocalDateTime endExclusive = LogSearchPeriod.toLocalDate(toDate, "toDate").plusDays(1).atStartOfDay();
            where.and(log.adtDt.goe(start).and(log.adtDt.lt(endExclusive)));
        }
        return where;
    }

    private AuditJournalEntry toEntry(SensitiveAuditLog row) {
        JsonNode snapshot = parse(row.getAdtCn());
        return new AuditJournalEntry(row.getLogSn().toString(), row.getDmndIdntfr(), row.getPrcsSttsNm(), row.getJobNm(),
                row.getFrstRgtrId(), row.getAdtDt(), text(snapshot, "targetId"), text(snapshot, "clientIp"),
                text(snapshot, "description"),
                snapshot != null && snapshot.path("httpStatus").isNumber() ? snapshot.path("httpStatus").intValue() : null);
    }

    /** 원장 내용은 서버가 쓴 JSON 이지만, 읽지 못하는 행 하나가 목록 전체를 막지 않게 한다. */
    private JsonNode parse(String content) {
        try {
            return objectMapper.readTree(content);
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    private static String text(JsonNode snapshot, String field) {
        if (snapshot == null) return null;
        JsonNode value = snapshot.path(field);
        return value.isString() ? value.asString() : null;
    }
}
