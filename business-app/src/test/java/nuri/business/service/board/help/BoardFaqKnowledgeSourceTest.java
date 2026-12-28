package nuri.business.service.board.help;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.List;
import java.util.Optional;
import nuri.business.core.config.BoardIdProperties;
import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardMasterRepository;
import nuri.business.domain.board.BoardRepository;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Pageable;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@DisplayName("BoardFaqKnowledgeSource 테스트")
class BoardFaqKnowledgeSourceTest {

    private static final Clock FIXED_KST_CLOCK =
            Clock.fixed(Instant.parse("2026-12-27T16:00:00Z"), ZoneId.of("Asia/Seoul"));

    @Mock
    private BoardRepository boardRepository;
    @Mock
    private BoardMasterRepository boardMasterRepository;

    private BoardIdProperties boardIdProperties;
    private BoardFaqKnowledgeSource source;

    @BeforeEach
    void setUp() {
        SecurityContextHolder.clearContext();
        boardIdProperties = new BoardIdProperties();
        boardIdProperties.setFaqId("BBSMSTR_FAQ");
        source = new BoardFaqKnowledgeSource(boardRepository, boardMasterRepository, boardIdProperties, FIXED_KST_CLOCK);
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static void authenticate(List<String> permissions) {
        CustomUserDetails principal = CustomUserDetails.builder()
                .userId("tester")
                .esntlId("TESTER")
                .enabled(true)
                .permissions(permissions)
                .groups(List.of())
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @Test
    @DisplayName("H3 부정 증명: BOARD_READ 권한이 없으면 FAQ 저장소를 조회하지 않고 빈 목록을 반환한다")
    void returnsEmptyWithoutBoardReadPermission() {
        authenticate(List.of());

        assertThat(source.loadEntries()).isEmpty();
        verifyNoInteractions(boardMasterRepository, boardRepository);
    }

    @Test
    @DisplayName("활성 공개 FAQ 게시판 글만 KST 기준일로 읽어 평문 항목으로 변환한다")
    void loadsPublicFaqWithKstToday() {
        authenticate(List.of("BOARD_READ"));
        BoardMaster master = mock(BoardMaster.class);
        when(master.getUseYn()).thenReturn("Y");
        when(master.getCmntySn()).thenReturn(null);
        when(boardMasterRepository.findById("BBSMSTR_FAQ")).thenReturn(Optional.of(master));

        Board faq = Board.builder()
                .pstSn(12L)
                .bbsId("BBSMSTR_FAQ")
                .pstTtl("비밀번호 초기화 방법")
                .pstCn("<p>관리자에게 <b>초기화</b>를 요청해 주세요.</p>")
                .build();
        // 2026-12-27T16:00:00Z == KST 2026-12-28
        when(boardRepository.findPublicFaqEntries(eq("BBSMSTR_FAQ"), eq("20261228"), any(Pageable.class)))
                .thenReturn(List.of(faq));

        assertThat(source.isDynamic()).isTrue();
        List<HelpKnowledgeEntry> entries = source.loadEntries();
        assertThat(entries).hasSize(1);
        assertThat(entries.get(0).sourceType()).isEqualTo("FAQ");
        assertThat(entries.get(0).sourceId()).isEqualTo("faq:12");
        assertThat(entries.get(0).content()).isEqualTo("관리자에게 초기화를 요청해 주세요.");
        assertThat(entries.get(0).routes()).containsExactly("/help");
    }

    @Test
    @DisplayName("비활성 또는 커뮤니티 전용 FAQ 게시판은 빈 목록을 반환한다")
    void returnsEmptyForInactiveOrCommunityMaster() {
        authenticate(List.of("BOARD_READ"));
        BoardMaster inactive = mock(BoardMaster.class);
        when(inactive.getUseYn()).thenReturn("N");
        when(boardMasterRepository.findById("BBSMSTR_FAQ")).thenReturn(Optional.of(inactive));
        assertThat(source.loadEntries()).isEmpty();

        BoardMaster community = mock(BoardMaster.class);
        when(community.getUseYn()).thenReturn("Y");
        when(community.getCmntySn()).thenReturn(99L);
        when(boardMasterRepository.findById("BBSMSTR_FAQ")).thenReturn(Optional.of(community));
        assertThat(source.loadEntries()).isEmpty();

        verifyNoInteractions(boardRepository);
    }
}
