package nuri.foundation.core.persistence;

import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import java.util.ArrayList;
import java.util.List;

/**
 * {@code yyyyMMdd} 8자 문자열로 저장한 날짜 열의 Criteria 판정.
 *
 * <p>과거에 잘려 저장된 값(예: {@code 2026-05-})이 섞여 있을 수 있다. 벤더가 달라도 같게 동작하도록 빈 문자열 리터럴
 * 비교·정규식·캐스팅 없이 ANSI SQL 함수({@code length}·{@code trim}·{@code substring})만 쓴다.
 */
public final class YmdPredicates {

    private YmdPredicates() {
    }

    /** NULL 또는 공백만으로 이뤄진 값(Oracle 은 {@code TRIM('')} 이 NULL 이다). */
    public static Predicate isBlank(CriteriaBuilder cb, Expression<String> path) {
        Expression<String> trimmed = cb.trim(path);
        return cb.or(cb.isNull(path), cb.isNull(trimmed), cb.equal(cb.length(trimmed), 0));
    }

    /**
     * 8자리 숫자이고 달력에 있는 월·일인 값. 손상된 값을 열린 기간으로 보지 않게 한다.
     *
     * <p>평년의 {@code 0229} 는 거르지 못한다. 윤년을 가르는 달력 함수가 ANSI SQL 에 없어서이며, 쓰기 경로의
     * {@code Ymd} 검증이 막는다.
     */
    public static Predicate isValid(CriteriaBuilder cb, Expression<String> path) {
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
}
