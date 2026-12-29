package nuri.business.service.help.chat;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.service.help.chat.dto.HelpManualDocumentDto;
import nuri.business.service.help.chat.dto.HelpManualSectionDto;
import nuri.business.service.help.chat.dto.HelpManualShotDto;
import nuri.business.service.help.chat.dto.HelpManualSummaryDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

@DisplayName("매뉴얼 본문 조회")
class HelpManualServiceTest {

    private static final ManualDocument GUIDE = ManualDocument.parse("report/user-report-box.md", """
            ---
            audience: user
            workflow: user-report-box
            title: 보고함
            routes:
              - /reports
              - /reports/[id]
              - /login
              - /admin/community/boards/detail
            ---

            ## 1. 개요
            [메모 보고](../memoreport/user-memo.md#43-지시)와 [같은 폴더](user-work.md), [관리자 안내](../core/admin-guide.md),
            [바깥](https://example.com), [없는 문서](missing.md)를 봅니다.

            ## 2. 화면
            ### 2.1 목록

            <!-- shot: report-list -->

            **그림 R-1. 보고함 목록**

            | 번호 | 설명 |
            |---|---|
            | ① | **제목** |

            <!-- shot: report-form -->

            **그림 R-2. 찍지 않은 창**
            """);
    private static final ManualDocument MEMO = ManualDocument.parse("memoreport/user-memo.md", "---\naudience: user\norder: 20\n---\n## 1. 개요\n메모");
    private static final ManualDocument WORK = ManualDocument.parse("report/user-work.md", "---\naudience: user\norder: 30\n---\n## 1. 개요\n업무");
    private static final ManualDocument ADMIN = ManualDocument.parse("core/admin-guide.md", "---\naudience: admin\n---\n## 1. 개요\n<!-- shot: admin-list -->\n\n**그림 A-1. 관리**\n");

    private static final byte[] PICTURE = ByteBuffer.allocate(40).putInt(16, 1280).putInt(20, 860).array();

    /** 찍어 둔 사진은 목록 화면 하나다. */
    private final HelpManualService service = new HelpManualService(new StaticManualKnowledgeSource() {
        @Override
        List<ManualDocument> documents() {
            return List.of(GUIDE, MEMO, WORK, ADMIN);
        }

        @Override
        Resource shot(ManualDocument document, String shotId) {
            return shotId.endsWith("-list") ? new ByteArrayResource(PICTURE) : null;
        }
    });

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("목록은 공통 기능, 원고가 정한 순서로 주고, 관리자 매뉴얼은 본문을 읽을 수 있는 사람에게만 보인다")
    void listsReadableManualsInOrder() {
        signIn("BOARD_READ");
        assertThat(service.getManualDocuments()).containsExactly(
                new HelpManualSummaryDto("memoreport-user-memo", "user-memo", false),
                new HelpManualSummaryDto("report-user-work", "user-work", false),
                new HelpManualSummaryDto("report-user-report-box", "보고함", false));

        signIn("HELP_READ");
        assertThat(service.getManualDocuments()).hasSize(4)
                .first().isEqualTo(new HelpManualSummaryDto("core-admin-guide", "admin-guide", true));
    }

    @Test
    @DisplayName("절과 소제목을 위치 이름과 함께 돌려주고, 주소만으로 열리지 않는 화면은 뺀다")
    void returnsSectionsWithAnchors() {
        signIn();

        HelpManualDocumentDto manual = service.getManualDocument("report-user-report-box");

        assertThat(manual.title()).isEqualTo("보고함");
        assertThat(manual.routes()).containsExactly("/reports");
        assertThat(manual.sections()).extracting(HelpManualSectionDto::anchor, HelpManualSectionDto::level, HelpManualSectionDto::heading)
                .containsExactly(tuple("section-1", 2, "1. 개요"), tuple("section-2", 2, "2. 화면"), tuple("section-2-1", 3, "2.1 목록"));
        assertThat(manual.sections().get(1).body()).isEmpty();
    }

    @Test
    @DisplayName("찍은 사진은 크기와 함께 본문에 두고, 찍지 않은 사진은 설명까지 뺀다")
    void keepsTakenPicturesOnly() {
        signIn();

        HelpManualDocumentDto manual = service.getManualDocument("report-user-report-box");

        assertThat(manual.sections().getLast().body())
                .isEqualTo("![그림 R-1. 보고함 목록](shot:report-list)\n\n| 번호 | 설명 |\n|---|---|\n| ① | **제목** |");
        assertThat(manual.shots()).containsExactly(new HelpManualShotDto("report-list", 1280, 860));
    }

