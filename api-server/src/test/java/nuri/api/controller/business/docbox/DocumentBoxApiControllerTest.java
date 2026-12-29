package nuri.api.controller.business.docbox;

import java.nio.charset.StandardCharsets;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.docbox.DocumentBoxAdminService;
import nuri.business.service.docbox.DocumentFolderService;
import nuri.business.service.docbox.DocumentPurgeService;
import nuri.business.service.docbox.DocumentService;
import nuri.business.service.docbox.DocumentUploadService;
import nuri.business.support.ControllerTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest({DocumentBoxApiController.class, DocumentApiController.class, DocumentBoxAdminApiController.class})
@DisplayName("문서함 API 의 요청 계약")
class DocumentBoxApiControllerTest extends ControllerTestSupport {

    private static final String BOX = """
            {"docBoxNm":"영업","limSz":1048576,"useYn":"Y","targets":[{"trgtSeCd":"DEPT","targetId":"D1","writes":true}]}""";
    private static final MockMultipartFile FILE = new MockMultipartFile("file", "계약서.pdf", "application/pdf", new byte[] {1});

    @MockitoBean
    private DocumentService documents;
    @MockitoBean
    private DocumentFolderService folders;
    @MockitoBean
    private DocumentUploadService uploads;
    @MockitoBean
    private DocumentPurgeService purges;
    @MockitoBean
    private DocumentBoxAdminService boxes;

    @Test
    @WithMockCustomUser
    @DisplayName("파일과 함께 등록한 문서는 201 과 번호를 돌려주고, 새 버전은 201 과 버전 번호다")
    void uploadsWithTheFile() throws Exception {
        when(uploads.createDocument(any(), any())).thenReturn(9L);
        mockMvc.perform(multipart("/api/v1/documents/with-file").file(json("document", "{\"docFldrSn\":1,\"docTtl\":\"계약서\"}")).file(FILE).with(csrf()))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(9));
        when(uploads.createDocumentVersion(eq(9L), any(), any())).thenReturn(3);
        mockMvc.perform(multipart("/api/v1/documents/9/versions/with-file").file(json("version", "{\"version\":0,\"chgCn\":\"금액\"}")).file(FILE).with(csrf()))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(3));
    }

    @Test
    @WithMockCustomUser
    @DisplayName("파일이나 제목이나 읽은 버전이 빠진 올리기는 400 이다")
    void uploadsNeedTheFileAndTheVersion() throws Exception {
        mockMvc.perform(multipart("/api/v1/documents/with-file").file(json("document", "{\"docFldrSn\":1,\"docTtl\":\"계약서\"}")).with(csrf())).andExpect(status().isBadRequest());
        for (String body : new String[] {"{\"docTtl\":\"계약서\"}", "{\"docFldrSn\":1,\"docTtl\":\" \"}", "{\"docFldrSn\":1,\"docTtl\":\"" + "가".repeat(201) + "\"}"}) {
            mockMvc.perform(multipart("/api/v1/documents/with-file").file(json("document", body)).file(FILE).with(csrf())).andExpect(status().isBadRequest());
        }
        mockMvc.perform(multipart("/api/v1/documents/9/versions/with-file").file(json("version", "{\"chgCn\":\"금액\"}")).file(FILE).with(csrf())).andExpect(status().isBadRequest());
        verifyNoInteractions(uploads);
    }

    @Test
    @WithMockCustomUser
    @DisplayName("문서와 폴더와 문서함을 바꾸는 요청은 모두 읽은 버전을 함께 보낸다")
    void changesNeedTheVersion() throws Exception {
        mockMvc.perform(put("/api/v1/documents/9").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"docFldrSn\":1,\"docTtl\":\"계약서\"}")).andExpect(status().isBadRequest());
        mockMvc.perform(patch("/api/v1/documents/9/restore").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/documents/9").with(csrf())).andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/documents/9/permanent").with(csrf())).andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/admin/operation/document-boxes/1").with(csrf())).andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/document-boxes/1/folders/2").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"fldrNm\":\"계약\"}")).andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/document-boxes/1/folders/2").with(csrf())).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/documents").param("keyword", "가".repeat(201))).andExpect(status().isBadRequest());
        verifyNoInteractions(documents, purges, boxes, folders);
    }

    @ParameterizedTest
    @WithMockCustomUser
    @CsvSource(delimiter = '|', quoteCharacter = '`', value = {
            "\"영업\"|\" \"", "1048576|1048575", "1048576|107374182401", "\"useYn\":\"Y\"|\"useYn\":\"X\"", "\"DEPT\"|\"GROUP\"", ",\"writes\":true|", "{\"trgtSeCd\":\"DEPT\",\"targetId\":\"D1\",\"writes\":true}|"})
    @DisplayName("이름·한도·대상이 어긋난 문서함은 400 이다")
    void rejectsIncompleteBoxes(String part, String replacement) throws Exception {
        String body = BOX.replace(part, replacement == null ? "" : replacement);
        assertThat(body).isNotEqualTo(BOX);
        mockMvc.perform(post("/api/v1/admin/operation/document-boxes").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(boxes);
    }

    @Test
    @WithMockCustomUser
    @DisplayName("문서함과 폴더는 201 과 번호를 돌려주고, 이름 없는 폴더는 400 이다")
    void createsBoxesAndFolders() throws Exception {
        when(boxes.createDocumentBox(any())).thenReturn(3L);
        when(folders.createDocumentFolder(eq(3L), any())).thenReturn(4L);
        mockMvc.perform(post("/api/v1/admin/operation/document-boxes").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(BOX))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(3));
        mockMvc.perform(post("/api/v1/document-boxes/3/folders").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"upDocFldrSn\":1,\"fldrNm\":\"계약\"}"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(4));
        mockMvc.perform(post("/api/v1/document-boxes/3/folders").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"upDocFldrSn\":1,\"fldrNm\":\" \"}"))
                .andExpect(status().isBadRequest());
    }

    private static MockMultipartFile json(String part, String body) {
        return new MockMultipartFile(part, "", MediaType.APPLICATION_JSON_VALUE, body.getBytes(StandardCharsets.UTF_8));
    }
}
