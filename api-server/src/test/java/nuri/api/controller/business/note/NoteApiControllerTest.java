package nuri.api.controller.business.note;

import nuri.business.service.note.NoteService;
import nuri.business.service.note.dto.NoteDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import nuri.business.security.annotation.WithMockCustomUser;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import nuri.business.support.ControllerTestSupport;

@WebMvcTest(NoteApiController.class)
@DisplayName("NoteApiController 단위 테스트")
class NoteApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private NoteService noteService;

    @Test
    @DisplayName("보안: 쪽지 API 전체는 인증된 사용자만 접근한다")
    void controllerRequiresAuthentication() {
        var permissions = java.util.Map.of("sendNote", "NOTE_SEND", "getReceivedNotes", "NOTE_READ",
                "getSentNotes", "NOTE_READ", "getNote", "NOTE_READ", "deleteNote", "NOTE_DELETE",
                "getUnreadReceivedCount", "NOTE_READ");
        var mapped = java.util.Arrays.stream(NoteApiController.class.getDeclaredMethods())
                .filter(m -> java.util.Arrays.stream(m.getAnnotations()).anyMatch(a -> a.annotationType().getName().startsWith("org.springframework.web.bind"))).toList();
        assertThat(mapped).hasSize(6);
        for (var method : mapped) nuri.security.support.MethodPermissionContract.assertOperation(method, permissions.get(method.getName()), false);
    }

    @Test
    @WithMockCustomUser(username = "testuser", esntlId = "testuser")
    @DisplayName("수신 쪽지 목록 조회 테스트")
    void getReceivedNotesTest() throws Exception {
        Page<NoteDto> page = new PageImpl<>(List.of(NoteDto.builder().noteSn(1L).build()));
        given(noteService.getReceivedNotes(eq("testuser"), eq("word"), eq(Boolean.TRUE), any())).willReturn(page);

        mockMvc.perform(get("/api/v1/notes/received")
                        .param("searchWrd", "word")
                        .param("unreadOnly", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list[0].noteSn").value(1));
    }

    @Test
    @WithMockCustomUser(username = "testuser", esntlId = "testuser")
    @DisplayName("받은 쪽지 미읽음 수는 인증 주체 기준으로 센다 (DIP V3)")
    void getUnreadReceivedCountTest() throws Exception {
        given(noteService.countUnreadReceived("testuser")).willReturn(3L);

        mockMvc.perform(get("/api/v1/notes/received/unread-count"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(3));
    }

    @Test
    @WithMockCustomUser(username = "testuser", esntlId = "testuser")
    @DisplayName("발신 쪽지 목록 조회 테스트")
    void getSentNotesTest() throws Exception {
        Page<NoteDto> page = new PageImpl<>(List.of(NoteDto.builder().noteSn(1L).build()));
        given(noteService.getSentNotes(eq("testuser"), any(), any())).willReturn(page);

        mockMvc.perform(get("/api/v1/notes/sent"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list[0].noteSn").value(1));
    }

    @Test
    @WithMockCustomUser
    @DisplayName("쪽지 상세 조회 테스트")
    void getNoteTest() throws Exception {
        NoteDto dto = NoteDto.builder().noteSn(1L).build();
        given(noteService.getNoteDetail(eq(1L), eq("recv"), eq(2L), anyString())).willReturn(dto);

        mockMvc.perform(get("/api/v1/notes/1")
                        .param("type", "recv")
                        .param("relationSn", "2"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.noteSn").value(1));
    }

    @Test
    @WithMockCustomUser(username = "testuser", esntlId = "testuser")
    @DisplayName("쪽지 발송 테스트")
    void sendNoteTest() throws Exception {
        mockMvc.perform(post("/api/v1/notes")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        // 서비스는 수신자가 없는 요청을 거부한다 — 컨트롤러 테스트도 유효한 발송 요청을 쓴다.
                        .content("{\"noteSj\":\"Test Subject\", \"noteCn\":\"Test Content\", \"rcverId\":\"user2\"}"))
                .andExpect(status().isCreated());
    }

    @Test
    @WithMockCustomUser
    @DisplayName("쪽지 삭제 테스트")
    void deleteNoteTest() throws Exception {
        mockMvc.perform(delete("/api/v1/notes/relations/2")
                        .with(csrf())
                        .param("type", "recv"))
                .andExpect(status().isOk());
    }
}
