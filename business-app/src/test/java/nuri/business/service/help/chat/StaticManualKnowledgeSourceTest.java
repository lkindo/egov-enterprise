package nuri.business.service.help.chat;

import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("StaticManualKnowledgeSource 테스트")
class StaticManualKnowledgeSourceTest {

    @Test
    @DisplayName("클래스패스 manual-knowledge 하위 마크다운을 정렬해 읽고 README.md 및 비마크다운은 제외한다")
    void loadsFromClasspathSortedAndSkipsReadme(@TempDir Path tempRoot) throws Exception {
        Path helpDir = tempRoot.resolve("manual-knowledge/help");
        Path alphaDir = tempRoot.resolve("manual-knowledge/alpha");
        Files.createDirectories(helpDir);
        Files.createDirectories(alphaDir);

        Files.writeString(helpDir.resolve("guide.md"),
                "---\naudience: user\ntitle: 도움말 안내\n---\n## 개요\n도움말 사용 방법입니다.",
                StandardCharsets.UTF_8);
        Files.writeString(alphaDir.resolve("first.md"),
                "---\naudience: user\ntitle: 첫 매뉴얼\n---\n## 개요\n먼저 정렬됩니다.",
                StandardCharsets.UTF_8);
        Files.writeString(tempRoot.resolve("manual-knowledge/README.md"),
                "---\naudience: user\ntitle: 색인\n---\n## 개요\n제외되어야 합니다.",
                StandardCharsets.UTF_8);
        Files.writeString(helpDir.resolve("ignore.txt"), "skip", StandardCharsets.UTF_8);

        StaticManualKnowledgeSource source = new StaticManualKnowledgeSource();
        ClassLoader original = Thread.currentThread().getContextClassLoader();
        try (URLClassLoader loader = new URLClassLoader(new URL[]{tempRoot.toUri().toURL()}, original)) {
            Thread.currentThread().setContextClassLoader(loader);
            List<HelpKnowledgeEntry> entries = source.loadEntries();

            assertThat(entries).hasSize(2);
            assertThat(entries.get(0).sourceId()).isEqualTo("manual:alpha/first.md#0");
            assertThat(entries.get(0).title()).isEqualTo("첫 매뉴얼");
            assertThat(entries.get(1).sourceId()).isEqualTo("manual:help/guide.md#0");
            assertThat(entries.get(1).title()).isEqualTo("도움말 안내");
            assertThat(entries).noneMatch(entry -> entry.sourceId().contains("README.md"));
        } finally {
            Thread.currentThread().setContextClassLoader(original);
        }
    }

    @Test
    @DisplayName("클래스패스 리소스가 없으면 파일시스템 docs/01-product/user-manual로 폴백해 README 없이 읽는다")
    void fallsBackToFilesystemWhenClasspathEmpty() {
        StaticManualKnowledgeSource source = new StaticManualKnowledgeSource();
        List<HelpKnowledgeEntry> entries = source.loadEntries();

        assertThat(entries).isNotEmpty();
        assertThat(entries).allSatisfy(entry -> assertThat(entry.sourceType()).isEqualTo("MANUAL"));
        assertThat(entries).noneMatch(entry -> entry.sourceId().toLowerCase().contains("readme.md"));
    }
}
