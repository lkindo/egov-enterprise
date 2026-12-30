package nuri.api.controller.business.file;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.willThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;
import nuri.business.service.file.FileService;
import nuri.business.service.file.dto.MyAttachmentUsage;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.response.PageResponse;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

@WebMvcTest(MyAttachmentApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("MyAttachmentApiController 테스트")
class MyAttachmentApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private FileService fileService;

    @Test
    @DisplayName("내 첨부 사용량 조회는 Cache-Control no-store 와 사용량을 반환한다")
    void getMyAttachmentUsage_ReturnsNoStoreAndUsage() throws Exception {
        UUID detailId = UUID.randomUUID();
        var item = new MyAttachmentUsage.UsageItem(detailId, "sample.txt", 1024L);
        var usage = new MyAttachmentUsage(1024L, 10240L, new PageResponse<>(List.of(item), 1, 1, 10, 1));
        given(fileService.getMyAttachmentUsage(any(Pageable.class))).willReturn(usage);

        mockMvc.perform(get("/api/v1/me/attachments").param("page", "2").param("size", "25"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.usedBytes").value(1024))
                .andExpect(jsonPath("$.data.limitBytes").value(10240))
                .andExpect(jsonPath("$.data.list[0].detailId").value(detailId.toString()))
                .andExpect(jsonPath("$.data.list[0].originalName").value("sample.txt"));

        var pageableCaptor = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        verify(fileService).getMyAttachmentUsage(pageableCaptor.capture());
        org.assertj.core.api.Assertions.assertThat(pageableCaptor.getValue().getPageNumber()).isEqualTo(1);
        org.assertj.core.api.Assertions.assertThat(pageableCaptor.getValue().getPageSize()).isEqualTo(25);
    }

    @Test
    @DisplayName("유효한 UUID 삭제는 서비스에 위임하고 200 을 반환한다")
    void reclaimUnusedFile_ValidUuid_Returns200() throws Exception {
        UUID detailId = UUID.randomUUID();

        mockMvc.perform(delete("/api/v1/me/attachments/{detailId}", detailId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(fileService).reclaimUnusedFile(detailId);
    }

    @Test
    @DisplayName("형식이 잘못된 detailId 삭제는 서비스 호출 전에 400 으로 거부한다")
    void reclaimUnusedFile_InvalidUuid_Returns400() throws Exception {
        mockMvc.perform(delete("/api/v1/me/attachments/not-a-uuid"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(fileService);
    }

    @Test
    @DisplayName("업무에 귀속되었거나 본인 파일이 아니면 403 을 반환한다")
    void reclaimUnusedFile_AccessDenied_Returns403() throws Exception {
        UUID detailId = UUID.randomUUID();
        willThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .given(fileService).reclaimUnusedFile(detailId);

        mockMvc.perform(delete("/api/v1/me/attachments/{detailId}", detailId))
                .andExpect(status().isForbidden());
    }

    @Test
    @DisplayName("동시 변경 충돌은 409 를 반환한다")
    void reclaimUnusedFile_ConcurrentModification_Returns409() throws Exception {
        UUID detailId = UUID.randomUUID();
        willThrow(new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION))
                .given(fileService).reclaimUnusedFile(detailId);

        mockMvc.perform(delete("/api/v1/me/attachments/{detailId}", detailId))
                .andExpect(status().isConflict());
    }

    @Test
    @DisplayName("존재하지 않는 첨부 삭제는 404 를 반환한다")
    void reclaimUnusedFile_NotFound_Returns404() throws Exception {
        UUID detailId = UUID.randomUUID();
        willThrow(new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND))
                .given(fileService).reclaimUnusedFile(detailId);

        mockMvc.perform(delete("/api/v1/me/attachments/{detailId}", detailId))
                .andExpect(status().isNotFound());
    }
}
