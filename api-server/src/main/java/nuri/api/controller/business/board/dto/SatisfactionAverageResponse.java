package nuri.api.controller.business.board.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 게시글 만족도 평균 응답.
 *
 * <p><b>왜 nullable 인가</b> — 평가가 하나도 없으면(서비스가 {@code null} 반환) 0.0 으로 뭉개지 않고 null 로 둔다.
 * 그래야 "아무도 평가하지 않은 게시글" 과 "모두가 최하점을 준 게시글" 이 화면에서 구분된다. {@code Map.of} 는 null 값을
 * 담으면 NPE 라 null 을 그대로 실어 나르는 record 로 둔다.
 *
 * <p><b>왜 {@code @JsonInclude(NON_NULL)} 인가</b> — springdoc 이 {@code @Schema(nullable=true)} 를
 * 스펙에 반영하지 않아 생성 타입이 {@code average?: number} 로 나온다. 그런데 Spring 기본
 * 직렬화는 null 을 그대로 실으므로 <b>선언과 전송이 어긋난다</b> — 소비자가 optional 로 믿고
 * {@code === undefined} 로 검사하면 null 을 놓쳐 터진다({@code Cannot read properties of null (reading 'toFixed')}).
 * 키를 아예 싣지 않아 생성 타입의 optional 이 사실이 되게 한다.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record SatisfactionAverageResponse(
        @Schema(description = "만족도 평균(1~5). 평가가 하나도 없으면 null 이며 0 과 구분해야 한다.",
                nullable = true, example = "4.5")
        Double average) {

    public static SatisfactionAverageResponse of(Double average) {
        return new SatisfactionAverageResponse(average);
    }
}
