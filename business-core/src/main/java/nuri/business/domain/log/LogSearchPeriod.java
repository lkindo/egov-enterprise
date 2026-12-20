package nuri.business.domain.log;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.util.StringUtils;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.format.ResolverStyle;

/**
 * 로그 조회 기간 파라미터({@code searchBgnDe}/{@code searchEndDe})의 단일 해석 규칙 — 로그 저장소들이 같은 파라미터를 같은
 * 규칙으로 해석하게 한다.
 *
 * <p>두 형식({@code yyyyMMdd}, {@code yyyy-MM-dd})을 모두 받되, 해석할 수 없는 값은 조용히 버리지 않고
 * {@link BusinessException}(400)으로 즉시 실패시킨다. 조건을 버리거나 비교가 어긋나면 화면은 기간을 좁혔다고 보여 주는데
 * 결과는 전체이거나 0건이어서, 감사·장애 조사가 잘못된 결론을 낸다.
 *
 * <p>⚠ 한쪽만 주어진 기간은 조건 없음으로 본다. 저장소가 {@code between} 을 쓰므로 한쪽만으로는
 * 범위가 성립하지 않으며, 이때 한쪽 값을 임의로 보정하면 사용자가 지정하지 않은 범위를
 * 시스템이 만들어 내는 셈이 된다.
 */
public final class LogSearchPeriod {

    /**
     * 8자리 연월일(예: {@code 20260826}). 저장소 컬럼 표준(연월일C8)과 같은 형식이다.
     *
     * <p>⚠ {@code uuuu} + {@link ResolverStyle#STRICT} 다. 기본 SMART 리졸버는 존재하지 않는 날짜를
     * <b>말일로 보정</b>해 버려서({@code 20260231} → 2026-02-28) 사용자가 지정하지 않은 기간을
     * 시스템이 만들어 낸다.
     */
    private static final DateTimeFormatter COMPACT =
            DateTimeFormatter.ofPattern("uuuuMMdd").withResolverStyle(ResolverStyle.STRICT);

    private LogSearchPeriod() {
    }

    /** 시작·종료가 모두 주어졌는지. 한쪽만 있으면 기간 조건이 성립하지 않는다. */
    public static boolean isComplete(String searchBgnDe, String searchEndDe) {
        return StringUtils.hasText(searchBgnDe) && StringUtils.hasText(searchEndDe);
    }

    /**
     * 두 형식({@code yyyyMMdd}, {@code yyyy-MM-dd})을 모두 받아 8자리 문자열로 정규화한다.
     *
     * @throws BusinessException 해석할 수 없는 값일 때. 조용히 무시하지 않는 것이 이 메서드의 요점이다.
     */
    public static String toCompact(String value, String parameterName) {
        return toLocalDate(value, parameterName).format(COMPACT);
    }

    /**
     * 두 형식을 모두 받아 {@link LocalDate} 로 해석한다.
     *
     * @throws BusinessException 해석할 수 없는 값일 때.
     */
    public static LocalDate toLocalDate(String value, String parameterName) {
        String trimmed = value == null ? "" : value.trim();
        String digitsOnly = trimmed.replace("-", "");

        if (digitsOnly.length() != 8) {
            throw invalid(parameterName, trimmed);
        }
        try {
            return LocalDate.parse(digitsOnly, COMPACT);
        } catch (DateTimeParseException e) {
            throw invalid(parameterName, trimmed);
        }
    }

    /**
     * 시작일이 종료일보다 늦으면 실패시킨다.
     *
     * <p>{@code between} 은 역순 범위에 오류 없이 <b>0건</b>을 돌려준다 — 화면은 "해당 기간에 기록이 없다" 고
     * 말하게 되고, 조사자는 입력 실수를 사실로 읽는다. 해석 불가 값과 같은 이유로 400 으로 알린다.
     */
    public static void requireOrdered(String searchBgnDe, String searchEndDe) {
        requireOrdered(searchBgnDe, searchEndDe, "searchKeywordFrom", "searchKeywordTo");
    }

    /** 파라미터 이름이 다른 조회 API(예: 감사 원장의 fromDate/toDate)에서도 실제 파라미터명으로 오류를 알린다. */
    public static void requireOrdered(String fromValue, String toValue, String fromParam, String toParam) {
        LocalDate from = toLocalDate(fromValue, fromParam);
        LocalDate to = toLocalDate(toValue, toParam);
        if (from.isAfter(to)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "조회 시작일(" + from + ")이 종료일(" + to + ")보다 늦습니다.");
        }
    }

    private static BusinessException invalid(String parameterName, String value) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                parameterName + " 는 yyyyMMdd 또는 yyyy-MM-dd 형식이어야 합니다: '" + value + "'");
    }
}
