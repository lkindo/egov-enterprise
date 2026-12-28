package nuri.business.service.system.policy;

import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.system.policy.SystemPolicy;
import nuri.business.domain.system.policy.SystemPolicyRepository;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.core.help.HelpKnowledgeSource;
import nuri.foundation.core.util.RichTextHtmlSanitizer;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * 시스템 정책({@code tb_plcy_manage})을 매뉴얼 AI 채팅의 동적 지식 출처로 제공한다.
 */
@Component
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SystemPolicyKnowledgeSource implements HelpKnowledgeSource {

    private static final Sort POLICIES_ORDER = Sort.by(Sort.Direction.ASC, "plcyTypeCd");

    private final SystemPolicyRepository systemPolicyRepository;

    @Override
    public boolean isDynamic() {
        return true;
    }

    @Override
    public List<HelpKnowledgeEntry> loadEntries() {
        return systemPolicyRepository.findAll(POLICIES_ORDER).stream()
                .map(SystemPolicyKnowledgeSource::toEntry)
                .filter(entry -> !entry.content().isBlank())
                .toList();
    }

    private static HelpKnowledgeEntry toEntry(SystemPolicy policy) {
        String type = policy.getPlcyTypeCd() == null ? "" : policy.getPlcyTypeCd().trim();
        String title = policy.getPlcyTtl() == null || policy.getPlcyTtl().isBlank() ? type : policy.getPlcyTtl().trim();
        String content = RichTextHtmlSanitizer.toPlainText(policy.getPlcyCn());
        List<String> routes = type.isEmpty() ? List.of() : List.of("/help/policies/" + type);
        return new HelpKnowledgeEntry("POLICY", "policy:" + type, title, "시스템 정책", content, "user", routes);
    }
}
