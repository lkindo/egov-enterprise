package nuri.business.service.help.chat;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import nuri.foundation.core.help.HelpKnowledgeSource;

/**
 * 정적 매뉴얼(1회 캐시)과 동적 DB 출처(요청 시 조회, 내용이 같으면 색인만 재사용)를 합쳐 질문 관련 조각을 고른다.
 *
 * <p>관리자 전용({@code audience=admin}) 문서는 점수 계산과 IDF 집계보다 먼저 제외해
 * 일반 사용자가 관리자 문서의 존재나 어휘 빈도까지 유추할 수 없게 한다.
 */
@Slf4j
@Component
public class HelpKnowledgeRetriever {

    static final int DEFAULT_TOP_K = 5;
    static final double MIN_SCORE = 1.5;

    private static final double TITLE_WEIGHT = 3.0;
    private static final double BODY_WEIGHT = 1.0;
    private static final double TITLE_PHRASE_BONUS = 2.0;
    private static final double BODY_PHRASE_BONUS = 0.8;
    private static final double BIGRAM_FALLBACK_WEIGHT = 0.5;
    private static final double ROUTE_BOOST = 1.5;
    private static final double CONTEXTUAL_ROUTE_BOOST = 3.0;
    /** 비슷한 말로 맞은 낱말은 질문에 적은 말 그대로 맞은 것보다 낮게 친다. */
    private static final double SYNONYM_WEIGHT = 0.8;
    /** 매뉴얼마다 절차를 적는 절의 제목({@code docs/01-product/user-manual} 원고의 공통 틀). */
    private static final String STEP_SECTION = "단계별 업무 수행";

    private static final Pattern NON_TOKEN_CHARS = Pattern.compile("[^\\p{IsHangul}a-z0-9/_-]+");
    private static final Pattern KOREAN_PARTICLE = Pattern.compile(
            "(?:에서|으로|까지|부터|에게|한테|보다|처럼|마다|이나|하고|은|는|이|가|을|를|의|에|로|과|와|도|만|나)$");
    private static final String POST = "게시글";
    private static final Pattern ONE_LETTER_POST = Pattern.compile("(?<!\\S)글(?=[을은이]?(?!\\S))");
    private static final Pattern MODIFIED_POST = Pattern.compile("(\\S+)\\s+글[을은이]?(?!\\S)");
    private static final Pattern HADA_ENDING = Pattern.compile("하(?:려면|려고|는|기|면|여|시).*$");
    // 다어절 구어체 질문에서 문서체 매뉴얼에 없는 미일치 용언·어미 어절은 커버리지 분모에서 뺀다.
    private static final Pattern COLLOQUIAL_VERB_WORD = Pattern.compile(
            "(?:어요|아요|봐요|해요|돼요|되요|예요|이에요|나요|가요|까요|네요|군요|지요|죠|싶어|싶다|어때|몰라|해줘|줘요|법)$");
    private static final Set<String> STOPWORDS = Set.of(
            "어떻게", "무엇", "뭐야", "알려줘", "알려", "주세요", "해주세요", "방법", "사용법",
            "있나요", "있습니까", "하나요", "하는", "합니다", "어디", "어디서", "언제",
            "질문", "대해", "관련", "인가요", "되나요", "가능한가요", "가능",
            "그리고", "또는", "입니다", "해요", "할수", "좀", "이거", "여기", "화면", "페이지", "사람", "다른");
    private static final Set<String> CONTEXTUAL_HINTS = Set.of(
            "이 화면", "이 페이지", "현재 화면", "현재 페이지", "여기", "사용법", "뭐야", "무슨 화면", "어떻게 써");

