package nuri.business.service.event;

import nuri.business.domain.event.EventInfoRepository;
import nuri.business.domain.event.ExternalHrRepository;
import nuri.business.support.PersistenceTestSupport;
import nuri.foundation.core.audit.SensitiveAuditPort;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;

/**
 * 서비스가 붙이는 정렬이 실제 질의에서 통하는지 본다. 모의 저장소 시험은 넘긴 정렬 값만 보므로, 속성 이름이 엔티티와
 * 맞지 않으면 운영에서만 500 이 난다. 순서 값 자체는 서비스의 단위 시험이 본다.
 */
@DisplayName("외부 인력 목록의 정렬 속성")
class ExternalHrListOrderPersistenceTest extends PersistenceTestSupport {

    private static final Pageable FIRST_PAGE = PageRequest.of(0, 10);

    @Autowired
    private ExternalHrRepository externalHrRepository;

    @Test
    @DisplayName("외부 인력 목록은 모든 검색 갈래가 고유키를 붙인 순서로 질의된다")
    void externalHrListQueriesWithItsTieBreaker() {
        ExternalHrService externalHrs = new ExternalHrService(
                externalHrRepository, mock(EventInfoRepository.class), mock(SensitiveAuditPort.class));

        assertThatCode(() -> {
            externalHrs.getExternalHrList(null, null, FIRST_PAGE);
            externalHrs.getExternalHrList(1L, null, FIRST_PAGE);
            externalHrs.getExternalHrList(null, "없는 사람", FIRST_PAGE);
            externalHrs.getExternalHrList(1L, "없는 사람", FIRST_PAGE);
        }).doesNotThrowAnyException();
    }
}
