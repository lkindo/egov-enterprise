package nuri.business.domain.code;

import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import jakarta.persistence.EntityManager;

import static org.assertj.core.api.Assertions.assertThat;

class CommonCodePersistenceTest extends PersistenceTestSupport {

    @Autowired
    private EntityManager entityManager;

    @Autowired
    private CommonCodeCategoryRepository categoryRepository;

    @Autowired
    private CommonCodeGroupRepository groupRepository;

    @Autowired
    private CommonCodeRepository codeRepository;

    @Test
    @DisplayName("공통분류코드 검색 기능 테스트")
    void searchCommonCodeCategories() {
        // given
        categoryRepository.save(CommonCodeCategory.builder()
                .clsfCd("C01")
                .clsfCdNm("테스트 분류")
                .useYn("Y")
                .build());

        // when
        Page<CommonCodeCategory> result = categoryRepository.searchCommonCodeCategories("2", "테스트", PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
    }

    @Test
    @DisplayName("공통그룹코드 검색 기능 테스트")
    void searchCommonCodeGroups() {
        // given
        categoryRepository.save(CommonCodeCategory.builder()
                .clsfCd("C02")
                .clsfCdNm("테스트 분류2")
                .useYn("Y")
                .build());

        groupRepository.save(CommonCodeGroup.builder()
                .cdId("G01")
                .cdIdNm("테스트 그룹")
                .clsfCd("C02")
                .useYn("Y")
                .build());

        // when
        Page<CommonCodeGroupProjection> result = groupRepository.searchCommonCodeGroups("2", "테스트", PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
    }

    @Test
    @DisplayName("공통상세코드 검색 기능 테스트")
    void searchCommonCodeDetails() {
        // given
        groupRepository.save(CommonCodeGroup.builder()
                .cdId("G02")
                .cdIdNm("테스트 그룹2")
                .clsfCd("C03")
                .useYn("Y")
                .build());

        codeRepository.save(CommonCode.builder()
                .cdId("G02")
                .dtlCd("CODE01")
                .dtlCdNm("테스트 코드")
                .useYn("Y")
                .build());

        // when
        Page<CommonCodeDetailProjection> result = codeRepository.searchCommonCodeDetails("3", "테스트", PageRequest.of(0, 10));

        // then
        assertThat(result.getContent()).isNotEmpty();
    }

    @Test
    @DisplayName("공통분류코드 CRUD 테스트")
    void categoryCrud() {
        // given
        CommonCodeCategory category = CommonCodeCategory.builder()
                .clsfCd("C99")
                .clsfCdNm("CRUD 테스트")
                .build();

        // when: Save
        categoryRepository.save(category);
        categoryRepository.flush();
        entityManager.clear();

        // then: Find
        CommonCodeCategory saved = categoryRepository.findById("C99").orElseThrow();
        assertThat(saved.getClsfCdNm()).isEqualTo("CRUD 테스트");

        // when: Update
        saved.update("수정된 이름", "설명", "Y");
        categoryRepository.save(saved);
        categoryRepository.flush();
        entityManager.clear();

        // then: Verify Update
        CommonCodeCategory updated = categoryRepository.findById("C99").orElseThrow();
        assertThat(updated.getClsfCdNm()).isEqualTo("수정된 이름");
    }

    @Test
    @DisplayName("공통그룹코드 CRUD 테스트")
    void groupCrud() {
        // given
        CommonCodeGroup group = CommonCodeGroup.builder()
                .cdId("GRP99")
                .cdIdNm("그룹 테스트")
                .clsfCd("C01")
                .build();

        // when: Save
        groupRepository.save(group);
        groupRepository.flush();
        entityManager.clear();

        // then: Find
        CommonCodeGroup saved = groupRepository.findById("GRP99").orElseThrow();
        assertThat(saved.getCdIdNm()).isEqualTo("그룹 테스트");

        // when: Update
        saved.update("수정된 그룹", "설명", "Y");
        groupRepository.save(saved);
        groupRepository.flush();
        entityManager.clear();

        // then: Verify Update
        CommonCodeGroup updated = groupRepository.findById("GRP99").orElseThrow();
        assertThat(updated.getCdIdNm()).isEqualTo("수정된 그룹");
    }

    @Test
    @DisplayName("공통상세코드 CRUD 테스트")
    void codeCrud() {
        // given
        CommonCode code = CommonCode.builder()
                .cdId("G01")
                .dtlCd("DET99")
                .dtlCdNm("상세 테스트")
                .build();

        // when: Save
        codeRepository.save(code);
        codeRepository.flush();
        entityManager.clear();

        // then: Find
        CommonCodeId id = new CommonCodeId("G01", "DET99");
        CommonCode saved = codeRepository.findById(id).orElseThrow();
        assertThat(saved.getDtlCdNm()).isEqualTo("상세 테스트");

        // when: Update
        saved.update("수정된 상세", "설명", "Y");
        codeRepository.save(saved);
        codeRepository.flush();
        entityManager.clear();

        // then: Verify Update
        CommonCode updated = codeRepository.findById(id).orElseThrow();
        assertThat(updated.getDtlCdNm()).isEqualTo("수정된 상세");
    }

    @Test
    @DisplayName("공통분류·그룹·상세 검색은 대소문자를 구분하지 않고 LIKE 와일드카드(%_!)를 문자로 찾는다")
    void searchesIgnoreCaseAndEscapeLikeWildcards() {
        categoryRepository.save(CommonCodeCategory.builder()
                .clsfCd("CA1").clsfCdNm("Alpha 100%_!Cat").useYn("Y").build());
        categoryRepository.save(CommonCodeCategory.builder()
                .clsfCd("CA2").clsfCdNm("Alpha 100XXCat").useYn("Y").build());
        categoryRepository.save(CommonCodeCategory.builder()
                .clsfCd("CA3").clsfCdNm("Alpha 100%_Cat").useYn("Y").build());
        groupRepository.save(CommonCodeGroup.builder()
                .cdId("GA1").cdIdNm("Beta 100%_!Grp").clsfCd("CA1").useYn("Y").build());
        groupRepository.save(CommonCodeGroup.builder()
                .cdId("GA2").cdIdNm("Beta 100XXGrp").clsfCd("CA1").useYn("Y").build());
        groupRepository.save(CommonCodeGroup.builder()
                .cdId("GA3").cdIdNm("Beta 100%_Grp").clsfCd("CA1").useYn("Y").build());
        codeRepository.save(CommonCode.builder()
                .cdId("GA1").dtlCd("DA1").dtlCdNm("Gamma 100%_!Dtl").useYn("Y").build());
        codeRepository.save(CommonCode.builder()
                .cdId("GA1").dtlCd("DA2").dtlCdNm("Gamma 100XXDtl").useYn("Y").build());
        codeRepository.save(CommonCode.builder()
                .cdId("GA1").dtlCd("DA3").dtlCdNm("Gamma 100%_Dtl").useYn("Y").build());
        categoryRepository.flush();
        groupRepository.flush();
        codeRepository.flush();
        entityManager.clear();

        assertThat(categoryRepository.searchCommonCodeCategories("2", "alpha 100%_!cat", PageRequest.of(0, 10)).getContent())
                .extracting(CommonCodeCategory::getClsfCd).containsExactly("CA1");
        assertThat(categoryRepository.searchCommonCodeCategories("1", "ca1", PageRequest.of(0, 10)).getContent())
                .extracting(CommonCodeCategory::getClsfCd).containsExactly("CA1");
        assertThat(groupRepository.searchCommonCodeGroups("2", "beta 100%_!grp", PageRequest.of(0, 10)).getContent())
                .extracting(CommonCodeGroupProjection::getCdId).containsExactly("GA1");
        assertThat(groupRepository.searchCommonCodeGroups("1", "ga1", PageRequest.of(0, 10)).getContent())
                .extracting(CommonCodeGroupProjection::getCdId).containsExactly("GA1");
        assertThat(codeRepository.searchCommonCodeDetails("3", "gamma 100%_!dtl", PageRequest.of(0, 10)).getContent())
                .extracting(CommonCodeDetailProjection::getDtlCd).containsExactly("DA1");
        assertThat(codeRepository.searchCommonCodeDetails("2", "da1", PageRequest.of(0, 10)).getContent())
                .extracting(CommonCodeDetailProjection::getDtlCd).containsExactly("DA1");
    }
}
