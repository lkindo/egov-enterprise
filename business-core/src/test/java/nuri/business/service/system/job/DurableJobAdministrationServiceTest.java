package nuri.business.service.system.job;

import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.security.core.context.SecurityContextHolder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
@DisplayName("DurableJobAdministrationService 단위 테스트")
class DurableJobAdministrationServiceTest {

    private static final PageRequest NEWEST_FIRST = PageRequest.of(0, 20, Sort.by(Sort.Direction.DESC, "jobSn"));

    @InjectMocks
    private DurableJobAdministrationService service;

    @Mock
    private DurableJobRepository repository;

    @Mock
    private SensitiveAuditPort audit;

    @BeforeEach
    void authorize() {
        // DWORK_READ 는 기본 그룹이 없는 권한이라 직접 준다.
        var reader = nuri.foundation.security.service.CustomUserDetails.builder().userId("fixture").esntlId("FIXTURE_ESNTL")
                .enabled(true).permissions(java.util.List.of("DWORK_READ")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(reader, null, reader.getAuthorities()));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("상태를 비우면 전체를 최신순으로 읽는다")
    void listsAllWhenStatusIsBlank() {
        given(repository.findAll(any(org.springframework.data.domain.Pageable.class))).willReturn(Page.empty());

        service.getJobs(0, 20, null);
        service.getJobs(0, 20, " ");

        verify(repository, org.mockito.Mockito.times(2)).findAll(NEWEST_FIRST);
        verify(repository, never()).findByPrcsSttsNm(anyString(), any());
    }

    @Test
    @DisplayName("상태를 주면 그 상태만 최신순으로 읽는다 — 관리자 홈의 실패 신호가 FAILED 로 연다")
    void filtersByStatus() {
        given(repository.findByPrcsSttsNm(anyString(), any())).willReturn(Page.empty());

        service.getJobs(0, 20, "failed");

        verify(repository).findByPrcsSttsNm("FAILED", NEWEST_FIRST);
        verify(repository, never()).findAll(any(org.springframework.data.domain.Pageable.class));
    }

    @Test
    @DisplayName("어휘 밖의 상태는 조용히 0건으로 두지 않고 400 으로 거부한다")
    void rejectsUnknownStatus() {
        assertThatThrownBy(() -> service.getJobs(0, 20, "DONE"))
                .isInstanceOfSatisfying(BusinessException.class, error -> {
                    assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
                    assertThat(error.getMessage()).doesNotContain("DONE");
                });

        verifyNoInteractions(repository);
    }

    @Test
    @DisplayName("작업 유형 단독 필터와 상태·유형 조합 필터가 각각 맞는 저장소 메서드를 호출한다")
    void filtersByTypeAndCombinedStatusAndType() {
        given(repository.findByJobSeNm("FILE_DELETE", NEWEST_FIRST)).willReturn(Page.empty());
        given(repository.findByPrcsSttsNmAndJobSeNm("FAILED", "MAIL_DELIVERY", NEWEST_FIRST)).willReturn(Page.empty());

        service.getJobs(0, 20, null, " file_delete ");
        service.getJobs(0, 20, "failed", "mail_delivery");

        verify(repository).findByJobSeNm("FILE_DELETE", NEWEST_FIRST);
        verify(repository).findByPrcsSttsNmAndJobSeNm("FAILED", "MAIL_DELIVERY", NEWEST_FIRST);
    }

    @Test
    @DisplayName("어휘 밖의 작업 유형은 400 으로 거부한다")
    void rejectsUnknownType() {
        assertThatThrownBy(() -> service.getJobs(0, 20, null, "UNKNOWN_JOB"))
                .isInstanceOfSatisfying(BusinessException.class, error -> {
                    assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
                    assertThat(error.getMessage()).doesNotContain("UNKNOWN_JOB");
                });

        verifyNoInteractions(repository);
    }
}
