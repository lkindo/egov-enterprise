package nuri.api.controller.system;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;
import nuri.api.support.XlsxExport;
import nuri.business.core.bulk.BulkRow;
import nuri.business.service.department.DeptBulkService;
import nuri.business.service.department.dto.DeptBulkCheckRow;
import nuri.business.service.department.dto.DeptBulkRegisterRequest;
import nuri.business.support.ControllerTestSupport;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

@WebMvcTest(DeptBulkApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("DeptBulkApiController 테스트")
class DeptBulkApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private DeptBulkService deptBulkService;

    @Test
    @DisplayName("서식 내려받기는 xlsx content type 과 파일명 헤더를 돌려준다")
    void downloadTemplate_ReturnsXlsxAttachment() throws Exception {
        var result = mockMvc.perform(get("/api/v1/admin/system/departments/bulk/template"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, XlsxExport.XLSX_MEDIA_TYPE))
                .andExpect(header().string(HttpHeaders.CONTENT_DISPOSITION,
                        "attachment; filename=\"department-registration.xlsx\""))
                .andReturn();

        assertThat(result.getRequest().isAsyncStarted()).isTrue();
        byte[] bytes = mockMvc.perform(asyncDispatch(result))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsByteArray();

        try (XSSFWorkbook workbook = new XSSFWorkbook(new java.io.ByteArrayInputStream(bytes))) {
            assertThat(workbook.getSheetName(0)).isEqualTo("등록");
            Row header = workbook.getSheetAt(0).getRow(0);
            assertThat(header.getCell(0).getStringCellValue()).isEqualTo(DeptBulkService.PATH_COLUMN);
            assertThat(header.getCell(1).getStringCellValue()).isEqualTo(DeptBulkService.DESCRIPTION_COLUMN);
            assertThat(workbook.getSheetName(1)).isEqualTo("적는 법");
        }
        verifyNoInteractions(deptBulkService);
    }

    @Test
    @DisplayName("유효한 xlsx 파일 검사는 행을 서비스로 넘겨 검사 결과를 반환한다")
    void checkFile_ValidXlsx_ReturnsRows() throws Exception {
        byte[] xlsx = buildValidXlsx();
        MockMultipartFile file = new MockMultipartFile(
                "file", "departments.xlsx", XlsxExport.XLSX_MEDIA_TYPE, xlsx);
        given(deptBulkService.check(anyList())).willReturn(List.of(
                new DeptBulkCheckRow(2, "경영본부 > 인사팀", "인사 담당", "", "", List.of())));

        mockMvc.perform(multipart("/api/v1/admin/system/departments/bulk/check").file(file))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].rowNo").value(2))
                .andExpect(jsonPath("$.data[0].path").value("경영본부 > 인사팀"));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<BulkRow>> captor = ArgumentCaptor.forClass(List.class);
        verify(deptBulkService).check(captor.capture());
        assertThat(captor.getValue()).hasSize(1);
        assertThat(captor.getValue().getFirst().values())
                .containsEntry(DeptBulkService.PATH_COLUMN, "경영본부 > 인사팀")
                .containsEntry(DeptBulkService.DESCRIPTION_COLUMN, "인사 담당");
    }

    @Test
    @DisplayName("비어 있거나 xlsx 가 아닌 파일 검사는 서비스 호출 전에 400 으로 거부한다")
    void checkFile_InvalidOrEmpty_Returns400() throws Exception {
        MockMultipartFile empty = new MockMultipartFile(
                "file", "empty.xlsx", XlsxExport.XLSX_MEDIA_TYPE, new byte[0]);
        MockMultipartFile plainText = new MockMultipartFile(
                "file", "not-xlsx.txt", MediaType.TEXT_PLAIN_VALUE, "hello".getBytes());

        mockMvc.perform(multipart("/api/v1/admin/system/departments/bulk/check").file(empty))
                .andExpect(status().isBadRequest());
        mockMvc.perform(multipart("/api/v1/admin/system/departments/bulk/check").file(plainText))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(deptBulkService);
    }

    @Test
    @DisplayName("유효한 일괄 등록 요청은 새로 만든 수를 반환한다")
    void registerDepts_ValidRequest_ReturnsCreatedCount() throws Exception {
        given(deptBulkService.register(anyList())).willReturn(1);

        mockMvc.perform(post("/api/v1/admin/system/departments/bulk")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "depts": [
                                    {
                                      "path": "경영본부 > 인사팀",
                                      "ognzExpln": "인사 담당",
                                      "ognzId": "",
                                      "upOgnzId": ""
                                    }
                                  ]
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").value(1));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<DeptBulkRegisterRequest.Item>> captor = ArgumentCaptor.forClass(List.class);
        verify(deptBulkService).register(captor.capture());
        assertThat(captor.getValue()).hasSize(1);
        assertThat(captor.getValue().getFirst().path()).isEqualTo("경영본부 > 인사팀");
    }

    @Test
    @DisplayName("빈 부서 목록 등록 요청은 서비스 호출 전에 400 으로 거부한다")
    void registerDepts_EmptyList_Returns400() throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/departments/bulk")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"depts\":[]}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(deptBulkService);
    }

    private static byte[] buildValidXlsx() throws IOException {
        try (XSSFWorkbook workbook = new XSSFWorkbook();
                ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            Sheet sheet = workbook.createSheet("등록");
            Row header = sheet.createRow(0);
            header.createCell(0).setCellValue(DeptBulkService.PATH_COLUMN);
            header.createCell(1).setCellValue(DeptBulkService.DESCRIPTION_COLUMN);
            Row data = sheet.createRow(1);
            data.createCell(0).setCellValue("경영본부 > 인사팀");
            data.createCell(1).setCellValue("인사 담당");
            workbook.write(out);
            return out.toByteArray();
        }
    }
}
