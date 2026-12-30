package nuri.api.controller.foundation.controller.system.job;

import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.willThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.List;
import nuri.business.service.system.job.DurableJobAdministrationService;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

@WebMvcTest(DurableJobApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("DurableJobApiController 테스트")
class DurableJobApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private DurableJobAdministrationService service;

    @Test
    @DisplayName("목록 조회는 status·type·페이지 인자를 전달하고 PageResponse 형태로 반환한다")
    void getJobs_ForwardsFiltersAndReturnsPageResponse() throws Exception {
        var row = new DurableJobAdministrationService.Status(
                "42", "FILE_DELETE", "FAILED", 3,
                LocalDateTime.of(2026, 12, 30, 9, 0),
                null, true);
        given(service.getJobs(1, 50, "FAILED", "FILE_DELETE"))
                .willReturn(new PageImpl<>(List.of(row), PageRequest.of(1, 50), 101));

        mockMvc.perform(get("/api/v1/admin/system/durable-jobs")
                        .param("page", "2")
                        .param("size", "50")
                        .param("status", "FAILED")
                        .param("type", "FILE_DELETE"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].id").value("42"))
                .andExpect(jsonPath("$.data.list[0].type").value("FILE_DELETE"))
                .andExpect(jsonPath("$.data.list[0].status").value("FAILED"))
                .andExpect(jsonPath("$.data.list[0].retryable").value(true))
                .andExpect(jsonPath("$.data.total").value(101))
                .andExpect(jsonPath("$.data.page").value(2))
                .andExpect(jsonPath("$.data.size").value(50));

        verify(service).getJobs(eq(1), eq(50), eq("FAILED"), eq("FILE_DELETE"));
    }

    @Test
    @DisplayName("유효한 작업 번호 재처리는 BigInteger 로 변환해 서비스에 위임한다")
    void retry_ValidJobSn_DelegatesToService() throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/durable-jobs/1234567890123456789012/retry"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(service).retry(new BigInteger("1234567890123456789012"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"0", "abc", "012", "12345678901234567890123"})
    @DisplayName("형식이 잘못된 작업 번호는 서비스 호출 전에 400 으로 거부한다")
    void retry_InvalidJobSn_Returns400(String jobSn) throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/durable-jobs/{jobSn}/retry", jobSn))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(service);
    }

    @Test
    @DisplayName("존재하지 않는 작업 재처리는 404 를 반환한다")
    void retry_NotFound_Returns404() throws Exception {
        willThrow(new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND))
                .given(service).retry(BigInteger.valueOf(99));

        mockMvc.perform(post("/api/v1/admin/system/durable-jobs/99/retry"))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("재처리할 수 없는 상태의 작업은 INVALID_STATE 에 따라 400 을 반환한다")
    void retry_InvalidState_Returns400() throws Exception {
        willThrow(new BusinessException(CommonErrorCode.INVALID_STATE))
                .given(service).retry(BigInteger.valueOf(77));

        mockMvc.perform(post("/api/v1/admin/system/durable-jobs/77/retry"))
                .andExpect(status().isBadRequest());
    }
}
