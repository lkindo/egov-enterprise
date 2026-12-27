package nuri.business.repository.code;

import nuri.business.domain.code.AdministCode;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("AdministCodeRepository 검색·필터 통합 테스트")
class AdministCodeSearchTest extends PersistenceTestSupport {

    @Autowired
    private AdministCodeRepository administCodeRepository;

    private static final PageRequest FIRST_PAGE = PageRequest.of(0, 10, Sort.by(Sort.Direction.ASC, "admdstCd"));

    @BeforeEach
    void setUp() {
        administCodeRepository.deleteAll();
        administCodeRepository.save(AdministCode.builder()
                .admdstCd("9100000001").admdstSeCd("1").admdstZoneNm("Alpha District").useYn("Y").build());
        administCodeRepository.save(AdministCode.builder()
                .admdstCd("9100000002").admdstSeCd("2").admdstZoneNm("Beta_Zone%Test!").useYn("N").build());
        administCodeRepository.save(AdministCode.builder()
                .admdstCd("9200000003").admdstSeCd("1").admdstZoneNm("Gamma Town").useYn("N").build());
        administCodeRepository.flush();
    }

    @Test
    @DisplayName("행정구역명과 식별 코드를 대소문자 구분 없이 함께 검색한다")
    void searchesNameAndCodeCaseInsensitively() {
        Page<AdministCode> byName = administCodeRepository.searchAdministCodes("%alpha%", null, null, FIRST_PAGE);
        assertThat(byName.getContent()).extracting(AdministCode::getAdmdstCd).containsExactly("9100000001");

        Page<AdministCode> byCode = administCodeRepository.searchAdministCodes("%920000%", null, null, FIRST_PAGE);
        assertThat(byCode.getContent()).extracting(AdministCode::getAdmdstCd).containsExactly("9200000003");
    }

    @Test
    @DisplayName("LIKE 와일드카드(%·_·!)를 이스케이프해 리터럴 문자로 찾는다")
    void escapesLikeWildcards() {
        Page<AdministCode> matched = administCodeRepository.searchAdministCodes("%!_zone!%%", null, null, FIRST_PAGE);
        assertThat(matched.getContent()).extracting(AdministCode::getAdmdstCd).containsExactly("9100000002");

        Page<AdministCode> unmatched = administCodeRepository.searchAdministCodes("%beta!%%", null, null, FIRST_PAGE);
        assertThat(unmatched.getTotalElements()).isZero();
    }

    @Test
    @DisplayName("구분 코드와 사용 여부 조합 필터가 목록과 총 건수에 동일하게 적용된다")
    void filtersBySectionCodeAndUseYn() {
        Page<AdministCode> result = administCodeRepository.searchAdministCodes(null, "1", "N", FIRST_PAGE);
        assertThat(result.getContent()).extracting(AdministCode::getAdmdstCd).containsExactly("9200000003");
        assertThat(result.getTotalElements()).isEqualTo(1);
    }
}
