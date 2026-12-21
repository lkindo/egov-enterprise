package nuri.migration.protect;

import nuri.migration.identity.IdentityValueType;
import nuri.migration.identity.TargetIdentityPolicy;
import nuri.migration.model.MappingLoader;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.CompositeForeignKey;
import nuri.migration.model.MappingSpec.IdStrategy;
import nuri.migration.model.MappingSpec.IdentityComponentSpec;
import nuri.migration.model.MappingSpec.IdentityStrategy;
import nuri.migration.model.MappingSpec.TableMapping;
import com.fasterxml.jackson.databind.json.JsonMapper;
import nuri.migration.artifact.MappingSpecDigester;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** mapping 의 보호 컬럼 선언과 온라인 보호 목록의 대조. 문구는 테이블·컬럼 이름만 담는다. */
@DisplayName("보호 컬럼 선언 대조")
class ColumnProtectionPlanTest {

    private static final String ARIA = "aria-egov-v1";

    @Test
    @DisplayName("같은 방식을 선언한 보호 컬럼만 암호화 대상이 된다 — 스키마·대소문자는 가리지 않는다")
    void declaredProtectionBecomesAPlannedColumn() {
        ColumnProtectionPlan plan = plan(table("public.TB_USER_INFO",
                column("JUMIN", "USER_ENRRNO", ARIA), column("NM", "user_nm", null)));

        assertThat(plan.violations()).isEmpty();
        assertThat(plan.columns()).containsOnlyKeys("tb_user_info.user_enrrno");
        assertThat(ProtectedTargetColumns.entries()).extracting(entry -> entry.table() + "." + entry.column())
                .containsExactly("tb_user_info.user_enrrno", "tb_auth_otp_cert.otp_secret_encpt_cn");
        ColumnProtectionPlan.ProtectedColumn planned = plan.columns().get("tb_user_info.user_enrrno");
        assertThat(planned.targetTable()).isEqualTo("public.TB_USER_INFO");
        assertThat(planned.column()).isEqualTo("USER_ENRRNO");
        assertThat(planned.entry().protection()).isEqualTo(ColumnProtection.ARIA_EGOV_V1);
        assertThat(planned.protection()).isEqualTo(ColumnProtection.ARIA_EGOV_V1);
    }

    @Test
    @DisplayName("user_enrrno 는 rrno-aes-gcm-v2 도 허용하고, 허용 집합 검증이 동작한다")
    void rrnoAesGcmV2DeclarationIsAccepted() {
        ColumnProtectionPlan plan = plan(table("public.TB_USER_INFO",
                column("JUMIN", "USER_ENRRNO", "rrno-aes-gcm-v2"), column("NM", "user_nm", null)));

        assertThat(plan.violations()).isEmpty();
        ColumnProtectionPlan.ProtectedColumn planned = plan.columns().get("tb_user_info.user_enrrno");
        assertThat(planned.protection()).isEqualTo(ColumnProtection.RRNO_AES_GCM_V2);
        assertThat(planned.entry().allows(ColumnProtection.RRNO_AES_GCM_V2)).isTrue();
        assertThat(planned.entry().allows(ColumnProtection.ARIA_EGOV_V1)).isTrue();
        assertThat(planned.entry().allows(ColumnProtection.MFA_AES_GCM_V1)).isFalse();
        assertThat(planned.entry().allows(null)).isFalse();
    }

    @Test
    @DisplayName("온라인 앱이 암호화하는 컬럼을 선언 없이 쓰면 위반이다 — 스키마 한정 이름으로도 피할 수 없다")
    void undeclaredProtectedColumnIsAViolation() {
        assertThat(plan(table("tb_user_info", column("JUMIN", "user_enrrno", null))).violations())
                .containsExactly("tb_user_info.user_enrrno: 온라인 앱이 암호화해 저장하는 컬럼입니다"
                        + " — encrypt: aria-egov-v1 를 선언해야 평문으로 쓰지 않습니다");
        assertThat(plan(table("egov.Tb_User_Info", column("JUMIN", "User_Enrrno", null))).violations())
                .singleElement().asString().startsWith("egov.Tb_User_Info.User_Enrrno: 온라인 앱이 암호화해");
        assertThat(plan(table("tb_auth_otp_cert", column("SECRET", "otp_secret_encpt_cn", null))).violations())
                .containsExactly("tb_auth_otp_cert.otp_secret_encpt_cn: 온라인 앱이 암호화해 저장하는 컬럼입니다"
                        + " — 이관 도구가 만들 수 없는 보호 방식이라 매핑할 수 없습니다(온라인 앱에서 다시 만듭니다)");
    }

