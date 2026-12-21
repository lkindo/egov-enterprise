package nuri.migration.plan;

import nuri.migration.artifact.MappingSpecDigester;
import nuri.migration.discovery.CatalogObject;
import nuri.migration.discovery.CatalogSnapshot;
import nuri.migration.discovery.CatalogSnapshot.DatabaseInfo;
import nuri.migration.discovery.ObjectKind;
import nuri.migration.discovery.SnapshotCapability;
import nuri.migration.discovery.VisibilityFinding;
import nuri.migration.discovery.VisibilityStatus;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.TableMapping;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("객체 disposition 마이그레이션 plan")
class MigrationPlannerTest {

    private static final String TARGET_SCHEMA_DIGEST = "a".repeat(64);

    @Test
    @DisplayName("MappingSpec에 명시된 테이블 데이터만 자동 적재로 연결한다")
    void linksOnlyMappedTableDataToAutomaticLoad() {
        CatalogObject table = object(ObjectKind.TABLE, "legacy", "legacy_user");
        CatalogObject routine = object(ObjectKind.ROUTINE, "legacy", "encrypt_rrno");
        CatalogObject grant = object(ObjectKind.GRANT, "legacy", "grant_legacy_user");
        CatalogSnapshot snapshot = snapshot(List.of(table, routine, grant), List.of());
        MappingSpec mapping = mapping("legacy.legacy_user", "tb_user_info");

        Map<String, DispositionDecision> reviewed = Map.of(
                routine.stableId(), new DispositionDecision(
                        ObjectDisposition.REIMPLEMENT_IN_APP, null, true, "암호화 정책은 애플리케이션에서 재구현"),
                grant.stableId(), new DispositionDecision(
                        ObjectDisposition.EXPORT_ONLY, null, true, "권한 정의는 감사 자료로만 보존"));

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot, mapping, reviewed, TARGET_SCHEMA_DIGEST);

