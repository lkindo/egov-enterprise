package nuri.business.domain.event;

import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Subquery;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import org.springframework.data.jpa.domain.Specification;

/**
 * 행사 목록 조회용 벤더 이식형 Criteria 명세.
 *
 * <p>저장 포맷은 {@code yyyyMMdd} 8자 문자열이며 과거 손상 값이 섞여 있을 수 있다. 빈 문자열 리터럴 비교·정규식·
 * 캐스팅 연산자 없이 ANSI SQL 함수({@code length}·{@code trim}·{@code substring})만 사용한다.
 */
public final class EventInfoSpecs {

    private EventInfoSpecs() {
    }

    /** NULL 또는 공백만으로 이뤄진 값 판정(Oracle TRIM('') -&gt; NULL 호환). */
    public static Predicate isBlank(CriteriaBuilder cb, Expression<String> path) {
        Expression<String> trimmed = cb.trim(path);
        return cb.or(cb.isNull(path), cb.isNull(trimmed), cb.equal(cb.length(trimmed), 0));
    }

    /**
     * 8자리 숫자 날짜({@code yyyyMMdd}, 월 01~12, 일 01~31 및 존재하지 않는 월/일 조합 제외) 판정.
     * 윤년 {@code 0229} 정밀 검증은 평년/윤년 달력 함수 없이 ANSI SQL 만으로는 제한되므로 현 쓰기 경로
     * {@code Ymd} 검증으로 차단하고, 이 함수는 {@code 0230·0231·0431·0631·0931·1131} 을 제외한다.
     */
    public static Predicate isValidYmd8(CriteriaBuilder cb, Expression<String> path) {
        List<Predicate> checks = new ArrayList<>(13);
        checks.add(cb.isNotNull(path));
        checks.add(cb.equal(cb.length(path), 8));
        for (int i = 1; i <= 8; i++) {
            checks.add(cb.between(cb.substring(path, i, 1), "0", "9"));
        }
        checks.add(cb.between(cb.substring(path, 5, 2), "01", "12"));
        checks.add(cb.between(cb.substring(path, 7, 2), "01", "31"));
        checks.add(cb.not(cb.substring(path, 5, 4).in("0230", "0231", "0431", "0631", "0931", "1131")));
        return cb.and(checks.toArray(Predicate[]::new));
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
                        isValidYmd8(cb, deadline),
                        cb.greaterThanOrEqualTo(deadline, today)));
            } else {
                Subquery<Long> sub = Objects.requireNonNull(query).subquery(Long.class);
                var appRoot = sub.from(EventApplication.class);
                sub.select(appRoot.get("evntAplySn"))
                        .where(cb.equal(appRoot.get("evntSn"), root.get("evntSn")),
                                cb.equal(appRoot.get("aplcntId"), applicantId));
                Predicate activeEnd = cb.or(
                        isBlank(cb, end),
                        cb.greaterThanOrEqualTo(end, today));
                Predicate minePred = cb.and(activeEnd, cb.exists(sub));
                if ("MINE".equals(scope)) {
                    predicates.add(minePred);
                } else {
                    Predicate openPred = cb.and(
                            isValidYmd8(cb, deadline),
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
                String pattern = containsPattern(searchWrd);
                predicates.add(cb.or(
                        cb.like(root.get("evntNm"), pattern, '\\'),
                        cb.like(root.get("evntCn"), pattern, '\\')));
            }
            if (status != null) {
                Expression<String> deadline = root.get("aplyDdlnYmd");
                switch (status) {
                    case "RECRUITING" -> {
                        predicates.add(isValidYmd8(cb, deadline));
                        predicates.add(cb.greaterThanOrEqualTo(deadline, today));
                    }
                    case "CLOSED" -> {
                        predicates.add(isValidYmd8(cb, deadline));
                        predicates.add(cb.lessThan(deadline, today));
                    }
                    case "OFFLINE" -> predicates.add(isBlank(cb, deadline));
                    default -> throw new IllegalStateException("Unexpected event status: " + status);
                }
            }
            return cb.and(predicates.toArray(Predicate[]::new));
        };
    }
}
