package nuri.business.service.department;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import lombok.RequiredArgsConstructor;
import nuri.business.core.bulk.BulkProblem;
import nuri.business.core.bulk.BulkRow;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.department.dto.DeptBulkCheckRow;
import nuri.business.service.department.dto.DeptBulkRegisterRequest.Item;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.IdGenerationUtil;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 새 부서를 파일로 한꺼번에 등록한다(ADR-0082). 이미 있는 부서는 건너뛰고 고치지 않으며, 없는 상위 부서를 저절로 만들지 않는다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DeptBulkService {

    public static final int MAX_ROWS = 500;
    public static final String PATH_COLUMN = "부서 경로";
    public static final String DESCRIPTION_COLUMN = "설명";
    /** 요청 본문에서 받는 경로 길이. 단계마다의 이름 길이는 {@link #MAX_NAME_LENGTH} 로 따로 본다. */
    public static final int MAX_PATH_LENGTH = 4000;
    private static final int MAX_NAME_LENGTH = 200;
    private static final int MAX_DESCRIPTION_LENGTH = 4000;
    /** 조직 계층의 단계 상한. 부서를 옮길 때처럼 상위를 {@link DeptManageService#MAX_HIERARCHY_DEPTH} 단계까지 둘 수 있다. */
    private static final int MAX_DEPTH = DeptManageService.MAX_HIERARCHY_DEPTH + 1;

    private final DeptManageRepository departments;
    private final AuthorizationAdministrationService authorizationAdministration;

    /** 저장하지 않고 행마다 등록할 수 있는지 본다. 있는 부서를 알려 주므로 조직도를 읽는 권한도 요구한다. */
    public List<DeptBulkCheckRow> check(List<BulkRow> rows) {
        SecurityUtil.assertPermission("DEPT_CREATE");
        SecurityUtil.assertPermission("DEPT_READ");
        List<Item> items = rows.stream().map(row -> new Item(row.value(PATH_COLUMN), row.value(DESCRIPTION_COLUMN), "", "")).toList();
        List<Judgement> judgements = judge(items, DeptPathIndex.of(departments.findAll()));
        return IntStream.range(0, rows.size()).mapToObj(i -> {
            BulkRow row = rows.get(i);
            Judgement judgement = judgements.get(i);
            List<BulkProblem> problems = new ArrayList<>();
            row.problems().forEach((column, reason) -> problems.add(new BulkProblem(column, reason)));
            if (judgement.problem() != null && !row.problems().containsKey(judgement.problem().column())) {
                problems.add(judgement.problem());
            }
            String path = judgement.names().isEmpty() ? row.value(PATH_COLUMN) : DeptPathIndex.join(judgement.names());
            return new DeptBulkCheckRow(row.rowNo(), path, row.value(DESCRIPTION_COLUMN), judgement.existingId(), judgement.parentId(), problems);
        }).toList();
    }

    /**
     * 모두 등록하거나 하나도 등록하지 않는다. 거절 사유는 어긋난 첫 부서를 요청의 위치({@code depts[2].path})로 가리키고, 경로는 싣지
     * 않는다(사유는 서버 로그에 남는다).
     *
     * <p>검사한 뒤 조직이 달라졌으면 거절한다. 있던 부서가 옮겨지거나 지워진 것을 모르고 등록하면 옛 자리에 같은 부서를 다시 만든다.
     *
     * @return 새로 만든 부서 수(이미 있던 부서는 세지 않는다)
     */
    @Transactional
    public int register(List<Item> items) {
        SecurityUtil.assertPermission("DEPT_CREATE");
        SecurityUtil.assertPermission("DEPT_READ");
        // 조직 행만 잠그면 부서가 하나도 없을 때 잠글 것이 없어 두 관리자가 같은 조직을 두 벌 만든다. 늘 있는 행을 먼저 잠가 일괄 등록끼리
        //   줄을 세우고, 조직 행도 잠가 검사와 저장 사이에 상위 부서가 옮겨지지 않게 한다.
        authorizationAdministration.lockAndAuthorize("DEPT_CREATE");
        departments.findParentLinksForUpdate();
        List<DeptManage> existing = departments.findAll();
        DeptPathIndex index = DeptPathIndex.of(existing);
        List<Judgement> judgements = judge(items, index);
        for (int i = 0; i < judgements.size(); i++) {
            Judgement judgement = judgements.get(i);
            BulkProblem problem = judgement.problem();
            if (!text(items.get(i).ognzId()).equals(judgement.existingId()) || !text(items.get(i).upOgnzId()).equals(judgement.parentId())) {
                throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                        "파일을 검사한 뒤 조직이 바뀌었습니다. 파일을 다시 골라 검사해 주세요.").forField("depts[" + i + "].path");
            }
            if (problem != null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, problem.message())
                        .forField("depts[" + i + "]." + (PATH_COLUMN.equals(problem.column()) ? "path" : "ognzExpln"));
            }
        }
        List<Integer> created = IntStream.range(0, items.size()).filter(i -> judgements.get(i).existingId().isEmpty()).boxed()
                .sorted(Comparator.comparingInt(i -> judgements.get(i).names().size())).toList();
        if (created.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "새로 만들 부서가 없습니다. 모두 이미 있는 부서입니다.");
        }

        Map<List<String>, String> createdIds = new HashMap<>();
        Map<String, Integer> lastOrder = new HashMap<>();
        existing.forEach(dept -> lastOrder.merge(text(dept.getUpOgnzId()),
                dept.getSortOrdr() == null ? 0 : dept.getSortOrdr(), Math::max));
        // 상위를 먼저 저장한다. 단계가 같으면 파일에 적힌 순서다.
        for (int i : created) {
            List<String> names = judgements.get(i).names();
            List<String> parentNames = names.subList(0, names.size() - 1);
            String parentId = parentNames.isEmpty() ? null
                    : createdIds.getOrDefault(parentNames, judgements.get(i).parentId());
            String id = IdGenerationUtil.generateUniqueId("ORGNZT_", 13, departments::existsById);
            departments.save(DeptManage.builder()
                    .ognzId(id)
                    .ognzNm(names.getLast())
                    .ognzExpln(items.get(i).ognzExpln())
                    .upOgnzId(parentId)
                    .sortOrdr(lastOrder.merge(text(parentId), 1, Integer::sum))
                    .build());
            createdIds.put(names, id);
        }
        return created.size();
    }

    private static String text(String value) {
        return value == null || value.isBlank() ? "" : value;
    }

    /** 검사와 등록이 함께 쓰는 판정. 행의 순서와 상관없이 같은 파일의 다른 행이 상위 부서가 될 수 있다. */
    private static List<Judgement> judge(List<Item> items, DeptPathIndex index) {
        List<List<String>> paths = items.stream().map(item -> DeptPathIndex.parse(item.path())).toList();
        Map<List<String>, Long> written = paths.stream().filter(names -> !names.isEmpty())
                .collect(Collectors.groupingBy(names -> names, Collectors.counting()));
        Set<List<String>> known = new HashSet<>(written.keySet());
        return IntStream.range(0, items.size()).mapToObj(i -> {
            List<String> names = paths.get(i);
            String description = items.get(i).ognzExpln();
            if (names.isEmpty()) {
                return problem(names, PATH_COLUMN, items.get(i).path().isBlank() ? "부서 경로를 적어 주세요."
                        : "이름이 빈 단계가 있습니다. '경영본부 > 인사팀'처럼 적어 주세요.");
            }
            if (names.stream().anyMatch(name -> name.length() > MAX_NAME_LENGTH)) {
                return problem(names, PATH_COLUMN, "부서 이름은 " + MAX_NAME_LENGTH + "자까지입니다.");
            }
            if (DeptPathIndex.join(names).length() > MAX_PATH_LENGTH) {
                return problem(names, PATH_COLUMN, "부서 경로가 너무 깁니다. 부서 관리에서 등록해 주세요.");
            }
            if (names.size() > MAX_DEPTH) {
                return problem(names, PATH_COLUMN, "부서 단계는 " + MAX_DEPTH + "단계까지입니다.");
            }
            if (written.get(names) > 1) {
                return problem(names, PATH_COLUMN, "같은 부서가 파일에 두 번 이상 있습니다.");
            }
            if (description != null && description.length() > MAX_DESCRIPTION_LENGTH) {
                return problem(names, DESCRIPTION_COLUMN, "설명은 " + MAX_DESCRIPTION_LENGTH + "자까지입니다.");
            }
            List<String> parent = names.subList(0, names.size() - 1);
            List<String> parents = parent.isEmpty() ? List.of() : index.findByPath(parent);
            List<String> existing = index.findByPath(names);
            if (parents.size() > 1) {
                return problem(names, PATH_COLUMN, "이름이 같은 상위 부서가 둘 이상이라 어느 부서 아래인지 알 수 없습니다. 부서 관리에서 한 건씩 등록해 주세요.");
            }
            if (existing.size() > 1) {
                return problem(names, PATH_COLUMN, "경로가 같은 부서가 이미 둘 이상 있습니다. 부서 관리에서 확인하고 이 행을 지워 주세요.");
            }
            if (!parent.isEmpty() && parents.isEmpty() && !known.contains(parent)) {
                return problem(names, PATH_COLUMN, "상위 부서가 없습니다. 파일에 상위 부서의 행을 더하거나 이름을 확인해 주세요.");
            }
            return new Judgement(names, first(existing), first(parents), null);
        }).toList();
    }

    private static String first(List<String> ids) {
        return ids.isEmpty() ? "" : ids.getFirst();
    }

    private static Judgement problem(List<String> names, String column, String message) {
        return new Judgement(names, "", "", new BulkProblem(column, message));
    }

    /**
     * @param existingId 이미 있는 부서의 ID. 있으면 등록에서 건너뛴다
     * @param parentId   이미 있는 상위 부서의 ID
     */
    private record Judgement(List<String> names, String existingId, String parentId, BulkProblem problem) {
    }
}
