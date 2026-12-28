package nuri.business.service.auth;

import static nuri.business.service.auth.AuthorizationAdministrationSupport.placeholders;

import java.sql.Timestamp;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import nuri.business.domain.auth.AuthorizationTerm;
import org.springframework.jdbc.core.JdbcTemplate;

/** 정기 점검이 시작할 때 원본을 읽어 사본을 담는 SQL. 한 문장이 원본을 읽고 담으므로 배정과 그 마지막 이력 번호가 같은 시점의 것이다. */
final class AccessReviewDao {

    /** 한 번에 넘기는 로그인 ID 수. */
    private static final int LOOKUP_SIZE = 500;
    private static final int FETCH_SIZE = 1_000;
    private static final int WORK_BEGINS = 7;
    private static final int WORK_ENDS = 20;

    /** 유효한 배정. 첫 값으로 오늘을 받는다. */
    private static final String ASSIGNMENTS = " FROM tb_authrt_user_map m JOIN tb_user_info u ON u.esntl_id=m.scrty_dcsn_trgt_id"
            + " AND (m.authrt_end_ymd IS NULL OR m.authrt_end_ymd>=?)"
            + " JOIN tb_authrt_info a ON a.authrt_cd=m.authrt_cd";

    private final JdbcTemplate jdbc;

