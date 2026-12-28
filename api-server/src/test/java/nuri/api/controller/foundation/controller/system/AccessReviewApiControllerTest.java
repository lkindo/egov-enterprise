package nuri.api.controller.foundation.controller.system;

import java.io.ByteArrayInputStream;
import java.time.LocalDateTime;
import java.util.List;
import nuri.business.domain.auth.AccessReviewDecision;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewType;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.auth.AccessReviewService;
import nuri.business.service.auth.dto.AccessReviewDto.*;
import nuri.business.support.ControllerTestSupport;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MvcResult;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(AccessReviewApiController.class)
@DisplayName("정기 점검 API 의 요청 계약과 증적 파일")
class AccessReviewApiControllerTest extends ControllerTestSupport {

    private static final LocalDateTime AT = LocalDateTime.of(2026, 12, 28, 10, 0);

    @MockitoBean
    private AccessReviewService service;

    @ParameterizedTest
    @WithMockCustomUser(role = "ADMIN")
    @CsvSource(delimiter = '|', value = {
            "authorization|{\"name\":\"점검\",\"groupCodes\":[]}", "authorization|{\"name\":\" \",\"groupCodes\":[\"ROLE_ADMIN\"]}",
            "privacy|{\"name\":\"점검\",\"fromYmd\":\"20261131\",\"toYmd\":\"20261130\"}", "privacy|{\"name\":\"점검\",\"fromYmd\":\"\",\"toYmd\":\"20261130\"}"})
    @DisplayName("이름·그룹·기간이 빠지거나 없는 날짜면 400 이다")
    void rejectsIncompleteStarts(String kind, String body) throws Exception {
        mockMvc.perform(post("/api/v1/admin/access-reviews/" + kind).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(service);
    }

    @ParameterizedTest
    @WithMockCustomUser(role = "ADMIN")
    @CsvSource(delimiter = '|', value = {
            "targets|{\"targetIds\":[1],\"decision\":\"KEEP\"}", "targets|{\"version\":0,\"targetIds\":[],\"decision\":\"KEEP\"}",
            "targets|{\"version\":0,\"targetIds\":[1]}", "targets|{\"version\":0,\"targetIds\":[1],\"decision\":\"DELETE\"}",
            "targets/2/action|{\"version\":0,\"action\":\" \"}", "complete|{\"version\":0}", "cancel|{\"reason\":\"잘못 시작\"}"})
    @DisplayName("버전이나 판정, 글이 빠진 저장은 400 이다")
    void savesNeedTheVersionAndTheText(String action, String body) throws Exception {
        mockMvc.perform(patch("/api/v1/admin/access-reviews/1/" + action).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(service);
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("증적은 점검의 머리와 모든 줄을 두 시트에 담고, 확인값이 어긋나면 그렇게 적는다")
    void exportsTheReviewAndEveryTarget() throws Exception {
        var summary = new AccessReviewSummary(12L, "12월 권한 점검", AccessReviewType.AUTHRT, AccessReviewStatus.DONE, "관리자(ROLE_ADMIN) · 모든 부서", 1, AT, AT, null,
                "박점검(checker)", new AccessReviewCounts(0, 0, 1, 0, 0, 0, 0, 1));
        var row = new AccessReviewTargetRow(1L, "gone", null, null, "P", null, "ROLE_ADMIN", "=관리자", "20261231", null, null, null, null,
                AccessReviewDecision.REVOKE, "인사 이동", AT, "checker", true, false, null);
        when(service.evidence(12L)).thenReturn(new AccessReviewEvidence(new AccessReviewDetail(summary, "하나를 거뒀습니다.", null, "abc123", 4), "starter", false, List.of(row)));

        MvcResult started = mockMvc.perform(get("/api/v1/admin/access-reviews/12/evidence.xlsx").param("reason", "감사 제출")).andReturn();
        byte[] file = mockMvc.perform(asyncDispatch(started)).andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray();

        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(file))) {
            assertThat(text(workbook.getSheet("점검"))).contains("12월 권한 점검", "박점검(checker)", "하나를 거뒀습니다.", "abc123", "다릅니다. 완료한 뒤 점검 기록이 바뀌었습니다.", "starter");
            assertThat(text(workbook.getSheet("대상"))).contains("지워진 계정", "gone", "회수", "인사 이동", "예").doesNotContain("REVOKE");
            assertThat(workbook.getSheet("대상").getRow(1).getCell(5).getCellStyle().getQuotePrefixed()).as("그룹 이름이 수식으로 읽히지 않는다").isTrue();
        }
    }

    private static String text(Sheet sheet) {
        StringBuilder text = new StringBuilder();
        sheet.forEach(row -> row.forEach(cell -> text.append(cell.getStringCellValue()).append('\n')));
        return text.toString();
    }
}