    /**
     * 질문에 쓰는 동작의 말과 매뉴얼이 쓰는 말. 색인은 매뉴얼의 말 그대로 두고 질문 낱말에만 적용한다.
     *
     * <p>한 음절 어간({@code 쓰-}·{@code 내-})은 다른 낱말의 앞부분과 겹치므로 활용형을 끝까지 적는다.
     */
    private static final List<Synonym> ACTION_SYNONYMS = List.of(
            new Synonym("(?:바꾸|바꿀|바꿔|바꾼|바꿨).*", "변경", "수정"),
            new Synonym("(?:고치|고칠|고쳐|고친|고쳤).*", "수정", "변경"),
            new Synonym("(?:지우|지울|지워|지운|지웠).*", "삭제"),
            new Synonym("(?:만들|만드|만든).*", "만들기", "등록", "작성", "개설"),
            new Synonym("(?:올리|올릴|올려|올린|올렸).*", "등록", "작성", "첨부", "상신"),
            new Synonym("(?:보내|보낼|보낸|보냈).*", "보내기", "발송"),
            new Synonym("(?:빌리|빌릴|빌려|빌린).*", "예약"),
            new Synonym("(?:넣|집어넣).*", "등록", "추가"),
            new Synonym("(?:붙이|붙일|붙여).*", "첨부"),
            new Synonym("(?:없애|없앨).*", "삭제"),
            new Synonym("(?:되살리|되살릴|되살려).*", "복원", "되돌리"),
            new Synonym("(?:찾는|찾기|찾으|찾아).*", "검색", "조회"),
            new Synonym("(?:들어가|들어갈).*", "가입", "이동"),
            new Synonym("추가", "등록"),
            new Synonym("작성", "쓰기", "등록"),
            new Synonym("쓰는|쓰기|쓰려면|써야", "작성"),
            new Synonym("적는|적기|적으려면", "작성", "입력"),
            new Synonym("다는|달기|달려면", "등록", "작성"),
            new Synonym("보는|보기|보려면", "조회", "확인"),
            new Synonym("받는|받기|받으려면", "내려받기", "수신"),
            new Synonym("주는|주기|주려면", "부여", "배정"),
            new Synonym("잡는|잡기|잡으려면", "예약"),
            new Synonym("내는|내기|내려면", "신청", "제출"),
            new Synonym("끄는|끄기|끄려면|끄고", "해제", "수신"),
            new Synonym("(?:잊|까먹|잃어버).*", "잊었", "분실"));
    /** 같은 대상을 달리 부르는 말. */
    private static final List<Synonym> TOPIC_SYNONYMS = List.of(
            new Synonym("비번|패스워드|암호", "비밀번호"),
            new Synonym("연차|반차", "휴가"),
            new Synonym("휴대폰|핸드폰", "휴대전화"),
            new Synonym("부탁", "요청"));

    private final List<HelpKnowledgeSource> staticSources;
    private final List<HelpKnowledgeSource> dynamicSources;
    private volatile List<IndexedDoc> cachedStaticDocs;
    /**
     * 동적 출처의 색인. 조각의 내용 전체가 키라 고친 글은 새로 색인되고, 무엇을 볼 수 있는지는 요청마다 출처를 다시 읽어 정한다.
     */
    private final Cache<HelpKnowledgeEntry, IndexedDoc> dynamicIndex = Caffeine.newBuilder()
            .maximumSize(1_000)
            .expireAfterAccess(Duration.ofHours(1))
            .build();

    @Autowired
    public HelpKnowledgeRetriever(List<HelpKnowledgeSource> sources) {
        List<HelpKnowledgeSource> statics = new ArrayList<>();
        List<HelpKnowledgeSource> dynamics = new ArrayList<>();
        if (sources != null) {
            for (HelpKnowledgeSource source : sources) {
                if (source.isDynamic()) {
                    dynamics.add(source);
                } else {
                    statics.add(source);
                }
            }
        }
        this.staticSources = List.copyOf(statics);
        this.dynamicSources = List.copyOf(dynamics);
    }

    public List<HelpKnowledgeEntry> retrieve(String question, String currentRoute, boolean allowAdmin) {
        return retrieve(question, currentRoute, allowAdmin, DEFAULT_TOP_K);
    }

