package nuri.business.domain.promotion.banner;

import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("배너 목록 검색·게시 상태 질의")
class BannerSearchTest extends PersistenceTestSupport {

    private static final String PREFIX = "BANNER_SEARCH_TEST_";

    @Autowired
    private BannerRepository bannerRepository;

    @Test
    @DisplayName("searchBanners 는 대소문자 무시 이름·LIKE 이스케이프·대기 중(NULL 및 비-Y 포함)을 정확히 구분한다")
    void searchesByEscapedNameAndRfltYnIncludingNullAsWaiting() {
        save("ALPHA_LIVE", "Y");
        save("BETA_100%_WAIT", "N");
        save("BETA_100X_WAIT", "N");
        save("GAMMA_BLANK_WAIT", "");
        save("DELTA_NULL_WAIT", null);
        bannerRepository.flush();

        PageRequest page = PageRequest.of(0, 20);
        assertThat(namesFor(bannerRepository.searchBanners(null, "Y", page)))
                .containsExactly(PREFIX + "ALPHA_LIVE");
        assertThat(namesFor(bannerRepository.searchBanners(null, "N", page)))
                .containsExactlyInAnyOrder(
                        PREFIX + "BETA_100%_WAIT",
                        PREFIX + "BETA_100X_WAIT",
                        PREFIX + "GAMMA_BLANK_WAIT",
                        PREFIX + "DELTA_NULL_WAIT");
        assertThat(namesFor(bannerRepository.searchBanners("%beta!_100!%%", "N", page)))
                .containsExactly(PREFIX + "BETA_100%_WAIT");
        assertThat(namesFor(bannerRepository.searchBanners("%alpha_live%", "N", page)))
                .isEmpty();
    }

    private List<String> namesFor(Page<Banner> result) {
        return result.getContent().stream()
                .map(Banner::getBnrNm)
                .filter(name -> name.startsWith(PREFIX))
                .toList();
    }

    private void save(String suffix, String rfltYn) {
        bannerRepository.save(Banner.builder()
                .bnrNm(PREFIX + suffix)
                .sortOrdr(1L)
                .rfltYn(rfltYn)
                .build());
    }
}
