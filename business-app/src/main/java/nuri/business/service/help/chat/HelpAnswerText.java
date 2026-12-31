package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import nuri.foundation.core.help.HelpKnowledgeEntry;

/**
 * 근거 조각을 사람이 읽는 답으로 엮는다.
 *
 * <p>매뉴얼은 표와 목록이 섞인 마크다운이라 그대로 자르면 기호가 드러나고 문장이 끊긴다. 항목 단위로 나눠 질문과 맞는 항목만 고른다.
 */
final class HelpAnswerText {

    static final int MAX_ANSWER_CHARS = 700;

    private static final Pattern LIST_ITEM = Pattern.compile("^\\s*(\\d+\\.|[-*])\\s+(.+)$");
    private static final Pattern SKIPPED_LINE = Pattern.compile("^\\s*(?:#{1,6}\\s.*|\\*\\*그림 [^*]+\\*\\*|-{3,})?\\s*$");
    private static final Pattern CELL_BORDER = Pattern.compile("(?<!\\\\)\\|");
    private static final Pattern EMPTY_CELL = Pattern.compile("|-|—|항상");
    private static final Pattern MARKS = Pattern.compile("\\*\\*|`");
    private static final String DETAIL = "\n  - ";
    private static final Pattern TABLE_RULE = Pattern.compile("[|\\s:-]+");
    /** 숫자 뒤의 마침표는 날짜나 번호다. */
    private static final Pattern SENTENCE_END = Pattern.compile("(?<!\\d)[.?!]\\s+");

    /** 매뉴얼의 항목 하나. {@code number} 는 번호 목록의 번호이고 아니면 0 이다. */
    private record Item(int number, boolean listed, String text) {
    }

    private HelpAnswerText() {
    }

    /**
     * 가장 잘 맞은 문서에서 질문에 답하는 조각. 맞는 정도가 같으면 절차 절을 고른다.
     *
     * <p>제목에 있는 말은 그 문서의 모든 절에 해당하므로 절을 고르는 데 쓰지 않는다. 쓰면 제목을 되풀이하는 개요가 절차를 앞선다.
     */
    static HelpKnowledgeEntry bestEntry(List<HelpKnowledgeEntry> hits, List<List<String>> terms) {
        String title = hits.getFirst().title();
        List<List<String>> beyondTitle = terms.stream().filter(words -> !containsAny(title, words)).toList();
        return hits.stream()
                .filter(entry -> entry.title().equals(title))
                .min(Comparator.comparingInt((HelpKnowledgeEntry entry) -> -bestMatch(items(entry.content()), beyondTitle))
                        .thenComparing(entry -> !HelpKnowledgeRetriever.isStepSection(entry)))
                .orElseThrow();
    }

    /** 외부 AI 없이 보이는 답. 굵게와 목록만 쓰는 마크다운이다. */
    static String answer(HelpKnowledgeEntry entry, String sourceLabel, List<List<String>> terms) {
        List<Item> all = items(entry.content());
        int best = bestMatch(all, terms);
        // 도움말·FAQ 는 제목이 질문이고 본문 전체가 답이다. 매뉴얼도 제목의 업무를 통째로 물으면 절차 전체가 답이다.
        boolean wholeTopic = !"MANUAL".equals(entry.sourceType()) || terms.stream().allMatch(words -> containsAny(entry.title(), words));
        boolean whole = best <= 0 || wholeTopic && entry.content().length() <= MAX_ANSWER_CHARS;
        List<Item> chosen = whole ? all : all.stream().filter(item -> matches(item, terms) == best).toList();

        StringBuilder body = new StringBuilder();
        boolean numbered = chosen.size() > 1 && chosen.getFirst().number() == 1 && chosen.equals(all);
        boolean afterList = false;
        for (Item item : chosen) {
            int remaining = MAX_ANSWER_CHARS - body.length();
            if (!body.isEmpty() && item.text().length() > remaining) {
                break;
            }
            String mark = !item.listed() || chosen.size() == 1 ? "" : numbered && item.number() > 0 ? item.number() + ". " : "- ";
            body.append(body.isEmpty() ? "" : afterList && item.listed() ? "\n" : "\n\n").append(mark).append(cut(item.text(), remaining, terms));
            afterList = item.listed();
        }
        if (body.isEmpty()) {
            return "제목이 맞는 **" + entry.title() + "** " + sourceLabel + "을 찾았지만 적힌 내용이 없습니다. 도움말 센터(/help)에서 확인해 주세요.";
        }
        return "**" + entry.title() + "** " + sourceLabel + "에서 찾은 내용입니다.\n\n" + body
                + (entry.documentPath().isEmpty() ? "" : "\n\n전체 내용은 아래 근거 문서의 제목을 눌러 볼 수 있습니다.");
    }

    /** 기호와 줄바꿈이 없는 글. */
    static String plain(String markdown) {
        return items(markdown).stream()
                .map(item -> MARKS.matcher(item.text().replace(DETAIL, " / ")).replaceAll(""))
                .collect(Collectors.joining(" "))
                .replaceAll("\\s+", " ").trim();
    }

    /** 항목 하나가 맞춘 낱말 수의 최댓값. 보일 항목이 없으면 -1 이다. */
    private static int bestMatch(List<Item> items, List<List<String>> terms) {
        return items.stream().mapToInt(item -> matches(item, terms)).max().orElse(-1);
    }

