package nuri.api.controller.business.main;

import com.fasterxml.jackson.annotation.JsonAnyGetter;
import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AccessLevel;
import lombok.Getter;
import nuri.business.service.board.dto.BoardDto;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 메인 대시보드의 고정 API 계약.
 *
 * <p>내부 {@code DashboardItemProvider} SPI는 확장 가능한 Map을 계속 사용하되, 브라우저가
 * 의존하는 핵심 필드는 이 DTO에서 타입과 필수 여부를 고정한다. 추가 provider 값은
 * {@link JsonAnyGetter}로 기존 wire 호환성을 유지한다.</p>
 *
 * <p>결재 대기 건수는 싣지 않는다 — 업무 홈의 결재 대기 카드는 결재 기능이 자기 API(결재 대기 목록의 전체 건수)로 센다.</p>
 */
@Getter
@Schema(name = "DashboardResponse")
public final class DashboardResponse {

    private static final String TASK_LIST = "taskList";
    private static final String NOTICE_LIST = "notiList";
    private static final String TASK_LIST_TOTAL = "taskListTotal";
    private static final String NOTICE_LIST_TOTAL = "notiListTotal";
    private static final String TASK_LIST_UNAVAILABLE = "taskListUnavailable";
    private static final String NOTICE_LIST_UNAVAILABLE = "notiListUnavailable";

    @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
    private final List<BoardDto> taskList;

    @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
    private final List<BoardDto> notiList;

    /**
     * 업무게시판의 전체 글 수(목록은 최근 5건).
     *
     * <p>조회에 실패했거나 게시판 공급자가 없으면 {@code null} 이다 — 0 은 "글이 없다" 는
     * 사실 주장이다. 목록이 비어 있고 이 값이 {@code null} 이면 화면은 "불러오지 못했습니다" 라고 말한다.</p>
     */
    @Schema(requiredMode = Schema.RequiredMode.REQUIRED, minimum = "0", nullable = true, types = {"integer", "null"})
    private final Long taskListTotal;

    /** 공지 게시판의 전체 글 수. 의미는 {@link #getTaskListTotal()} 와 같다. */
    @Schema(requiredMode = Schema.RequiredMode.REQUIRED, minimum = "0", nullable = true, types = {"integer", "null"})
    private final Long notiListTotal;

    /**
     * 업무게시판으로 지정한 게시판을 지금 이용할 수 없는지(사용 안 함이거나 없음).
     *
     * <p>운영 상태와 조회 실패를 가른다(ADR-0043) — true 면 목록은 비고 전체 글 수는 {@code null} 이며, 화면은
     * '지금 이 게시판을 운영하지 않습니다'로 그린다. 조회 실패나 게시판 공급자가 없으면 false 다(그때 목록이 비고 전체 글 수가
     * {@code null} 이면 '불러오지 못했습니다').</p>
     */
    @Schema(requiredMode = Schema.RequiredMode.REQUIRED,
            description = "업무게시판으로 지정한 게시판을 지금 이용할 수 없음(사용 안 함이거나 없음). 조회 실패는 false")
    private final boolean taskListUnavailable;

    /** 공지 게시판으로 지정한 게시판을 지금 이용할 수 없는지. 의미는 {@link #isTaskListUnavailable()} 와 같다. */
    @Schema(requiredMode = Schema.RequiredMode.REQUIRED,
            description = "공지 게시판으로 지정한 게시판을 지금 이용할 수 없음(사용 안 함이거나 없음). 조회 실패는 false")
    private final boolean notiListUnavailable;

    @Getter(AccessLevel.NONE)
    private final Map<String, Object> extensions;

    private DashboardResponse(
            List<BoardDto> taskList,
            List<BoardDto> notiList,
            Long taskListTotal,
            Long notiListTotal,
            boolean taskListUnavailable,
            boolean notiListUnavailable,
            Map<String, Object> extensions) {
        this.taskList = taskList;
        this.notiList = notiList;
        this.taskListTotal = taskListTotal;
        this.notiListTotal = notiListTotal;
        this.taskListUnavailable = taskListUnavailable;
        this.notiListUnavailable = notiListUnavailable;
        this.extensions = extensions;
    }

    static DashboardResponse from(Map<String, Object> values) {
        Map<String, Object> extensions = new LinkedHashMap<>(values);
        List<BoardDto> taskList = boardItems(extensions.remove(TASK_LIST), TASK_LIST);
        List<BoardDto> notiList = boardItems(extensions.remove(NOTICE_LIST), NOTICE_LIST);
        Long taskListTotal = nonNegativeCount(extensions.remove(TASK_LIST_TOTAL), TASK_LIST_TOTAL);
        Long notiListTotal = nonNegativeCount(extensions.remove(NOTICE_LIST_TOTAL), NOTICE_LIST_TOTAL);
        boolean taskListUnavailable = flag(extensions.remove(TASK_LIST_UNAVAILABLE), TASK_LIST_UNAVAILABLE);
        boolean notiListUnavailable = flag(extensions.remove(NOTICE_LIST_UNAVAILABLE), NOTICE_LIST_UNAVAILABLE);
        return new DashboardResponse(
                taskList,
                notiList,
                taskListTotal,
                notiListTotal,
                taskListUnavailable,
                notiListUnavailable,
                Map.copyOf(extensions));
    }

    @JsonAnyGetter
    @Schema(hidden = true)
    public Map<String, Object> getExtensions() {
        return extensions;
    }

    private static List<BoardDto> boardItems(Object value, String field) {
        if (value == null) {
            return List.of();
        }
        if (!(value instanceof List<?> rawItems)) {
            throw invalidContract(field);
        }
        return rawItems.stream()
                .map(rawItem -> {
                    if (rawItem instanceof BoardDto item) {
                        return item;
                    }
                    throw invalidContract(field);
                })
                .toList();
    }

    /** 공급자가 싣지 않았으면 false(이용할 수 없다고 말할 근거가 없다)다. */
    private static boolean flag(Object value, String field) {
        return switch (value) {
            case null -> false;
            case Boolean bool -> bool;
            default -> throw invalidContract(field);
        };
    }

    private static Long nonNegativeCount(Object value, String field) {
        if (value == null) {
            return null;
        }
        if (!(value instanceof Number number)) {
            throw invalidContract(field);
        }
        long count = number.longValue();
        if (count < 0 || number.doubleValue() != count) {
            throw invalidContract(field);
        }
        return count;
    }

    private static IllegalStateException invalidContract(String field) {
        return new IllegalStateException("대시보드 " + field + " 계약이 올바르지 않습니다.");
    }
}
