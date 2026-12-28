package nuri.business.service.system.policy;

import java.util.List;
import nuri.business.domain.system.policy.SystemPolicy;
import nuri.business.domain.system.policy.SystemPolicyRepository;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Sort;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@DisplayName("SystemPolicyKnowledgeSource 테스트")
class SystemPolicyKnowledgeSourceTest {

    @Mock
    private SystemPolicyRepository systemPolicyRepository;

    @InjectMocks
    private SystemPolicyKnowledgeSource source;

    @Test
    @DisplayName("동적 출처로 HTML 본문을 평문으로 변환하고 빈 정책은 제외한다")
    void loadsNonBlankPoliciesAsPlainText() {
        SystemPolicy privacy = SystemPolicy.builder()
                .plcyTypeCd("PRIVACY")
                .plcyTtl("개인정보 처리방침")
                .plcyCn("<p>수집 항목과 <strong>보존 기간</strong>을 안내합니다.</p>")
                .build();
        SystemPolicy empty = SystemPolicy.builder()
                .plcyTypeCd("EMPTY")
                .plcyTtl("빈 정책")
                .plcyCn("<p>&nbsp;</p>")
                .build();
        when(systemPolicyRepository.findAll(any(Sort.class))).thenReturn(List.of(privacy, empty));

        assertThat(source.isDynamic()).isTrue();
        List<HelpKnowledgeEntry> entries = source.loadEntries();

        assertThat(entries).hasSize(1);
        HelpKnowledgeEntry entry = entries.get(0);
        assertThat(entry.sourceType()).isEqualTo("POLICY");
        assertThat(entry.sourceId()).isEqualTo("policy:PRIVACY");
        assertThat(entry.title()).isEqualTo("개인정보 처리방침");
        assertThat(entry.content()).isEqualTo("수집 항목과 보존 기간을 안내합니다.");
        assertThat(entry.audience()).isEqualTo("user");
        assertThat(entry.routes()).containsExactly("/help/policies/PRIVACY");
    }
}
