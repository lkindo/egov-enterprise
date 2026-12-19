package nuri.business.service.user;

import java.util.Locale;
import java.util.Set;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/**
 * 비밀번호 규칙 — 사용자 등록·가입·본인 변경·관리자 초기화가 모두 이 한 곳을 쓴다(2026-09-25 DIP S5).
 *
 * <p>종전에는 네 경로가 서로 달랐다. 등록은 8~100자에 특수문자 7종({@code @$!%*?&})만, 가입은 8~20자에 같은
 * 7종만, 본인 변경과 관리자 초기화는 8~20자에 조합 규칙이 없었고, 화면 공용 스키마는 또 다른 특수문자 집합
 * ({@code !@#$%^*+=-})을 요구했다. 그래서 화면이 받아 준 {@code #} 포함 비밀번호를 등록 API 가 거부하고,
 * 등록 때 막힌 약한 비밀번호가 관리자 초기화로는 들어갔다.
 *
 * <ul>
 *   <li>길이 {@value #MIN_LENGTH}~{@value #MAX_LENGTH}자 — 긴 암호문구를 허용한다. 출력 가능한 ASCII 만
 *       받으므로 bcrypt 의 72바이트 한도 안이다.</li>
 *   <li>영문·숫자·특수문자를 각각 1자 이상. 특수문자는 공백을 뺀 ASCII 기호 전부다.</li>
 *   <li>공백·비ASCII 문자는 받지 않는다 — 입력기·정규화 차이로 같은 비밀번호가 다른 바이트가 되는 것을 막는다.</li>
 * </ul>
 *
 * <p>애노테이션 인자로 쓰려고 상수로 둔다. {@code @Size}·{@code @Pattern} 이 OpenAPI 에 실려 화면의 생성
 * zod 스키마까지 같은 규칙이 흐른다.
 */
public final class PasswordPolicy {

    public static final int MIN_LENGTH = 8;
    public static final int MAX_LENGTH = 64;

    /** 영문·숫자·특수문자 각 1자 이상, 공백 없는 출력 가능 ASCII {@value #MIN_LENGTH}~{@value #MAX_LENGTH}자. */
    public static final String PATTERN =
            "^(?=.*[A-Za-z])(?=.*\\d)(?=.*[!-/:-@\\[-`{-~])[!-~]{8,64}$";

    public static final String LENGTH_MESSAGE = "비밀번호는 8~64자여야 합니다";

    public static final String PATTERN_MESSAGE =
            "비밀번호는 영문·숫자·특수문자를 각각 1자 이상 포함해야 하며 공백은 쓸 수 없습니다";

    public static final String GUESSABLE_MESSAGE =
            "추측하기 쉬운 비밀번호입니다. 흔한 낱말·키보드 배열·연속된 숫자나 아이디가 들어가지 않게 정해 주세요.";

    /**
     * 비밀번호 대입 목록이 조합 규칙을 맞추려고 쓰는 흔한 낱말. 영문 소문자 형태이며, 비밀번호에서 글자만 뽑거나 대입 문자
     * ({@code @}→a, {@code 0}→o 등)를 풀어 낸 뒤 대조한다. 조합 규칙만으로는 {@code Password1!} 같은 값이 통과하는데, 여러 계정에
     * 몇 번씩만 시도하는 대입은 계정 잠금에 걸리지 않아 이런 값이 가장 먼저 뚫린다(NIST SP 800-63B 5.1.1.2).
     */
    private static final Set<String> COMMON_WORDS = Set.of(
            "password", "passwd", "pass", "admin", "administrator", "superadmin", "root", "user", "guest", "test",
            "temp", "login", "master", "webmaster", "welcome", "hello", "letmein", "changeme", "default", "secret",
            "system", "server", "manager", "iloveyou", "love", "trustno", "sunshine", "princess", "dragon", "monkey",
            "football", "baseball", "superman", "freedom", "shadow",
            "spring", "summer", "autumn", "fall", "winter", "korea", "seoul", "egov", "nuri",
            "qwer", "qwert", "qwerty", "qwertyuiop", "asdf", "asdfg", "asdfgh", "asdfghjkl", "zxcv", "zxcvb", "zxcvbn",
            "zxcvbnm", "qaz", "qazwsx", "qazwsxedc", "zaq", "zaqwsx", "abc", "abcd", "abcde", "abcdef", "abcdefg",
            // 한글 낱말을 영문 자판 상태로 친 것 — 안녕, 안녕하세요, 사랑해, 가나다
            "dkssud", "dkssudgktpdy", "tkfkdgo", "rkskek");

