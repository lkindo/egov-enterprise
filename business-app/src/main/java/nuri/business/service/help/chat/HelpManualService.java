package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import nuri.business.service.help.chat.ManualDocument.Section;
import nuri.business.service.help.chat.dto.HelpManualDocumentDto;
import nuri.business.service.help.chat.dto.HelpManualSectionDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 챗봇이 근거로 삼는 정적 매뉴얼의 본문을 읽는다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class HelpManualService {

    private static final Pattern LINK_PATTERN = Pattern.compile("\\[([^\\]]+)]\\(([^)]+)\\)");
    /** 화면 사진은 서비스에 싣지 않으므로 사진 설명도 뺀다. */
    private static final Pattern FIGURE_CAPTION_PATTERN = Pattern.compile("(?m)^\\*\\*그림 [^*\\n]+\\*\\*[ \\t]*$");

    private final StaticManualKnowledgeSource manuals;

    /**
     * 매뉴얼 한 편. 관리자 매뉴얼은 챗봇과 같은 권한으로만 읽고, 권한이 없으면 있다는 사실도 알리지 않는다.
     *
     * <p>본문이 서버에 실린 파일이라 DB 연결을 잡지 않는다.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public HelpManualDocumentDto getManualDocument(String documentId) {
        boolean allowAdmin = HelpChatService.canReadAdminManuals();
        List<ManualDocument> readable = manuals.documents().stream()
                .filter(document -> allowAdmin || !document.adminOnly())
                .toList();
        ManualDocument document = readable.stream()
                .filter(candidate -> candidate.id().equals(documentId))
                .findFirst()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "매뉴얼을 찾을 수 없습니다."));

        List<HelpManualSectionDto> sections = new ArrayList<>();
        for (Section section : document.sections()) {
            for (Section part : withLead(section)) {
                sections.add(new HelpManualSectionDto(part.anchor(), part.anchor().equals(section.anchor()) ? 2 : 3,
                        readableBody(part.heading(), document, readable), readableBody(part.content(), document, readable)));
            }
        }
        return new HelpManualDocumentDto(document.id(), document.title(),
                HelpChatService.concreteRoutes(document.routes()), sections);
    }

    /** 소제목으로 바로 시작하는 절도 제목은 보여야 하므로 빈 첫 부분을 채운다. */
    private static List<Section> withLead(Section section) {
        List<Section> parts = section.subsections();
        if (!parts.isEmpty() && parts.getFirst().anchor().equals(section.anchor())) {
            return parts;
        }
        List<Section> withLead = new ArrayList<>();
        withLead.add(new Section(section.anchor(), section.heading(), ""));
        withLead.addAll(parts);
        return withLead;
    }

    private static String readableBody(String markdown, ManualDocument document, List<ManualDocument> readable) {
        String body = FIGURE_CAPTION_PATTERN.matcher(markdown).replaceAll("");
        return LINK_PATTERN.matcher(body)
                .replaceAll(match -> Matcher.quoteReplacement(resolveLink(match, document, readable)))
                .replaceAll("\\n{3,}", "\n\n").trim();
    }

    /** 다른 매뉴얼로 가는 링크는 매뉴얼 화면으로 잇고, 읽을 수 없거나 화면이 없는 곳은 글자만 남긴다. */
    private static String resolveLink(MatchResult link, ManualDocument document, List<ManualDocument> readable) {
        String label = link.group(1);
        String target = link.group(2).split("#", 2)[0];
        if (!target.endsWith(".md") || target.startsWith("/") || target.contains(":")) {
            return label;
        }
        String resolved = StringUtils.cleanPath(StringUtils.applyRelativePath(document.relativePath(), target));
        return readable.stream()
                .filter(candidate -> candidate.relativePath().equals(resolved))
                .findFirst()
                .map(candidate -> "[" + label + "](" + candidate.path() + ")")
                .orElse(label);
    }
}
