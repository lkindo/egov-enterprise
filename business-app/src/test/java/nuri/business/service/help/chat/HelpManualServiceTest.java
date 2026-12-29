package nuri.business.service.help.chat;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import nuri.business.service.help.chat.dto.HelpManualDocumentDto;
import nuri.business.service.help.chat.dto.HelpManualSectionDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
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
            """);
    private static final ManualDocument MEMO = ManualDocument.parse("memoreport/user-memo.md", "---\naudience: user\n---\n## 1. 개요\n메모");
    private static final ManualDocument WORK = ManualDocument.parse("report/user-work.md", "---\naudience: user\n---\n## 1. 개요\n업무");
    private static final ManualDocument ADMIN = ManualDocument.parse("core/admin-guide.md", "---\naudience: admin\n---\n## 1. 개요\n관리");

    private final HelpManualService service = new HelpManualService(new StaticManualKnowledgeSource() {
        @Override
        List<ManualDocument> documents() {
            return List.of(GUIDE, MEMO, WORK, ADMIN);
        }
    });

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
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
    @DisplayName("서비스에 없는 사진의 설명은 빼고 나머지 본문은 그대로 둔다")
    void dropsFigureCaptions() {
        signIn();

        assertThat(service.getManualDocument("report-user-report-box").sections().getLast().body())
                .isEqualTo("| 번호 | 설명 |\n|---|---|\n| ① | **제목** |");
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