    /** 이 길이 이상의 흔한 낱말은 앞뒤에 3글자 이하를 덧붙인 형태(mypassword 등)도 거부한다. 짧은 낱말은 일치만 본다. */
    private static final int CONTAINED_WORD_MIN_LENGTH = 5;
    private static final int CONTAINED_WORD_MAX_EXTRA = 3;
    /** 서로 다른 문자가 이 개수보다 적은 비밀번호(aaa111!!!·Aa1!Aa1! 등)는 길이와 상관없이 추측하기 쉽다. */
    private static final int MIN_DISTINCT_CHARACTERS = 5;
    /** 아이디가 이 길이 이상이면 비밀번호에 그대로 들어간 것을 거부한다. 더 짧으면 우연히 겹치는 값까지 막는다. */
    private static final int LOGIN_ID_MIN_LENGTH = 4;

    /**
     * 조합 규칙은 지켰지만 대입 목록에 먼저 오르는 비밀번호면 {@link BusinessException} 을 던진다.
     *
     * <p>형식 규칙({@link #PATTERN})은 DTO 애노테이션이 보고, 이 판정은 아이디가 필요해 비밀번호를 정하는 서비스가 부른다.
     * 판정은 입력한 새 비밀번호와 아이디만 본다 — 현재 비밀번호와 무관해 어느 순서에서 불러도 정답 여부를 알리지 않는다.
     */
    public static void assertNotGuessable(String password, String loginId) {
        if (isGuessable(password, loginId)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, GUESSABLE_MESSAGE);
        }
    }

    static boolean isGuessable(String password, String loginId) {
        if (password == null || password.isEmpty()) {
            return false;
        }
        String lower = password.toLowerCase(Locale.ROOT);
        if (loginId != null && loginId.length() >= LOGIN_ID_MIN_LENGTH
                && lower.contains(loginId.toLowerCase(Locale.ROOT))) {
            return true;
        }
        if (password.chars().distinct().count() < MIN_DISTINCT_CHARACTERS) {
            return true;
        }
        String letters = lower.replaceAll("[^a-z]", "");
        if (isCommonWord(letters) || isCommonWord(unLeet(lower))) {
            return true;
        }
        return letters.length() <= 2 && isTrivialDigitRun(lower.replaceAll("[^0-9]", ""));
    }

    private static boolean isCommonWord(String core) {
        if (core.isEmpty()) {
            return false;
        }
        if (COMMON_WORDS.contains(core)) {
            return true;
        }
        for (String word : COMMON_WORDS) {
            if (word.length() >= CONTAINED_WORD_MIN_LENGTH && core.contains(word)
                    && core.length() - word.length() <= CONTAINED_WORD_MAX_EXTRA) {
                return true;
            }
        }
        return false;
    }

    /**
     * 앞뒤의 숫자·기호(덧붙인 부분)를 떼고 가운데의 대입 문자를 글자로 바꾼다 — {@code P@ssw0rd1!} 은 {@code password} 다.
     * 앞쪽은 {@code @}·{@code $} 를 남긴다({@code @dmin}). 대입 문자가 아닌 나머지 기호·숫자는 버린다.
     */
    private static String unLeet(String lower) {
        // 정규식 없이 앞뒤를 한 번씩 훑는다 — 끝에 앵커한 반복(`[^a-z]+$`)은 글자 없는 긴 입력에서 시작 위치마다 되짚어 제곱 시간이 된다.
        int start = 0;
        while (start < lower.length() && !isAsciiLetter(lower.charAt(start)) && lower.charAt(start) != '@' && lower.charAt(start) != '$') {
            start++;
        }
        int end = lower.length();
        while (end > start && !isAsciiLetter(lower.charAt(end - 1))) {
            end--;
        }
        String middle = lower.substring(start, end);
        StringBuilder core = new StringBuilder(middle.length());
        for (char c : middle.toCharArray()) {
            char mapped = switch (c) {
                case '@', '4' -> 'a';
                case '3' -> 'e';
                case '1', '!' -> 'i';
                case '0' -> 'o';
                case '$', '5' -> 's';
                case '7', '+' -> 't';
                default -> c;
            };
            if (mapped >= 'a' && mapped <= 'z') {
                core.append(mapped);
            }
        }
        return core.toString();
    }

    private static boolean isAsciiLetter(char c) {
        return c >= 'a' && c <= 'z';
    }

    /** 네 자리 이상이 한 숫자의 반복이거나 1씩 오르내리는 연속(1234·9876·0000)인가. */
    private static boolean isTrivialDigitRun(String digits) {
        if (digits.length() < 4) {
            return false;
        }
        int step = digits.charAt(1) - digits.charAt(0);
        if (step < -1 || step > 1) {
            return false;
        }
        for (int i = 2; i < digits.length(); i++) {
            if (digits.charAt(i) - digits.charAt(i - 1) != step) {
                return false;
            }
        }
        return true;
    }

    private PasswordPolicy() {
    }
}