    @Test
    @DisplayName("선언이 온라인 목록과 어긋나면 위반이다 — 선언 원문은 문구에 담지 않는다")
    void mismatchedDeclarationsAreViolations() {
        assertThat(plan(table("tb_user_info", column("J", "user_enrrno", "aria-egov-v9"))).violations())
                .containsExactly("tb_user_info.user_enrrno: 알 수 없는 encrypt 방식입니다");
        assertThat(plan(table("tb_user_info", column("NM", "user_nm", ARIA))).violations())
                .containsExactly("tb_user_info.user_nm: 온라인 앱이 암호화하지 않는 컬럼에 encrypt 를 선언했습니다");
        assertThat(plan(table("tb_user_info", column("J", "user_enrrno", "mfa-aes-gcm-v1"))).violations())
                .containsExactly("tb_user_info.user_enrrno: encrypt 방식이 온라인 앱의 보호 방식과 다릅니다");
        assertThat(plan(table("tb_auth_otp_cert", column("S", "otp_secret_encpt_cn", "mfa-aes-gcm-v1"))).violations())
                .containsExactly("tb_auth_otp_cert.otp_secret_encpt_cn: 이관 도구가 만들 수 없는 보호 방식이라"
                        + " 매핑할 수 없습니다(온라인 앱에서 다시 만듭니다)");
    }

    @Test
    @DisplayName("encrypt 컬럼은 source 로만 채우고 codemap·type·fkRef 와 섞지 않는다")
    void encryptedColumnsTakeOnlyASourceValue() {
        String sourceOnly = "tb_user_info.user_enrrno: encrypt 컬럼은 const 없이 source 로만 채웁니다";
        String noMix = "tb_user_info.user_enrrno: encrypt 컬럼에는 codemap·type·fkRef 를 함께 쓸 수 없습니다";
        assertThat(violations(new ColumnMapping(null, "user_enrrno", null, null, null, null, "800101-1234567", ARIA)))
                .containsExactly(sourceOnly);
        assertThat(violations(new ColumnMapping("J", "user_enrrno", null, null, null, null, "x", ARIA)))
                .containsExactly(sourceOnly);
        assertThat(violations(new ColumnMapping(" ", "user_enrrno", null, null, null, null, null, ARIA)))
                .containsExactly(sourceOnly);
        assertThat(violations(new ColumnMapping("J", "user_enrrno", null, null, "codes", null, null, ARIA)))
                .containsExactly(noMix);
        assertThat(violations(new ColumnMapping("J", "user_enrrno", null, "date", null, null, null, ARIA)))
                .containsExactly(noMix);
        assertThat(violations(new ColumnMapping("J", "user_enrrno", null, null, null, "LEGACY", null, ARIA)))
                .containsExactly(noMix);
        assertThat(violations(new ColumnMapping("J", "user_enrrno", "trim", " ", "", null, null, ARIA))).isEmpty();
    }