    AccessReviewDao(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    record GroupMembers(String code, String name, long members) {
    }

    /** 유효한 배정이 하나라도 있는 그룹. */
    List<GroupMembers> findAssignedGroups() {
        return jdbc.query("SELECT a.authrt_cd,a.authrt_nm,count(*)" + ASSIGNMENTS
                        + " GROUP BY a.authrt_cd,a.authrt_nm ORDER BY a.authrt_nm,a.authrt_cd",
                (rs, n) -> new GroupMembers(rs.getString(1), rs.getString(2), rs.getLong(3)), AuthorizationTerm.today());
    }

    Set<String> findGroupsHolding(Set<String> permissions) {
        return Set.copyOf(jdbc.queryForList("SELECT DISTINCT authrt_cd FROM tb_authrt_grnt_map WHERE authrt_type_cd='OPERATION'"
                + " AND authrt_grnt_cd IN (" + placeholders(permissions.size()) + ")", String.class, permissions.toArray()));
    }

    long countAssignments(Collection<String> groups, String departmentId) {
        List<Object> args = new ArrayList<>();
        String where = assignmentCondition(groups, departmentId, args);
        Long count = jdbc.queryForObject("SELECT count(*)" + ASSIGNMENTS + where, Long.class, args.toArray());
        return count == null ? 0 : count;
    }

    int copyAssignments(long reviewSn, Collection<String> groups, String departmentId, String actor, LocalDateTime at) {
        List<Object> args = new ArrayList<>(List.of(reviewSn, actor, at, actor, at));
        String where = assignmentCondition(groups, departmentId, args);
        return jdbc.update("INSERT INTO tb_acs_chck_trgt(acs_chck_sn,scrty_dcsn_trgt_id,user_id,user_nm,ognz_nm,user_stts_cd,last_lgn_dt,"
                + "authrt_cd,authrt_nm,authrt_end_ymd,authrt_chg_hstry_sn,onslf_yn,chg_yn,frst_rgtr_id,crt_dt,last_mdfr_id,mdfcn_dt)"
                + " SELECT ?,u.esntl_id,u.user_id,u.user_nm,o.ognz_nm,u.user_stts_cd,u.last_lgn_dt,a.authrt_cd,a.authrt_nm,m.authrt_end_ymd,"
                + "coalesce((SELECT max(h.authrt_chg_hstry_sn) FROM tb_authrt_chg_hstry h WHERE h.chg_trgt_type_cd='USER_GROUP'"
                + " AND h.scrty_dcsn_trgt_id=m.scrty_dcsn_trgt_id AND h.authrt_cd=m.authrt_cd),0),'N','N',?,?,?,?"
                + ASSIGNMENTS + " LEFT JOIN tb_ognz_info o ON o.ognz_id=u.ognz_id" + where
                + " ORDER BY u.user_nm,u.user_id,a.authrt_cd", args.toArray());
    }

    private static String assignmentCondition(Collection<String> groups, String departmentId, List<Object> args) {
        args.add(AuthorizationTerm.today());
        args.addAll(groups);
        String where = " WHERE m.authrt_cd IN (" + placeholders(groups.size()) + ")";
        if (departmentId == null) return where;
        args.add(departmentId);
        return where + " AND u.ognz_id=?";
    }

    /** 한 사람의 조회 합계. */
    static final class Inquiries {
        private int views;
        private int downloads;
        private int unclassified;
        private int outOfHours;

        private void add(String downloaded, LocalDateTime at) {
            if (downloaded == null) unclassified++;
            else if ("Y".equals(downloaded)) downloads++;
            else views++;
            if (outOfHours(at)) outOfHours++;
        }
    }

    /** 토·일요일과 평일 20시~다음 날 7시. 공휴일은 모른다. */
    static boolean outOfHours(LocalDateTime at) {
        DayOfWeek day = at.getDayOfWeek();
        return day == DayOfWeek.SATURDAY || day == DayOfWeek.SUNDAY || at.getHour() < WORK_BEGINS || at.getHour() >= WORK_ENDS;
    }

    /**
     * 기간의 개인정보 조회 기록을 조회한 사람의 로그인 ID 로 센다. 기록은 한 줄씩 흘려 읽는다 — 석 달치를 한꺼번에 올리지 않는다. 감사 원장을
     * 내려받은 기록은 뺀다. 원장을 보는 사람의 일이 이 점검으로 새어 나가지 않게 한다.
     */
    Map<String, Inquiries> countInquiries(LocalDate from, LocalDate to) {
        Map<String, Inquiries> byLogin = new TreeMap<>();
        jdbc.query(connection -> {
            var statement = connection.prepareStatement("SELECT dmnd_user_id,inq_dt,dwnld_yn FROM tb_privacy_log WHERE inq_dt>=? AND inq_dt<?"
                    + " AND (srvc_nm IS NULL OR srvc_nm NOT LIKE 'AuditJournalApiController#%')");
            statement.setFetchSize(FETCH_SIZE);
            statement.setObject(1, from.atStartOfDay());
            statement.setObject(2, to.plusDays(1).atStartOfDay());
            return statement;
        }, rs -> {
            String login = rs.getString(1);
            byLogin.computeIfAbsent(login == null ? "-" : login, ignored -> new Inquiries())
                    .add(rs.getString(3), rs.getObject(2, LocalDateTime.class));
        });
        return byLogin;
    }

    private record Person(String esntlId, String name, String department, String status, LocalDateTime lastLogin) {
    }

    /** 센 결과에 지금의 사람 정보를 붙여 담는다. 지워진 계정은 로그인 ID 만 남는다. */
    void copyInquiries(long reviewSn, Map<String, Inquiries> byLogin, String actor, LocalDateTime at) {
        Map<String, Person> people = findPeople(new ArrayList<>(byLogin.keySet()));
        List<Object[]> rows = new ArrayList<>(byLogin.size());
        byLogin.forEach((login, inquiries) -> {
            Person person = people.getOrDefault(login, new Person(null, null, null, null, null));
            rows.add(new Object[]{reviewSn, person.esntlId(), login, person.name(), person.department(), person.status(),
                    person.lastLogin() == null ? null : Timestamp.valueOf(person.lastLogin()), inquiries.views, inquiries.downloads,
                    inquiries.outOfHours, inquiries.unclassified, actor, at, actor, at});
        });
        jdbc.batchUpdate("INSERT INTO tb_acs_chck_trgt(acs_chck_sn,scrty_dcsn_trgt_id,user_id,user_nm,ognz_nm,user_stts_cd,last_lgn_dt,"
                + "inq_nocs,dwnld_cnt,ovtm_inq_nocs,etc_nocs,onslf_yn,chg_yn,frst_rgtr_id,crt_dt,last_mdfr_id,mdfcn_dt)"
                + " VALUES(?,?,?,?,?,?,?,?,?,?,?,'N','N',?,?,?,?)", rows);
    }

    private Map<String, Person> findPeople(List<String> logins) {
        Map<String, Person> people = new HashMap<>();
        for (int start = 0; start < logins.size(); start += LOOKUP_SIZE) {
            List<String> chunk = logins.subList(start, Math.min(start + LOOKUP_SIZE, logins.size()));
            jdbc.query("SELECT u.user_id,u.esntl_id,u.user_nm,o.ognz_nm,u.user_stts_cd,u.last_lgn_dt FROM tb_user_info u"
                    + " LEFT JOIN tb_ognz_info o ON o.ognz_id=u.ognz_id WHERE u.user_id IN (" + placeholders(chunk.size()) + ")",
                    rs -> {
                        people.put(rs.getString(1), new Person(rs.getString(2), rs.getString(3), rs.getString(4), rs.getString(5),
                                rs.getObject(6, LocalDateTime.class)));
                    }, chunk.toArray());
        }
        return people;
    }
}
