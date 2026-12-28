package nuri.foundation.core.help;

import java.util.List;

/**
 * 매뉴얼 AI 채팅에 지식 조각을 제공하는 도메인 확장 포트.
 *
 * <p>정적 문서는 기본값({@code isDynamic() == false})으로 한 번만 읽어 캐시하고,
 * DB 기반 출처는 {@code isDynamic() == true}를 반환해 요청 시점의 최신 공개 내용을 반영한다.
 */
public interface HelpKnowledgeSource {

    List<HelpKnowledgeEntry> loadEntries();

    default boolean isDynamic() {
        return false;
    }
}
