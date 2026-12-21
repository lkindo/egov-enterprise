package nuri.api.controller.business.operation;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.mockito.Mockito.verify;
import static org.mockito.ArgumentMatchers.eq;

import nuri.business.domain.event.ExternalHr;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.event.ExternalHrService;
import nuri.business.service.event.dto.ExternalHrDto;
import nuri.business.service.event.dto.ExternalHrListItemDto;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.core.annotation.PrivacyAccess;
import nuri.foundation.core.audit.PrivacySubject;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.lang.reflect.Method;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 외부인사 API 검증 — 컨트롤러 테스트가 <b>하나도 없던</b> 엔드포인트다.
 *
 * <p>이 응답에는 성명·생년월일·전화번호·이메일이 실린다. 즉 <b>타인의 개인정보</b>이며,
 * 그래서 조회에 {@link PrivacyAccess} 가 붙어 접근 증적이 {@code tb_privacy_log} 에 남는다.
 * 그 애노테이션이 사라지면 개인정보가 <b>증적 없이</b> 조회되므로 존재를 계약으로 고정한다.
 */
@WebMvcTest(ExternalHrApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("ExternalHrApiController 테스트")
class ExternalHrApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private ExternalHrService externalHrService;

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("외부인사 목록을 페이지로 조회한다")
    void getAllExternalHr_returnsPage() throws Exception {
        ExternalHrListItemDto dto = ExternalHrListItemDto.from(ExternalHr.builder()
                .evntSn(1L)
                .otsdHrId("HR001")
                .otsdHrNm("홍길동")
                .brdtYmd("19900101")
                .mdTelno("1234")
                .emlAddr("hong@example.com")
                .build());
        Page<ExternalHrListItemDto> page = new PageImpl<>(List.of(dto));
        given(externalHrService.getExternalHrList(any(), any(), any(Pageable.class))).willReturn(page);

        mockMvc.perform(get("/api/v1/admin/operation/external-hr").accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list").isArray())
                .andExpect(jsonPath("$.data.list[0].otsdHrNm").value("홍길동"))
                .andExpect(jsonPath("$.data.list[0].brdtYmd").value("1990****"))
                .andExpect(jsonPath("$.data.list[0].mdTelno").value("****"))
                .andExpect(jsonPath("$.data.list[0].emlAddr").value("ho***@example.com"));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("성명 검색어를 서비스까지 전달한다")
    void getAllExternalHr_passesNameFilter() throws Exception {
        given(externalHrService.getExternalHrList(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));

        mockMvc.perform(get("/api/v1/admin/operation/external-hr")
                        .param("name", "홍길")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());

        org.mockito.ArgumentCaptor<String> captor = org.mockito.ArgumentCaptor.forClass(String.class);
        org.mockito.Mockito.verify(externalHrService).getExternalHrList(
                org.mockito.ArgumentMatchers.isNull(), captor.capture(), any(Pageable.class));
        assertThat(captor.getValue()).isEqualTo("홍길");
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("성명·행사 검색어가 없으면 null 로 전달한다")
    void getAllExternalHr_withoutNamePassesNull() throws Exception {
        given(externalHrService.getExternalHrList(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));

        mockMvc.perform(get("/api/v1/admin/operation/external-hr").accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());

        verify(externalHrService).getExternalHrList(
                org.mockito.ArgumentMatchers.isNull(), org.mockito.ArgumentMatchers.isNull(), any(Pageable.class));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("행사 번호 필터(evntSn)를 서비스까지 전달한다")
    void getAllExternalHr_passesEvntSnFilter() throws Exception {
        given(externalHrService.getExternalHrList(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));

        mockMvc.perform(get("/api/v1/admin/operation/external-hr")
                        .param("evntSn", "7")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());

        verify(externalHrService).getExternalHrList(eq(7L), org.mockito.ArgumentMatchers.isNull(), any(Pageable.class));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("외부인사 단건 상세 조회는 원문을 반환하고 정보주체·개인정보 증적·권한 계약을 따른다")
    void getExternalHr_returnsDetailAndMarksPrivacyAccessAndSubject() throws Exception {
        ExternalHrDto dto = ExternalHrDto.builder()
                .evntSn(1L)
                .otsdHrId("HR001")
                .otsdHrNm("홍길동")
                .brdtYmd("19900101")
                .mdTelno("1234")
                .emlAddr("hong@example.com")
                .build();
        given(externalHrService.getExternalHr(1L, "HR001")).willReturn(dto);

        mockMvc.perform(get("/api/v1/admin/operation/external-hr/1/HR001").accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.brdtYmd").value("19900101"))
                .andExpect(jsonPath("$.data.mdTelno").value("1234"))
                .andExpect(jsonPath("$.data.emlAddr").value("hong@example.com"))
                .andExpect(request().attribute(PrivacySubject.REQUEST_ATTRIBUTE, org.hamcrest.Matchers.nullValue()));

        Method handler = ExternalHrApiController.class.getMethod("getExternalHr", Long.class, String.class);
        PrivacyAccess annotation = handler.getAnnotation(PrivacyAccess.class);
        assertThat(annotation).isNotNull();
        assertThat(annotation.value()).isNotBlank();
        nuri.security.support.MethodPermissionContract.assertOperation(handler, "EXT_HR_READ", false);
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("외부인사를 등록한다")
    void createExternalHr_succeeds() throws Exception {
        given(externalHrService.createExternalHr(any(ExternalHrDto.class))).willReturn(new ExternalHrDto());

        mockMvc.perform(post("/api/v1/admin/operation/external-hr")
                        .contentType(MediaType.APPLICATION_JSON)
                        // evntSn(@NotNull)·otsdHrId(@NotBlank)가 필수다 — 둘을 빼면 400 이다.
                        .content("{\"evntSn\":1,\"otsdHrId\":\"HR001\",\"otsdHrNm\":\"홍길동\"}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("등록 요청의 서버 소유 감사 필드는 역직렬화하지 않는다")
    void createExternalHr_DropsServerOwnedAuditFields() throws Exception {
        given(externalHrService.createExternalHr(any(ExternalHrDto.class))).willReturn(new ExternalHrDto());

        mockMvc.perform(post("/api/v1/admin/operation/external-hr")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "evntSn": 1,
                                  "otsdHrId": "HR001",
                                  "crtDt": "2026-09-06T00:00:00",
                                  "frstRgtrId": "forged_creator",
                                  "mdfcnDt": "2026-09-06T00:00:00",
                                  "lastMdfrId": "forged_modifier"
                                }
                                """)
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isCreated());

        ArgumentCaptor<ExternalHrDto> captor = ArgumentCaptor.forClass(ExternalHrDto.class);
        org.mockito.Mockito.verify(externalHrService).createExternalHr(captor.capture());
        assertThat(captor.getValue().getCrtDt()).isNull();
        assertThat(captor.getValue().getFrstRgtrId()).isNull();
        assertThat(captor.getValue().getMdfcnDt()).isNull();
        assertThat(captor.getValue().getLastMdfrId()).isNull();
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("같은 행사와 외부인사 ID의 중복 등록은 409로 응답한다")
    void createExternalHr_ReturnsConflictForDuplicateCompositeId() throws Exception {
        given(externalHrService.createExternalHr(any(ExternalHrDto.class)))
                .willThrow(new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE));

        mockMvc.perform(post("/api/v1/admin/operation/external-hr")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"evntSn\":1,\"otsdHrId\":\"HR001\"}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value(CommonErrorCode.DUPLICATE_RESOURCE.getCode()));
    }

    /**
     * 필수 필드가 빠진 등록은 서비스에 도달하지 않고 400 이어야 한다. 서비스까지 흘러가면
     * 행사 번호 없는 외부인사 행이 만들어져 이후 조회에서 소속을 잃는다.
     */
    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("필수 필드가 없는 등록은 서비스에 도달하지 않는다")
    void createExternalHr_rejectsMissingRequiredFields() throws Exception {
        mockMvc.perform(post("/api/v1/admin/operation/external-hr")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"otsdHrNm\":\"홍길동\"}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        org.mockito.Mockito.verify(externalHrService, org.mockito.Mockito.never())
                .createExternalHr(any(ExternalHrDto.class));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("성별 코드가 저장 상한 12자를 넘으면 서비스에 도달하지 않는다")
    void createExternalHr_rejectsOversizedGenderCode() throws Exception {
        mockMvc.perform(post("/api/v1/admin/operation/external-hr")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"evntSn\":1,\"otsdHrId\":\"HR001\",\"gndrCd\":\"1234567890123\"}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        org.mockito.Mockito.verify(externalHrService, org.mockito.Mockito.never())
                .createExternalHr(any(ExternalHrDto.class));
    }

    /**
     * 개인정보 접근 증적은 이 애노테이션 <b>한 줄</b>에서 시작한다. 지우면 조회는 계속 되지만
     * {@code tb_privacy_log} 가 조용히 비어 가고, 빈 증적은 "접근이 없었다" 로 오독된다.
     *
     * <p>부착 지점 전수는 {@code PrivacyAccessCensusLinterTest} 가 양방향으로 동결한다.
     * 여기서는 이 엔드포인트가 그 대상임을 소비자 관점에서 한 번 더 못 박는다.
     */
    @Test
    @DisplayName("목록 조회는 개인정보 접근 증적 대상으로 선언돼 있다")
    void listIsDeclaredAsPrivacyAccess() throws NoSuchMethodException {
        Method handler = ExternalHrApiController.class.getMethod(
                "getAllExternalHr", Long.class, String.class, Pageable.class);

        PrivacyAccess annotation = handler.getAnnotation(PrivacyAccess.class);
        assertThat(annotation)
                .as("외부인사 목록은 생년월일·전화번호·이메일을 싣는다 — 증적 없이 열려선 안 된다")
                .isNotNull();
        assertThat(annotation.value()).isNotBlank();
    }

    /**
     * 등록은 개인정보를 <b>조회</b>하지 않는다. 쓰기까지 증적으로 세면 "누가 남의 정보를 봤는가"
     * 라는 질문에 답해야 할 로그가 등록 이력으로 희석된다.
     */
    @Test
    @DisplayName("등록은 개인정보 조회 증적 대상이 아니다")
    void createIsNotPrivacyAccess() throws NoSuchMethodException {
        Method handler = ExternalHrApiController.class.getMethod("createExternalHr", ExternalHrDto.class);
        assertThat(handler.isAnnotationPresent(PrivacyAccess.class)).isFalse();
        nuri.security.support.MethodPermissionContract.assertOperation(handler, "EXT_HR_CREATE", false);
    }

    /**
     * 외부인사 쓰기는 타인의 개인정보를 만들고 고치고 지운다. 서비스가 남기는 커밋 기록만으로는 거부된 시도·실패한 요청·요청 IP 가
     * 원장에 없으므로, 핸들러 표지로 시도부터 남긴다. 공용 표지 시험은 외부인사가 빠진 구성에도 남으므로 이 기능의 시험이 본다.
     */
    @org.junit.jupiter.params.ParameterizedTest(name = "{1}")
    @org.junit.jupiter.params.provider.CsvSource({
            "createExternalHr, 외부인사 등록",
            "updateExternalHr, 외부인사 수정",
            "deleteExternalHr, 외부인사 삭제",
    })
    @DisplayName("등록·수정·삭제는 민감 작업 감사 원장에 시도부터 남는다")
    void writesAreRecordedInTheSensitiveAuditLedger(String handlerName, String description) {
        List<Method> handlers = java.util.Arrays.stream(ExternalHrApiController.class.getDeclaredMethods())
                .filter(method -> method.getName().equals(handlerName))
                .toList();

        assertThat(handlers).as("ExternalHrApiController#" + handlerName).hasSize(1);
        var marker = handlers.getFirst().getAnnotation(nuri.foundation.core.annotation.SensitiveOperation.class);
        assertThat(marker).as("ExternalHrApiController#" + handlerName + " 의 민감 작업 표지").isNotNull();
        assertThat(marker.value()).isEqualTo(description);
    }

    // 수정·삭제 경로(복합키는 경로에 둘 다 싣는다).
    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("외부인사를 수정한다 — 경로의 복합키와 본문을 그대로 서비스에 위임한다")
    void updateExternalHr_succeeds() throws Exception {
        given(externalHrService.updateExternalHr(eq(1L), eq("HR001"), any(ExternalHrDto.class))).willReturn(new ExternalHrDto());

        mockMvc.perform(put("/api/v1/admin/operation/external-hr/1/HR001")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"evntSn\":1,\"otsdHrId\":\"HR001\",\"otsdHrNm\":\"홍길동\",\"gndrCd\":\"F\"}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(externalHrService).updateExternalHr(eq(1L), eq("HR001"), any(ExternalHrDto.class));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("외부인사를 삭제한다")
    void deleteExternalHr_succeeds() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/operation/external-hr/1/HR001").param("version", "3").accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(externalHrService).deleteExternalHr(1L, "HR001", 3);
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    @DisplayName("전화번호(지역번호·국번·종번)에 숫자가 아닌 문자가 포함되면 400으로 거부한다")
    void createExternalHr_rejectsNonDigitPhoneNumbers() throws Exception {
        for (String field : List.of("areaNo", "mdTelno", "endTelno")) {
            mockMvc.perform(post("/api/v1/admin/operation/external-hr")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"evntSn\":1,\"otsdHrId\":\"HR001\",\"" + field + "\":\"02-1\"}")
                            .accept(MediaType.APPLICATION_JSON))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.errors[0].field").value(field));
        }
        verify(externalHrService, org.mockito.Mockito.never()).createExternalHr(any(ExternalHrDto.class));
    }

    @Test
    @WithMockCustomUser(username = "admin", esntlId = "admin", role = "ADMIN")
    void deleteExternalHr_rejectsNegativeVersion() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/operation/external-hr/1/HR001").param("version", "-1"))
                .andExpect(status().isBadRequest());

        org.mockito.Mockito.verifyNoInteractions(externalHrService);
    }
}
