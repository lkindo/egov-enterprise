package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import nuri.foundation.core.help.HelpKnowledgeSource;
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
    @DisplayName("동적 출처는 질문마다 다시 읽어 고침·삭제·권한이 바로 드러나고, 내용이 같은 글은 색인을 다시 만들지 않는다")
    void reusesTheIndexOfUnchangedDynamicEntriesWithoutKeepingOldContent() {
        AtomicInteger loads = new AtomicInteger();
        AtomicReference<List<HelpKnowledgeEntry>> stored = new AtomicReference<>(List.of(faq("연차 신청", "연차는 휴가 화면에서 신청합니다.")));
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(new HelpKnowledgeSource() {
            @Override
            public boolean isDynamic() {
                return true;
            }

            @Override
            public List<HelpKnowledgeEntry> loadEntries() {
                loads.incrementAndGet();
                // DB 는 읽을 때마다 새 객체를 준다.
                return stored.get().stream().map(entry -> faq(new String(entry.title()), new String(entry.content()))).toList();
            }
        }));

        assertThat(retriever.retrieve("연차 신청", "/help", false)).hasSize(1);
        assertThat(retriever.retrieve("연차 신청", "/help", false)).hasSize(1);
        assertThat(loads).hasValue(2);
        assertThat(retriever.indexedDynamicEntries()).isEqualTo(1);

        stored.set(List.of(faq("연차 신청", "연차는 결재 화면에서 신청합니다.")));
        assertThat(retriever.retrieve("연차 신청", "/help", false))
                .extracting(HelpKnowledgeEntry::content).containsExactly("연차는 결재 화면에서 신청합니다.");
        assertThat(retriever.indexedDynamicEntries()).isEqualTo(2);

        stored.set(List.of());
        assertThat(retriever.retrieve("연차 신청", "/help", false)).as("지웠거나 볼 수 없게 된 글은 색인이 남아 있어도 나오지 않는다").isEmpty();
    }

    private static HelpKnowledgeEntry faq(String title, String content) {
        return new HelpKnowledgeEntry("FAQ", "faq:1", title, "자주 묻는 질문", content, "user", List.of("/help"));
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

    @Test
    @DisplayName("단어 단위 채점·복합어 2-gram 보조·다어절 커버리지 하한으로 오탐과 2-gram 과대 가산을 막는다")
    void appliesPerWordScoringBigramFallbackAndCoverageGate() {
        HelpKnowledgeEntry noteDoc = new HelpKnowledgeEntry(
                "MANUAL", "note:1", "쪽지함 조회·작성·전달", "업무 개요",
                "받는 사람을 지정해 쪽지 보내기 절차를 수행합니다.", "user", List.of("/notes"));
        HelpKnowledgeEntry reportDoc = new HelpKnowledgeEntry(
                "MANUAL", "report:1", "업무 보고 등록·보내기·수정", "업무 개요",
                "업무 보고서를 작성해 담당자에게 보냅니다.", "user", List.of("/reports"));
        HelpKnowledgeEntry scheduleDoc = new HelpKnowledgeEntry(
                "MANUAL", "schedule:1", "월간 일정 캘린더 및 부서 일정 관리", "업무 개요",
                "일정을 등록하고 수정합니다.", "user", List.of("/schedule"));
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(
                () -> List.of(USER_PASSWORD_DOC, HELP_CENTER_DOC, noteDoc, reportDoc, scheduleDoc)));

        // "보내기" 2-gram 중복 가산 때문에 업무 보고가 쪽지함을 앞서면 안 된다.
        List<HelpKnowledgeEntry> noteHits = retriever.retrieve("쪽지 보내기", "/", false);
        assertThat(noteHits).isNotEmpty();
        assertThat(noteHits.get(0).sourceId()).isEqualTo("note:1");

        // 현재 경로(/schedule)가 맞아도 다어절 중 1어절("일정")만 겹치면 빈 결과여야 한다.
        assertThat(retriever.retrieve("우주선 발사 일정 알려줘", "/schedule", false)).isEmpty();
        assertThat(retriever.retrieve("카페 비밀번호 알려줘", "/my-info", false)).isEmpty();

        // 붙여 쓴 복합어는 2-gram 보조 점수로 매칭된다.
        List<HelpKnowledgeEntry> compoundHits = retriever.retrieve("비밀번호변경", "/", false);
        assertThat(compoundHits).isNotEmpty();
        assertThat(compoundHits.get(0).sourceId()).isEqualTo("user:pw");

        // 4자 어절에서 2-gram 1개(1/3 < 50%)만 겹치면 다어절 커버리지를 채우지 못한다.
        assertThat(retriever.retrieve("비밀가나다라 변경", "/", false)).isEmpty();
        // 3자 어절에서 2-gram 1개(1/2 == 50%)가 겹치면 경계값상 커버리지를 충족한다.
        assertThat(retriever.retrieve("비밀가 변경", "/", false))
                .extracting(HelpKnowledgeEntry::sourceId)
                .contains("user:pw");

        assertThat(HelpKnowledgeRetriever.extractQueryWords(null)).isEmpty();
        assertThat(HelpKnowledgeRetriever.extractQueryWords("   ")).isEmpty();
        assertThat(HelpKnowledgeRetriever.extractQueryWords("비밀번호 비밀번호 변경")).containsExactly("비밀번호", "변경");
    }

    @Test
    @DisplayName("한 매뉴얼의 조각끼리 점수가 같으면 절차 절을 먼저, 나머지는 번호의 글자순이 아니라 문서에 적힌 차례로 고른다")
    void ordersTiedChunksByStepSectionThenDocumentOrder() {
        List<HelpKnowledgeEntry> chunks = IntStream.range(0, 13)
                .mapToObj(index -> chunk(index, index == 9 ? "5. 단계별 업무 수행" : "절 " + index, "안내"))
                .toList();

        assertThat(new HelpKnowledgeRetriever(List.of(() -> chunks)).retrieve("휴가 신청 방법", "/", false))
                .extracting(HelpKnowledgeEntry::sourceId)
                .containsExactly("manual:leave#9", "manual:leave#0", "manual:leave#1", "manual:leave#2", "manual:leave#3");
    }

    @Test
    @DisplayName("가장 잘 맞은 매뉴얼의 절차 절은 점수에서 밀려도 근거에 넣고, 다른 매뉴얼의 절차 절로 채우지 않는다")
    void keepsTheStepSectionOfTheBestManual() {
        List<HelpKnowledgeEntry> chunks = new ArrayList<>(IntStream.range(0, 6)
                .mapToObj(index -> chunk(index, "절 " + index, "휴가 신청 안내")).toList());
        HelpKnowledgeEntry otherSteps = new HelpKnowledgeEntry("MANUAL", "manual:other#0", "휴가 신청 승인", "5. 단계별 업무 수행",
                "안내", "user", List.of());
        HelpKnowledgeRetriever withoutSteps = new HelpKnowledgeRetriever(List.of(
                () -> Stream.concat(chunks.stream(), Stream.of(otherSteps)).toList()));
        assertThat(withoutSteps.retrieve("휴가 신청", "/", false)).doesNotContain(otherSteps);

        HelpKnowledgeEntry steps = chunk(6, "5. 단계별 업무 수행", "안내");
        chunks.add(steps);
        HelpKnowledgeRetriever withSteps = new HelpKnowledgeRetriever(List.of(() -> chunks));
        assertThat(withSteps.retrieve("휴가 신청", "/", false)).hasSize(5).endsWith(steps);
        assertThat(withSteps.retrieve("휴가 신청", "/", false, 1)).hasSize(1).doesNotContain(steps);
    }

    private static HelpKnowledgeEntry chunk(int index, String section, String content) {
        return new HelpKnowledgeEntry("MANUAL", "manual:leave#" + index, "휴가 신청", section, content, "user", List.of());
    }

    @Test
    @DisplayName("비슷한 말로 물어도 찾되, 동작의 말만 맞은 글은 관련 있는 글로 보지 않는다")
    void matchesSynonymsWithoutTreatingActionsAsTopics() {
        HelpKnowledgeEntry reservation = new HelpKnowledgeEntry("MANUAL", "manual:room#0", "회의실 예약", "절차",
                "시간을 고르고 예약을 변경하거나 삭제합니다.", "user", List.of("/reservations"));
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(
                () -> List.of(USER_PASSWORD_DOC, HELP_CENTER_DOC, reservation)));

        for (String question : List.of("비밀번호 바꾸는 법", "비번 바꾸고 싶어요", "패스워드 변경하려면")) {
            assertThat(retriever.retrieve(question, "/", false)).as(question).first().isEqualTo(USER_PASSWORD_DOC);
        }
        assertThat(retriever.retrieve("회의실 빌리는 방법", "/", false)).first().isEqualTo(reservation);

        HelpKnowledgeEntry post = new HelpKnowledgeEntry("MANUAL", "manual:board#0", "게시글 작성", "절차", "제목을 적습니다.", "user", List.of());
        assertThat(new HelpKnowledgeRetriever(List.of(() -> List.of(USER_PASSWORD_DOC, post))).retrieve("글 쓰는 방법", "/", false))
                .as("한 글자로 부르는 말").containsExactly(post);

        for (String unrelated : List.of("휴대폰 요금제 바꾸려면", "전구 바꾸는 법", "돈 빌리는 방법")) {
            assertThat(retriever.retrieve(unrelated, "/", false)).as(unrelated).isEmpty();
        }
        assertThat(retriever.retrieve("지우는 방법", "/reservations", false)).as("지금 보고 있는 화면의 동작").containsExactly(reservation);
        assertThat(retriever.retrieve("지우는 방법", "/my-info", false)).isEmpty();
    }

    @Test
    @DisplayName("원고에 적은 찾는 말로도 찾고, 답할 조각이 없으면 대상이 맞는 매뉴얼을 권하되 관리자 매뉴얼은 드러내지 않는다")
    void findsByKeywordsAndSuggestsNearestManuals() {
        HelpKnowledgeEntry community = named("community", "커뮤니티 가입", "user", "가입 단추를 누릅니다.", "동호회", "소모임");
        HelpKnowledgeEntry admin = named("community-admin", "커뮤니티 관리", "admin", "폐쇄합니다.", "동호회");
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(() -> List.of(admin, community, USER_PASSWORD_DOC)));

        assertThat(retriever.retrieve("동호회 들어가는 방법", "/", false)).containsExactly(community);

        String unanswered = "동호회 회비 영수증";
        assertThat(retriever.retrieve(unanswered, "/", true)).isEmpty();
        assertThat(retriever.nearestManuals(unanswered, false, 3)).containsExactly(community);
        assertThat(retriever.nearestManuals(unanswered, true, 3)).containsExactly(community, admin);
        assertThat(retriever.nearestManuals(unanswered, true, 1)).containsExactly(community);
        assertThat(retriever.nearestManuals("회비 영수증", true, 3)).isEmpty();
        assertThat(retriever.nearestManuals("헬스장 가입", true, 3)).as("처음 나온 대상이 맞아야 한다").isEmpty();
        assertThat(retriever.nearestManuals("바꾸는 방법", true, 3)).as("대상이 없는 질문").isEmpty();
        assertThat(retriever.nearestManuals("단추 색깔", false, 3)).as("본문에만 있는 말로는 권하지 않는다").isEmpty();
    }

    @Test
    @DisplayName("여러 낱말로 된 찾는 말은 질문에 낱말이 다 있을 때만 제목처럼 친다")
    void countsKeywordPhraseOnlyWhenWhollyAsked() {
        HelpKnowledgeEntry own = named("own", "로그인·비밀번호", "user", "현재 비밀번호를 적고 변경합니다.");
        HelpKnowledgeEntry admin = named("users", "사용자 변경", "admin", "임시 비밀번호를 줍니다.", "비밀번호 초기화");
        HelpKnowledgeEntry menus = named("menus", "프로그램", "admin", "차례를 정합니다.", "메뉴 숨기기");
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(() -> List.of(admin, own, menus)));

        assertThat(retriever.retrieve("비밀번호 바꾸는 법", "/", true)).first().isEqualTo(own);
        for (String reset : List.of("비밀번호 초기화해 주는 방법", "비밀번호초기화 방법")) {
            assertThat(retriever.retrieve(reset, "/", true)).as(reset).first().isEqualTo(admin);
        }
        assertThat(retriever.retrieve("메뉴 바꾸는 방법", "/", true)).as("하나만 맞아도 본문의 말만큼은 친다").containsExactly(menus);
    }

    @Test
    @DisplayName("관리자에게도 똑같이 맞으면 사용자 매뉴얼을 먼저 보인다")
    void prefersUserManualOnTie() {
        HelpKnowledgeEntry admin = named("room-admin", "회의실 예약 관리", "admin", "회의실 예약 안내");
        HelpKnowledgeEntry user = named("room-user", "회의실 예약 이용", "user", "회의실 예약 안내");
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(() -> List.of(admin, user)));

        assertThat(retriever.retrieve("회의실 예약 방법", "/", true)).containsExactly(user, admin);
        assertThat(retriever.retrieve("회의실 예약 관리", "/", true)).as("더 잘 맞으면 관리자 매뉴얼").first().isEqualTo(admin);
    }

    @Test
    @DisplayName("다른 대상이 함께 있으면 한 글자 '글'은 관련 있는 글인지 판정하는 데 쓰지 않는다")
    void treatsPostAsHintWhenAnotherTopicExists() {
        HelpKnowledgeEntry wiki = named("wiki", "지식 허브(위키)", "user", "새 글을 쓰려면 글쓰기를 누릅니다.");
        HelpKnowledgeEntry board = named("board", "게시글 작성", "user", "제목을 적습니다.");
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(() -> List.of(board, wiki, USER_PASSWORD_DOC)));

        assertThat(retriever.retrieve("위키 글 쓰려면", "/", false)).containsExactly(wiki);
        assertThat(retriever.retrieve("글 쓰려면", "/", false)).containsExactly(board);
        assertThat(retriever.retrieve("글이 안 올라가요", "/", false)).containsExactly(board);

        HelpKnowledgeEntry printing = named("printing", "결재 문서", "user", "결재 문서를 인쇄합니다.");
        assertThat(new HelpKnowledgeRetriever(List.of(() -> List.of(board, printing))).retrieve("글 인쇄 방법", "/", false))
                .as("뒤에 오는 말은 글의 종류가 아니다").isEmpty();
    }

    private static HelpKnowledgeEntry named(String id, String title, String audience, String content, String... keywords) {
        return new HelpKnowledgeEntry("MANUAL", "manual:" + id + "#0", title, "절", content, audience, List.of(), "/help/manuals/" + id,
                List.of(keywords));
    }

    @Test
    @DisplayName("실제 정적 매뉴얼 코퍼스에서 범위 외 질문은 차단하고 core·help 범위 내 질문은 1위로 찾는다")
    void separatesInScopeAndOutOfScopeQueriesOnRealManualCorpus() {
        StaticManualKnowledgeSource source = new StaticManualKnowledgeSource();
        assertThat(source.loadEntries()).isNotEmpty();
        HelpKnowledgeRetriever retriever = new HelpKnowledgeRetriever(List.of(source));

        for (String outOfScope : List.of(
                "우주선 발사 일정 알려줘",
                "오늘 서울 날씨 어때",
                "점심 메뉴 추천해줘",
                "파이썬 설치 방법",
                "해외여행 비행기 예약",
                "카페 비밀번호 알려줘",
                "휴대폰 요금제 바꾸려면",
                "비밀연애")) {
            assertThat(retriever.retrieve(outOfScope, "/help", false))
                    .as("범위 외 질문 차단: %s", outOfScope)
                    .isEmpty();
        }

        assertThat(retriever.retrieve("비밀번호 변경 방법", "/", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("비밀번호");
        assertThat(retriever.retrieve("비밀번호 변경 방법", "/help", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("비밀번호");
        for (String question : List.of("비밀번호 변경 방법", "비밀번호 바꾸는 법", "비번 바꾸고 싶어요")) {
            assertThat(retriever.retrieve(question, "/", false)).as(question).anySatisfy(entry -> {
                assertThat(entry.sourceId()).startsWith("manual:core/user-login-account-security.md#");
                assertThat(entry.section()).contains("단계별 업무 수행");
                assertThat(entry.content()).contains("새 비밀번호");
            });
        }
        assertThat(retriever.retrieve("비밀번호 바꾸는 법", "/", true)).as("관리자가 묻는 제 비밀번호")
                .first().extracting(HelpKnowledgeEntry::sourceId).asString().startsWith("manual:core/user-login-account-security.md#");
        assertThat(retriever.retrieve("비밀번호 초기화해 주는 방법", "/", true))
                .first().extracting(HelpKnowledgeEntry::sourceId).asString().startsWith("manual:core/admin-user-department-manage.md#");
        assertThat(retriever.retrieve("비밀번호 잊어버렸어요", "/my-info", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("비밀번호");
        assertThat(answer(retriever, "비밀번호 잊어버렸어요")).contains("관리자에게 초기화를 요청해 주세요");
        assertThat(answer(retriever, "OTP 등록 방법")).contains("QR 스캔");
        assertThat(answer(retriever, "도움말 챗봇 사용법")).contains("매뉴얼 도우미 열기");
        assertThat(retriever.retrieve("로그인이 안 돼요", "/login", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("로그인");
        assertThat(retriever.retrieve("쪽지 보내는법", "/", false))
                .as("구어체 질문은 빈 결과가 아니어야 한다(단독 프리셋에서는 core·help 외 문서 부재 가능)")
                .satisfies(hits -> {
                    boolean hasNoteManual = source.loadEntries().stream()
                            .anyMatch(entry -> entry.title().contains("쪽지"));
                    if (hasNoteManual) {
                        assertThat(hits).first().extracting(HelpKnowledgeEntry::title).asString().contains("쪽지");
                    }
                });
        if (source.loadEntries().stream().anyMatch(entry -> entry.title().startsWith("결재 허브"))) {
            for (String question : List.of("결재 올린 거 취소하려면?", "결재 취소하는 방법")) {
                assertThat(answer(retriever, question)).as(question).contains("**결재 회수**를 누릅니다");
            }
        }
        assertThat(retriever.retrieve("1:1 문의는 어떻게 하나요?", "/", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("도움말 센터");
        assertThat(retriever.retrieve("도움말 센터 이용 방법", "/", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("도움말 센터");
        assertThat(retriever.retrieve("개인정보 처리방침 안내", "/", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("도움말 센터");
        assertThat(retriever.retrieve("비밀번호변경", "/", false))
                .first().extracting(HelpKnowledgeEntry::title).asString().contains("비밀번호");
    }

    private static String answer(HelpKnowledgeRetriever retriever, String question) {
        List<List<String>> terms = HelpKnowledgeRetriever.searchTerms(question);
        return HelpAnswerText.answer(HelpAnswerText.bestEntry(retriever.retrieve(question, "/", false), terms), "매뉴얼", terms);
    }

    @Test
    @DisplayName("정적 문서는 1회만 인덱싱·캐시하고, 일반 사용자 검색에서 관리자 문서 어휘가 IDF·순위를 바꾸지 않는다")
    void cachesIndexedStaticDocsAndIsolatesAdminVocabularyFromNonAdminIdf() {
        HelpKnowledgeEntry userA = new HelpKnowledgeEntry(
                "MANUAL", "user:a", "연차 신청", "휴가",
                "연차 신청과 취소를 안내합니다.", "user", List.of("/leave"));
        HelpKnowledgeEntry userB = new HelpKnowledgeEntry(
                "MANUAL", "user:b", "연차 취소", "휴가",
                "연차 신청과 취소를 안내합니다.", "user", List.of("/leave"));
        HelpKnowledgeEntry adminDoc = new HelpKnowledgeEntry(
                "MANUAL", "admin:x", "연차 신청 승인", "관리",
                "관리자가 연차 신청을 승인합니다.", "admin", List.of("/admin/leave"));
        java.util.concurrent.atomic.AtomicInteger staticLoads = new java.util.concurrent.atomic.AtomicInteger();
        HelpKnowledgeRetriever withAdmin = new HelpKnowledgeRetriever(List.of(() -> {
            staticLoads.incrementAndGet();
            return List.of(userA, userB, adminDoc);
        }));
        HelpKnowledgeRetriever withoutAdmin = new HelpKnowledgeRetriever(List.of(
                () -> List.of(userA, userB)));

        List<HelpKnowledgeEntry> first = withAdmin.retrieve("연차 취소 신청", "/", false);
        List<HelpKnowledgeEntry> second = withAdmin.retrieve("연차 취소 신청", "/", false);
        List<HelpKnowledgeEntry> baseline = withoutAdmin.retrieve("연차 취소 신청", "/", false);
        List<HelpKnowledgeEntry> adminView = withAdmin.retrieve("연차 취소 신청", "/", true);

        assertThat(staticLoads.get()).isEqualTo(1);
        assertThat(first).extracting(HelpKnowledgeEntry::sourceId)
                .containsExactly("user:a", "user:b")
                .isEqualTo(second.stream().map(HelpKnowledgeEntry::sourceId).toList())
                .isEqualTo(baseline.stream().map(HelpKnowledgeEntry::sourceId).toList());
        // 관리자 문서("신청")가 IDF 집계에 포함되는 allowAdmin=true에서는 반대로 user:b("취소")가 앞선다.
        assertThat(adminView).extracting(HelpKnowledgeEntry::sourceId)
                .startsWith("user:b", "user:a");
    }
}
