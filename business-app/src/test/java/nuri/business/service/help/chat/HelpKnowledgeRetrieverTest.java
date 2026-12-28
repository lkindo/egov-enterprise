package nuri.business.service.help.chat;

import java.util.List;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("HelpKnowledgeRetriever 테스트")
class HelpKnowledgeRetrieverTest {

    private static final HelpKnowledgeEntry USER_PASSWORD_DOC = new HelpKnowledgeEntry(
            "MANUAL", "user:pw", "비밀번호 변경", "내 정보 보안",
            "로그인 후 내 정보 화면에서 비밀번호를 변경합니다.", "user", List.of("/my-info"));
    private static final HelpKnowledgeEntry ADMIN_POLICY_DOC = new HelpKnowledgeEntry(
            "MANUAL", "admin:policy", "로그인 보안 정책 관리", "비밀번호 잠금",
            "관리자는 비밀번호 실패 횟수 잠금 정책을 변경할 수 있습니다.", "admin", List.of("/admin/system/login-policy"));
    private static final HelpKnowledgeEntry HELP_CENTER_DOC = new HelpKnowledgeEntry(
            "MANUAL", "user:help", "도움말 센터 이용", "업무 개요",
            "FAQ와 온라인 매뉴얼을 확인하고 1:1 문의를 등록합니다.", "user", List.of("/help"));

    @Test
    @DisplayName("H3 부정 증명: allowAdmin=false이면 admin 전용 매뉴얼이 검색 결과에서 완전히 제외된다")
    void excludesAdminManualsForNonAdmin() {
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(
                () -> List.of(USER_PASSWORD_DOC, ADMIN_POLICY_DOC, HELP_CENTER_DOC)));

        List<HelpKnowledgeEntry> nonAdminHits = retriever.retrieve("비밀번호 실패 잠금 정책", "/admin/system/login-policy", false);
        assertThat(nonAdminHits).noneMatch(entry -> "admin".equals(entry.audience()));

        List<HelpKnowledgeEntry> adminHits = retriever.retrieve("비밀번호 실패 잠금 정책", "/admin/system/login-policy", true);
        assertThat(adminHits).isNotEmpty();
        assertThat(adminHits.get(0).sourceId()).isEqualTo("admin:policy");
    }

    @Test
    @DisplayName("동적 경로 패턴 매칭과 현재 화면 문맥 질의를 지원한다")
    void supportsContextualRouteBoostAndDynamicPattern() {
        HelpKnowledgeEntry policyDoc = new HelpKnowledgeEntry(
                "MANUAL", "user:policy", "정책 안내", "열람",
                "시스템 정책을 읽습니다.", "user", List.of("/help/policies/[type]"));
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(
                () -> List.of(USER_PASSWORD_DOC, policyDoc)));

        List<HelpKnowledgeEntry> hits = retriever.retrieve("이 화면 뭐야", "/help/policies/PRIVACY", false);
        assertThat(hits).isNotEmpty();
        assertThat(hits.get(0).sourceId()).isEqualTo("user:policy");
    }

    @Test
    @DisplayName("무관한 질문은 임계치 미달로 빈 결과를 반환한다")
    void returnsEmptyForUnrelatedQuery() {
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(
                () -> List.of(USER_PASSWORD_DOC, HELP_CENTER_DOC)));

        assertThat(retriever.retrieve("오늘 서울 날씨 어때", "/help", false)).isEmpty();
    }

    @Test
    @DisplayName("'1:1 문의' 질문이 불용어 제거로 사라지지 않고 도움말 센터 문서를 찾으며 동적 출처 예외를 격리한다")
    void findsInquiryManualAndIsolatesDynamicSourceFailure() {
        nuri.foundation.core.help.HelpKnowledgeSource brokenDynamic = new nuri.foundation.core.help.HelpKnowledgeSource() {
            @Override
            public boolean isDynamic() {
                return true;
            }

            @Override
            public List<HelpKnowledgeEntry> loadEntries() {
                throw new IllegalStateException("db unavailable");
            }
        };
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(
                () -> List.of(USER_PASSWORD_DOC, HELP_CENTER_DOC),
                brokenDynamic));

        List<HelpKnowledgeEntry> hits = retriever.retrieve("1:1 문의는 어떻게 하나요?", "/help", false);
        assertThat(hits).isNotEmpty();
        assertThat(hits.get(0).sourceId()).isEqualTo("user:help");
    }

    @Test
    @DisplayName("tokenize·hasHangul·matchesRoute 경계 조건과 topK·캐시·경로 부스트를 검증한다")
    void coversTokenizeRouteMatchingAndCaching() {
        assertThat(HelpKnowledgeRetriever.tokenize(null)).isEmpty();
        assertThat(HelpKnowledgeRetriever.tokenize("   ")).isEmpty();
        assertThat(HelpKnowledgeRetriever.tokenize("어떻게 방법 가 login 비밀 비밀번호를")).contains("login", "비밀", "비밀번호", "밀번", "번호")
                .doesNotContain("어떻게", "방법", "가");

        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/help"), null)).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/help"), " ")).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(null, "/help")).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of(), "/help")).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/"), "/help")).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/admin/user"), "/admin/user/1")).isTrue();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/admin/user"), "/admin/users")).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/items/[id]/edit"), "/items/42/edit")).isTrue();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/items/[id]/edit"), "/items/a/b/edit")).isFalse();
        assertThat(HelpKnowledgeRetriever.matchesRoute(List.of("/broken/[id"), "/broken/1")).isFalse();

        java.util.concurrent.atomic.AtomicInteger staticLoads = new java.util.concurrent.atomic.AtomicInteger();
        HelpKnowledgeEntry bodyOnly = new HelpKnowledgeEntry("MANUAL", "d:1", "다른제목", "절", "로그인 안내", "user", List.of("/other"));
        HelpKnowledgeEntry routedDoc = new HelpKnowledgeEntry("MANUAL", "d:2", "다른제목", "절", "로그인 안내", "user", List.of("/login"));
        HelpKnowledgeEntry titleDoc = new HelpKnowledgeEntry("MANUAL", "d:3", "로그인 가이드", "절", "설명", "user", List.of("/other"));

        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(() -> {
            staticLoads.incrementAndGet();
            return List.of(bodyOnly, routedDoc, titleDoc);
        }));

        assertThat(retriever.retrieve(null, "/login", false)).isEmpty();
        assertThat(retriever.retrieve("   ", "/login", false)).isEmpty();
        assertThat(retriever.retrieve("로그인", "/login", false, 0)).isEmpty();
        assertThat(retriever.retrieve("이 화면 뭐야", null, false)).isEmpty();

        List<HelpKnowledgeEntry> top2 = retriever.retrieve("로그인", "/login", false, 2);
        assertThat(top2).hasSize(2);
        assertThat(top2.get(0).sourceId()).isEqualTo("d:3");
        assertThat(top2.get(1).sourceId()).isEqualTo("d:2");
        assertThat(staticLoads.get()).isEqualTo(1);
    }
}