    @Test
    @DisplayName("보호 컬럼은 idStrategy·identity·복합 FK 의 대상 컬럼으로 쓸 수 없다")
    void protectedColumnsAreNeverKeys() {
        String message = "tb_user_info.user_enrrno: 보호 컬럼은 식별자·참조 키로 쓸 수 없습니다";
        TableMapping idStrategy = new TableMapping("LEGACY", "tb_user_info", null, null, List.of(), null,
                List.of(), new IdStrategy("user_enrrno", "USR_", "ID"), null, List.of());
        IdentityComponentSpec rrno = new IdentityComponentSpec("user_enrrno", IdentityValueType.TEXT);
        TableMapping identity = new TableMapping("LEGACY", "tb_user_info", null, null, List.of("ID"), null,
                List.of(), null, new IdentityStrategy(TargetIdentityPolicy.PRESERVE,
                List.of(new IdentityComponentSpec("ID", IdentityValueType.TEXT)), List.of(rrno)), List.of());
        TableMapping foreignKey = new TableMapping("LEGACY", "tb_user_info", null, null, List.of(), null,
                List.of(), null, null, List.of(new CompositeForeignKey("PARENT",
                List.of(new IdentityComponentSpec("P", IdentityValueType.TEXT)), List.of(rrno))));
        TableMapping harmless = new TableMapping("LEGACY", "tb_user_info", null, null, List.of(), null,
                List.of(), new IdStrategy("esntl_id", "USR_", "ID"), null, List.of());

        assertThat(plan(idStrategy).violations()).containsExactly(message);
        assertThat(plan(identity).violations()).containsExactly(message);
        assertThat(plan(foreignKey).violations()).containsExactly(message);
        assertThat(plan(harmless).violations()).isEmpty();
    }

    @Test
    @DisplayName("암호화할 소스 값은 정렬·식별자·참조 키의 소스로 쓸 수 없다 — 평문이 checkpoint·keymap 에 남는다")
    void encryptedSourceValuesAreNeverKeySources() {
        String message = "tb_user_info.user_enrrno: 암호화할 소스 값을 정렬·식별자·참조 키로 쓸 수 없습니다"
                + "(평문이 제어 테이블에 남습니다)";
        ColumnMapping rrno = column("JUMIN_NO", "user_enrrno", ARIA);
        IdentityComponentSpec rrnoSource = new IdentityComponentSpec("jumin_no", IdentityValueType.TEXT);
        IdentityComponentSpec esntlId = new IdentityComponentSpec("esntl_id", IdentityValueType.TEXT);
        List<TableMapping> keyed = List.of(
                keyedTable("jumin_no", List.of(), null, null, List.of(), rrno),
                keyedTable(null, List.of("ID", " Jumin_No "), null, null, List.of(), rrno),
                keyedTable("ID", List.of(), new IdStrategy("esntl_id", "USR_", "JUMIN_NO"), null, List.of(), rrno),
                keyedTable("ID", List.of(), null, new IdentityStrategy(TargetIdentityPolicy.PRESERVE,
                        List.of(rrnoSource), List.of(esntlId)), List.of(), rrno),
                keyedTable("ID", List.of(), null, null, List.of(new CompositeForeignKey("LEGACY_PARENT",
                        List.of(rrnoSource), List.of(new IdentityComponentSpec("parent_id", IdentityValueType.TEXT)))),
                        rrno),
                keyedTable("ID", List.of(), null, null, List.of(), rrno,
                        new ColumnMapping("JUMIN_NO", "parent_id", null, null, null, "LEGACY_PARENT", null)));
        for (TableMapping table : keyed) {
            assertThat(plan(table).violations()).as(table.toString()).containsExactly(message);
        }
        assertThat(plan(keyedTable("ID", List.of(), new IdStrategy("esntl_id", "USR_", "ID"), null, List.of(), rrno,
                new ColumnMapping("PARENT_NO", "parent_id", null, null, null, "LEGACY_PARENT", null))).violations())
                .as("다른 소스 컬럼이 키면 통과한다").isEmpty();
        // [ADR-0029 L3d] 조회 키도 키다 — 주 표 쪽(key.from)과 조회 표 쪽(alias.key.to) 모두.
        assertThat(plan(lookupTable("JUMIN_NO", "CUST_NO", rrno)).violations()).containsExactly(message);
        assertThat(plan(lookupTable("CUST_NO", "JUMIN_NO", column("cust.jumin_no", "user_enrrno", ARIA)))
                .violations()).containsExactly(message);
        assertThat(plan(lookupTable("CUST_NO", "CUST_NO", column("cust.JUMIN_NO", "user_enrrno", ARIA)))
                .violations()).as("조회 키가 아닌 조회 컬럼은 암호화할 수 있다").isEmpty();
    }

