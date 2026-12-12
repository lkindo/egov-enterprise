package nuri.business.service.code;

import nuri.business.domain.code.AdministCode;
import nuri.business.domain.code.InstitutionCode;
import nuri.business.domain.code.InstitutionCodeRecptnLog;
import nuri.business.domain.code.InstitutionCodeRecptnLog.InstitutionCodeRecptnLogId;
import nuri.business.domain.code.InstitutionCodeRecptnLogRepository;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.repository.code.AdministCodeRepository;
import nuri.business.repository.code.InstitutionCodeRepository;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;

import java.util.List;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 서비스가 붙이는 정렬이 실제 질의에서 통하는지 본다. 모의 저장소 시험은 넘긴 정렬 값만 보므로, 속성 이름이 엔티티와
 * 맞는지(복합키 안쪽 열 포함)와 쪽을 이어 붙였을 때의 실제 순서는 여기서 확인한다.
 */
@DisplayName("기관코드·수신 이력·행정코드 목록의 쪽 순서")
class CodeListOrderPersistenceTest extends PersistenceTestSupport {

    @Autowired
    private InstitutionCodeRepository institutionCodeRepository;

    @Autowired
    private InstitutionCodeRecptnLogRepository recptnLogRepository;

    @Autowired
    private AdministCodeRepository administCodeRepository;

    @Test
    @DisplayName("수신 이력은 최근 발생일이 먼저이고, 같은 날은 기관코드·작업 순번으로 갈라 쪽이 중복·누락 없이 이어진다")
    void receptionPagesFollowOccurrenceDateThenKey() {
        // 저장 순서와 복합키 순서 어느 쪽도 기대 순서와 같지 않게 넣는다 — 정렬 없이 읽으면 붉다.
        recptnLogRepository.saveAll(List.of(
                reception("20240101", "ORD0002", 1L),
                reception("20240301", "ORD0001", 1L),
                reception("20240301", "ORD0001", 2L),
                reception("20240201", "ORD0009", 1L),
                reception("20240301", "ORD0000", 5L)));
        recptnLogRepository.flush();
        InstitutionCodeService service = new InstitutionCodeService(institutionCodeRepository, recptnLogRepository);

        List<String> rows = Stream.of(1, 2, 3)
                .flatMap(page -> service.selectInstitutionCodeRecptnList(search("ORD000", page, 2)).stream())
                .map(row -> row.getOcrnYmd() + ":" + row.getInstCd() + ":" + row.getJobSn())
                .toList();

        assertThat(rows).containsExactly(
                "20240301:ORD0000:5",
                "20240301:ORD0001:2",
                "20240301:ORD0001:1",
                "20240201:ORD0009:1",
                "20240101:ORD0002:1");
    }

    @Test
    @DisplayName("기관코드와 행정코드 목록은 코드순으로 쪽이 이어진다")
    void codeListsPageByCode() {
        institutionCodeRepository.saveAll(List.of(
                InstitutionCode.builder().instCd("ORDC003").allInstNm("순서 기관 3").build(),
                InstitutionCode.builder().instCd("ORDC001").allInstNm("순서 기관 1").build(),
                InstitutionCode.builder().instCd("ORDC002").allInstNm("순서 기관 2").build()));
        institutionCodeRepository.flush();
        administCodeRepository.saveAll(List.of(
                administ("ORD0000003"), administ("ORD0000001"), administ("ORD0000002")));
        administCodeRepository.flush();
        InstitutionCodeService institutionService =
                new InstitutionCodeService(institutionCodeRepository, recptnLogRepository);
        AdministCodeService administService = new AdministCodeService(administCodeRepository);

        List<String> institutions = Stream.of(1, 2)
                .flatMap(page -> institutionService.selectInstitutionCodeList(search("ORDC00", page, 2)).stream())
                .map(row -> row.getInstCd())
                .toList();
        List<String> administs = Stream.of(0, 1)
                .flatMap(page -> administService.getAdministCodeList("순서 구역", PageRequest.of(page, 2)).stream())
                .map(row -> row.getAdmdstCd())
                .toList();

        assertThat(institutions).containsExactly("ORDC001", "ORDC002", "ORDC003");
        assertThat(administs).containsExactly("ORD0000001", "ORD0000002", "ORD0000003");
    }

    private static BaseSearchDto search(String keyword, int pageIndex, int pageUnit) {
        BaseSearchDto search = new BaseSearchDto();
        search.setSearchKeyword(keyword);
        search.setPageIndex(pageIndex);
        search.setPageUnit(pageUnit);
        return search;
    }

    private static InstitutionCodeRecptnLog reception(String occurredOn, String institutionCode, long jobSequence) {
        return InstitutionCodeRecptnLog.builder()
                .id(new InstitutionCodeRecptnLogId(occurredOn, institutionCode, jobSequence))
                .allInstNm("순서 기관")
                .build();
    }

    private static AdministCode administ(String code) {
        return AdministCode.builder()
                .admdstCd(code)
                .admdstSeCd("1")
                .admdstZoneNm("순서 구역 " + code)
                .upAdmdstCd("")
                .useYn("Y")
                .crtYmd("20260101")
                .build();
    }
}
