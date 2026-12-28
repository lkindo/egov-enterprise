package nuri.business.domain.auth;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.TimeZone;
import java.util.regex.Pattern;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("권한 배정의 종료일 기준")
class AuthorizationTermTest {

    /** 배정 표를 읽는 SQL·JPQL. */
    private static final Pattern READ = Pattern.compile(
            "(?:FROM|JOIN|,(?=\\s+[\\w.]+\\s+\\w{1,2}\\b))\\s+(?:tb_authrt_user_map|(?:nuri\\.business\\.domain\\.auth\\.)?UserAuthority)\\b");
    private static final Pattern COMMENT = Pattern.compile("/\\*.*?\\*/|(?m)^\\s*//[^\\n]*$", Pattern.DOTALL);

    @Test
    @DisplayName("기준일은 JVM 시간대와 무관한 한국 날짜다")
    void todayIsTheKoreanDate() {
        TimeZone original = TimeZone.getDefault();
        try {
            for (String zone : List.of("UTC", "America/Los_Angeles", "Pacific/Kiritimati")) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone));
                LocalDate before = LocalDate.now(ZoneId.of("Asia/Seoul"));
                String today = AuthorizationTerm.today();
                assertThat(LocalDate.parse(today, DateTimeFormatter.BASIC_ISO_DATE)).isBetween(before, before.plusDays(1));
            }
        } finally {
            TimeZone.setDefault(original);
        }
    }

    /** 하나라도 빠지면 그 경로에서만 끝난 권한이 살아 있다. 정리할 행을 찾는 조회는 종료일이 지난 행을 고르므로 같은 열을 쓴다. */
    @Test
    @DisplayName("배정 표를 읽는 모든 조회가 종료일을 본다")
    void everyReadOfAssignmentsLooksAtTheEndDate() throws IOException {
        List<String> missing = new ArrayList<>();
        int reads = 0;
        try (var files = Files.walk(Path.of("src/main/java"))) {
            for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                String source = COMMENT.matcher(Files.readString(file)).replaceAll("");
                var matcher = READ.matcher(source);
                while (matcher.find()) {
                    if (source.startsWith("DELETE ", Math.max(0, matcher.start() - 7))) continue;
                    reads++;
                    int end = source.indexOf(";", matcher.end());
                    String statement = source.substring(matcher.start(), end < 0 ? source.length() : end);
                    if (!statement.contains("authrt_end_ymd") && !statement.contains("authrtEndYmd") && !statement.contains("ACTIVE")) {
                        missing.add(file + ": " + statement.lines().findFirst().orElse(""));
                    }
                }
            }
        }
        assertThat(reads).as("조회를 찾지 못하면 이 시험은 아무것도 보지 않는다").isGreaterThanOrEqualTo(14);
        assertThat(missing).isEmpty();
    }
}