    private static int matches(Item item, List<List<String>> terms) {
        return (int) terms.stream().filter(words -> containsAny(item.text(), words)).count();
    }

    private static boolean containsAny(String text, List<String> words) {
        String lower = text.toLowerCase(Locale.ROOT);
        return words.stream().anyMatch(lower::contains);
    }

    private static List<Item> items(String content) {
        List<Item> items = new ArrayList<>();
        List<String> header = null;
        String[] lines = content.split("\n");
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            boolean table = header != null || i + 1 < lines.length && TABLE_RULE.matcher(lines[i + 1]).matches();
            if (line.startsWith("|") && table) {
                if (header == null) {
                    header = cells(line);
                } else if (!TABLE_RULE.matcher(line).matches()) {
                    items.add(new Item(0, true, row(header, cells(line))));
                }
                continue;
            }
            header = null;
            Matcher listItem = LIST_ITEM.matcher(line);
            if (listItem.matches()) {
                String mark = listItem.group(1);
                int number = mark.endsWith(".") && mark.length() < 5 ? Integer.parseInt(mark.substring(0, mark.length() - 1)) : 0;
                items.add(new Item(number, true, listItem.group(2).trim()));
            } else if (!SKIPPED_LINE.matcher(line).matches()) {
                items.add(new Item(0, false, line.replaceFirst("^\\s*>\\s?", "").trim()));
            }
        }
        if (items.isEmpty() && !content.isBlank()) {
            items.add(new Item(0, false, content.replaceFirst("^[#\\s]+", "").trim()));
        }
        return items;
    }

    private static List<String> cells(String line) {
        String inner = line.strip().replaceFirst("^\\|", "").replaceFirst("(?<!\\\\)\\|$", "");
        return CELL_BORDER.splitAsStream(inner).map(cell -> cell.replace("\\|", "|").trim()).toList();
    }

    /** 표의 한 줄을 이름과 설명으로 푼다. 설명할 칸이 여럿이면 아래 목록으로 내린다. 번호와 빈 칸은 뺀다. */
    private static String row(List<String> header, List<String> cells) {
        String name = "";
        List<String[]> details = new ArrayList<>();
        for (int i = 0; i < cells.size(); i++) {
            String column = i < header.size() ? header.get(i) : "";
            String cell = cells.get(i);
            if ("번호".equals(column) || EMPTY_CELL.matcher(cell).matches()) {
                continue;
            }
            if (name.isEmpty()) {
                name = "**" + MARKS.matcher(cell).replaceAll("") + "**";
            } else {
                details.add(new String[] {column, cell});
            }
        }
        if (details.isEmpty()) {
            return name;
        }
        return details.size() == 1
                ? name + ": " + details.getFirst()[1]
                : name + details.stream().map(detail -> DETAIL + detail[0] + ": " + detail[1]).collect(Collectors.joining());
    }

    /** 한도를 넘는 글은 질문과 가장 잘 맞는 문장이 들어가게 자르고, 문장이 끝나는 곳에서 멈춘다. */
    private static String cut(String text, int limit, List<List<String>> terms) {
        if (text.length() <= limit) {
            return text;
        }
        int start = excerptStart(text, limit, terms);
        boolean toEnd = start + limit >= text.length();
        String head = text.substring(start, wholeCharacter(text, Math.min(text.length(), start + limit)));
        int end = toEnd ? head.length() : SENTENCE_END.matcher(head).results().mapToInt(MatchResult::end).max().orElse(head.length());
        return (start > 0 ? "… " : "") + head.substring(0, end).trim() + (toEnd ? "" : " …");
    }

    /** 답은 맞는 문장의 바로 앞이나 뒤에 있기도 하다. 뒤 문장까지 앞부분에 들어가면 처음부터, 아니면 앞 문장부터 보인다. */
    private static int excerptStart(String text, int limit, List<List<String>> terms) {
        List<Integer> bounds = new ArrayList<>(List.of(0));
        SENTENCE_END.matcher(text).results().map(MatchResult::end).forEach(bounds::add);
        bounds.add(text.length());
        int start = 0;
        int best = 0;
        for (int i = 0; i + 1 < bounds.size(); i++) {
            int from = bounds.get(i);
            int to = bounds.get(i + 1);
            String sentence = text.substring(from, to);
            int matched = matches(new Item(0, false, sentence), terms);
            if (matched <= best) {
                continue;
            }
            best = matched;
            int previous = bounds.get(Math.max(0, i - 1));
            int next = bounds.get(Math.min(bounds.size() - 1, i + 2));
            if (next <= limit) {
                start = 0;
            } else if (next - previous <= limit) {
                start = previous;
            } else {
                start = to - from <= limit ? from : wholeCharacter(text, from + Math.max(0, firstMatch(sentence, terms) - 40));
            }
        }
        return start;
    }

    /** 두 자리로 적는 글자(이모지 등)의 가운데를 자르지 않는다. */
    private static int wholeCharacter(String text, int at) {
        return at > 0 && at < text.length() && Character.isLowSurrogate(text.charAt(at)) ? at - 1 : at;
    }

    private static int firstMatch(String text, List<List<String>> terms) {
        String lower = text.toLowerCase(Locale.ROOT);
        return terms.stream().flatMap(List::stream).mapToInt(lower::indexOf).filter(index -> index >= 0).min().orElse(0);
    }
}
