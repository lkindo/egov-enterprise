package nuri.business.service.user;

import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import nuri.business.core.bulk.BulkProblem;
import nuri.business.core.bulk.BulkRow;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.department.DeptPathIndex;
import nuri.business.service.user.dto.UserBulkCheckRow;
import nuri.business.service.user.dto.UserDto;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사용자 일괄 등록 파일의 행을 저장하지 않고 검사한다(ADR-0082). 등록은 {@link UserService#registerUsers} 가 처음부터 다시 검사한다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class UserBulkCheckService {

    public static final int MAX_ROWS = 1000;
    public static final String USER_ID = "아이디";
    public static final String USER_NAME = "이름";
    public static final String DEPARTMENT = "부서";
    public static final String EMPLOYEE_NO = "사번";
    public static final String POSITION = "직위";
    public static final String EMAIL = "이메일";
    public static final String MOBILE = "휴대전화";
    public static final String OFFICE_PHONE = "사무실 전화";
    public static final List<String> REQUIRED_COLUMNS = List.of(USER_ID, USER_NAME);
    public static final List<String> OPTIONAL_COLUMNS =
            List.of(DEPARTMENT, EMPLOYEE_NO, POSITION, EMAIL, MOBILE, OFFICE_PHONE);

    /** 등록 창과 같은 제약({@link UserDto})의 필드가 파일의 어느 열인가. 여기 없는 필드는 파일에서 받지 않는다. */
    private static final Map<String, String> COLUMN_BY_FIELD = Map.of(
            "userId", USER_ID, "userNm", USER_NAME, "emplNo", EMPLOYEE_NO, "ofcpsNm", POSITION,
            "emlAddr", EMAIL, "mblTelno", MOBILE, "officeTelno", OFFICE_PHONE);

    private final UserService users;
    private final DeptManageRepository departments;
    private final Validator validator;

    public List<UserBulkCheckRow> check(List<BulkRow> rows) {
        SecurityUtil.assertPermission("USER_CREATE");
        DeptPathIndex index = null;
        if (rows.stream().anyMatch(row -> !row.value(DEPARTMENT).isEmpty())) {
            // 부서 이름을 넣어 보며 조직의 경로와 ID 를 알아낼 수 있으므로 조직도를 읽는 권한도 요구한다.
            SecurityUtil.assertPermission("DEPT_READ");
            index = DeptPathIndex.of(departments.findAll());
        }
        Map<String, Long> written = rows.stream().map(row -> row.value(USER_ID)).filter(id -> !id.isEmpty())
                .collect(Collectors.groupingBy(id -> id, Collectors.counting()));
        Set<String> unavailable = written.isEmpty() ? Set.of() : users.findUnavailableLoginIds(new HashSet<>(written.keySet()));

        List<UserBulkCheckRow> checked = new ArrayList<>();
        for (BulkRow row : rows) {
            checked.add(check(row, index, written, unavailable));
        }
        return checked;
    }

    private UserBulkCheckRow check(BulkRow row, DeptPathIndex index, Map<String, Long> written, Set<String> unavailable) {
        // 한 칸에는 이유를 하나만 보인다. 읽지 못한 칸은 빈 값으로 보이므로 '필수입니다'가 겹쳐 나오지 않게 먼저 담는다.
        Map<String, String> problems = new LinkedHashMap<>(row.problems());
        UserDto user = UserDto.builder()
                .userId(row.value(USER_ID)).userNm(row.value(USER_NAME))
                .emplNo(row.value(EMPLOYEE_NO)).ofcpsNm(row.value(POSITION)).emlAddr(row.value(EMAIL))
                .mblTelno(digits(row.value(MOBILE))).officeTelno(digits(row.value(OFFICE_PHONE)))
                .build();
        validator.validate(user).stream()
                .sorted(Comparator.comparing(ConstraintViolation::getMessage))
                .forEach(violation -> {
                    String column = COLUMN_BY_FIELD.get(violation.getPropertyPath().toString());
                    if (column != null) {
                        problems.putIfAbsent(column, violation.getMessage());
                    }
                });
        if (written.getOrDefault(user.userId(), 0L) > 1) {
            problems.putIfAbsent(USER_ID, "같은 아이디가 파일에 두 번 이상 있습니다.");
        } else if (unavailable.contains(user.userId())) {
            problems.putIfAbsent(USER_ID, "이미 쓰는 아이디입니다. 다른 아이디를 적어 주세요.");
        }

        String department = row.value(DEPARTMENT);
        String ognzId = "";
        String deptPath = department;
        if (!department.isEmpty()) {
            List<String> found = index.find(department);
            if (found.size() == 1) {
                ognzId = found.getFirst();
                deptPath = index.pathOf(ognzId);
            } else {
                problems.putIfAbsent(DEPARTMENT, found.isEmpty()
                        ? "부서를 찾을 수 없습니다. 이름이나 '경영본부 > 인사팀' 같은 전체 경로를 확인해 주세요."
                        : "이름이 같은 부서가 둘 이상입니다. 전체 경로로 적고, 경로도 같으면 부서 ID로 적어 주세요.");
            }
        }
        return new UserBulkCheckRow(row.rowNo(), user.userId(), user.userNm(), ognzId, deptPath,
                user.emplNo(), user.ofcpsNm(), user.emlAddr(), user.mblTelno(), user.officeTelno(),
                problems.entrySet().stream().map(problem -> new BulkProblem(problem.getKey(), problem.getValue())).toList());
    }

    /** 저장하는 전화번호에는 구분 글자가 없다. 나머지 글자는 그대로 두어 제약이 판정하게 한다. */
    private static String digits(String phone) {
        return phone.replaceAll("[\\s-]", "");
    }
}