        assertThat(plan.schemaVersion()).isEqualTo(MigrationPlan.CURRENT_SCHEMA_VERSION);
        assertThat(plan.mappingDigest()).isEqualTo(MappingSpecDigester.sha256(mapping));
        assertThat(plan.coverage()).isEqualTo(new PlanCoverage(3, 0, 0, 1));
        assertThat(plan.objects()).extracting(MigrationObjectPlan::disposition)
                .containsExactlyInAnyOrder(
                        ObjectDisposition.AUTO_DATA_LOAD,
                        ObjectDisposition.REIMPLEMENT_IN_APP,
                        ObjectDisposition.EXPORT_ONLY);
        MigrationObjectPlan tablePlan = plan.objects().stream()
                .filter(objectPlan -> objectPlan.sourceObjectId().equals(table.stableId()))
                .findFirst().orElseThrow();
        assertThat(tablePlan.targetObject()).isEqualTo("tb_user_info");
        assertThat(tablePlan.dataMappingPresent()).isTrue();
        assertThat(tablePlan.reviewed()).isTrue();
        assertThat(plan.executable()).isTrue();
        assertThat(plan.commitReady()).isTrue();
    }

    @Test
    @DisplayName("VIEW 이름이 테이블 매핑과 같아도 자동 데이터 적재 대상으로 승격하지 않는다")
    void neverAutoLoadsNonTableObjects() {
        CatalogObject view = object(ObjectKind.VIEW, "legacy", "legacy_user");

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot(List.of(view), List.of()),
                mapping("legacy.legacy_user", "tb_user_info"),
                Map.of(),
                TARGET_SCHEMA_DIGEST);

        assertThat(plan.objects()).singleElement().satisfies(objectPlan -> {
            assertThat(objectPlan.disposition()).isEqualTo(ObjectDisposition.RECREATE_VIA_FLYWAY);
            assertThat(objectPlan.reviewed()).isFalse();
            assertThat(objectPlan.dataMappingPresent()).isFalse();
        });
        assertThat(plan.coverage().automatic()).isZero();
        assertThat(plan.commitReady()).isFalse();
        assertThat(plan.readiness().blockers()).anySatisfy(blocker ->
                assertThat(blocker).contains("미검토", view.stableId()));
    }

    @Test
    @DisplayName("미매핑 테이블은 UNCLASSIFIED로 남기고 실행을 차단한다")
    void unclassifiedObjectBlocksExecution() {
        CatalogObject unmapped = object(ObjectKind.TABLE, "legacy", "orphan_table");

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot(List.of(unmapped), List.of()),
                new MappingSpec(null, null, List.of(), Map.of()),
                Map.of(),
                TARGET_SCHEMA_DIGEST);

        assertThat(plan.coverage().unclassified()).isOne();
        assertThat(plan.objects()).singleElement().satisfies(objectPlan ->
                assertThat(objectPlan.disposition()).isNull());
        assertThat(plan.executable()).isFalse();
        assertThat(plan.commitReady()).isFalse();
        assertThat(plan.readiness().blockers()).anySatisfy(blocker ->
                assertThat(blocker).contains("미분류", unmapped.stableId()));
    }

    @Test
    @DisplayName("판독 불가 객체와 명시 BLOCKED disposition은 검토 여부와 관계없이 실행을 차단한다")
    void unreadableAndBlockedObjectsFailClosed() {
        CatalogObject trigger = object(ObjectKind.TRIGGER, "legacy", "tr_user_audit");
        VisibilityFinding unreadable = new VisibilityFinding(
                VisibilityStatus.UNREADABLE,
                ObjectKind.ROUTINE,
                "legacy_db",
                "legacy",
                "discover-routine",
                "catalog 권한 부족",
                "42501");
        DispositionDecision blocked = new DispositionDecision(
                ObjectDisposition.BLOCKED, null, true, "벤더 전용 트리거 해석 불가");

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot(List.of(trigger), List.of(unreadable)),
                new MappingSpec(null, null, List.of(), Map.of()),
                Map.of(trigger.stableId(), blocked),
                TARGET_SCHEMA_DIGEST);

        assertThat(plan.coverage().unreadable()).isOne();
        assertThat(plan.commitReady()).isFalse();
        assertThat(plan.readiness().blockers())
                .anySatisfy(blocker -> assertThat(blocker).contains("판독", "1"))
                .anySatisfy(blocker -> assertThat(blocker).contains("BLOCKED", trigger.stableId()));
    }

    @Test
    @DisplayName("보수적 기본 disposition은 분류값이 있어도 검토 전까지 commit-ready가 아니다")
    void conservativeDefaultsRequireExplicitReview() {
        CatalogObject routine = object(ObjectKind.ROUTINE, "legacy", "pkg_user_sync");
        CatalogObject external = object(ObjectKind.EXTERNAL_OBJECT, "legacy", "remote_hr_link");
        CatalogObject grant = object(ObjectKind.GRANT, "legacy", "legacy_role_grant");

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot(List.of(routine, external, grant), List.of()),
                new MappingSpec(null, null, List.of(), Map.of()),
                Map.of(),
                TARGET_SCHEMA_DIGEST);

        assertThat(plan.objects()).extracting(MigrationObjectPlan::disposition)
                .containsExactlyInAnyOrder(
                        ObjectDisposition.REIMPLEMENT_IN_APP,
                        ObjectDisposition.EXTERNALIZE,
                        ObjectDisposition.EXPORT_ONLY);
        assertThat(plan.objects()).allMatch(objectPlan -> !objectPlan.reviewed());
        assertThat(plan.coverage().unclassified()).isZero();
        assertThat(plan.commitReady()).isFalse();
    }

    @Test
    @DisplayName("plan은 입력 컬렉션 변경의 영향을 받지 않고 객체 ID 순으로 정규화된다")
    void planIsImmutableAndDeterministicallyOrdered() {
        CatalogObject z = object(ObjectKind.TABLE, "legacy", "z_table");
        CatalogObject a = object(ObjectKind.TABLE, "legacy", "a_table");
        List<CatalogObject> mutableObjects = new ArrayList<>(List.of(z, a));
        CatalogSnapshot snapshot = snapshot(mutableObjects, List.of());
        Map<String, DispositionDecision> decisions = Map.of(
                z.stableId(), approvedIgnore("미사용 이력"),
                a.stableId(), approvedIgnore("빈 임시 테이블"));

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot,
                new MappingSpec(null, null, List.of(), Map.of()),
                decisions,
                TARGET_SCHEMA_DIGEST);
        mutableObjects.clear();

        assertThat(plan.objects()).extracting(MigrationObjectPlan::sourceObjectId)
                .containsExactlyElementsOf(List.of(a.stableId(), z.stableId()).stream().sorted().toList());
        assertThat(plan.objects()).isUnmodifiable();
        assertThat(plan.readiness().blockers()).isUnmodifiable();
    }

    @Test
    @DisplayName("동일 이름의 table-scoped 객체는 서로 다른 review key와 plan 항목을 갖는다")
    void sameNamedTableScopedObjectsKeepIndependentReviewKeys() {
        CatalogObject first = scopedConstraint("CUSTOMER");
        CatalogObject second = scopedConstraint("ORDER_HEADER");
        Map<String, DispositionDecision> decisions = Map.of(
                first.stableId(), approvedIgnore("target PK로 대체"),
                second.stableId(), approvedIgnore("target PK로 대체"));

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot(List.of(first, second), List.of()),
                new MappingSpec(null, null, List.of(), Map.of()),
                decisions,
                TARGET_SCHEMA_DIGEST);

        assertThat(plan.objects())
                .hasSize(2)
                .extracting(MigrationObjectPlan::sourceObjectId)
                .containsExactlyInAnyOrder(first.stableId(), second.stableId())
                .doesNotHaveDuplicates();
        assertThat(plan.objects()).allMatch(MigrationObjectPlan::reviewed);
    }

    @Test
    @DisplayName("discoveredAt은 source inventory fingerprint와 plan 의미에 포함하지 않는다")
    void excludesSystemClockFromSourceFingerprint() {
        CatalogObject table = object(ObjectKind.TABLE, "legacy", "legacy_user");
        CatalogSnapshot early = snapshotAt(Instant.parse("2024-01-01T00:00:00Z"), List.of(table));
        CatalogSnapshot late = snapshotAt(Instant.parse("2030-01-01T00:00:00Z"), List.of(table));
        MappingSpec mapping = mapping("legacy.legacy_user", "tb_user_info");

        MigrationPlan earlyPlan = new MigrationPlanner().plan(
                early, mapping, Map.of(), TARGET_SCHEMA_DIGEST);
        MigrationPlan latePlan = new MigrationPlanner().plan(
                late, mapping, Map.of(), TARGET_SCHEMA_DIGEST);

        assertThat(earlyPlan.sourceInventoryDigest()).isEqualTo(latePlan.sourceInventoryDigest());
    }

    @Test
    @DisplayName("AUTO_DATA_LOAD는 테이블 매핑 근거가 없으면 validator가 차단한다")
    void validatorRejectsAutomaticLoadWithoutTableMapping() {
        MigrationObjectPlan invalid = new MigrationObjectPlan(
                "VIEW|legacy_db|legacy|vw_user",
                ObjectKind.VIEW,
                "legacy.vw_user",
                ObjectDisposition.AUTO_DATA_LOAD,
                "tb_user_info",
                true,
                true,
                false,
                "잘못된 자동 분류");
        PlanCoverage coverage = new PlanCoverage(1, 0, 0, 1);

        PlanReadiness readiness = new MigrationPlanValidator().validate(List.of(invalid), coverage);

        assertThat(readiness.commitReady()).isFalse();
        assertThat(readiness.blockers()).anySatisfy(blocker ->
                assertThat(blocker).contains("AUTO_DATA_LOAD", "TABLE", "매핑"));
    }

    @Test
    @DisplayName("APPROVED_IGNORE에는 검토 완료와 비어 있지 않은 승인 사유가 모두 필요하다")
    void approvedIgnoreRequiresReviewAndRationale() {
        MigrationObjectPlan invalid = new MigrationObjectPlan(
                "TABLE|legacy_db|legacy|old_log",
                ObjectKind.TABLE,
                "legacy.old_log",
                ObjectDisposition.APPROVED_IGNORE,
                null,
                false,
                false,
                false,
                " ");

        PlanReadiness readiness = new MigrationPlanValidator().validate(
                List.of(invalid), new PlanCoverage(1, 0, 0, 0));

        assertThat(readiness.commitReady()).isFalse();
        assertThat(readiness.blockers())
                .anySatisfy(blocker -> assertThat(blocker).contains("미검토"))
                .anySatisfy(blocker -> assertThat(blocker).contains("승인 사유"));
    }

    @Test
    @DisplayName("MappingSpec 데이터 적재와 non-auto disposition이 충돌하면 매핑을 조용히 무시하지 않는다")
    void explicitNonAutoDispositionCannotSilentlyDiscardDataMapping() {
        CatalogObject table = object(ObjectKind.TABLE, "legacy", "legacy_user");
        DispositionDecision targetOwned = new DispositionDecision(
                ObjectDisposition.TARGET_OWNED, "tb_user_info", true, "타깃이 이미 소유");

        MigrationPlan plan = new MigrationPlanner().plan(
                snapshot(List.of(table), List.of()),
                mapping("legacy.legacy_user", "tb_user_info"),
                Map.of(table.stableId(), targetOwned),
                TARGET_SCHEMA_DIGEST);

        assertThat(plan.commitReady()).isFalse();
        assertThat(plan.readiness().blockers()).anySatisfy(blocker ->
                assertThat(blocker).contains("MappingSpec", "disposition", table.stableId()));
    }

    @Test
    @DisplayName("TARGET_OWNED와 RECREATE_VIA_FLYWAY는 검토할 타깃 객체가 없으면 차단한다")
    void targetStructuralDispositionsRequireTargetObject() {
        MigrationObjectPlan targetOwnedWithoutTarget = new MigrationObjectPlan(
                "COLUMN|legacy_db|legacy|legacy_user.user_name",
                ObjectKind.COLUMN,
                "legacy.legacy_user.user_name",
                ObjectDisposition.TARGET_OWNED,
                null,
                true,
                false,
                false,
                "현재 스키마와 대조 완료");

        PlanReadiness readiness = new MigrationPlanValidator().validate(
                List.of(targetOwnedWithoutTarget), new PlanCoverage(1, 0, 0, 0));

        assertThat(readiness.commitReady()).isFalse();
        assertThat(readiness.blockers()).anySatisfy(blocker ->
                assertThat(blocker).contains("타깃 객체", "TARGET_OWNED"));
    }

    @Test
    @DisplayName("[ADR-0029 L3c] 한 표를 나눈 매핑은 대상을 모두 싣고, 같은 표를 두 기본 매핑·두 표기로 쓰면 막는다")
    void splitMappingsShareOneTablePlanAndTheSameTableWrittenTwoWaysIsBlocked() {
        CatalogObject table = object(ObjectKind.TABLE, "legacy", "legacy_user");
        CatalogSnapshot snapshot = snapshot(List.of(table), List.of());
        TableMapping main = splitTable("legacy.legacy_user", "tb_user_info", null);
        TableMapping detail = splitTable("LEGACY.LEGACY_USER", "tb_user_detail", "detail");

        MigrationPlan split = new MigrationPlanner().plan(snapshot,
                new MappingSpec(null, null, List.of(main, detail), Map.of()), Map.of(), TARGET_SCHEMA_DIGEST);

        assertThat(split.commitReady()).as(split.readiness().blockers().toString()).isTrue();
        assertThat(split.objects()).singleElement().satisfies(plan -> {
            assertThat(plan.disposition()).isEqualTo(ObjectDisposition.AUTO_DATA_LOAD);
            assertThat(plan.targetObject()).isEqualTo("tb_user_detail, tb_user_info");
        });

        MigrationPlan twoDefaults = new MigrationPlanner().plan(snapshot, new MappingSpec(null, null,
                List.of(main, splitTable("LEGACY.LEGACY_USER", "tb_user_copy", null)), Map.of()), Map.of(),
                TARGET_SCHEMA_DIGEST);
        assertThat(twoDefaults.commitReady()).isFalse();
        assertThat(twoDefaults.readiness().blockers()).anySatisfy(blocker -> assertThat(blocker)
                .contains("MappingSpec 매핑 판정 실패", "중복 소스 테이블 매핑 금지"));

        // 같은 inventory 표를 다른 표기(schema 생략)로 적은 분할은 제어 테이블의 source_table 이 갈리므로 막는다.
        MigrationPlan twoWays = new MigrationPlanner().plan(snapshot, new MappingSpec(null, null,
                List.of(main, splitTable("legacy_user", "tb_user_detail", "detail")), Map.of()), Map.of(),
                TARGET_SCHEMA_DIGEST);
        assertThat(twoWays.commitReady()).isFalse();
        assertThat(twoWays.readiness().blockers()).anySatisfy(blocker -> assertThat(blocker)
                .contains("소스 표기가 다릅니다", "legacy_user"));
    }

    /**
     * [ADR-0029 L3d] 조회만 하는 표는 플래너가 자동으로 검토 표시를 달지 않는다 — 검토자가 LOOKUP_INPUT 으로 밝혀야 하고,
     * 조회하지 않는 표에 LOOKUP_INPUT 을 달거나 조회하는 표를 다른 처분으로 두면 막는다.
     */
    @Test
    void aLookedUpTableNeedsAnExplicitLookupInputAndLookupInputNeedsALookup() {
        CatalogObject orders = object(ObjectKind.TABLE, "legacy", "orders");
        CatalogObject customer = object(ObjectKind.TABLE, "legacy", "customer");
        CatalogObject log = object(ObjectKind.TABLE, "legacy", "log_hist");
        CatalogSnapshot snapshot = snapshot(List.of(orders, customer, log), List.of());
        MappingSpec mapping = lookupMapping("legacy.customer");
        DispositionDecision lookupInput = new DispositionDecision(ObjectDisposition.LOOKUP_INPUT, null, true,
                "주문이 고객명을 조회한다");
        DispositionDecision logIgnored = approvedIgnore("이관하지 않는 로그");

        MigrationPlan undecided = new MigrationPlanner().plan(snapshot, mapping, Map.of(log.stableId(), logIgnored),
                TARGET_SCHEMA_DIGEST);
        assertThat(undecided.commitReady()).isFalse();
        assertThat(undecided.readiness().blockers()).contains("미분류 객체: " + customer.stableId());

        MigrationPlan declared = new MigrationPlanner().plan(snapshot, mapping,
                Map.of(customer.stableId(), lookupInput, log.stableId(), logIgnored), TARGET_SCHEMA_DIGEST);
        assertThat(declared.commitReady()).as(declared.readiness().blockers().toString()).isTrue();
        assertThat(declared.objects()).filteredOn(plan -> plan.sourceObjectId().equals(customer.stableId()))
                .singleElement().satisfies(plan -> {
                    assertThat(plan.disposition()).isEqualTo(ObjectDisposition.LOOKUP_INPUT);
                    assertThat(plan.dataMappingPresent()).isFalse();
                    assertThat(plan.automatic()).isFalse();
                });

        MigrationPlan ignored = new MigrationPlanner().plan(snapshot, mapping,
                Map.of(customer.stableId(), approvedIgnore("조회만 한다"), log.stableId(), logIgnored),
                TARGET_SCHEMA_DIGEST);
        assertThat(ignored.readiness().blockers()).containsExactly(
                "조회 조인이 읽는 표의 disposition 은 LOOKUP_INPUT 이어야 합니다: " + customer.stableId());

        MigrationPlan misplaced = new MigrationPlanner().plan(snapshot, mapping,
                Map.of(customer.stableId(), lookupInput, log.stableId(), lookupInput), TARGET_SCHEMA_DIGEST);
        assertThat(misplaced.readiness().blockers()).containsExactly(
                "LOOKUP_INPUT 이지만 어떤 매핑도 조회하지 않는 객체: " + log.stableId());

        MigrationPlan missing = new MigrationPlanner().plan(snapshot, lookupMapping("legacy.nowhere"),
                Map.of(customer.stableId(), lookupInput, log.stableId(), logIgnored), TARGET_SCHEMA_DIGEST);
        assertThat(missing.readiness().blockers()).containsExactlyInAnyOrder(
                "MappingSpec 조회 표를 inventory에서 찾을 수 없음: legacy.nowhere",
                "LOOKUP_INPUT 이지만 어떤 매핑도 조회하지 않는 객체: " + customer.stableId());
    }

    /**
     * [ADR-0029 L3d·L3e] 조회 조인이 읽는 표를 함께 보관하면 덤프만 하는 표지만 처분은 LOOKUP_INPUT 하나다 — EXPORT_ONLY 를
     * 함께 요구하면 두 처분을 동시에 만족할 수 없다.
     */
    @Test
    void aLookedUpTableThatIsAlsoDumpedNeedsOnlyItsLookupInputDisposition() {
        CatalogObject orders = object(ObjectKind.TABLE, "legacy", "orders");
        CatalogObject customer = object(ObjectKind.TABLE, "legacy", "customer");
        CatalogSnapshot snapshot = snapshot(List.of(orders, customer), List.of());
        MappingSpec lookup = lookupMapping("legacy.customer");
        MappingSpec archived = new MappingSpec(null, null, lookup.tables(), Map.of(), null, null, List.of(
                new MappingSpec.ArchiveDump("legacy_customer_20311231", "legacy.customer", null, List.of("cust_no"),
                        List.of("memo"), List.of("U9"), "2031-12-31")));

        MigrationPlan plan = new MigrationPlanner().plan(snapshot, archived, Map.of(customer.stableId(),
                new DispositionDecision(ObjectDisposition.LOOKUP_INPUT, null, true, "주문이 고객명을 조회하고 메모는 보관한다")),
                TARGET_SCHEMA_DIGEST);
        assertThat(plan.commitReady()).as(plan.readiness().blockers().toString()).isTrue();
        assertThat(new MigrationPlanner().plan(snapshot, archived, Map.of(customer.stableId(),
                new DispositionDecision(ObjectDisposition.EXPORT_ONLY, null, true, "보관만 한다")), TARGET_SCHEMA_DIGEST)
                .readiness().blockers()).as("조회하는 표의 처분은 LOOKUP_INPUT 규칙이 정한다").containsExactly(
                "조회 조인이 읽는 표의 disposition 은 LOOKUP_INPUT 이어야 합니다: " + customer.stableId());
    }

    @Test
    void mismatchedSourceNotationAcrossLookupDirectMappingAndArchiveIsBlocked() {
        CatalogObject orders = object(ObjectKind.TABLE, "legacy", "orders");
        CatalogObject customer = object(ObjectKind.TABLE, "legacy", "customer");
        CatalogSnapshot snapshot = snapshot(List.of(orders, customer), List.of());
        MappingSpec lookup = lookupMapping("legacy.customer");
        TableMapping unqualifiedDirect = new TableMapping("customer", "tb_customer", null, "cust_no", List.of(),
                "cust_no", List.of(new ColumnMapping("cust_no", "cust_no", null, null, null, null, null)),
                null, null, List.of(), "cust_direct");
        MappingSpec mixedLookupAndDirect = new MappingSpec(null, null,
                List.of(unqualifiedDirect, lookup.tables().getFirst()), Map.of());
        assertThat(new MigrationPlanner().plan(snapshot, mixedLookupAndDirect, Map.of(), TARGET_SCHEMA_DIGEST)
                .readiness().blockers())
                .contains("같은 소스 표를 가리키는 매핑·조회·보관 선언의 소스 표기가 다릅니다: 'legacy.customer' — 같은 표기로 통일하십시오");

        MappingSpec mixedLookupAndArchive = new MappingSpec(null, null, lookup.tables(), Map.of(), null, null, List.of(
                new MappingSpec.ArchiveDump("legacy_customer_20311231", "customer", null, List.of("cust_no"),
                        List.of("memo"), List.of("U9"), "2031-12-31")));
        assertThat(new MigrationPlanner().plan(snapshot, mixedLookupAndArchive,
                Map.of(customer.stableId(), new DispositionDecision(ObjectDisposition.LOOKUP_INPUT, null, true, "조회·보관")),
                TARGET_SCHEMA_DIGEST).readiness().blockers())
                .contains("같은 소스 표를 가리키는 매핑·조회·보관 선언의 소스 표기가 다릅니다: 'customer' — 같은 표기로 통일하십시오");
    }

    private static MappingSpec lookupMapping(String lookupSource) {
        MappingSpec.Lookup cust = new MappingSpec.Lookup("cust", lookupSource, null,
                new MappingSpec.LookupKey("cust_no", "cust_no"), MappingSpec.LookupCardinality.EXACTLY_ONE, null);
        TableMapping orders = new TableMapping("legacy.orders", "tb_order", null, "order_no", List.of(), "order_no",
                List.of(new ColumnMapping("order_no", "order_no", null, null, null, null, null),
                        new ColumnMapping("cust.cust_nm", "cust_nm", null, null, null, null, null)),
                null, null, List.of(), "orders", List.of(cust));
        return new MappingSpec(null, null, List.of(orders), Map.of());
    }

    private static TableMapping splitTable(String source, String target, String id) {
        return new TableMapping(source, target, null, "user_id", List.of(), "user_id",
                List.of(new ColumnMapping("user_id", "user_id", null, "string", null, null, null)), null, null,
                List.of(), id);
    }

    @Test
    @DisplayName("덤프만 하는 보관 표는 review 의 EXPORT_ONLY 명시 결정이 있어야 실행할 수 있다(ADR-0029 L3e)")
    void aDumpOnlyArchiveTableNeedsAReviewedExportOnlyDecision() {
        CatalogObject users = object(ObjectKind.TABLE, "legacy", "legacy_user");
        CatalogObject log = object(ObjectKind.TABLE, "legacy", "legacy_log");
        CatalogSnapshot snapshot = snapshot(List.of(users, log), List.of());
        MappingSpec base = mapping("legacy.legacy_user", "tb_user_info");
        MappingSpec archived = new MappingSpec(null, null, base.tables(), Map.of(), null, null, List.of(
                new MappingSpec.ArchiveDump("legacy_user_20311231", "legacy.legacy_user", null, List.of(),
                        List.of("ETC1"), List.of("U7"), "2031-12-31"),
                new MappingSpec.ArchiveDump("legacy_log_20311231", "legacy.legacy_log", null, List.of("LOG_SN"),
                        List.of("LOG_MSG"), List.of("H2"), "2031-12-31")));
        String blocker = "보관만 하는 표는 review 에서 EXPORT_ONLY 로 정해야 합니다: " + log.stableId();

        MigrationPlan exported = new MigrationPlanner().plan(snapshot, archived, Map.of(log.stableId(),
                new DispositionDecision(ObjectDisposition.EXPORT_ONLY, null, true, "보관 덤프로만 남긴다")),
                TARGET_SCHEMA_DIGEST);
        assertThat(exported.commitReady()).isTrue();
        assertThat(exported.mappingDigest()).isEqualTo(MappingSpecDigester.sha256(archived))
                .isNotEqualTo(MappingSpecDigester.sha256(base));

        MigrationPlan ignored = new MigrationPlanner().plan(snapshot, archived, Map.of(log.stableId(),
                approvedIgnore("버린다")), TARGET_SCHEMA_DIGEST);
        assertThat(ignored.commitReady()).isFalse();
        assertThat(ignored.readiness().blockers()).containsExactly(blocker);
        assertThat(new MigrationPlanner().plan(snapshot, archived, Map.of(log.stableId(),
                new DispositionDecision(ObjectDisposition.EXPORT_ONLY, null, false, "검토 전")), TARGET_SCHEMA_DIGEST)
                .readiness().blockers()).contains(blocker);
        assertThat(new MigrationPlanner().plan(snapshot(List.of(users), List.of()), archived, Map.of(),
                TARGET_SCHEMA_DIGEST).readiness().blockers())
                .containsExactly("MappingSpec 보관 선언 소스 테이블을 inventory에서 찾을 수 없음: legacy.legacy_log");
    }

    private static DispositionDecision approvedIgnore(String rationale) {
        return new DispositionDecision(ObjectDisposition.APPROVED_IGNORE, null, true, rationale);
    }

    private static MappingSpec mapping(String source, String target) {
        ColumnMapping id = new ColumnMapping("user_id", "user_id", null, "string", null, null, null);
        TableMapping table = new TableMapping(source, target, null, "user_id", "user_id", List.of(id), null);
        return new MappingSpec(null, null, List.of(table), Map.of());
    }

    private static CatalogObject object(ObjectKind kind, String schema, String name) {
        return new CatalogObject(
                kind,
                "legacy_db",
                schema,
                name,
                false,
                null,
                "d".repeat(64),
                List.of(),
                Map.of());
    }

    private static CatalogObject scopedConstraint(String table) {
        return new CatalogObject(
                ObjectKind.PRIMARY_KEY,
                "legacy_db",
                "legacy",
                "PK_SHARED",
                false,
                null,
                null,
                List.of(new CatalogObject.ObjectReference(
                        ObjectKind.TABLE, "legacy_db", "legacy", table)),
                Map.of("parentTable", table, "columns", "ID"));
    }

    private static CatalogSnapshot snapshot(
            List<CatalogObject> objects,
            List<VisibilityFinding> visibilityFindings
    ) {
        return new CatalogSnapshot(
                1,
                Instant.parse("2026-08-30T00:00:00Z"),
                new DatabaseInfo("PostgreSQL", "17", "pgjdbc", "42"),
                new CatalogSnapshot.EnvironmentInfo("legacy_db", "legacy", "UTF-8", "C", "UTC"),
                SnapshotCapability.unknown(),
                objects,
                visibilityFindings);
    }

    private static CatalogSnapshot snapshotAt(Instant discoveredAt, List<CatalogObject> objects) {
        CatalogSnapshot base = snapshot(objects, List.of());
        return new CatalogSnapshot(
                base.schemaVersion(),
                discoveredAt,
                base.database(),
                base.environment(),
                base.snapshotCapability(),
                base.objects(),
                base.visibilityFindings());
    }
}
