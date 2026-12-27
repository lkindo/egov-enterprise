package nuri.business.domain.promotion.popup;

import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.LocalDate;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 사용자 화면에 뜨는 팝업은 {@link PopupDomainRepository#findActivePopups} 질의 하나가 고른다. 서비스 시험은 이 저장소를
 * 모의로 바꾸므로, 게시 여부·게시 기간 조건이 질의에서 빠져도 그 시험은 초록이다. 실제 질의를 실행해 경계를 본다.
 */
@DisplayName("팝업 게시 조건 질의")
class PopupActiveQueryTest extends PersistenceTestSupport {

    private static final LocalDate TODAY = LocalDate.of(2026, 9, 15);
    private static final String PREFIX = "POPUP_ACTIVE_QUERY_";

    @Autowired
    private PopupDomainRepository popupRepository;

    @Test
    @DisplayName("게시 중(Y)이고 오늘이 게시 기간 안(양 끝 포함)인 팝업만 고르고, 기간·게시 여부가 비면 고르지 않는다")
    void selectsOnlyPublishedPopupsWithinTheirPeriod() {
        save("IN_PERIOD", "Y", TODAY.minusDays(3), TODAY.plusDays(3));
        save("STARTS_TODAY", "Y", TODAY, TODAY.plusDays(3));
        save("ENDS_TODAY", "Y", TODAY.minusDays(3), TODAY);
        save("NOT_PUBLISHED", "N", TODAY.minusDays(3), TODAY.plusDays(3));
        save("ALREADY_ENDED", "Y", TODAY.minusDays(10), TODAY.minusDays(1));
        save("NOT_STARTED", "Y", TODAY.plusDays(1), TODAY.plusDays(10));
        // 등록은 기간을 비워 둘 수 있다. 도메인 규칙(Popup#isPublishedOn)과 같이 빈 기간은 무기한 게시가 아니다.
        save("NO_START", "Y", null, TODAY.plusDays(3));
        save("NO_END", "Y", TODAY.minusDays(3), null);
        save("NO_FLAG", null, TODAY.minusDays(3), TODAY.plusDays(3));
        popupRepository.flush();

        List<String> active = popupRepository.findActivePopups(TODAY).stream()
                .map(Popup::getPopupTtlNm)
                .filter(title -> title.startsWith(PREFIX))
                .toList();

        assertThat(active).containsExactlyInAnyOrder(
                PREFIX + "IN_PERIOD", PREFIX + "STARTS_TODAY", PREFIX + "ENDS_TODAY");
    }

    @Test
    @DisplayName("searchPopups 는 5종 postingState 와 대소문자 무시 제목·LIKE 이스케이프를 정확히 구분한다")
    void searchesByPostingStateAndEscapedTitle() {
        save("ALPHA_LIVE", "Y", TODAY.minusDays(1), TODAY.plusDays(1));
        save("BETA_SCHED%", "Y", TODAY.plusDays(2), TODAY.plusDays(5));
        save("GAMMA_ENDED", "Y", TODAY.minusDays(5), TODAY.minusDays(2));
        save("DELTA_OFF", "N", TODAY.minusDays(1), TODAY.plusDays(1));
        save("EPSILON_NO_END", "Y", TODAY.minusDays(1), null);
        save("ZETA_NO_START", "Y", null, TODAY.plusDays(1));
        popupRepository.flush();

        var page = org.springframework.data.domain.PageRequest.of(0, 20);
        assertThat(titlesFor(popupRepository.searchPopups(null, "LIVE", TODAY, page)))
                .containsExactly(PREFIX + "ALPHA_LIVE");
        assertThat(titlesFor(popupRepository.searchPopups(null, "SCHEDULED", TODAY, page)))
                .containsExactly(PREFIX + "BETA_SCHED%");
        assertThat(titlesFor(popupRepository.searchPopups(null, "ENDED", TODAY, page)))
                .containsExactly(PREFIX + "GAMMA_ENDED");
        assertThat(titlesFor(popupRepository.searchPopups(null, "OFF", TODAY, page)))
                .containsExactly(PREFIX + "DELTA_OFF");
        assertThat(titlesFor(popupRepository.searchPopups(null, "NO_PERIOD", TODAY, page)))
                .containsExactlyInAnyOrder(PREFIX + "EPSILON_NO_END", PREFIX + "ZETA_NO_START");
        assertThat(titlesFor(popupRepository.searchPopups("%sched!%%", "SCHEDULED", TODAY, page)))
                .containsExactly(PREFIX + "BETA_SCHED%");
        assertThat(titlesFor(popupRepository.searchPopups("%alpha_live%", "ENDED", TODAY, page)))
                .isEmpty();
    }

    private List<String> titlesFor(org.springframework.data.domain.Page<Popup> result) {
        return result.getContent().stream()
                .map(Popup::getPopupTtlNm)
                .filter(title -> title.startsWith(PREFIX))
                .toList();
    }

    private void save(String name, String ntceYn, LocalDate begin, LocalDate end) {
        popupRepository.save(Popup.builder()
                .popupTtlNm(PREFIX + name)
                .ntceYn(ntceYn)
                .ntceBgnde(begin)
                .ntceEndde(end)
                .stopvewSetupYn("N")
                .build());
    }
}
