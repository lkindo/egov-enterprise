package nuri.business.service.board.help;

import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import nuri.business.core.config.BoardIdProperties;
import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardMasterRepository;
import nuri.business.domain.board.BoardRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.core.help.HelpKnowledgeSource;
import nuri.foundation.core.util.RichTextHtmlSanitizer;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * 공개 FAQ 게시판을 매뉴얼 AI 채팅의 동적 지식 출처로 제공한다.
 *
 * <p>FAQ 게시판이 비활성이거나 커뮤니티 전용으로 바뀌면 예외 대신 빈 목록을 반환해
 * 다른 매뉴얼·도움말 검색까지 함께 중단되지 않게 한다.
 */
@Component
@Transactional(readOnly = true)
public class BoardFaqKnowledgeSource implements HelpKnowledgeSource {

    static final int MAX_FAQ_ENTRIES = 200;

    private final BoardRepository boardRepository;
    private final BoardMasterRepository boardMasterRepository;
    private final BoardIdProperties boardIdProperties;
    private final Clock clock;

    @Autowired
    public BoardFaqKnowledgeSource(
            BoardRepository boardRepository,
            BoardMasterRepository boardMasterRepository,
            BoardIdProperties boardIdProperties) {
        this(boardRepository, boardMasterRepository, boardIdProperties, ServiceTime.clock());
    }

    BoardFaqKnowledgeSource(
            BoardRepository boardRepository,
            BoardMasterRepository boardMasterRepository,
            BoardIdProperties boardIdProperties,
            Clock clock) {
        this.boardRepository = boardRepository;
        this.boardMasterRepository = boardMasterRepository;
        this.boardIdProperties = boardIdProperties;
        this.clock = clock;
    }

    @Override
    public boolean isDynamic() {
        return true;
    }

    @Override
    public List<HelpKnowledgeEntry> loadEntries() {
        // 공개 FAQ API(/api/v1/boards/public-faqs)와 동일한 BOARD_READ 경계를 유지해 공지·FAQ 본문 우회를 막는다.
        if (!SecurityUtil.hasPermission("BOARD_READ")) {
            return List.of();
        }
        String faqId = boardIdProperties.getFaqId();
        if (faqId == null || faqId.isBlank()) {
            return List.of();
        }
        BoardMaster master = boardMasterRepository.findById(faqId).orElse(null);
        if (master == null || !"Y".equals(master.getUseYn()) || master.getCmntySn() != null) {
            return List.of();
        }
        String today = LocalDate.now(clock).format(DateTimeFormatter.BASIC_ISO_DATE);
        return boardRepository.findPublicFaqEntries(faqId, today, PageRequest.of(0, MAX_FAQ_ENTRIES)).stream()
                .map(BoardFaqKnowledgeSource::toEntry)
                .filter(entry -> !entry.title().isBlank() || !entry.content().isBlank())
                .toList();
    }

    private static HelpKnowledgeEntry toEntry(Board post) {
        String title = post.getPstTtl() == null ? "FAQ" : post.getPstTtl().trim();
        String content = RichTextHtmlSanitizer.toPlainText(post.getPstCn());
        return new HelpKnowledgeEntry("FAQ", "faq:" + post.getPstSn(), title, "자주 묻는 질문", content, "user",
                List.of("/help"));
    }
}