    private static TableMapping lookupTable(String from, String to, ColumnMapping... columns) {
        MappingSpec.Lookup cust = new MappingSpec.Lookup("cust", "LEGACY_CUST", null, new MappingSpec.LookupKey(from, to),
                MappingSpec.LookupCardinality.EXACTLY_ONE, null);
        return new TableMapping("LEGACY", "tb_user_info", null, "ID", List.of(), "user_id", List.of(columns), null,
                null, List.of(), "orders", List.of(cust));
    }

    @Test
    @DisplayName("빈 항목·대상 없는 항목은 건너뛴다(다른 검증이 따로 막는다)")
    void incompleteEntriesAreLeftToTheMappingValidator() {
        List<ColumnMapping> columns = new ArrayList<>(Arrays.asList(null, column("J", null, ARIA)));
        TableMapping noTarget = new TableMapping("LEGACY", null, null, List.of(column("J", "user_enrrno", null)), null);
        TableMapping nullColumns = new TableMapping("LEGACY", "tb_user_info", null, columns, null);
        List<TableMapping> tables = new ArrayList<>(Arrays.asList(null, noTarget, nullColumns));

        ColumnProtectionPlan plan = ColumnProtectionPlan.of(new MappingSpec(null, null, tables, Map.of()));

        assertThat(plan.violations()).isEmpty();
        assertThat(plan.columns()).isEmpty();
    }

    @Test
    @DisplayName("YAML 의 encrypt 를 읽고, 선언이 없으면 직렬화하지 않아 기존 mapping digest 가 그대로다")
    void yamlBindingAndDigestStability() throws Exception {
        MappingSpec mapping = new MappingLoader(ignored -> null).loadContent("""
                tables:
                  - source: legacy_user
                    target: tb_user_info
                    columns:
                      - { source: jumin, target: user_enrrno, transform: trim, encrypt: aria-egov-v1 }
                      - { source: nm, target: user_nm }
                """);

        List<ColumnMapping> columns = mapping.tables().getFirst().columns();
        assertThat(columns.get(0).encrypt()).isEqualTo(ARIA);
        assertThat(columns.get(1).encrypt()).isNull();
        JsonMapper json = JsonMapper.builder().build();
        assertThat(json.valueToTree(columns.get(0)).has("encrypt")).isTrue();
        assertThat(json.valueToTree(columns.get(1)).has("encrypt")).isFalse();
        // encrypt 선언은 plan 이 결속하는 mapping digest 에 들어간다.
        ColumnMapping plain = new ColumnMapping("jumin", "user_enrrno", "trim", null, null, null, null);
        assertThat(MappingSpecDigester.sha256(new MappingSpec(null, null, List.of(table("tb_user_info", plain)), Map.of())))
                .isNotEqualTo(MappingSpecDigester.sha256(new MappingSpec(null, null,
                        List.of(table("tb_user_info", columns.get(0))), Map.of())));
        assertThat(ColumnProtectionPlan.of(mapping).columns()).containsOnlyKeys("tb_user_info.user_enrrno");
    }

    @Test
    @DisplayName("암호화해 적재할 소스 값은 외부 보관 덤프에 넣을 수 없다 — 같은 표의 다른 컬럼·다른 표의 같은 이름은 막지 않는다")
    void encryptedSourceValuesAreNeverArchived() {
        TableMapping users = new TableMapping("legacy.USER_MST", "tb_user_info", null, "USER_SN", "user_sn",
                List.of(column("USER_SN", "user_sn", null), column("JUMIN", "user_enrrno", ARIA)), null);
        String plaintext = "tb_user_info.user_enrrno: 암호화할 소스 값은 외부 보관 덤프에 넣을 수 없습니다(덤프에 평문으로"
                + " 남습니다)";

        assertThat(archived(users, " LEGACY.user_mst ", " jumin ")).as("표기·대소문자·공백이 달라도 같은 컬럼이다")
                .containsExactly(plaintext);
        assertThat(archived(users, "legacy.USER_MST", "ETC1")).as("암호화하지 않는 컬럼의 보관").isEmpty();
        assertThat(archived(users, "legacy.LOG", "JUMIN")).as("다른 표의 같은 이름 컬럼").isEmpty();
    }