    public List<HelpKnowledgeEntry> retrieve(String question, String currentRoute, boolean allowAdmin, int topK) {
        if (question == null || question.isBlank() || topK < 1) {
            return List.of();
        }
        List<IndexedDoc> docs = loadAuthorizedDocs(allowAdmin);
        if (docs.isEmpty()) {
            return List.of();
        }

        String normalizedQuery = normalizeQuestion(question);
        List<QueryWord> queryWords = queryWords(question);
        Set<String> queryTerms = new LinkedHashSet<>(tokenize(normalizedQuery));
        queryWords.forEach(word -> queryTerms.addAll(word.synonyms()));
        List<String> askedWords = queryWords.stream().flatMap(word -> word.terms().stream()).toList();
        int topicWords = (int) queryWords.stream().filter(word -> !word.action()).count();
        boolean contextual = isContextualQuery(normalizedQuery);
        if (queryWords.isEmpty() && (!contextual || currentRoute == null)) {
            return List.of();
        }

        Map<String, Integer> docFreq = new HashMap<>();
        for (IndexedDoc doc : docs) {
            for (String term : queryTerms) {
                if (doc.allTerms().contains(term)) {
                    docFreq.merge(term, 1, Integer::sum);
                }
            }
        }

        int totalDocs = docs.size();
        List<ScoredEntry> scored = new ArrayList<>();
        for (IndexedDoc doc : docs) {
            Set<String> titleTerms = doc.titleTermsFor(askedWords);
            double lexical = 0.0;
            int matchedWords = 0;
            boolean actionMatched = false;
            int denomWords = topicWords;
            for (QueryWord queryWord : queryWords) {
                String word = queryWord.text();
                boolean wordMatched = false;
                double wordScore = termScore(titleTerms, doc, word, docFreq, totalDocs);
                for (String synonym : queryWord.synonyms()) {
                    wordScore = Math.max(wordScore, SYNONYM_WEIGHT * termScore(titleTerms, doc, synonym, docFreq, totalDocs));
                }
                if (wordScore > 0.0) {
                    lexical += wordScore;
                    wordMatched = true;
                } else if (word.length() >= 3 && hasHangul(word)) {
                    double bgScore = 0.0;
                    int bgHits = 0;
                    int bgTotal = 0;
                    for (int i = 0; i <= word.length() - 2; i++) {
                        String gram = word.substring(i, i + 2);
                        if (STOPWORDS.contains(gram)) {
                            continue;
                        }
                        bgTotal++;
                        int gf = docFreq.getOrDefault(gram, 0);
                        if (gf == 0) {
                            continue;
                        }
                        double gIdf = idf(totalDocs, gf);
                        if (titleTerms.contains(gram)) {
                            bgScore += TITLE_WEIGHT * gIdf;
                            bgHits++;
                        } else if (doc.allTerms().contains(gram)) {
                            bgScore += BODY_WEIGHT * gIdf;
                            bgHits++;
                        }
                    }
                    if (bgHits > 0 && bgTotal > 0 && bgHits * 2 >= bgTotal) {
                        lexical += (bgScore / bgTotal) * BIGRAM_FALLBACK_WEIGHT;
                        wordMatched = true;
                    }
                }
                if (queryWord.action()) {
                    actionMatched |= wordMatched;
                } else if (wordMatched) {
                    matchedWords++;
                } else if (queryWords.size() > 1 && COLLOQUIAL_VERB_WORD.matcher(word).find()) {
                    denomWords--;
                }
            }
            boolean routeMatched = matchesRoute(doc.entry().routes(), currentRoute);
            // 다어절 질문에서 일반 명사 하나(예: "우주선 발사 일정"의 "일정")만 우연히 겹친 문서는 버린다.
            // 동작의 말은 거의 모든 매뉴얼에 있어 관련 있는 글인지 가리지 못하므로 순위에만 쓴다.
            // 대상의 말이 없는 질문(예: "보내는 방법")은 지금 보고 있는 화면의 매뉴얼에서만 답한다. 업무 홈(/)은 화면을 좁혀 주지 못한다.
            boolean meetsCoverage = denomWords == 0
                    ? actionMatched && routeMatched && !"/".equals(currentRoute)
                    : matchedWords >= 1 && (denomWords == 1 || matchedWords >= 2);
            if (meetsCoverage && normalizedQuery.length() >= 2) {
                if (doc.titleNorm().contains(normalizedQuery)) {
                    lexical += TITLE_PHRASE_BONUS;
                } else if (doc.bodyNorm().contains(normalizedQuery)) {
                    lexical += BODY_PHRASE_BONUS;
                }
            }

            double score = meetsCoverage ? lexical : 0.0;
            if (routeMatched) {
                if (score > 0.0) {
                    score += ROUTE_BOOST;
                } else if (contextual) {
                    score += CONTEXTUAL_ROUTE_BOOST;
                }
            }
            if (score >= MIN_SCORE) {
                scored.add(new ScoredEntry(doc.entry(), score));
            }
        }

        // 관리자도 업무를 볼 때가 많아 똑같이 맞으면 사용자 매뉴얼을 앞세운다. 정렬은 안정적이라 나머지는 문서에 적힌 차례를 지킨다.
        scored.sort(Comparator.comparingDouble(ScoredEntry::score).reversed()
                .thenComparing(item -> "admin".equals(item.entry().audience()))
                .thenComparing(item -> !isStepSection(item.entry())));
        return withStepSection(scored.stream().map(ScoredEntry::entry).toList(), topK);
    }

