package nuri.business.service.log;

import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.log.PrivacyLog;
import nuri.business.domain.log.PrivacyLogRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@DisplayName("PrivacyLogManageService 검색 조건 전달")
class PrivacyLogManageServiceTest {

    @Mock
    private PrivacyLogRepository privacyLogRepository;

    @InjectMocks
    private PrivacyLogManageService privacyLogManageService;

    @Test
    @DisplayName("검색어·시작일·종료일·쪽을 저장소의 제자리로 넘긴다")
    void forwardsKeywordAndPeriodInPlace() {
        // 네 값을 모두 다르게 둬야 자리 바꿈(시작일과 종료일, 검색 구분과 검색어)이 드러난다.
        BaseSearchDto search = new BaseSearchDto();
        search.setSearchCondition("CONDITION_NOT_KEYWORD");
        search.setSearchKeyword("PrivacyKeyword");
        search.setSearchKeywordFrom("20240401");
        search.setSearchKeywordTo("20240430");
        search.setPage(3);
        search.setSize(7);
        when(privacyLogRepository.searchPrivacyLogs(any(), any(), any(), any(Pageable.class)))
                .thenReturn(Page.<PrivacyLog>empty());

        privacyLogManageService.selectPrivacyLogList(search);

        ArgumentCaptor<Pageable> pageable = ArgumentCaptor.forClass(Pageable.class);
        verify(privacyLogRepository).searchPrivacyLogs(
                eq("PrivacyKeyword"),
                eq("20240401"),
                eq("20240430"),
                pageable.capture());
        assertThat(pageable.getValue().getPageNumber()).isEqualTo(2);
        assertThat(pageable.getValue().getPageSize()).isEqualTo(7);
    }
}
