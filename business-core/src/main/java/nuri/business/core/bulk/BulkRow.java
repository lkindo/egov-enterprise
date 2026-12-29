package nuri.business.core.bulk;

import java.util.Map;

/**
 * 일괄 등록 파일에서 읽은 한 행. 열 이름은 파일에 보이는 이름 그대로다.
 *
 * @param rowNo    엑셀에 보이는 행 번호(1부터)
 * @param values   열 이름 → 앞뒤 공백을 뗀 값. 빈 칸은 담지 않는다
 * @param problems 열 이름 → 값을 읽을 수 없던 이유(숫자 칸·수식 등). 그 열은 {@code values} 에 없다
 */
public record BulkRow(int rowNo, Map<String, String> values, Map<String, String> problems) {

    /** 그 열의 값. 비었거나 읽을 수 없었으면 빈 글이다. */
    public String value(String column) {
        return values.getOrDefault(column, "");
    }
}
