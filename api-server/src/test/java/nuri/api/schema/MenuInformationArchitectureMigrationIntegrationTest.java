package nuri.api.schema;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;

/** Exact PostgreSQL menu/NAV migration, including deliberate failures after persistent writes begin. */
@Tag("schema-validation")
@DisplayName("메뉴 정보구조 이관: 복수 그룹 노출 보존·감사 원자성·명시 Contract 순서")
class MenuInformationArchitectureMigrationIntegrationTest extends SharedPostgresMigrationTestSupport {
    private static final String RESOURCE="db/migration/V2_100__reorganize_menu_information_architecture.sql";
    private static final List<String> TABLES=List.of("tb_menu_info","tb_authrt_info","tb_authrt_grnt_map",
            "tb_authrt_user_map","tb_authrt_chg_hstry");

    @Test
    void preservesAllGroupCombinationsAndRejectsUnreviewedChangesAtomically() throws Exception {
        flyway(MigrationVersion.fromVersion("2.99")).migrate();
        String migration;
        try (var input=new ClassPathResource(RESOURCE).getInputStream()) {
            migration=new String(input.readAllBytes(),StandardCharsets.UTF_8);
        }
        var beforeContract=snapshot();
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            connection.setAutoCommit(false);
            try {
                assertThatThrownBy(() -> statement.execute(migration)).isInstanceOf(SQLException.class)
                        .hasMessageContaining("requires authorization Contract");
            } finally { connection.rollback(); }
        }
        assertThat(snapshot()).isEqualTo(beforeContract);
        try (Connection connection=openConnection()) { AuthorizationCutoverTestSupport.apply(connection); }
        var before=snapshot();
        long originalMaximum;
        long auditsBefore;
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            originalMaximum=number(statement,"SELECT max(menu_sn) FROM tb_menu_info");
            auditsBefore=number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry");
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info")).isEqualTo(84);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION'")).isEqualTo(111);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_info")).isEqualTo(4);
        }

        // An unknown category is an explicit conflict, even if its menu ID still belongs to the reviewed inventory.
        assertRollback(migration,before,"UPDATE tb_menu_info SET menu_nm='참여' WHERE menu_sn=1000001",
                "conflicts with an existing category");
        // Moving the messages folder would otherwise restore USER's revoked community ancestor and its hidden leaves.
        assertRollback(migration,before,"DELETE FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_USER' "
                + "AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd='2000000'",
                "would lose or revive a route");
        // A downstream audit failure must roll back the preceding menu moves and grant deletes as well.
        assertRollback(migration,before,"CREATE FUNCTION reject_menu_reorganization_audit() RETURNS trigger LANGUAGE plpgsql "
                + "AS 'BEGIN IF NEW.dmnd_idntfr=''migration:2.100'' THEN RAISE EXCEPTION ''menu audit rejected''; END IF; RETURN NEW; END'; "
                + "CREATE TRIGGER reject_menu_reorganization_audit BEFORE INSERT ON tb_authrt_chg_hstry "
                + "FOR EACH ROW EXECUTE FUNCTION reject_menu_reorganization_audit()",
                "menu audit rejected");

        // A separate group that only used the old alias retains the canonical route, including its new ancestors.
        // The SQL compares all 16 group combinations, so this also covers ADMIN/USER/SYSTEM unions.
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            connection.setAutoCommit(false);
            try {
                statement.execute("INSERT INTO tb_authrt_grnt_map(authrt_cd,authrt_type_cd,authrt_grnt_cd) "
                        + "SELECT 'ROLE_SYSTEM','NAVIGATION',value FROM (VALUES('9000000'),('9020000'),('9020220')) menu(value)");
                statement.execute(migration);
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_SYSTEM' "
                        + "AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd IN ('9000000','9020100','9020311')")).isEqualTo(3);
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_SYSTEM' "
                        + "AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd='9020220'")).isZero();
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry WHERE dmnd_idntfr='migration:2.100' "
                        + "AND authrt_cd='ROLE_SYSTEM' AND authrt_type_cd='OPERATION'")).isZero();
            } finally { connection.rollback(); }
        }
        assertThat(snapshot()).isEqualTo(before);

        flyway(null).migrate();
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            assertThat(number(statement,"SELECT count(*) FROM flyway_schema_history WHERE version='2.100' AND success")).isEqualTo(1);
            // 메뉴·메뉴 배정 수의 확인 지점은 원본 마이그레이션 적용 결과를 담은 메뉴 스냅숏(config/project-composer-menus.json)이다.
            //   이 시험은 V2_99 → Contract → 최신 경로의 결과가 그 스냅숏과 같은지 본다. 퇴역한 행은 아래 식별자별 단언이 본다.
            MenuSnapshot menus=MenuSnapshot.read();
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info")).isEqualTo(menus.total());
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE use_yn='Y'")).isEqualTo(menus.active());
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn IN (9040105,9040106)")).isZero();
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE up_menu_sn IS NULL")).isEqualTo(4);
            assertThat(number(statement,"WITH RECURSIVE tree AS (SELECT menu_sn,1 AS depth FROM tb_menu_info WHERE up_menu_sn IS NULL "
                    + "UNION ALL SELECT m.menu_sn,p.depth+1 FROM tb_menu_info m JOIN tree p ON m.up_menu_sn=p.menu_sn) "
                    + "SELECT max(depth) FROM tree")).isEqualTo(3);
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn IN "
                    + "(9020220,9040200,9030800,9040400,1030000,1050000,1060000,2020000,9030100)")).isZero();
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_nm IN ('참여','통계') "
                    + "AND menu_sn>"+originalMaximum)).isEqualTo(2);
            // V2_100 이 사용 안 함으로 남긴 6행 중 2030100 은 V2_125 가 지웠다. 나머지 5행은 그대로 꺼져 있다.
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn IN "
                    + "(2010400,2010600,9010500,9030200,9010300) AND use_yn='N'")).isEqualTo(5);
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn=2030100")).isZero();
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn=2010000 "
                    + "AND modern_route='/admin/survey/hub?tab=manage' AND up_menu_sn=9000000")).isEqualTo(1);
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn=9030110 "
                    + "AND modern_route='/admin/help?tab=COMMUNITY'")).isEqualTo(1);
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn=9020130 "
                    + "AND modern_route='/admin/system/policies'")).isEqualTo(1);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION' AND authrt_cd='ROLE_ADMIN'"))
                    .isEqualTo(menus.navigation("ROLE_ADMIN"));
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION' AND authrt_cd='ROLE_USER'"))
                    .isEqualTo(menus.navigation("ROLE_USER"));
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION'"))
                    .isEqualTo(menus.navigation(null));
            // 최신까지 올리면 V2_104 가 퇴역한 NETWORK_* 기능 권한 8행을 지우고 REMOVE 이력 8행을 남긴다.
            //   V2_120 이 ROLE_USER 의 들어갈 수 없는 설문·투표 관리 메뉴 5행과 비게 된 관리 센터 1행을 지우고 REMOVE 이력 6행을 남긴다.
            //   V2_124 가 퇴역한 PROGRAM_* 기능 권한 8행(ROLE_ADMIN·ROLE_SYSTEM × 4)을 지우고 REMOVE 이력 8행을 남긴다.
            //   V2_125 가 지운 마이페이지 관리 메뉴의 ROLE_ADMIN 메뉴 배정 1행에 REMOVE 이력 1행을 남긴다.
            //   V2_130 이 집행 지점 없는 INFORMAL_* 25행(ROLE_ADMIN 10·ROLE_SYSTEM 10·ROLE_USER 5)과 INST_CODE 쓰기 6행
            //   (ROLE_ADMIN·ROLE_SYSTEM × 3)을 지우고 REMOVE 이력 31행을 남긴다(ADR-0034).
            //   V2_134 가 지운 보고서 통계 메뉴의 ROLE_ADMIN 메뉴 배정 1행에 REMOVE 이력 1행을 남긴다.
            //   V2_135 가 퇴역한 인터넷 서비스 안내의 SERVICE_* 기능 권한 8행(ROLE_ADMIN·ROLE_SYSTEM × 4)을 지우고 REMOVE 이력 8행을 남긴다.
            //   V2_137 이 콘텐츠 페이지 관리 메뉴의 ROLE_ADMIN 메뉴 배정 1행과 CMS 기능 권한 8행(ROLE_ADMIN·ROLE_SYSTEM × 4)을
            //   더하고 ADD 이력 9행을 남긴다(ADR-0039).
            //   V2_152 가 EVENT_APPLY·COMMUNITY_OPERATE 기능 권한 6행(ROLE_ADMIN·ROLE_SYSTEM·ROLE_USER × 2)과 행사 참가 메뉴의
            //   NAVIGATION 2행(참여 분류를 보는 ROLE_ADMIN·ROLE_USER)을 더하고 ADD 이력 8행을 남긴다.
            //   V2_163 이 지운 자료이용현황 메뉴의 ROLE_ADMIN 메뉴 배정 1행에 REMOVE 이력 1행을 남긴다.
            //   V2_171 이 비활성 메뉴(9010500·9030200)의 ROLE_ADMIN 메뉴 배정 2행 REMOVE, 9030600 을 나의 업무 하위로 이동한 뒤
            //   ROLE_USER 에 9030110·2030400·9030600 메뉴 배정 3행 ADD, 퇴역 권한 WORKFLOW_READ 2행 REMOVE 이력 총 7행을 남긴다.
            //   V2_178 이 회의실·차량 예약의 기능 권한 15행(예약 셋은 ROLE_ADMIN·ROLE_SYSTEM·ROLE_USER, 자원 셋은 ROLE_ADMIN·ROLE_SYSTEM)과
            //   새 메뉴 둘의 메뉴 배정 3행(예약은 ROLE_ADMIN·ROLE_USER, 자원 관리는 ROLE_ADMIN)을 더하고 ADD 이력 18행을 남긴다.
            //   V2_100 자신의 효과(NAV 추가 4·제거 13)는 아래 식별자별 단언이 그대로 본다.
            //   V2_179 가 보고함 메뉴를 업무 보고 메뉴를 보는 그룹(ROLE_ADMIN·ROLE_USER)에 배정하고 ADD 이력 2행을 남긴다.
            //   V2_184 가 업무 요청의 기능 권한 15행(요청 셋은 ROLE_ADMIN·ROLE_SYSTEM·ROLE_USER, 창구 셋은 ROLE_ADMIN·ROLE_SYSTEM)과 새 메뉴 둘의
            //   메뉴 배정 3행(업무 요청은 ROLE_ADMIN·ROLE_USER, 창구 관리는 ROLE_ADMIN)을 더하고 ADD 이력 18행을 남긴다.
            //   V2_188 은 정기 점검 메뉴만 더하고 권한도 메뉴 표시도 배정하지 않는다.
            //   V2_191 이 회의록의 기능 권한 12행(넷을 ROLE_ADMIN·ROLE_SYSTEM·ROLE_USER 에)과 메뉴 배정 2행(ROLE_ADMIN·ROLE_USER)을 더하고 ADD 이력 14행을 남긴다.
            //   V2_192 가 문서함의 기능 권한 20행(문서 넷은 ROLE_ADMIN·ROLE_SYSTEM·ROLE_USER, 문서함 관리 넷은 ROLE_ADMIN·ROLE_SYSTEM)과 메뉴 배정 3행(문서함은
            //   ROLE_ADMIN·ROLE_USER, 문서함 관리는 ROLE_ADMIN)을 더하고 ADD 이력 23행을 남긴다.
            //   V2_193 이 나의 업무의 묶음 메뉴 넷을 그 아래 메뉴를 보는 ROLE_ADMIN·ROLE_USER 에 배정하고 ADD 이력 8행을 남긴다.
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='OPERATION'")).isEqualTo(566-8-8-31-8+8+6-2+15+15+12+20);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry")).isEqualTo(auditsBefore+17+8+6+8+1+31+1+8+1+8+8+1+7+18+2+18+14+23+8);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_ADMIN' "
                    + "AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd IN ('9010500','9030200')")).isZero();
            assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn=9030600 AND up_menu_sn=1080000")).isEqualTo(1);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_USER' "
                    + "AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd IN ('9030110','2030400','9030600')")).isEqualTo(3);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='OPERATION' "
                    + "AND authrt_grnt_cd='WORKFLOW_READ'")).isZero();
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry WHERE dmnd_idntfr='migration:2.171'")).isEqualTo(7);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry WHERE dmnd_idntfr='migration:2.100' "
                    + "AND chg_type_cd='ADD' AND authrt_type_cd='NAVIGATION'")).isEqualTo(4);
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry WHERE dmnd_idntfr='migration:2.100' "
                    + "AND chg_type_cd='REMOVE' AND authrt_type_cd='NAVIGATION'")).isEqualTo(13);
            assertThat(number(statement,"SELECT count(DISTINCT dmnd_idntfr) FROM tb_authrt_chg_hstry "
                    + "WHERE dmnd_idntfr='migration:2.100'")).isEqualTo(1);
            // 권한 원장이 기본 그룹을 정한 기능 권한은 기존 DB 를 최신까지 올리면 모두 배정돼 있다. 메뉴가 빈 신규 base 만 채우는
            //   R__zz_seed_base_admin 에 기대면 기존 DB 의 관리자가 새 기능에서 403 을 받는다(V2_137 이 처음 그렇게 빠졌다).
            assertThat(missingDefaultOperationGrants(statement)).as("기본 그룹 배정이 빠진 그룹:권한").isEmpty();
            assertThat(digest(statement,"tb_authrt_info","")).isEqualTo(before.get("tb_authrt_info"));
            assertThat(digest(statement,"tb_authrt_user_map","")).isEqualTo(before.get("tb_authrt_user_map"));
            assertThat(number(statement,"SELECT count(*) FROM tb_authrt_user_map WHERE authrt_end_ymd IS NOT NULL")).as("기존 배정에는 종료일이 생기지 않는다").isZero();
            assertThat(digest(statement,"tb_authrt_chg_hstry","WHERE dmnd_idntfr NOT IN ('migration:2.100','migration:2.104','migration:2.120','migration:2.124','migration:2.125','migration:2.130','migration:2.134','migration:2.135','migration:2.137','migration:2.152','migration:2.163','migration:2.171','migration:2.178','migration:2.179','migration:2.184','migration:2.191','migration:2.192','migration:2.193')"))
                    .isEqualTo(before.get("tb_authrt_chg_hstry"));
        }
        var after=snapshot();
        flyway(null).migrate();
        assertThat(snapshot()).as("Flyway rerun never regrants or repeats the audit").isEqualTo(after);
    }

    @Test
    @DisplayName("V2_171 은 커스텀 메뉴 상태를 보존하고 커스텀 그룹의 WORKFLOW_READ 까지 회수하며 멱등 반영된다")
    void v2171PreservesCustomMenusAndIsIdempotent() throws Exception {
        resetPublicSchema();
        try {
            flyway(MigrationVersion.fromVersion("2.99")).migrate();
            try (Connection connection=openConnection()) { AuthorizationCutoverTestSupport.apply(connection); }
            flyway(MigrationVersion.fromVersion("2.170")).migrate();

            try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
                statement.executeUpdate("UPDATE tb_menu_info SET use_yn='Y' WHERE menu_sn=9010500");
                statement.executeUpdate("UPDATE tb_menu_info SET up_menu_sn=2000000 WHERE menu_sn=9030600");
                statement.executeUpdate("INSERT INTO tb_authrt_grnt_map(authrt_cd,authrt_type_cd,authrt_grnt_cd) "
                        + "VALUES('ROLE_USER','OPERATION','WORKFLOW_READ')");
            }

            flyway(MigrationVersion.fromVersion("2.171")).migrate();
            try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map "
                        + "WHERE authrt_cd='ROLE_ADMIN' AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd='9010500'"))
                        .isEqualTo(1);
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map "
                        + "WHERE authrt_cd='ROLE_ADMIN' AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd='9030200'"))
                        .isZero();
                assertThat(number(statement,"SELECT count(*) FROM tb_menu_info WHERE menu_sn=9030600 AND up_menu_sn=2000000"))
                        .isEqualTo(1);
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map "
                        + "WHERE authrt_cd='ROLE_USER' AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd='9030600'"))
                        .isZero();
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map "
                        + "WHERE authrt_cd='ROLE_USER' AND authrt_type_cd='NAVIGATION' AND authrt_grnt_cd IN ('9030110','2030400')"))
                        .isEqualTo(2);
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_grnt_map "
                        + "WHERE authrt_type_cd='OPERATION' AND authrt_grnt_cd='WORKFLOW_READ'"))
                        .isZero();
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry "
                        + "WHERE dmnd_idntfr='migration:2.171'")).isEqualTo(6);
            }

            Map<String,String> afterFirstRun=snapshot();
            String v2171Sql;
            try (var input=new ClassPathResource("db/migration/V2_171__align_menu_navigation_and_retire_workflow_grant.sql").getInputStream()) {
                v2171Sql=new String(input.readAllBytes(),StandardCharsets.UTF_8);
            }
            try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
                connection.setAutoCommit(false);
                try {
                    statement.execute(v2171Sql);
                    connection.commit();
                } catch (Exception error) {
                    connection.rollback();
                    throw error;
                }
            }
            assertThat(snapshot()).as("V2_171 SQL 직접 재실행에도 메뉴·배정·감사 이력이 그대로다").isEqualTo(afterFirstRun);
            try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
                assertThat(number(statement,"SELECT count(*) FROM tb_authrt_chg_hstry "
                        + "WHERE dmnd_idntfr='migration:2.171'")).isEqualTo(6);
            }
        } finally {
            resetPublicSchema();
        }
    }

    @Test
    @DisplayName("업무별 배치는 기본 구역만 정렬하고, 이름·순서·탭을 바꾼 구역과 표시 배정을 보존한다")
    void v2185OrdersOnlyUnmodifiedSiblingSets() throws Exception {
        resetPublicSchema();
        try {
            AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.184")));
            try (var connection = openConnection(); var statement = connection.createStatement()) {
                statement.executeUpdate("UPDATE tb_menu_info SET menu_nm='기관 쪽지' WHERE modern_route='/note'");
                statement.executeUpdate("UPDATE tb_menu_info SET menu_ordr=12 WHERE modern_route='/admin/operation/events'");
                statement.executeUpdate("UPDATE tb_menu_info SET modern_route='/admin/help/faq?tab=LOCAL' WHERE modern_route='/admin/help/faq?tab=QNA'");
                String grants = digest(statement, "tb_authrt_grnt_map", "");
                String custom = "WHERE up_menu_sn IN (SELECT menu_sn FROM tb_menu_info WHERE menu_nm IN ('메시지·연락처','업무 지원','소통·지식')) OR use_yn='N'";
                String preserved = digest(statement, "tb_menu_info", custom);
                flyway(MigrationVersion.fromVersion("2.185")).migrate();

                assertThat(digest(statement, "tb_authrt_grnt_map", "")).isEqualTo(grants);
                assertThat(digest(statement, "tb_menu_info", custom)).isEqualTo(preserved);
                assertThat(number(statement, "SELECT menu_ordr FROM tb_menu_info WHERE modern_route='/requests'")).isEqualTo(2);
                assertThat(number(statement, "SELECT menu_ordr FROM tb_menu_info WHERE modern_route='/reports'")).isEqualTo(8);
                assertThat(number(statement, "SELECT menu_ordr FROM tb_menu_info WHERE modern_route='/admin/system/logs'")).isEqualTo(1);
                assertThat(number(statement, "SELECT menu_ordr FROM tb_menu_info WHERE modern_route='/admin/system/hpcm'")).isEqualTo(6);
            }
        } finally {
            resetPublicSchema();
        }
    }

    @Test
    @DisplayName("나의 업무의 묶음은 기본 배치만 옮기고, 메뉴를 보던 그룹은 그대로 본다")
    void v2193GroupsOnlyTheDefaultWorkMenus() throws Exception {
        resetPublicSchema();
        try {
            AuthorizationCutoverTestSupport.migrate(flyway(MigrationVersion.fromVersion("2.192")));
            String migration;
            try (var input = new ClassPathResource("db/migration/V2_193__group_work_menus.sql").getInputStream()) {
                migration = new String(input.readAllBytes(), StandardCharsets.UTF_8);
            }
            for (String changed : List.of(
                    "UPDATE tb_menu_info SET menu_nm='기관 일정' WHERE modern_route='/smart-toolkit/schedule'",
                    "UPDATE tb_menu_info SET menu_ordr=20 WHERE modern_route='/approvals'",
                    "UPDATE tb_menu_info SET modern_route='/agency' WHERE modern_route='/approvals'",
                    "UPDATE tb_menu_info SET up_menu_sn=2000000, menu_ordr=90 WHERE modern_route='/documents'",
                    "INSERT INTO tb_menu_info(menu_nm,menu_ordr,up_menu_sn,modern_route,use_yn,del_yn) VALUES('기관 메뉴',14,1000000,'/agency','Y','N')",
                    "UPDATE tb_menu_info SET use_yn='N' WHERE menu_sn=1060100; "
                            + "INSERT INTO tb_menu_info(menu_nm,menu_ordr,up_menu_sn,modern_route,use_yn,del_yn) VALUES('기관 하위 메뉴',1,1060100,'/agency','Y','N')")) {
                try (var connection = openConnection(); var statement = connection.createStatement()) {
                    connection.setAutoCommit(false);
                    try {
                        statement.execute(changed);
                        String menus = digest(statement, "tb_menu_info", "");
                        String grants = digest(statement, "tb_authrt_grnt_map", "");
                        statement.execute(migration);
                        assertThat(digest(statement, "tb_menu_info", "")).as(changed).isEqualTo(menus);
                        assertThat(digest(statement, "tb_authrt_grnt_map", "")).as(changed).isEqualTo(grants);
                    } finally { connection.rollback(); }
                }
            }

            List<String> before;
            try (var connection = openConnection(); var statement = connection.createStatement()) {
                // 꺼 둔 메뉴, 관리자가 거둔 배정, 나의 업무 없이 회의록만 받은 그룹(나의 업무는 다른 그룹에서 받는다).
                statement.executeUpdate("UPDATE tb_menu_info SET use_yn='N' WHERE modern_route='/admin/collaboration/scraps'");
                statement.executeUpdate("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd='ROLE_USER' AND authrt_type_cd='NAVIGATION' "
                        + "AND authrt_grnt_cd IN (SELECT menu_sn::text FROM tb_menu_info WHERE modern_route IN ('/meetings','/documents'))");
                statement.executeUpdate("INSERT INTO tb_authrt_info(authrt_cd,authrt_nm,crt_dt,mdfcn_dt) VALUES('ROLE_V2193','회의록만 보는 그룹',now(),now())");
                statement.executeUpdate("INSERT INTO tb_authrt_grnt_map(authrt_cd,authrt_type_cd,authrt_grnt_cd) "
                        + "SELECT 'ROLE_V2193','NAVIGATION',menu_sn::text FROM tb_menu_info WHERE modern_route='/meetings'");
                before = navigationGrants(statement);
            }

            flyway(MigrationVersion.fromVersion("2.193")).migrate();

            try (var connection = openConnection(); var statement = connection.createStatement()) {
                assertThat(column(statement, "SELECT g.menu_nm || ' > ' || m.menu_nm || CASE m.use_yn WHEN 'N' THEN ' (꺼짐)' ELSE '' END "
                        + "FROM tb_menu_info g JOIN tb_menu_info m ON m.up_menu_sn=g.menu_sn "
                        + "WHERE g.up_menu_sn=1000000 AND g.modern_route IS NULL ORDER BY g.menu_ordr, m.menu_ordr")).containsExactly(
                        "업무·일정 > 업무 관리", "업무·일정 > 업무 요청", "업무·일정 > 일정", "업무·일정 > 회의실·차량 예약",
                        "결재·보고 > 내 결재함", "결재·보고 > 업무 보고", "결재·보고 > 메모보고 관리", "결재·보고 > 보고함",
                        "회의·문서 > 회의록", "회의·문서 > 문서함",
                        "알림·찾기 > 알림 센터", "알림·찾기 > 내 스크랩 (꺼짐)", "알림·찾기 > 통합 검색");
                assertThat(number(statement, "SELECT count(*) FROM tb_menu_info WHERE up_menu_sn=1000000")).isEqualTo(4);
                List<String> added = List.of(
                        "ROLE_ADMIN:1070000", "ROLE_ADMIN:1080000", "ROLE_ADMIN:1090000", "ROLE_ADMIN:1100000",
                        "ROLE_USER:1070000", "ROLE_USER:1080000", "ROLE_USER:1100000", "ROLE_V2193:1090000");
                assertThat(navigationGrants(statement)).as("있던 배정은 그대로 두고 필요한 묶음만 더한다")
                        .containsExactlyInAnyOrderElementsOf(java.util.stream.Stream.concat(before.stream(), added.stream()).toList());
                assertThat(column(statement, "SELECT authrt_cd || ':' || authrt_grnt_cd FROM tb_authrt_chg_hstry WHERE dmnd_idntfr='migration:2.193' AND chg_type_cd='ADD'"))
                        .as("더한 배정마다 이력 한 행").containsExactlyInAnyOrderElementsOf(added);
            }
        } finally {
            resetPublicSchema();
        }
    }

    private static List<String> navigationGrants(Statement statement) throws SQLException {
        return column(statement, "SELECT authrt_cd || ':' || authrt_grnt_cd FROM tb_authrt_grnt_map WHERE authrt_type_cd='NAVIGATION'");
    }

    private static List<String> column(Statement statement, String query) throws SQLException {
        List<String> values = new ArrayList<>();
        try (var result = statement.executeQuery(query)) {
            while (result.next()) values.add(result.getString(1));
        }
        return values;
    }

    private void resetPublicSchema() throws SQLException {
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            connection.setAutoCommit(true);
            statement.execute("DROP SCHEMA public CASCADE");
            statement.execute("CREATE SCHEMA public");
        }
    }

    private void assertRollback(String migration,Map<String,String> expected,String setup,String error) throws Exception {
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            connection.setAutoCommit(false);
            try {
                statement.execute(setup);
                assertThatThrownBy(() -> statement.execute(migration)).isInstanceOf(SQLException.class).hasMessageContaining(error);
            } finally { connection.rollback(); }
        }
        assertThat(snapshot()).as("rejected migration leaves all five persistent tables unchanged").isEqualTo(expected);
    }

    private Map<String,String> snapshot() throws SQLException {
        var result=new LinkedHashMap<String,String>();
        try (Connection connection=openConnection(); Statement statement=connection.createStatement()) {
            for (String table:TABLES) result.put(table,digest(statement,table,""));
        }
        return result;
    }

    /** 뒤에 더한 권한종료일자 열은 빼고 본다. 열을 더한 것만으로 옛 배정이 바뀐 것처럼 보이지 않게 한다. */
    private static String digest(Statement statement,String table,String filter) throws SQLException {
        try (var result=statement.executeQuery("SELECT md5(coalesce(string_agg((to_jsonb(row) - 'authrt_end_ymd')::text,E'\\n' "
                + "ORDER BY (to_jsonb(row) - 'authrt_end_ymd')::text),'')) FROM "+table+" row "+filter)) {
            result.next(); return result.getString(1);
        }
    }

    /** 권한 원장(authorization/permission-catalog.json)의 defaultGroups 가운데 DB 에 OPERATION 배정이 없는 그룹:권한. */
    private static List<String> missingDefaultOperationGrants(Statement statement) throws Exception {
        JsonNode catalog;
        try (var input=new ClassPathResource("authorization/permission-catalog.json").getInputStream()) {
            catalog=JsonMapper.builder().build().readTree(input);
        }
        List<String> missing=new ArrayList<>();
        for (JsonNode permission : catalog.path("permissions")) {
            String code=permission.path("code").asString();
            for (JsonNode group : permission.path("defaultGroups")) {
                long granted=number(statement,"SELECT count(*) FROM tb_authrt_grnt_map WHERE authrt_type_cd='OPERATION' "
                        + "AND authrt_cd='"+group.asString()+"' AND authrt_grnt_cd='"+code+"'");
                if (granted==0) missing.add(group.asString()+":"+code);
            }
        }
        assertThat(catalog.path("permissions").size()).as("권한 원장이 비었습니다").isPositive();
        return missing;
    }

    private static long number(Statement statement,String sql) throws SQLException {
        try (var result=statement.executeQuery(sql)) { result.next(); return result.getLong(1); }
    }

    /** 메뉴 스냅숏(scripts/project-composer-menus-refresh.mjs 가 원본 마이그레이션 적용 결과로 쓴다)의 수. */
    private record MenuSnapshot(JsonNode root) {
        private static final String PATH="config/project-composer-menus.json";

        static MenuSnapshot read() throws Exception {
            Path current=Paths.get("").toAbsolutePath();
            for (int depth=0; depth<6 && current!=null; depth++) {
                Path candidate=current.resolve(PATH);
                if (Files.isRegularFile(candidate)) {
                    MenuSnapshot snapshot=new MenuSnapshot(JsonMapper.builder().build().readTree(candidate.toFile()));
                    assertThat(snapshot.total()).as(PATH+" 의 메뉴가 비었습니다").isPositive();
                    return snapshot;
                }
                current=current.getParent();
            }
            return fail(PATH+" 를 찾을 수 없습니다(workingDir="+Paths.get("").toAbsolutePath()+") — 조용한 skip 은 false-green 입니다.");
        }

        long total() { return root.path("menus").size(); }

        long active() {
            long count=0;
            for (JsonNode menu:root.path("menus")) if ("Y".equals(menu.path("use_yn").asString())) count++;
            return count;
        }

        /** group 이 null 이면 모든 그룹의 메뉴 배정 수다. */
        long navigation(String group) {
            long count=0;
            for (JsonNode row:root.path("navigation")) if (group==null || group.equals(row.path("authrt_cd").asString())) count++;
            return count;
        }
    }
}
