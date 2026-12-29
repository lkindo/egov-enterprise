package nuri.business.service.help.chat;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import nuri.business.service.help.chat.ManualDocument.Section;
import nuri.business.service.help.chat.dto.HelpManualDocumentDto;
import nuri.business.service.help.chat.dto.HelpManualSectionDto;
import nuri.business.service.help.chat.dto.HelpManualShotDto;
import nuri.business.service.help.chat.dto.HelpManualSummaryDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 챗봇이 근거로 삼는 정적 매뉴얼의 목록과 본문을 읽는다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class HelpManualService {

    private static final Pattern LINK_PATTERN = Pattern.compile("(?<!!)\\[([^\\]]+)]\\(([^)]+)\\)");
    /** PNG 머리의 폭과 높이까지. */
    private static final int PNG_SIZE_BYTES = 24;

    /** 누구나 쓰는 공통 기능을 앞에 두고, 나머지는 원고가 정한 순서를 따른다. */
    private static final Comparator<ManualDocument> LIST_ORDER = Comparator
            .comparing((ManualDocument document) -> !document.relativePath().startsWith("core/"))
            .thenComparingInt(ManualDocument::order)
            .thenComparing(ManualDocument::relativePath);

    private final StaticManualKnowledgeSource manuals;

    /** 지금 사용자가 읽을 수 있는 매뉴얼의 목록. 관리자 매뉴얼은 본문과 같은 권한이 있을 때만 들어 있다. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public List<HelpManualSummaryDto> getManualDocuments() {
        return readableDocuments().stream().sorted(LIST_ORDER)
                .map(document -> new HelpManualSummaryDto(document.id(), document.title(), document.adminOnly()))
                .toList();
    }

    /**
     * 매뉴얼 한 편. 관리자 매뉴얼은 챗봇과 같은 권한으로만 읽고, 권한이 없으면 있다는 사실도 알리지 않는다.
     *
     * <p>본문이 서버에 실린 파일이라 DB 연결을 잡지 않는다.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public HelpManualDocumentDto getManualDocument(String documentId) {
        List<ManualDocument> readable = readableDocuments();
        ManualDocument document = find(readable, documentId);
        Map<String, HelpManualShotDto> shots = new LinkedHashMap<>();
        for (String shotId : document.shotIds()) {
            Resource image = manuals.shot(document, shotId);
            if (image != null) {
                shots.put(shotId, sizeOf(shotId, image));
            }
        }

        List<HelpManualSectionDto> sections = new ArrayList<>();
        for (Section section : document.sections()) {
            for (Section part : withLead(section)) {
                sections.add(new HelpManualSectionDto(part.anchor(), part.anchor().equals(section.anchor()) ? 2 : 3,
                        readableBody(part.heading(), document, readable, shots.keySet()),
                        readableBody(part.content(), document, readable, shots.keySet())));
            }
        }
        return new HelpManualDocumentDto(document.id(), document.title(),
                HelpChatService.concreteRoutes(document.routes()), sections, List.copyOf(shots.values()));
    }

    /** 매뉴얼이 싣는 사진 한 장. 본문과 같은 권한으로만 읽고, 그 매뉴얼이 부르지 않는 이름은 없는 사진이다. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Resource getManualShot(String documentId, String shotId) {
        ManualDocument document = find(readableDocuments(), documentId);
        // 파일의 자리는 요청한 이름이 아니라 원고에 적힌 이름으로만 만든다.
        return document.shotIds().stream().filter(shotId::equals).findFirst()
                .map(written -> manuals.shot(document, written))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "사진을 찾을 수 없습니다."));
    }

    private List<ManualDocument> readableDocuments() {
        boolean allowAdmin = HelpChatService.canReadAdminManuals();
        return manuals.documents().stream().filter(document -> allowAdmin || !document.adminOnly()).toList();
    }

    private static ManualDocument find(List<ManualDocument> readable, String documentId) {
        return readable.stream()
                .filter(candidate -> candidate.id().equals(documentId))
                .findFirst()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "매뉴얼을 찾을 수 없습니다."));
    }

    /** 사진을 받기 전에도 화면이 자리를 비워 두도록 크기를 함께 준다. */
    private static HelpManualShotDto sizeOf(String shotId, Resource image) {
        try (InputStream in = image.getInputStream()) {
            ByteBuffer head = ByteBuffer.wrap(in.readNBytes(PNG_SIZE_BYTES));
            return new HelpManualShotDto(shotId, head.getInt(PNG_SIZE_BYTES - 8), head.getInt(PNG_SIZE_BYTES - 4));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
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

    /** 찍지 않은 사진은 설명까지 뺀다. */
    private static String readableBody(
            String markdown, ManualDocument document, List<ManualDocument> readable, Set<String> shotIds) {
        String body = ManualDocument.IMAGE_PATTERN.matcher(markdown)
                .replaceAll(shot -> shotIds.contains(shot.group(2)) ? Matcher.quoteReplacement(shot.group()) : "");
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