    @Test
    @DisplayName("1:N 분할 매핑에서 형제 매핑이 암호화하는 소스 컬럼을 정렬·식별자·참조·조회 키로 쓰면 차단한다")
    void splitSourceEncryptedColumnCannotBeUsedAsKeyBySiblingMapping() {
        String message = "tb_user_info.user_enrrno: 암호화할 소스 값을 정렬·식별자·참조 키로 쓸 수 없습니다"
                + "(평문이 제어 테이블에 남습니다)";
        TableMapping encryptedSibling = new TableMapping("LEGACY.user_mst", "tb_user_info", null, "USER_SN", List.of(),
                "user_sn", List.of(column("USER_SN", "user_sn", null), column("JUMIN_NO", "user_enrrno", ARIA)),
                null, null, List.of(), "users_auth");
        IdentityComponentSpec juminSource = new IdentityComponentSpec("jumin_no", IdentityValueType.TEXT);
        IdentityComponentSpec profileId = new IdentityComponentSpec("profile_id", IdentityValueType.TEXT);
        MappingSpec.Lookup lookupFromJumin = new MappingSpec.Lookup("cust", "LEGACY_CUST", null,
                new MappingSpec.LookupKey("JUMIN_NO", "CUST_NO"), MappingSpec.LookupCardinality.EXACTLY_ONE, null);
        List<TableMapping> siblings = List.of(
                new TableMapping("legacy.USER_MST", "tb_profile", null, " jumin_no ", List.of(), null,
                        List.of(column("USER_SN", "user_sn", null)), null, null, List.of(), "profile_order"),
                new TableMapping("legacy.USER_MST", "tb_profile", null, null, List.of("USER_SN", " JUMIN_NO "), null,
                        List.of(column("USER_SN", "user_sn", null)), null, null, List.of(), "profile_keys"),
                new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), null,
                        List.of(column("USER_SN", "user_sn", null)),
                        new IdStrategy("esntl_id", "PRF_", "jumin_no"), null, List.of(), "profile_id"),
                new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), null,
                        List.of(column("USER_SN", "user_sn", null)), null,
                        new IdentityStrategy(TargetIdentityPolicy.PRESERVE, List.of(juminSource), List.of(profileId)),
                        List.of(), "profile_identity"),
                new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), null,
                        List.of(column("USER_SN", "user_sn", null)), null, null,
                        List.of(new CompositeForeignKey("LEGACY_PARENT", List.of(juminSource),
                                List.of(new IdentityComponentSpec("parent_id", IdentityValueType.TEXT)))),
                        "profile_cfk"),
                new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), null,
                        List.of(new ColumnMapping("JUMIN_NO", "parent_id", null, null, null, "LEGACY_PARENT", null)),
                        null, null, List.of(), "profile_fkref"),
                new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), null,
                        List.of(column("USER_SN", "user_sn", null)), null, null, List.of(),
                        "profile_lookup", List.of(lookupFromJumin)));

        for (TableMapping sibling : siblings) {
            MappingSpec spec = new MappingSpec(null, null, List.of(sibling, encryptedSibling), Map.of());
            assertThat(ColumnProtectionPlan.of(spec).violations())
                    .as(sibling.id())
                    .containsExactly(message);
        }
    }

    @Test
    @DisplayName("1:N 분할 매핑에서 keymap 소유 매핑이 암호화하지 않아도 형제 매핑의 암호화 소스 컬럼은 외부 보관할 수 없다")
    void splitSourceEncryptedColumnCannotBeArchivedThroughOwnerMapping() {
        String plaintext = "tb_user_info.user_enrrno: 암호화할 소스 값은 외부 보관 덤프에 넣을 수 없습니다(덤프에 평문으로"
                + " 남습니다)";
        TableMapping owner = new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), "profile_id",
                List.of(column("USER_SN", "profile_id", null)),
                new IdStrategy("profile_id", "PRF_", "USER_SN"), null, List.of(), "owner");
        TableMapping encryptedSibling = new TableMapping("LEGACY.user_mst", "tb_user_info", null, "USER_SN", List.of(),
                "user_sn", List.of(column("USER_SN", "user_sn", null), column("JUMIN", "user_enrrno", ARIA)),
                null, null, List.of(), "users_auth");
        MappingSpec blocked = new MappingSpec(null, null, List.of(owner, encryptedSibling), Map.of(), null, null,
                List.of(new MappingSpec.ArchiveDump("legacy_user_20311231", "legacy.USER_MST", null, List.of(),
                        List.of(" jumin "), List.of("U7"), "2031-12-31")));
        assertThat(blocked.mappedTableOf("legacy.USER_MST")).isSameAs(owner);
        assertThat(ColumnProtectionPlan.of(blocked).violations()).containsExactly(plaintext);

        MappingSpec allowed = new MappingSpec(null, null, List.of(owner, encryptedSibling), Map.of(), null, null,
                List.of(new MappingSpec.ArchiveDump("legacy_user_20311231", "legacy.USER_MST", null, List.of(),
                        List.of("ETC1"), List.of("U7"), "2031-12-31")));
        assertThat(ColumnProtectionPlan.of(allowed).violations()).isEmpty();
    }

    @Test
    @DisplayName("조회 조인으로 암호화하는 타 테이블 소스 컬럼도 직접 키·조회 키·보관 덤프로 쓸 수 없다")
    void lookupEncryptedSourceColumnCannotBeUsedAsKeyOrArchivedAcrossTables() {
        String keyMessage = "tb_user_info.user_enrrno: 암호화할 소스 값을 정렬·식별자·참조 키로 쓸 수 없습니다"
                + "(평문이 제어 테이블에 남습니다)";
        String archiveMessage = "tb_user_info.user_enrrno: 암호화할 소스 값은 외부 보관 덤프에 넣을 수 없습니다(덤프에 평문으로"
                + " 남습니다)";
        MappingSpec.Lookup cust = new MappingSpec.Lookup("cust", "LEGACY_CUST", null,
                new MappingSpec.LookupKey("CUST_NO", "CUST_NO"), MappingSpec.LookupCardinality.EXACTLY_ONE, null);
        TableMapping encryptingViaLookup = new TableMapping("LEGACY_ORDER", "tb_user_info", null, "ORDER_ID", List.of(),
                "user_id", List.of(column("ORDER_ID", "user_id", null), column("cust.JUMIN_NO", "user_enrrno", ARIA)),
                null, null, List.of(), "orders", List.of(cust));
        TableMapping directKeyOnCust = new TableMapping("legacy_cust", "tb_customer", null, "jumin_no", List.of(),
                null, List.of(column("CUST_NO", "cust_no", null)), null, null, List.of(), "cust_direct");
        MappingSpec.Lookup joinByJumin = new MappingSpec.Lookup("c", "legacy_cust", null,
                new MappingSpec.LookupKey("REF_NO", "jumin_no"), MappingSpec.LookupCardinality.EXACTLY_ONE, null);
        TableMapping lookupJoinOnCust = new TableMapping("LEGACY_MISC", "tb_misc", null, "ID", List.of(),
                null, List.of(column("ID", "id", null)), null, null, List.of(), "misc", List.of(joinByJumin));

        assertThat(ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(directKeyOnCust, encryptingViaLookup),
                Map.of())).violations()).containsExactly(keyMessage);
        assertThat(ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(lookupJoinOnCust, encryptingViaLookup),
                Map.of())).violations()).containsExactly(keyMessage);
        assertThat(ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(encryptingViaLookup), Map.of(), null, null,
                List.of(new MappingSpec.ArchiveDump("legacy_cust_20311231", "LEGACY_CUST", null, List.of("CUST_NO"),
                        List.of("jumin_no"), List.of("C1"), "2031-12-31")))).violations())
                .containsExactly(archiveMessage);
        // 덤프 전용 정렬 키(orderByKeys)도 외부 보관 파일의 k 필드에 평문으로 남으므로 차단해야 한다.
        assertThat(ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(encryptingViaLookup), Map.of(), null, null,
                List.of(new MappingSpec.ArchiveDump("legacy_cust_20311231", "LEGACY_CUST", null, List.of("jumin_no"),
                        List.of("ETC1"), List.of("C1"), "2031-12-31")))).violations())
                .containsExactly(archiveMessage);
    }

    @Test
    @DisplayName("1:N 분할 매핑에서 형제 매핑이 암호화 대상 소스 컬럼을 targetKey 로 직접 복사해도 차단한다")
    void splitSourceEncryptedColumnCannotFeedSiblingTargetKey() {
        String keyMessage = "tb_user_info.user_enrrno: 암호화할 소스 값을 정렬·식별자·참조 키로 쓸 수 없습니다"
                + "(평문이 제어 테이블에 남습니다)";
        TableMapping encryptedSibling = new TableMapping("legacy.USER_MST", "tb_user_info", null, "USER_SN", List.of(),
                "user_sn", List.of(column("USER_SN", "user_sn", null), column("JUMIN", "user_enrrno", ARIA)),
                null, null, List.of(), "users_auth");
        TableMapping targetKeySibling = new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(),
                "profile_id", List.of(column("USER_SN", "user_sn", null), column(" jumin ", "profile_id", null)),
                null, null, List.of(), "profile");
        assertThat(ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(targetKeySibling, encryptedSibling),
                Map.of())).violations()).containsExactly(keyMessage);
    }

    @Test
    @DisplayName("1:N 분할 매핑이라도 비암호화 컬럼만 키·보관에 쓰면 통과한다")
    void splitSourceWithNonEncryptedKeyAndArchivePasses() {
        TableMapping owner = new TableMapping("legacy.USER_MST", "tb_profile", null, "USER_SN", List.of(), "profile_id",
                List.of(column("USER_SN", "profile_id", null)),
                new IdStrategy("profile_id", "PRF_", "USER_SN"), null, List.of(), "owner");
        TableMapping encryptedSibling = new TableMapping("legacy.USER_MST", "tb_user_info", null, "USER_SN", List.of(),
                "user_sn", List.of(column("USER_SN", "user_sn", null), column("JUMIN", "user_enrrno", ARIA)),
                null, null, List.of(), "users_auth");
        MappingSpec spec = new MappingSpec(null, null, List.of(owner, encryptedSibling), Map.of(), null, null,
                List.of(new MappingSpec.ArchiveDump("legacy_user_20311231", "legacy.USER_MST", null, List.of(),
                        List.of("ETC1"), List.of("U7"), "2031-12-31")));
        assertThat(ColumnProtectionPlan.of(spec).violations()).isEmpty();
    }

    private static List<String> archived(TableMapping table, String source, String column) {
        return ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(table), Map.of(), null, null,
                List.of(new MappingSpec.ArchiveDump("legacy_user_20311231", source, null, List.of(), List.of(column),
                        List.of("U7"), "2031-12-31")))).violations();
    }

    private static List<String> violations(ColumnMapping column) {
        return plan(table("tb_user_info", column)).violations();
    }

    private static ColumnProtectionPlan plan(TableMapping table) {
        return ColumnProtectionPlan.of(new MappingSpec(null, null, List.of(table), Map.of()));
    }

    private static TableMapping table(String target, ColumnMapping... columns) {
        return new TableMapping("LEGACY", target, null, List.of(columns), null);
    }

    private static TableMapping keyedTable(String orderBy, List<String> orderByKeys, IdStrategy idStrategy,
                                           IdentityStrategy identity, List<CompositeForeignKey> foreignKeys,
                                           ColumnMapping... columns) {
        return new TableMapping("LEGACY", "tb_user_info", null, orderBy, orderByKeys, null, List.of(columns),
                idStrategy, identity, foreignKeys);
    }

    private static ColumnMapping column(String source, String target, String encrypt) {
        return new ColumnMapping(source, target, null, null, null, null, null, encrypt);
    }
}