    /**
     * 답할 조각이 없을 때 대신 권할 매뉴얼의 첫 조각.
     *
     * <p>질문에 처음 나온 대상이 제목이나 찾는 말에 있는 매뉴얼만 고른다. 뒤에 오는 "신청"·"조회" 같은 말은 여러 제목에 있어,
     * 그것으로 고르면 "여권 재발급 신청"에 행사 매뉴얼을 권한다.
     */
    List<HelpKnowledgeEntry> nearestManuals(String question, boolean allowAdmin, int limit) {
        List<List<String>> topics = queryWords(question).stream().filter(word -> !word.action()).map(QueryWord::terms).toList();
        if (topics.isEmpty()) {
            return List.of();
        }
        Map<String, HelpKnowledgeEntry> firstChunks = new LinkedHashMap<>();
        loadStaticDocs().stream().map(IndexedDoc::entry)
                .filter(entry -> allowAdmin || !"admin".equalsIgnoreCase(entry.audience()))
                .forEach(entry -> firstChunks.putIfAbsent(entry.title(), entry));
        return firstChunks.values().stream()
                .filter(entry -> countNamed(entry, topics.subList(0, 1)) > 0)
                .map(entry -> new ScoredEntry(entry, countNamed(entry, topics)))
                .sorted(Comparator.comparingDouble(ScoredEntry::score).reversed()
                        .thenComparing(item -> "admin".equals(item.entry().audience())))
                .limit(limit)
                .map(ScoredEntry::entry)
                .toList();
    }

    private static long countNamed(HelpKnowledgeEntry entry, List<List<String>> topics) {
        Set<String> names = Set.copyOf(extractQueryWords(normalizeText(entry.names())));
        return topics.stream().filter(terms -> terms.stream().anyMatch(names::contains)).count();
    }

    /** 사용법을 안내하는 도우미라, 가장 잘 맞은 매뉴얼의 절차 절이 점수에서 밀리면 마지막 근거 대신 넣는다. */
    private static List<HelpKnowledgeEntry> withStepSection(List<HelpKnowledgeEntry> ranked, int topK) {
        List<HelpKnowledgeEntry> top = new ArrayList<>(ranked.subList(0, Math.min(topK, ranked.size())));
        if (topK > 1) {
            ranked.stream()
                    .filter(entry -> isStepSection(entry) && entry.title().equals(ranked.getFirst().title()))
                    .findFirst()
                    .filter(steps -> !top.contains(steps))
                    .ifPresent(steps -> top.set(topK - 1, steps));
        }
        return List.copyOf(top);
    }

