package nuri.business.service.help.chat;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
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

    private static final Pattern NON_TOKEN_CHARS = Pattern.compile("[^\\p{IsHangul}a-z0-9/_-]+");
    private static final Pattern KOREAN_PARTICLE = Pattern.compile(
            "(?:에서|으로|까지|부터|에게|한테|보다|처럼|마다|이나|하고|은|는|이|가|을|를|의|에|로|과|와|도|만|나)$");
    // 다어절 구어체 질문에서 문서체 매뉴얼에 없는 미일치 용언·어미 어절은 커버리지 분모에서 뺀다.
    private static final Pattern COLLOQUIAL_VERB_WORD = Pattern.compile(
            "(?:어요|아요|해요|돼요|되요|예요|이에요|나요|가요|까요|네요|군요|지요|죠|싶어|싶다|어때|몰라|해줘|줘요|법)$");
    private static final Set<String> STOPWORDS = Set.of(
            "어떻게", "무엇", "뭐야", "알려줘", "알려", "주세요", "해주세요", "방법",
            "있나요", "있습니까", "하나요", "하는", "합니다", "어디", "어디서", "언제",
            "질문", "대해", "관련", "인가요", "되나요", "가능한가요", "가능",
            "그리고", "또는", "입니다", "해요", "할수", "좀", "이거", "여기", "화면", "페이지");
    private static final Set<String> CONTEXTUAL_HINTS = Set.of(
            "이 화면", "이 페이지", "현재 화면", "현재 페이지", "여기", "사용법", "뭐야", "무슨 화면", "어떻게 써");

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

        String normalizedQuery = normalizeText(question);
        List<String> queryWords = extractQueryWords(normalizedQuery);
        Set<String> queryTerms = tokenize(normalizedQuery);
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
            double lexical = 0.0;
            int matchedWords = 0;
            int denomWords = queryWords.size();
            for (String word : queryWords) {
                boolean wordMatched = false;
                int wf = docFreq.getOrDefault(word, 0);
                if (wf > 0 && doc.titleTerms().contains(word)) {
                    lexical += TITLE_WEIGHT * idf(totalDocs, wf);
                    matchedWords++;
                    wordMatched = true;
                } else if (wf > 0 && doc.bodyTerms().contains(word)) {
                    lexical += BODY_WEIGHT * idf(totalDocs, wf);
                    matchedWords++;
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
                        if (doc.titleTerms().contains(gram)) {
                            bgScore += TITLE_WEIGHT * gIdf;
                            bgHits++;
                        } else if (doc.bodyTerms().contains(gram)) {
                            bgScore += BODY_WEIGHT * gIdf;
                            bgHits++;
                        }
                    }
                    if (bgHits > 0 && bgTotal > 0 && bgHits * 2 >= bgTotal) {
                        lexical += (bgScore / bgTotal) * BIGRAM_FALLBACK_WEIGHT;
                        matchedWords++;
                        wordMatched = true;
                    }
                }
                if (!wordMatched && queryWords.size() > 1 && COLLOQUIAL_VERB_WORD.matcher(word).find()) {
                    denomWords--;
                }
            }
            // 다어절 질문에서 일반 명사 하나(예: "우주선 발사 일정"의 "일정")만 우연히 겹친 문서는 버린다.
            boolean meetsCoverage = matchedWords >= 1 && (denomWords <= 1 || matchedWords >= 2);
            if (meetsCoverage && normalizedQuery.length() >= 2) {
                if (doc.titleNorm().contains(normalizedQuery)) {
                    lexical += TITLE_PHRASE_BONUS;
                } else if (doc.bodyNorm().contains(normalizedQuery)) {
                    lexical += BODY_PHRASE_BONUS;
                }
            }

            boolean routeMatched = matchesRoute(doc.entry().routes(), currentRoute);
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

        scored.sort(Comparator.comparingDouble(ScoredEntry::score).reversed()
                .thenComparing(item -> item.entry().sourceId()));
        return scored.stream()
                .limit(topK)
                .map(ScoredEntry::entry)
                .toList();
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
        String titleNorm = normalizeText(entry.title() + " " + entry.section());
        String bodyNorm = normalizeText(entry.content());
        Set<String> titleTerms = Set.copyOf(tokenize(titleNorm));
        Set<String> bodyTerms = Set.copyOf(tokenize(bodyNorm));
        Set<String> union = new LinkedHashSet<>(titleTerms);
        union.addAll(bodyTerms);
        return new IndexedDoc(entry, titleNorm, bodyNorm, titleTerms, bodyTerms, Set.copyOf(union));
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
            String stripped = KOREAN_PARTICLE.matcher(token).replaceFirst("");
            if (stripped.length() >= 2) {
                token = stripped;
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

    private record IndexedDoc(
            HelpKnowledgeEntry entry,
            String titleNorm,
            String bodyNorm,
            Set<String> titleTerms,
            Set<String> bodyTerms,
            Set<String> allTerms) {
    }

    private record ScoredEntry(HelpKnowledgeEntry entry, double score) {
    }
}
