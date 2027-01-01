package nuri.business.domain.user.repository;

import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** 열람 권한을 먼저 확인한 자료의 내부 ID만 받는다. 비활성 사용자도 표시하며 연락처·인증 정보는 읽지 않는다. */
public interface UserNameReader {
    record DisplayName(String esntlId, String userNm) {}

    List<DisplayName> findNamesByEsntlIdIn(Collection<String> esntlIds);

    /** 저장된 공백 이름은 그대로 둔다. 사용자가 없거나 식별자가 비어 있는 옛 자료는 이름 없이 표시한다. */
    default Map<String, String> findRecordedNames(Collection<String> esntlIds) {
        var ids = esntlIds.stream().filter(Objects::nonNull).distinct().toList();
        if (ids.isEmpty()) return Collections.emptyMap();
        var names = new LinkedHashMap<String, String>();
        for (var row : findNamesByEsntlIdIn(ids)) {
            if (row.esntlId() != null && row.userNm() != null) names.putIfAbsent(row.esntlId(), row.userNm());
        }
        return Collections.unmodifiableMap(names);
    }
}