    /** 질문의 낱말마다 매뉴얼에서 찾을 말들. 첫 말이 질문에 적은 말이다. */
    static List<List<String>> searchTerms(String question) {
        return queryWords(question).stream()
                .map(QueryWord::terms)
                .toList();
    }

    static boolean isStepSection(HelpKnowledgeEntry entry) {
        return entry.section().contains(STEP_SECTION);
    }

    private List<IndexedDoc> loadAuthorizedDocs(boolean allowAdmin) {
        List<IndexedDoc> staticDocs = loadStaticDocs();
        List<IndexedDoc> all = new ArrayList<>(staticDocs.size());
        for (IndexedDoc doc : staticDocs) {
            if (allowAdmin || !"admin".equalsIgnoreCase(doc.entry().audience())) {
                all.add(doc);
            }
        }
        for (HelpKnowledgeSource source : dynamicSources) {
            try {
                for (HelpKnowledgeEntry entry : source.loadEntries()) {
                    if (allowAdmin || !"admin".equalsIgnoreCase(entry.audience())) {
                        all.add(dynamicIndex.get(entry, HelpKnowledgeRetriever::index));
                    }
                }
            } catch (RuntimeException failure) {
                log.warn("[HelpKnowledgeRetriever] dynamic source failed: source={} type={}",
                        source.getClass().getSimpleName(), failure.getClass().getSimpleName());
            }
        }
        return all;
    }

    /** 색인해 둔 동적 조각 수. 축출은 비동기라 정리한 뒤 센다. */
    long indexedDynamicEntries() {
        dynamicIndex.cleanUp();
        return dynamicIndex.estimatedSize();
    }

    private List<IndexedDoc> loadStaticDocs() {
        List<IndexedDoc> snapshot = cachedStaticDocs;
        if (snapshot != null) {
            return snapshot;
        }
        synchronized (this) {
            if (cachedStaticDocs == null) {
                List<IndexedDoc> loaded = new ArrayList<>();
                for (HelpKnowledgeSource source : staticSources) {
                    for (HelpKnowledgeEntry entry : source.loadEntries()) {
                        loaded.add(index(entry));
                    }
                }
                cachedStaticDocs = List.copyOf(loaded);
            }
            return cachedStaticDocs;
        }
    }

    private static IndexedDoc index(HelpKnowledgeEntry entry) {
        String titleNorm = normalizeText(entry.names() + " " + entry.section());
        String bodyNorm = normalizeText(entry.content());
        Set<String> titleTerms = new LinkedHashSet<>(tokenize(normalizeText(entry.title() + " " + entry.section())));
        Set<String> bodyTerms = new LinkedHashSet<>(tokenize(bodyNorm));
        List<KeywordPhrase> phrases = new ArrayList<>();
        for (String keyword : entry.keywords()) {
            String keywordNorm = normalizeText(keyword);
            List<String> words = extractQueryWords(keywordNorm);
            if (words.size() > 1) {
                phrases.add(new KeywordPhrase(words, Set.copyOf(tokenize(keywordNorm))));
            } else {
                titleTerms.addAll(tokenize(keywordNorm));
            }
        }
        Set<String> union = new LinkedHashSet<>(titleTerms);
        union.addAll(bodyTerms);
        phrases.forEach(phrase -> union.addAll(phrase.terms()));
        return new IndexedDoc(entry, titleNorm, bodyNorm, Set.copyOf(titleTerms), Set.copyOf(bodyTerms), Set.copyOf(union),
                List.copyOf(phrases));
    }

    /** 제목은 한 매뉴얼의 모든 조각이 함께 쓰므로, 제목에 맞아도 본문 점수를 더해 조각끼리 가려지게 한다. */
    private static double termScore(
            Set<String> titleTerms, IndexedDoc doc, String term, Map<String, Integer> docFreq, int totalDocs) {
        if (!doc.allTerms().contains(term)) {
            return 0.0;
        }
        double weight = !titleTerms.contains(term) ? BODY_WEIGHT
                : TITLE_WEIGHT + (doc.bodyTerms().contains(term) ? BODY_WEIGHT : 0.0);
        return weight * idf(totalDocs, docFreq.getOrDefault(term, 0));
    }

