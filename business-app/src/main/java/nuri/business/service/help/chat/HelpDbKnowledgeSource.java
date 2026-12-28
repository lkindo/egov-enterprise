package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.help.Hpcm;
import nuri.business.domain.help.HpcmRepository;
import nuri.business.domain.help.OnlineManual;
import nuri.business.domain.help.OnlineManualRepository;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.core.help.HelpKnowledgeSource;
import nuri.foundation.core.util.RichTextHtmlSanitizer;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * DB에 등록된 도움말({@code tb_hlp_info})과 온라인 매뉴얼({@code tb_onln_mnl_info})을
 * 매뉴얼 AI 채팅의 동적 지식 출처로 제공한다.
 */
@Component
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class HelpDbKnowledgeSource implements HelpKnowledgeSource {

    static final int MAX_ROWS_PER_TABLE = 200;

    private static final Sort HPCM_ORDER = Sort.by(Sort.Order.asc("hlpDfn"), Sort.Order.asc("hlpSn"));
    private static final Sort MANUAL_ORDER = Sort.by(Sort.Order.asc("onlnMnlNm"), Sort.Order.asc("onlnMnlSn"));

    private final HpcmRepository hpcmRepository;
    private final OnlineManualRepository onlineManualRepository;

    @Override
    public boolean isDynamic() {
        return true;
    }

    @Override
    public List<HelpKnowledgeEntry> loadEntries() {
        List<HelpKnowledgeEntry> entries = new ArrayList<>();
        for (Hpcm hpcm : hpcmRepository.findAll(PageRequest.of(0, MAX_ROWS_PER_TABLE, HPCM_ORDER)).getContent()) {
            String title = trim(hpcm.getHlpDfn());
            String content = RichTextHtmlSanitizer.toPlainText(hpcm.getHlpExpln());
            if (!title.isBlank() || !content.isBlank()) {
                entries.add(new HelpKnowledgeEntry("HPCM", "hpcm:" + hpcm.getHlpSn(), title, "도움말", content,
                        "user", List.of("/help")));
            }
        }
        for (OnlineManual manual : onlineManualRepository
                .findAll(PageRequest.of(0, MAX_ROWS_PER_TABLE, MANUAL_ORDER)).getContent()) {
            String title = trim(manual.getOnlnMnlNm());
            String path = RichTextHtmlSanitizer.toPlainText(manual.getOnlnMnlDfn());
            String desc = RichTextHtmlSanitizer.toPlainText(manual.getOnlnMnlExpln());
            String content = path.isBlank() ? desc : (desc.isBlank() ? "리소스 경로: " + path : desc + "\n리소스 경로: " + path);
            if (!title.isBlank() || !content.isBlank()) {
                entries.add(new HelpKnowledgeEntry("ONLINE_MANUAL", "manual-db:" + manual.getOnlnMnlSn(), title,
                        "온라인 매뉴얼", content, "user", List.of("/help")));
            }
        }
        return List.copyOf(entries);
    }

    private static String trim(String value) {
        return value == null ? "" : value.trim();
    }
}
