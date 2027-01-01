package nuri.api.controller.business.admin.content.banner;

import nuri.business.test.BaseControllerTest;

import nuri.business.service.promotion.banner.BannerService;
import nuri.business.service.promotion.banner.dto.BannerDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import java.util.Collections;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@DisplayName("BannerApiController 테스트")
class BannerApiControllerTest extends BaseControllerTest {

    private BannerService bannerService;
    private tools.jackson.databind.ObjectMapper objectMapper = tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build();

    @Override
    protected Object getController() {
        bannerService = mock(BannerService.class);
        return new BannerApiController(bannerService);
    }

    @Override
    protected HandlerMethodArgumentResolver[] getCustomArgumentResolvers() {
        return new HandlerMethodArgumentResolver[] { nuri.business.support.PageableTestResolvers.standard() };
    }

    @Test
    @DisplayName("배너 목록 조회 - 성공")
    void getBanners_success() throws Exception {
        when(bannerService.getBannerList(eq("test"), eq("Y"), any())).thenReturn(new PageImpl<>(Collections.emptyList()));
        mockMvc.perform(get("/api/v1/admin/system/banners")
                .param("keyword", "test")
                .param("rfltYn", "Y"))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("배너 상세 조회 - 성공")
    void getBanner_success() throws Exception {
        when(bannerService.getBanner(1L)).thenReturn(BannerDto.builder().build());
        mockMvc.perform(get("/api/v1/admin/system/banners/1")).andExpect(status().isOk());
    }

    @Test
    @DisplayName("배너 등록/수정/삭제 - 성공")
    void banner_crud_success() throws Exception {
        BannerDto dto = BannerDto.builder().bnrNm("Test Banner").build();

        mockMvc.perform(post("/api/v1/admin/system/banners")
                .contentType(MediaType.APPLICATION_JSON).content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated());

        mockMvc.perform(put("/api/v1/admin/system/banners/1")
                .contentType(MediaType.APPLICATION_JSON).content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk());

        mockMvc.perform(delete("/api/v1/admin/system/banners/1").param("version", "2")).andExpect(status().isOk());
        org.mockito.Mockito.verify(bannerService).deleteBanner(1L, 2);
    }

    @Test
    @DisplayName("메인화면용 배너 목록 조회 - 성공")
    void getReflectedBanners_success() throws Exception {
        when(bannerService.getReflectedBanners()).thenReturn(Collections.emptyList());
        mockMvc.perform(get("/api/v1/admin/system/banners/reflected")).andExpect(status().isOk());
    }

    @Test
    @DisplayName("배너 정렬 순서가 음수이면 등록·수정 모두 400으로 거부한다")
    void banner_rejectsNegativeSortOrdr() throws Exception {
        BannerDto dto = BannerDto.builder().bnrNm("Test Banner").sortOrdr(-1L).build();

        mockMvc.perform(post("/api/v1/admin/system/banners")
                .contentType(MediaType.APPLICATION_JSON).content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isBadRequest());

        mockMvc.perform(put("/api/v1/admin/system/banners/1")
                .contentType(MediaType.APPLICATION_JSON).content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isBadRequest());

        verify(bannerService, never()).insertBanner(any());
        verify(bannerService, never()).updateBanner(any());
    }
}
