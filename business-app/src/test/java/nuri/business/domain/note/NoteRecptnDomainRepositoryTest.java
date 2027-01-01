package nuri.business.domain.note;

import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.security.audit.LoginUserAuditorAware;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

import static org.assertj.core.api.Assertions.assertThat;

@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("NoteRecptnDomainRepository 테스트")
class NoteRecptnDomainRepositoryTest {

    @TestConfiguration
    static class TestConfig {
        @Bean
        public JPAQueryFactory jpaQueryFactory(EntityManager em) {
            return new JPAQueryFactory(em);
        }
    }

    @Autowired
    private EntityManager em;

    @Autowired
    private NoteDomainRepository noteRepository;

    @Autowired
    private NoteTrnsmitDomainRepository noteTrnsmitRepository;

    @Autowired
    private NoteRecptnDomainRepository noteRecptnRepository;

    private NoteRecptn saveReceived(String rcvrId, String title, String content, String openYn, boolean deleted) {
        Note note = noteRepository.saveAndFlush(Note.builder().noteTtl(title).noteCn(content).build());
        NoteTrnsmit sent = noteTrnsmitRepository.saveAndFlush(NoteTrnsmit.builder().note(note).sndrId("sender").build());
        NoteRecptn recptn = noteRecptnRepository.saveAndFlush(NoteRecptn.builder()
                .note(note).noteDsptch(sent).rcvrId(rcvrId).openYn(openYn).rcptnSeCd("0").build());
        if (deleted) {
            recptn.markDeleted();
            noteRecptnRepository.flush();
        }
        return recptn;
    }

    @Test
    @DisplayName("unreadOnly 는 미열람(N)과 레거시 openYn NULL 행을 포함하고 읽음(Y)·삭제(delYn=Y)·타 수신자를 제외한다")
    void searchNoteRecptns_filtersUnreadOnlyAndKeyword() {
        NoteRecptn read = saveReceived("rcvr1", "회의 안내", "읽은 Body 본문", "Y", false);
        NoteRecptn unread = saveReceived("rcvr1", "회의 요청", "100%_a!b body 본문", "N", false);
        NoteRecptn legacyNull = saveReceived("rcvr1", "회의 레거시", "NULL 상태", "N", false);
        saveReceived("rcvr1", "회의 삭제됨", "삭제 본문", "N", true);
        saveReceived("rcvr2", "회의 타인", "타인 본문", "N", false);

        em.createQuery("update NoteRecptn r set r.openYn = null where r.noteRcptnSn = :sn")
                .setParameter("sn", legacyNull.getNoteRcptnSn())
                .executeUpdate();
        em.clear();

        var all = noteRecptnRepository.searchNoteRecptns(null, "rcvr1", false, PageRequest.of(0, 10));
        assertThat(all.getContent()).extracting(NoteRecptn::getNoteRcptnSn)
                .containsExactly(legacyNull.getNoteRcptnSn(), unread.getNoteRcptnSn(), read.getNoteRcptnSn());
        assertThat(all.getTotalElements()).isEqualTo(3);

        var unreadOnly = noteRecptnRepository.searchNoteRecptns(null, "rcvr1", true, PageRequest.of(0, 10));
        assertThat(unreadOnly.getContent()).extracting(NoteRecptn::getNoteRcptnSn)
                .containsExactly(legacyNull.getNoteRcptnSn(), unread.getNoteRcptnSn());
        assertThat(unreadOnly.getTotalElements()).isEqualTo(2);

        var combined = noteRecptnRepository.searchNoteRecptns("%100!%!_A!!B%", "rcvr1", true, PageRequest.of(0, 10));
        assertThat(combined.getContent()).extracting(NoteRecptn::getNoteRcptnSn)
                .containsExactly(unread.getNoteRcptnSn());
        assertThat(combined.getTotalElements()).isEqualTo(1);
        assertThat(noteTrnsmitRepository.searchNoteTrnsmits("%100!%!_A!!B%", "sender", PageRequest.of(0, 10)).getTotalElements()).isEqualTo(1);

        // 쪽이 가득 차야 건수 질의가 따로 돈다 — 목록과 건수가 같은 대소문자 규칙을 쓰는지 본다.
        assertThat(noteRecptnRepository.searchNoteRecptns("%BODY%", "rcvr1", false, PageRequest.of(0, 1)).getTotalElements()).isEqualTo(2);
        assertThat(noteTrnsmitRepository.searchNoteTrnsmits("%BODY%", "sender", PageRequest.of(0, 1)).getTotalElements()).isEqualTo(2);
    }
}