    @Test
    @DisplayName("사진은 그 매뉴얼을 읽을 수 있고 그 매뉴얼이 부르는 것만 준다")
    void servesOnlyPicturesOfReadableManuals() {
        signIn();
        assertThat(service.getManualShot("report-user-report-box", "report-list")).isNotNull();
        for (String[] hidden : new String[][] {{"core-admin-guide", "admin-list"}, {"report-user-report-box", "admin-list"},
                {"report-user-report-box", "report-form"}, {"report-user-report-box", "../report-list"}}) {
            assertThatThrownBy(() -> service.getManualShot(hidden[0], hidden[1])).as(String.join("/", hidden))
                    .isInstanceOfSatisfying(BusinessException.class, missing ->
                            assertThat(missing.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND));
        }

        signIn("HELP_READ");
        assertThat(service.getManualShot("core-admin-guide", "admin-list")).isNotNull();
    }

    @Test
    @DisplayName("실린 매뉴얼이 부르는 사진은 모두 찍혀 있다")
    void everyShippedPictureExists() throws IOException {
        signIn("HELP_READ");
        StaticManualKnowledgeSource manuals = new StaticManualKnowledgeSource();
        HelpManualService shipped = new HelpManualService(manuals);

        assertThat(manuals.documents()).allSatisfy(document ->
                assertThat(shipped.getManualDocument(document.id()).shots()).as(document.relativePath())
                        .extracting(HelpManualShotDto::shotId).containsExactlyElementsOf(document.shotIds()));

        // 본문을 나누는 규칙이 원고의 사진을 놓치면 위의 대조는 양쪽에서 함께 빠져 통과한다.
        try (Stream<Path> files = Files.walk(StaticManualKnowledgeSource.resolveFallbackDir())) {
            long written = files.filter(file -> file.toString().endsWith(".md") && !file.endsWith("README.md"))
                    .flatMap(file -> readLines(file).stream()).filter(line -> line.startsWith("<!-- shot:")).count();
            assertThat(manuals.documents().stream().mapToLong(document -> document.shotIds().size()).sum()).isEqualTo(written);
        }
    }

    private static List<String> readLines(Path file) {
        try {
            return Files.readAllLines(file);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Test
    @DisplayName("읽을 수 있는 매뉴얼로 가는 링크만 매뉴얼 화면으로 잇고 나머지는 글자만 남긴다")
    void linksOnlyReadableManuals() {
        signIn();
        assertThat(service.getManualDocument("report-user-report-box").sections().getFirst().body()).isEqualTo("""
                [메모 보고](/help/manuals/memoreport-user-memo)와 [같은 폴더](/help/manuals/report-user-work), 관리자 안내,
                바깥, 없는 문서를 봅니다.""");

        signIn("MENU_READ");
        assertThat(service.getManualDocument("report-user-report-box").sections().getFirst().body())
                .contains("[관리자 안내](/help/manuals/core-admin-guide)");
    }

    @Test
    @DisplayName("관리 권한이 없으면 관리자 매뉴얼은 없는 매뉴얼과 같은 답을 준다")
    void hidesAdminManualsLikeMissingOnes() {
        signIn("BOARD_READ");
        assertThatThrownBy(() -> service.getManualDocument("core-admin-guide"))
                .isInstanceOfSatisfying(BusinessException.class, hidden -> {
                    assertThat(hidden.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);
                    assertThatThrownBy(() -> service.getManualDocument("core-nothing")).hasMessage(hidden.getMessage());
                });

        signIn("HELP_READ");
        assertThat(service.getManualDocument("core-admin-guide").sections()).hasSize(1);
    }

    @Test
    @DisplayName("실린 매뉴얼의 이름은 서로 다르고, 챗봇의 모든 근거는 화면에서 같은 제목의 절을 가리킨다")
    void everyCitationOpensAnExistingSection() {
        signIn("HELP_READ");
        StaticManualKnowledgeSource manuals = new StaticManualKnowledgeSource();
        HelpManualService shipped = new HelpManualService(manuals);

        Map<String, String> headings = manuals.documents().stream()
                .flatMap(document -> shipped.getManualDocument(document.id()).sections().stream()
                        .map(section -> Map.entry(document.path() + "#" + section.anchor(), section.heading())))
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue));

        assertThat(manuals.documents()).extracting(ManualDocument::id).isNotEmpty().doesNotHaveDuplicates();
        assertThat(manuals.loadEntries()).isNotEmpty().allSatisfy(entry -> {
            String heading = headings.get(entry.documentPath());
            assertThat(heading).as(entry.documentPath()).isNotNull();
            assertThat(entry.section()).satisfiesAnyOf(section -> assertThat(section).isEqualTo(heading),
                    section -> assertThat(section).endsWith(" > " + heading));
        });
    }

    private static void signIn(String... permissions) {
        CustomUserDetails user = CustomUserDetails.builder().userId("reader").esntlId("reader").enabled(true)
                .permissions(List.of(permissions)).groups(List.of("ROLE_USER")).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(user, null, user.getAuthorities()));
    }
}
