package nuri.business.service.department;

import java.text.Normalizer;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import nuri.business.domain.user.entity.DeptManage;

/**
 * 부서를 전체 경로({@code 경영본부 > 인사팀})·이름·ID 로 찾는 읽기 전용 목록. 일괄 등록 파일의 부서 칸을 해석한다(ADR-0082).
 *
 * <p>형제끼리 이름이 같을 수 있어 한 경로나 이름이 여러 부서를 가리킬 수 있다. 하나로 정하지 않고 찾은 ID 를 모두 돌려준다.
 */
public final class DeptPathIndex {

    /** 경로에서 이름을 나누는 글자. 이름에 이 글자가 든 부서는 경로로 적을 수 없다. */
    public static final char SEPARATOR = '>';
    private static final String JOINER = " " + SEPARATOR + " ";

    private final Map<String, String> pathById = new HashMap<>();
    private final Map<List<String>, List<String>> idsByPath = new HashMap<>();
    private final Map<String, List<String>> idsByName = new HashMap<>();

    private DeptPathIndex() {
    }

    public static DeptPathIndex of(Collection<DeptManage> departments) {
        Map<String, DeptManage> byId = new HashMap<>();
        departments.forEach(department -> byId.put(department.getOgnzId(), department));
        DeptPathIndex index = new DeptPathIndex();
        for (DeptManage department : departments) {
            List<String> names = namesFromRoot(department, byId);
            index.pathById.put(department.getOgnzId(), join(names));
            index.idsByName.computeIfAbsent(names.getLast(), ignored -> new ArrayList<>()).add(department.getOgnzId());
            // 이름에 구분자가 든 부서를 경로로 찾게 하면 다른 자리의 부서로 읽힌다.
            if (names.stream().noneMatch(name -> name.indexOf(SEPARATOR) >= 0)) {
                index.idsByPath.computeIfAbsent(names, ignored -> new ArrayList<>()).add(department.getOgnzId());
            }
        }
        return index;
    }

    /** 상위가 끊겼거나 도는 자료에서도 끝난다 — 지나온 부서를 다시 만나면 멈춘다. */
    private static List<String> namesFromRoot(DeptManage department, Map<String, DeptManage> byId) {
        Deque<String> names = new ArrayDeque<>();
        Set<String> visited = new HashSet<>();
        for (DeptManage cursor = department; cursor != null && visited.add(cursor.getOgnzId());
                cursor = cursor.getUpOgnzId() == null ? null : byId.get(cursor.getUpOgnzId())) {
            names.addFirst(normalize(cursor.getOgnzNm()));
        }
        return List.copyOf(names);
    }

    /** 적힌 경로를 이름들로 나눈다. 빈 이름이 있으면 빈 목록이다. */
    public static List<String> parse(String path) {
        List<String> names = new ArrayList<>();
        for (String name : path.split(String.valueOf(SEPARATOR), -1)) {
            String normalized = normalize(name);
            if (normalized.isEmpty()) {
                return List.of();
            }
            names.add(normalized);
        }
        return List.copyOf(names);
    }

    public static String join(List<String> names) {
        return String.join(JOINER, names);
    }

    private static String normalize(String name) {
        return name == null ? "" : Normalizer.normalize(name, Normalizer.Form.NFC).strip();
    }

    public List<String> findByPath(List<String> names) {
        return idsByPath.getOrDefault(names, List.of());
    }

    /**
     * 사용자 파일의 부서 칸이 가리키는 부서들. ID 가 같은 부서가 있으면 그것이고, 구분자가 있으면 전체 경로로, 없으면 이름으로 찾는다.
     */
    public List<String> find(String written) {
        if (pathById.containsKey(written)) {
            return List.of(written);
        }
        List<String> names = parse(written);
        return names.size() == 1 ? idsByName.getOrDefault(names.getFirst(), List.of()) : findByPath(names);
    }

    /** 전체 경로. 모르는 부서면 null 이다. */
    public String pathOf(String ognzId) {
        return pathById.get(ognzId);
    }
}