    private static List<QueryWord> queryWords(String question) {
        List<QueryWord> words = extractQueryWords(normalizeQuestion(question)).stream().map(HelpKnowledgeRetriever::toQueryWord).toList();
        Matcher modified = MODIFIED_POST.matcher(normalizeText(question));
        String modifier = modified.find() ? normalizeWord(modified.group(1)) : null;
        if (modifier == null || toQueryWord(modifier).action()) {
            return words;
        }
        // "위키 글"처럼 앞말이 글의 종류를 정하면 게시글이 아닐 수 있어 순위에만 쓴다. "글 인쇄"처럼 뒤에 오는 말은 종류가 아니다.
        return words.stream().map(word -> POST.equals(word.text()) ? new QueryWord(POST, true, List.of()) : word).toList();
    }

    private static QueryWord toQueryWord(String word) {
        List<String> action = manualTerms(ACTION_SYNONYMS, word);
        return action.isEmpty()
                ? new QueryWord(word, false, manualTerms(TOPIC_SYNONYMS, word))
                : new QueryWord(word, true, action);
    }

    private static List<String> manualTerms(List<Synonym> synonyms, String word) {
        return synonyms.stream()
                .filter(synonym -> synonym.spoken().matcher(word).matches())
                .findFirst()
                .map(Synonym::manualTerms)
                .orElse(List.of());
    }

    /** 한 글자 낱말은 색인에 없어 버려지므로, 흔히 쓰는 "글"은 매뉴얼의 말로 바꾼다. */
    private static String normalizeQuestion(String question) {
        return ONE_LETTER_POST.matcher(normalizeText(question)).replaceAll(POST);
    }

    private static double idf(int totalDocs, int docFreq) {
        return Math.log((totalDocs + 1.0) / (docFreq + 1.0)) + 1.0;
    }

    private static String normalizeWord(String raw) {
        if (raw.isBlank() || STOPWORDS.contains(raw)) {
            return null;
        }
        String token = raw;
        if (token.length() >= 3 && hasHangul(token)) {
            for (Pattern ending : List.of(HADA_ENDING, KOREAN_PARTICLE)) {
                String stripped = ending.matcher(token).replaceFirst("");
                if (stripped.length() >= 2) {
                    token = stripped;
                }
            }
        }
        if (token.length() < 2 || STOPWORDS.contains(token)) {
            return null;
        }
        return token;
    }

    static List<String> extractQueryWords(String normalizedText) {
        if (normalizedText == null || normalizedText.isBlank()) {
            return List.of();
        }
        Set<String> words = new LinkedHashSet<>();
        for (String raw : normalizedText.split("\\s+")) {
            String token = normalizeWord(raw);
            if (token != null) {
                words.add(token);
            }
        }
        return List.copyOf(words);
    }

    static Set<String> tokenize(String normalizedText) {
        if (normalizedText == null || normalizedText.isBlank()) {
            return Set.of();
        }
        Set<String> terms = new LinkedHashSet<>();
        for (String raw : normalizedText.split("\\s+")) {
            String token = normalizeWord(raw);
            if (token == null) {
                continue;
            }
            terms.add(token);
            if (token.length() >= 3 && hasHangul(token)) {
                for (int i = 0; i <= token.length() - 2; i++) {
                    String gram = token.substring(i, i + 2);
                    if (!STOPWORDS.contains(gram)) {
                        terms.add(gram);
                    }
                }
            }
        }
        return terms;
    }

    private static boolean hasHangul(String token) {
        for (int i = 0; i < token.length(); i++) {
            Character.UnicodeScript script = Character.UnicodeScript.of(token.charAt(i));
            if (script == Character.UnicodeScript.HANGUL) {
                return true;
            }
        }
        return false;
    }

