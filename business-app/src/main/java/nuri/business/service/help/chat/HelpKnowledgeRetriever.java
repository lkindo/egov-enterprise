package nuri.business.service.help.chat;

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
 * 정적 매뉴얼(1회 캐시)과 동적 DB 출처(요청 시 조회)를 합쳐 질문 관련 조각을 고른다.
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
    private static final double ROUTE_BOOST = 1.5;
    private static final double CONTEXTUAL_ROUTE_BOOST = 3.0;

    private static final Pattern NON_TOKEN_CHARS = Pattern.compile("[^\\p{IsHangul}a-z0-9/_-]+");
    private static final Pattern KOREAN_PARTICLE = Pattern.compile(
            "(?:에서|으로|까지|부터|에게|한테|보다|처럼|마다|이나|하고|은|는|이|가|을|를|의|에|로|과|와|도|만|나)$");
    private static final Set<String> STOPWORDS = Set.of(
            "어떻게", "무엇", "뭐야", "알려줘", "알려", "주세요", "해주세요", "방법",
            "있나요", "있습니까", "하나요", "하는", "합니다", "어디", "어디서", "언제",
            "질문", "대해", "관련", "인가요", "되나요", "가능한가요", "가능",
            "그리고", "또는", "입니다", "해요", "할수", "좀", "이거", "여기", "화면", "페이지");
    private static final Set<String> CONTEXTUAL_HINTS = Set.of(
            "이 화면", "이 페이지", "현재 화면", "현재 페이지", "여기", "사용법", "뭐야", "무슨 화면", "어떻게 써");

    private final List<HelpKnowledgeSource> staticSources;
    private final List<HelpKnowledgeSource> dynamicSources;
    private volatile List<HelpKnowledgeEntry> cachedStaticEntries;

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
        List<HelpKnowledgeEntry> corpus = loadAuthorizedCorpus(allowAdmin);
        if (corpus.isEmpty()) {
            return List.of();
        }

        String normalizedQuery = normalizeText(question);
        Set<String> queryTerms = tokenize(normalizedQuery);
        boolean contextual = isContextualQuery(normalizedQuery);
        if (queryTerms.isEmpty() && (!contextual || currentRoute == null)) {
            return List.of();
        }

        List<IndexedDoc> docs = new ArrayList<>(corpus.size());
        Map<String, Integer> docFreq = new HashMap<>();
        for (HelpKnowledgeEntry entry : corpus) {
            String titleNorm = normalizeText(entry.title() + " " + entry.section());
            String bodyNorm = normalizeText(entry.content());
            Set<String> titleTerms = tokenize(titleNorm);
            Set<String> bodyTerms = tokenize(bodyNorm);
            Set<String> allTerms = new LinkedHashSet<>(titleTerms);
            allTerms.addAll(bodyTerms);
            for (String term : queryTerms) {
                if (allTerms.contains(term)) {
                    docFreq.merge(term, 1, Integer::sum);
                }
            }
            docs.add(new IndexedDoc(entry, titleNorm, bodyNorm, titleTerms, bodyTerms));
        }

        int totalDocs = docs.size();
        List<ScoredEntry> scored = new ArrayList<>();
        for (IndexedDoc doc : docs) {
            double lexical = 0.0;
            for (String term : queryTerms) {
                int df = docFreq.getOrDefault(term, 0);
                if (df == 0) {
                    continue;
                }
                double idf = Math.log((totalDocs + 1.0) / (df + 1.0)) + 1.0;
                if (doc.titleTerms().contains(term)) {
                    lexical += TITLE_WEIGHT * idf;
                } else if (doc.bodyTerms().contains(term)) {
                    lexical += BODY_WEIGHT * idf;
                }
            }
            if (normalizedQuery.length() >= 2) {
                if (doc.titleNorm().contains(normalizedQuery)) {
                    lexical += TITLE_PHRASE_BONUS;
                } else if (doc.bodyNorm().contains(normalizedQuery)) {
                    lexical += BODY_PHRASE_BONUS;
                }
            }

            boolean routeMatched = matchesRoute(doc.entry().routes(), currentRoute);
            double score = lexical;
            if (routeMatched) {
                if (lexical > 0.0) {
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

    private List<HelpKnowledgeEntry> loadAuthorizedCorpus(boolean allowAdmin) {
        List<HelpKnowledgeEntry> all = new ArrayList<>(loadStaticEntries());
        for (HelpKnowledgeSource source : dynamicSources) {
            try {
                all.addAll(source.loadEntries());
            } catch (RuntimeException failure) {
                log.warn("[HelpKnowledgeRetriever] dynamic source failed: source={} type={}",
                        source.getClass().getSimpleName(), failure.getClass().getSimpleName());
            }
        }
        if (allowAdmin) {
            return all;
        }
        return all.stream()
                .filter(entry -> !"admin".equalsIgnoreCase(entry.audience()))
                .toList();
    }

    private List<HelpKnowledgeEntry> loadStaticEntries() {
        List<HelpKnowledgeEntry> snapshot = cachedStaticEntries;
        if (snapshot != null) {
            return snapshot;
        }
        synchronized (this) {
            if (cachedStaticEntries == null) {
                List<HelpKnowledgeEntry> loaded = new ArrayList<>();
                for (HelpKnowledgeSource source : staticSources) {
                    loaded.addAll(source.loadEntries());
                }
                cachedStaticEntries = List.copyOf(loaded);
            }
            return cachedStaticEntries;
        }
    }

    static Set<String> tokenize(String normalizedText) {
        if (normalizedText == null || normalizedText.isBlank()) {
            return Set.of();
        }
        Set<String> terms = new LinkedHashSet<>();
        for (String raw : normalizedText.split("\\s+")) {
            if (raw.isBlank() || STOPWORDS.contains(raw)) {
                continue;
            }
            String token = raw;
            if (token.length() >= 3 && hasHangul(token)) {
                String stripped = KOREAN_PARTICLE.matcher(token).replaceFirst("");
                if (stripped.length() >= 2) {
                    token = stripped;
                }
            }
            if (token.length() >= 2 && !STOPWORDS.contains(token)) {
                terms.add(token);
            }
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
            Set<String> bodyTerms) {
    }

    private record ScoredEntry(HelpKnowledgeEntry entry, double score) {
    }
}
