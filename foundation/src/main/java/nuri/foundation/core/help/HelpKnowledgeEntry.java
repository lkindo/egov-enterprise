package nuri.foundation.core.help;

import java.util.List;
import java.util.Locale;

/**
 * 매뉴얼 AI 채팅 검색기가 색인하는 단일 지식 조각.
 *
 * <p>정적 사용자 매뉴얼과 DB 기반 도움말·온라인 매뉴얼·공개 FAQ·시스템 정책을
 * 도메인 결합 없이 같은 형식으로 다루기 위해 foundation 계층에 둔다.
 */
public record HelpKnowledgeEntry(
        String sourceType,
        String sourceId,
        String title,
        String section,
        String content,
        String audience,
        List<String> routes) {

    public HelpKnowledgeEntry {
        sourceType = sourceType == null ? "" : sourceType.trim();
        sourceId = sourceId == null ? "" : sourceId.trim();
        title = title == null ? "" : title.trim();
        section = section == null ? "" : section.trim();
        content = content == null ? "" : content.trim();
        audience = audience == null || audience.isBlank()
                ? "user"
                : audience.trim().toLowerCase(Locale.ROOT);
        routes = routes == null ? List.of() : routes.stream()
                .filter(route -> route != null && !route.isBlank())
                .map(String::trim)
                .distinct()
                .toList();
    }
}
