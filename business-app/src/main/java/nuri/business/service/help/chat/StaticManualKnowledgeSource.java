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
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.stereotype.Component;

/**
 * 번들된 {@code manual-knowledge} 하위 정적 마크다운 매뉴얼을 매뉴얼 AI 채팅 지식과 매뉴얼 화면의 본문으로 읽는다.
 *
 * <p>클래스패스 리소스가 없는 개발·단위 실행에서는 저장소 경로({@code docs/01-product/user-manual})로 폴백한다.
 */
@Slf4j
@Component
public class StaticManualKnowledgeSource implements HelpKnowledgeSource {

    private static final String CLASSPATH_PATTERN = "classpath*:manual-knowledge/**/*.md";
    private static final String MANUAL_MARKER = "/manual-knowledge/";

    private volatile List<ManualDocument> cachedDocuments;

    @Override
    public List<HelpKnowledgeEntry> loadEntries() {
        return documents().stream().flatMap(document -> ManualMarkdownChunker.chunk(document).stream()).toList();
    }

    /** 서버와 함께 배포되는 파일이라 실행 중에 바뀌지 않으므로 한 번만 읽는다. */
    List<ManualDocument> documents() {
        List<ManualDocument> documents = cachedDocuments;
        if (documents == null) {
            documents = loadFromClasspath();
            if (documents.isEmpty()) {
                documents = loadFromFilesystemFallback();
            }
            cachedDocuments = documents;
        }
        return documents;
    }

    /** 매뉴얼 옆에 실은 사진. 찍지 않은 사진이면 {@code null} 이다. */
    Resource shot(ManualDocument document, String shotId) {
        Resource bundled = new ClassPathResource("manual-knowledge/" + document.shotPath(shotId));
        if (bundled.exists()) {
            return bundled;
        }
        Path root = resolveFallbackDir();
        Path file = root == null ? null : root.resolve(document.shotPath(shotId));
        return file != null && Files.isRegularFile(file) ? new FileSystemResource(file) : null;
    }

    private List<ManualDocument> loadFromClasspath() {
        PathMatchingResourcePatternResolver resolver = new PathMatchingResourcePatternResolver();
        Resource[] resources;
        try {
            resources = resolver.getResources(CLASSPATH_PATTERN);
        } catch (IOException e) {
            log.warn("Failed to scan classpath manuals: {}", e.getClass().getSimpleName());
            return List.of();
        }
        List<ManualDocument> docs = new ArrayList<>();
        for (Resource resource : resources) {
            String rel = extractRelativePath(resource);
            if (isReadme(rel)) {
                continue;
            }
            try {
                docs.add(ManualDocument.parse(rel, resource.getContentAsString(StandardCharsets.UTF_8)));
            } catch (IOException e) {
                log.warn("Failed to read manual resource '{}': {}", rel, e.getClass().getSimpleName());
            }
        }
        docs.sort(Comparator.comparing(ManualDocument::relativePath));
        return List.copyOf(docs);
    }

    private List<ManualDocument> loadFromFilesystemFallback() {
        Path root = resolveFallbackDir();
        if (root == null) {
            log.info("No static user-manual resources found on classpath or filesystem");
            return List.of();
        }
        List<ManualDocument> docs = new ArrayList<>();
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
                docs.add(ManualDocument.parse(rel, Files.readString(file, StandardCharsets.UTF_8)));
            }
        } catch (IOException e) {
            log.warn("Failed to scan filesystem manuals under '{}': {}", root, e.getClass().getSimpleName());
            return List.of();
        }
        docs.sort(Comparator.comparing(ManualDocument::relativePath));
        return List.copyOf(docs);
    }

    static Path resolveFallbackDir() {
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
}
