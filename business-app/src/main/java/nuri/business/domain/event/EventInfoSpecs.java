package nuri.business.domain.event;

import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Subquery;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import nuri.foundation.core.persistence.YmdPredicates;
import org.springframework.data.jpa.domain.Specification;

/**
 * 행사 목록 조회용 벤더 이식형 Criteria 명세.
 *
 * <p>날짜 열은 {@code yyyyMMdd} 8자 문자열이며 과거 손상 값이 섞여 있을 수 있어 {@link YmdPredicates} 로 판정한다.
 */
public final class EventInfoSpecs {

    private EventInfoSpecs() {
    }

    /** LIKE 와일드카드({@code \}, {@code %}, {@code _}) 포함 여부. */
    public static boolean hasLikeWildcard(String value) {
        return value != null && (value.indexOf('%') >= 0 || value.indexOf('_') >= 0 || value.indexOf('\\') >= 0);
    }

    /** LIKE 와일드카드({@code \}, {@code %}, {@code _})를 이스케이프해 부분 일치 패턴을 만든다. */
    public static String containsPattern(String keyword) {
        String escaped = keyword
                .replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_");
        return "%" + escaped + "%";
    }

    /**
     * 사용자 행사 목록 명세.
     *
     * <p>{@code OPEN} 은 불필요한 서브쿼리를 만들지 않고 유효한 8자리 마감일이 오늘 이후인 행만 고른다.
     * {@code MINE} 및 전체 경로의 내 신청 판정({@code activeEnd})은 {@link EventInfoRepository#findOpenForApplication}
     * JPQL 과 동일하게 손상된 종료일을 숨기지 않는다(본인 취소·처리 결과 확인 경로 유지).
     */
    public static Specification<EventInfo> openEvents(String today, String applicantId,
            String keyword, String scope) {
        return (root, query, cb) -> {
            List<Predicate> predicates = new ArrayList<>();
            Expression<String> deadline = root.get("aplyDdlnYmd");
            Expression<String> end = root.get("evntEndYmd");
            if ("OPEN".equals(scope)) {
                predicates.add(cb.and(
                        YmdPredicates.isValid(cb, deadline),
                        cb.greaterThanOrEqualTo(deadline, today)));
            } else {
                Subquery<Long> sub = Objects.requireNonNull(query).subquery(Long.class);
                var appRoot = sub.from(EventApplication.class);
                sub.select(appRoot.get("evntAplySn"))
                        .where(cb.equal(appRoot.get("evntSn"), root.get("evntSn")),
                                cb.equal(appRoot.get("aplcntId"), applicantId));
                Predicate activeEnd = cb.or(
                        YmdPredicates.isBlank(cb, end),
                        cb.greaterThanOrEqualTo(end, today));
                Predicate minePred = cb.and(activeEnd, cb.exists(sub));
                if ("MINE".equals(scope)) {
                    predicates.add(minePred);
                } else {
                    Predicate openPred = cb.and(
                            YmdPredicates.isValid(cb, deadline),
                            cb.greaterThanOrEqualTo(deadline, today));
                    predicates.add(cb.or(openPred, minePred));
                }
            }
            if (keyword != null && !keyword.isEmpty()) {
                String pattern = containsPattern(keyword.toLowerCase(Locale.ROOT));
                predicates.add(cb.or(
                        cb.like(cb.lower(root.get("evntNm")), pattern, '\\'),
                        cb.like(cb.lower(root.get("evntCn")), pattern, '\\')));
            }
            return cb.and(predicates.toArray(Predicate[]::new));
        };
    }

    /** 관리자 행사 목록 명세(검색어 와일드카드 이스케이프 + 상태 분류). */
    public static Specification<EventInfo> adminEvents(String searchWrd, String status, String today) {
        return (root, query, cb) -> {
            List<Predicate> predicates = new ArrayList<>();
            if (searchWrd != null && !searchWrd.isEmpty()) {
                String pattern = containsPattern(searchWrd.toLowerCase(Locale.ROOT));
                predicates.add(cb.or(
                        cb.like(cb.lower(root.get("evntNm")), pattern, '\\'),
                        cb.like(cb.lower(root.get("evntCn")), pattern, '\\')));
            }
            if (status != null) {
                Expression<String> deadline = root.get("aplyDdlnYmd");
                switch (status) {
                    case "RECRUITING" -> {
                        predicates.add(YmdPredicates.isValid(cb, deadline));
                        predicates.add(cb.greaterThanOrEqualTo(deadline, today));
                    }
                    case "CLOSED" -> {
                        predicates.add(YmdPredicates.isValid(cb, deadline));
                        predicates.add(cb.lessThan(deadline, today));
                    }
                    case "OFFLINE" -> predicates.add(YmdPredicates.isBlank(cb, deadline));
                    default -> throw new IllegalStateException("Unexpected event status: " + status);
                }
            }
            return cb.and(predicates.toArray(Predicate[]::new));
        };
    }
}
