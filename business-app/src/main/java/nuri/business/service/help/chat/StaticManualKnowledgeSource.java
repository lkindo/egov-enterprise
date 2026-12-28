package nuri.business.service.help.chat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.core.help.HelpKnowledgeSource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.stereotype.Component;

/**
 * 번들된 {@code manual-knowledge} 하위 정적 마크다운 매뉴얼을 매뉴얼 AI 채팅 지식으로 읽는다.
 *
 * <p>클래스패스 리소스가 없는 개발·단위 실행에서는 저장소 경로({@code docs/01-product/user-manual})로 폴백한다.
 */
@Slf4j
@Component
public class StaticManualKnowledgeSource implements HelpKnowledgeSource {

    private static final String CLASSPATH_PATTERN = "classpath*:manual-knowledge/**/*.md";
    private static final String MANUAL_MARKER = "/manual-knowledge/";

    @Override
    public List<HelpKnowledgeEntry> loadEntries() {
        List<HelpKnowledgeEntry> classpathEntries = loadFromClasspath();
        if (!classpathEntries.isEmpty()) {
            return classpathEntries;
        }
        return loadFromFilesystemFallback();
    }

    private List<HelpKnowledgeEntry> loadFromClasspath() {
        PathMatchingResourcePatternResolver resolver = new PathMatchingResourcePatternResolver();
        Resource[] resources;
        try {
            resources = resolver.getResources(CLASSPATH_PATTERN);
        } catch (IOException e) {
            log.warn("Failed to scan classpath manuals: {}", e.getClass().getSimpleName());
            return List.of();
        }
        List<NamedMarkdown> docs = new ArrayList<>();
        for (Resource resource : resources) {
            String rel = extractRelativePath(resource);
            if (isReadme(rel)) {
                continue;
            }
            try {
                String markdown = resource.getContentAsString(StandardCharsets.UTF_8);
                docs.add(new NamedMarkdown(rel, markdown));
            } catch (IOException e) {
                log.warn("Failed to read manual resource '{}': {}", rel, e.getClass().getSimpleName());
            }
        }
        return toEntries(docs);
    }

    private List<HelpKnowledgeEntry> loadFromFilesystemFallback() {
        Path root = resolveFallbackDir();
        if (root == null) {
            log.info("No static user-manual resources found on classpath or filesystem");
            return List.of();
        }
        List<NamedMarkdown> docs = new ArrayList<>();
        try (Stream<Path> stream = Files.walk(root)) {
            List<Path> files = stream
                    .filter(Files::isRegularFile)
                    .filter(path -> path.getFileName().toString().toLowerCase(Locale.ROOT).endsWith(".md"))
                    .sorted()
                    .toList();
            for (Path file : files) {
                String rel = root.relativize(file).toString().replace('\\', '/');
                if (isReadme(rel)) {
                    continue;
                }
                docs.add(new NamedMarkdown(rel, Files.readString(file, StandardCharsets.UTF_8)));
            }
        } catch (IOException e) {
            log.warn("Failed to scan filesystem manuals under '{}': {}", root, e.getClass().getSimpleName());
            return List.of();
        }
        return toEntries(docs);
    }

    private static List<HelpKnowledgeEntry> toEntries(List<NamedMarkdown> docs) {
        docs.sort(Comparator.comparing(NamedMarkdown::relativePath));
        List<HelpKnowledgeEntry> entries = new ArrayList<>();
        for (NamedMarkdown doc : docs) {
            entries.addAll(ManualMarkdownChunker.chunk(doc.relativePath(), doc.markdown()));
        }
        return List.copyOf(entries);
    }

    private static Path resolveFallbackDir() {
        for (String candidate : List.of("docs/01-product/user-manual", "../docs/01-product/user-manual")) {
            Path path = Path.of(candidate);
            if (Files.isDirectory(path)) {
                return path;
            }
        }
        return null;
    }

    private static String extractRelativePath(Resource resource) {
        try {
            String uri = resource.getURI().toString().replace('\\', '/');
            int idx = uri.indexOf(MANUAL_MARKER);
            if (idx >= 0) {
                return uri.substring(idx + MANUAL_MARKER.length());
            }
        } catch (IOException ignored) {
            // 파일명으로 폴백한다.
        }
        String filename = resource.getFilename();
        return filename == null ? "unknown.md" : filename;
    }

    private static boolean isReadme(String relativePath) {
        int slash = relativePath.lastIndexOf('/');
        String file = slash >= 0 ? relativePath.substring(slash + 1) : relativePath;
        return "README.md".equalsIgnoreCase(file);
    }

    private record NamedMarkdown(String relativePath, String markdown) {
    }
}
