package nuri.business.domain.scrap;

import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.security.audit.LoginUserAuditorAware;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 스크랩 보관함 목록의 순서를 고정한다(2026-11-16).
 *
 * <p>컨트롤러는 요청 정렬을 받지 않으므로 순서는 저장소 메서드가 정한다. 종전 메서드는 정렬이 없어 DB 가 돌려주는 순서로 쪽을 나눴고,
 * 쪽을 넘기면 같은 항목이 다시 나오거나 빠질 수 있었다.
 */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("ScrapRepository 테스트")
class ScrapRepositoryTest {

    @TestConfiguration
    static class TestConfig {
        @Bean
        public JPAQueryFactory jpaQueryFactory(EntityManager em) {
            return new JPAQueryFactory(em);
        }
    }

    @Autowired
    private ScrapRepository scrapRepository;

    private Scrap save(String name, String useYn) {
        return scrapRepository.saveAndFlush(Scrap.builder()
                .scrapNm(name)
                .scrapUrl("/board/posts/" + name)
                .useYn(useYn)
                .build());
    }

    @Test
    @DisplayName("보관함 목록은 최근 스크랩부터 쪽을 나누고, 쪽을 넘겨도 겹치거나 빠지지 않는다")
    void pagesNewestFirstWithoutOverlap() {
        Scrap first = save("first", "Y");
        save("hidden", "N");
        Scrap second = save("second", "Y");
        Scrap third = save("third", "Y");
        String owner = first.getFrstRgtrId();

        var firstPage = scrapRepository.findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(owner, "Y", PageRequest.of(0, 2));
        var secondPage = scrapRepository.findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(owner, "Y", PageRequest.of(1, 2));

        assertThat(firstPage.getContent()).extracting(Scrap::getScrapSn)
                .containsExactly(third.getScrapSn(), second.getScrapSn());
        assertThat(secondPage.getContent()).extracting(Scrap::getScrapSn)
                .containsExactly(first.getScrapSn());
        assertThat(firstPage.getTotalElements()).isEqualTo(3);
    }

    @Test
    @DisplayName("검색은 이름·URL·설명의 대소문자를 무시하고 %, _, ! 와일드카드와 NULL 열·타 소유자·비활성 행을 안전하게 처리한다")
    void searchByOwnerAndUseYn_filtersCaseInsensitiveAndEscapesWildcards() {
        Scrap byName = scrapRepository.saveAndFlush(Scrap.builder()
                .scrapNm("Spring Guide").scrapUrl("https://example.org/a").scrapExpln(null).useYn("Y").build());
        Scrap byUrl = scrapRepository.saveAndFlush(Scrap.builder()
                .scrapNm("문서").scrapUrl("https://EXAMPLE.com/docs/100%_a!b").scrapExpln(null).useYn("Y").build());
        Scrap byExpln = scrapRepository.saveAndFlush(Scrap.builder()
                .scrapNm("메모").scrapUrl(null).scrapExpln("중요 참고 자료").useYn("Y").build());
        scrapRepository.saveAndFlush(Scrap.builder()
                .scrapNm("Spring Hidden").scrapUrl("https://example.org/h").scrapExpln("참고").useYn("N").build());
        String owner = byName.getFrstRgtrId();

        assertThat(scrapRepository.searchByOwnerAndUseYn(owner, "Y", null, PageRequest.of(0, 10)).getContent())
                .extracting(Scrap::getScrapSn)
                .containsExactly(byExpln.getScrapSn(), byUrl.getScrapSn(), byName.getScrapSn());
        assertThat(scrapRepository.searchByOwnerAndUseYn(owner, "Y", "%spring%", PageRequest.of(0, 10)).getContent())
                .extracting(Scrap::getScrapSn)
                .containsExactly(byName.getScrapSn());
        assertThat(scrapRepository.searchByOwnerAndUseYn(owner, "Y", "%100!%!_a!!b%", PageRequest.of(0, 10)).getContent())
                .extracting(Scrap::getScrapSn)
                .containsExactly(byUrl.getScrapSn());
        assertThat(scrapRepository.searchByOwnerAndUseYn(owner, "Y", "%참고%", PageRequest.of(0, 10)).getContent())
                .extracting(Scrap::getScrapSn)
                .containsExactly(byExpln.getScrapSn());
        assertThat(scrapRepository.searchByOwnerAndUseYn("other-owner", "Y", null, PageRequest.of(0, 10)).getContent())
                .isEmpty();
    }
}