    private static boolean isContextualQuery(String normalizedQuery) {
        for (String hint : CONTEXTUAL_HINTS) {
            if (normalizedQuery.contains(hint)) {
                return true;
            }
        }
        return false;
    }

    static boolean matchesRoute(List<String> entryRoutes, String currentRoute) {
        if (currentRoute == null || currentRoute.isBlank() || entryRoutes == null || entryRoutes.isEmpty()) {
            return false;
        }
        for (String pattern : entryRoutes) {
            if (currentRoute.equals(pattern)) {
                return true;
            }
            if (pattern.contains("[")) {
                StringBuilder built = new StringBuilder("^");
                int idx = 0;
                while (idx < pattern.length()) {
                    int open = pattern.indexOf('[', idx);
                    if (open < 0) {
                        built.append(Pattern.quote(pattern.substring(idx)));
                        break;
                    }
                    int close = pattern.indexOf(']', open);
                    if (close < 0) {
                        built.append(Pattern.quote(pattern.substring(idx)));
                        break;
                    }
                    built.append(Pattern.quote(pattern.substring(idx, open))).append("[^/]+");
                    idx = close + 1;
                }
                built.append("$");
                if (Pattern.matches(built.toString(), currentRoute)) {
                    return true;
                }
            } else if (!"/".equals(pattern) && currentRoute.startsWith(pattern + "/")) {
                return true;
            }
        }
        return false;
    }

    private static String normalizeText(String raw) {
        if (raw == null || raw.isBlank()) {
            return "";
        }
        return NON_TOKEN_CHARS.matcher(raw.toLowerCase(Locale.ROOT)).replaceAll(" ").trim();
    }

    /** @param allTerms 제목·본문·찾는 말의 낱말 전부 */
    private record IndexedDoc(
            HelpKnowledgeEntry entry,
            String titleNorm,
            String bodyNorm,
            Set<String> titleTerms,
            Set<String> bodyTerms,
            Set<String> allTerms,
            List<KeywordPhrase> phrases) {

        /**
         * 이 질문에서 제목으로 칠 말. 여러 낱말로 된 찾는 말은 질문에 낱말이 다 있을 때만 넣고, 아니면 본문의 말만큼만 친다.
         *
         * <p>하나만 맞아도 넣으면 "비밀번호 바꾸는 법"에 찾는 말이 "비밀번호 초기화"인 관리자 매뉴얼이 앞선다.
         */
        Set<String> titleTermsFor(List<String> askedWords) {
            List<KeywordPhrase> asked = phrases.stream().filter(phrase -> phrase.isAskedIn(askedWords)).toList();
            if (asked.isEmpty()) {
                return titleTerms;
            }
            Set<String> terms = new LinkedHashSet<>(titleTerms);
            asked.forEach(phrase -> terms.addAll(phrase.terms()));
            return terms;
        }
    }

    /** 여러 낱말로 된 찾는 말. */
    private record KeywordPhrase(List<String> words, Set<String> terms) {

        /** "초기화해"처럼 뒤가 바뀐 말도, "공유폴더"처럼 붙여 쓴 말도 맞은 것으로 본다. */
        boolean isAskedIn(List<String> askedWords) {
            return words.stream().allMatch(word -> askedWords.stream().anyMatch(asked -> asked.contains(word)));
        }
    }

    private record ScoredEntry(HelpKnowledgeEntry entry, double score) {
    }

    /** @param action 대상이 아니라 동작을 가리키는 말인지. 순위에만 쓰고 관련 있는 글인지 판정하는 데는 쓰지 않는다 */
    private record QueryWord(String text, boolean action, List<String> synonyms) {

        List<String> terms() {
            return Stream.concat(Stream.of(text), synonyms.stream()).toList();
        }
    }

    private record Synonym(Pattern spoken, List<String> manualTerms) {

        Synonym(String spoken, String... manualTerms) {
            this(Pattern.compile(spoken), List.of(manualTerms));
        }
    }
}
