package nuri.api.controller.business.note;

import nuri.api.support.ApiHttpIntegrationTest;
import nuri.business.domain.note.Note;
import nuri.business.domain.note.NoteDomainRepository;
import nuri.business.domain.note.NoteRecptn;
import nuri.business.domain.note.NoteRecptnDomainRepository;
import nuri.business.domain.note.NoteTrnsmit;
import nuri.business.domain.note.NoteTrnsmitDomainRepository;
import nuri.business.security.annotation.WithMockCustomUser;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.bind.annotation.RequestMapping;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 쪽지 표면의 잘못된 입력이 500 이 아니라 400 으로 끝나는지 실제 저장소 위에서 확인한다.
 *
 * <p>[2026-09-24 ZAP API 스캔] 쪽지 목록은 {@code @Query} 에 정렬을 붙이므로 없는 필드는 Hibernate 가, 정렬 식이
 * 아닌 값은 Spring Data 가 거부한다. 둘 다 500 이었다.
 *
 * <p>[2026-10-13 T2 첫 실행, run 38275695802] 이 확인은 게시판 요청 DTO 를 쓰는 협업 입력 오류 시험에 있었다. 그 클래스는
 * 게시판과 함께 남으므로 쪽지가 없는 게시판 폐포(게시판·댓글과 도움말·스크랩·커뮤니티)에서 쪽지 API 를 불러 404 로 붉었다.
 * 쪽지 컨트롤러를 코드로 참조하는 이 클래스로 옮겨, 쪽지가 빠진 생성물에서는 쪽지와 함께 빠진다.
 */
@ApiHttpIntegrationTest
@WithMockCustomUser(role = "ADMIN")
class NoteInputErrorIntegrationTest {

    /** 받은 쪽지 목록. 경로를 컨트롤러에서 읽어 이 클래스가 쪽지 컨트롤러와 함께 남고 빠지게 한다. */
    private static final String RECEIVED = NoteApiController.class.getAnnotation(RequestMapping.class).value()[0] + "/received";
    private static final String SENT = NoteApiController.class.getAnnotation(RequestMapping.class).value()[0] + "/sent";

    @Autowired
    MockMvc mvc;

    @Autowired
    NoteDomainRepository noteRepository;

    @Autowired
    NoteTrnsmitDomainRepository noteTrnsmitRepository;

    @Autowired
    NoteRecptnDomainRepository noteRecptnRepository;

    /**
     * [2026-11-25 품질 평가] 쪽지 목록은 클라이언트 정렬을 받지 않는다(정렬 허용 목록 없음, 화면이 보내지 않는다) — 형식이 맞는
     * 실제 필드({@code noteRcptnSn,DESC})도 400 이다. 종전에는 형식만 보아 받았다. 정렬 없는 요청은 그대로 통과한다.
     */
    @Test
    @DisplayName("없는 필드·정렬 식이 아닌 값·허용 목록 밖 정렬은 400 이고, 정렬 없는 요청은 그대로 통과한다")
    void invalidSortIsBadRequestAndValidSortStillWorks() throws Exception {
        for (String sort : new String[] {"nope", "[noteRcptnSn,DESC]", "noteRcptnSn,DESC"}) {
            mvc.perform(get(RECEIVED).param("page", "1").param("size", "10").param("sort", sort))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("C001"));
        }
        mvc.perform(get(RECEIVED).param("page", "1").param("size", "10"))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("쪽지 목록 검색은 빈·공백 검색어를 null 로 정규화하고 %, _, ! 를 리터럴로 이스케이프한다")
    @WithMockCustomUser(username = "note_search_tester", esntlId = "USR_NOTE_TEST", role = "ADMIN")
    void searchNormalizesBlankAndEscapesWildcards() throws Exception {
        // CustomUserDetails.getUsername() 은 로그인 ID 가 아니라 esntlId 를 반환한다.
        savePair("USR_NOTE_TEST", null, null);
        savePair("USR_NOTE_TEST", "진척 100%_점검!끝", "일반");
        savePair("USR_NOTE_TEST", "진척 1000X점검", "일반");
        noteRecptnRepository.flush();

        for (String endpoint : new String[] {RECEIVED, SENT}) {
            for (String blank : new String[] {"", "   "}) {
                mvc.perform(get(endpoint).param("page", "1").param("size", "10").param("searchWrd", blank))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.data.total").value(3));
            }
            for (String literal : new String[] {"100%_점검!끝", "%"}) {
                mvc.perform(get(endpoint).param("page", "1").param("size", "10").param("searchWrd", literal))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.data.total").value(1))
                        .andExpect(jsonPath("$.data.list[0].noteSj").value("진척 100%_점검!끝"));
            }
        }
    }

    private void savePair(String userId, String title, String content) {
        Note note = noteRepository.save(Note.builder().noteTtl(title).noteCn(content).build());
        NoteTrnsmit trnsmit = noteTrnsmitRepository.save(
                NoteTrnsmit.builder().note(note).sndrId(userId).delYn("N").build());
        noteRecptnRepository.save(NoteRecptn.builder()
                .note(note).noteDsptch(trnsmit).rcvrId(userId).openYn("N").rcptnSeCd("0").build());
    }
}
