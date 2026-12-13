package nuri.api.harness;

import tools.jackson.databind.JsonNode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Iterator;
import java.util.Set;

final class HarnessRegistry {
    private HarnessRegistry() {}

    static Path resolveApiDocs() {
        Path file = HarnessSourceIndex.repoRoot().resolve("api-docs.json");
        if (!Files.isRegularFile(file)) {
            throw new AssertionError("게이트 무결성 파손: OpenAPI 명세를 찾을 수 없습니다 — " + file);
        }
        return file;
    }

    static Path resolveMigrationDir() {
        Path dir = HarnessSourceIndex.repoRoot().resolve("api-server/src/main/resources/db/migration");
        if (!Files.isDirectory(dir)) {
            throw new AssertionError("게이트 무결성 파손: 마이그레이션 디렉터리를 찾을 수 없습니다 — " + dir);
        }
        return dir;
    }

    static String readRepoFile(Path root, String relative) {
        try {
            return HarnessSourceIndex.read(root.resolve(relative));
        } catch (IOException ex) {
            throw new AssertionError(relative + " 를 읽지 못했습니다 — 원장 없이는 판정하지 않습니다.", ex);
        }
    }

    static void requireFields(JsonNode node, String section, Set<String> allowed, Set<String> required) {
        if (node == null || !node.isObject()) {
            throw new AssertionError(section + " 항목은 객체여야 합니다: " + node);
        }
        for (Iterator<String> names = node.propertyNames().iterator(); names.hasNext(); ) {
            String name = names.next();
            if (!allowed.contains(name)) {
                throw new AssertionError(section + " 에 모르는 필드 '" + name + "' 가 있습니다: " + node);
            }
        }
        for (String name : required) {
            if (!node.hasNonNull(name)) {
                throw new AssertionError(section + " 항목에 '" + name + "' 가 없습니다: " + node);
            }
        }
    }
}
