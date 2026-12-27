package nuri.business.service.survey;

import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import java.util.ArrayList;
import java.util.List;

/**
 * 설문·투표 목록 조회용 벤더 이식형 Criteria 헬퍼.
 *
 * <p>저장 포맷은 {@code yyyyMMdd} 8자 문자열이며 과거 손상 값(예: {@code 2026-05-})이 섞여 있을 수 있다.
 * 빈 문자열 리터럴 비교·정규식·캐스팅 연산자 없이 ANSI SQL 함수({@code length}·{@code trim}·{@code substring})만
 * 사용해 {@code survey-status.ts} / {@code poll-status.ts} 의 판정 규칙과 동일하게 동작시킨다.
 */
final class SurveyDateSpecs {

    private SurveyDateSpecs() {
    }

    /** NULL 또는 공백만으로 이뤄진 값 판정(Oracle TRIM('') -> NULL 포함 호환). */
    static Predicate isBlank(CriteriaBuilder cb, Expression<String> path) {
        Expression<String> trimmed = cb.trim(path);
        return cb.or(cb.isNull(path), cb.isNull(trimmed), cb.equal(cb.length(trimmed), 0));
    }

    /**
     * 8자리 숫자 날짜({@code yyyyMMdd}, 월 01~12, 일 01~31 및 존재하지 않는 월/일 조합 제외) 판정.
     * 손상 값을 열린 상태로 오판하지 않는다. (윤년 0229 정밀 검증은 평년/윤년 달력 함수 없이 ANSI SQL 만으로는
     * 제한되므로 현 쓰기 경로 {@code Ymd} 검증으로 차단하고, 이 함수는 0230·0231·0431·0631·0931·1131 을 제외한다.)
     */
    static Predicate isValidYmd8(CriteriaBuilder cb, Expression<String> path) {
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

    /** LIKE 와일드카드({@code \}, {@code %}, {@code _})를 이스케이프해 부분 일치 패턴을 만든다. */
    static String containsPattern(String keyword) {
        String escaped = keyword
                .replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_");
        return "%" + escaped + "%";
    }
}
