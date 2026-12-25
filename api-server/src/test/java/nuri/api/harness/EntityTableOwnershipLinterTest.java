package nuri.api.harness;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import nuri.foundation.domain.common.BaseEntity;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.hibernate.annotations.Immutable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.repository.CrudRepository;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.type.filter.AnnotationTypeFilter;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 하나의 물리 테이블을 여러 쓰기 엔티티가 조용히 소유하거나 감사 컬럼 매핑을 빠뜨리는 회귀를 막는다.
 *
 * <p>테이블명만 allowlist 하면 같은 이름의 제3 엔티티가 추가돼도 통과하므로, 의도된 공유 매핑은
 * 테이블별 <b>정확한 FQCN 집합</b>으로 고정한다. 예외가 사라지거나 구성원이 달라져도 실패한다(H2).
 * 감사 컬럼은 Entity 상속 구조와 Flyway 델타 재생 결과를 양방향으로 대조한다.</p>
 */
@Tag("governance-harness")
class EntityTableOwnershipLinterTest {

    private static final Logger log = LoggerFactory.getLogger(EntityTableOwnershipLinterTest.class);
    private static final String ENTITY_SCAN_BASE = "nuri";
    // Entity census 는 물리 표 수와 다르다 — 엔티티를 쓰는 코드를 걷어도 물리 표 처분은 파괴적 DB 변경이라 별도 승인 경계이므로
    //   매핑 없는 표(tb_indv_pg_conts·tb_prgrm_lst·tb_rptp_stats·tb_intrn_svc 등)가 남는다. 그 표를 JDBC 로 보는 migration 검증은 그대로 산다.
    // 쓰기 엔티티를 더하거나 걷으면 아래 두 수를 함께 고친다. 수정되는 표는 감사 4종(BaseEntity), 추가만 하는 이력은 insert 감사
    //   2종이다(INSERT_ONLY_AUDIT_ENTITIES). 수의 증감 이력은 git 과 결정 기록에 있다.
    private static final int EXPECTED_ENTITY_COUNT = 105;
    private static final int EXPECTED_PHYSICAL_TABLE_COUNT = 104;

    private static final Set<String> AUDIT_COLUMNS = Set.of(
            "frst_rgtr_id", "crt_dt", "last_mdfr_id", "mdfcn_dt");
    // 추가만 하고 고치지 않는 이력이라 수정자 컬럼이 없다(권한 변경 이력과 같은 형태).
    private static final Map<String,String> INSERT_ONLY_AUDIT_ENTITIES = Map.ofEntries(
            Map.entry("nuri.business.domain.auth.AuthorizationChange", "tb_authrt_chg_hstry"),
            Map.entry("nuri.business.domain.board.BoardChange", "tb_bbs_chg_hstry"),
            Map.entry("nuri.business.domain.board.BoardRevision", "tb_bbs_item_rvsn"),
            Map.entry("nuri.business.domain.cms.CmsContentFile", "tb_cms_conts_file"),
            Map.entry("nuri.business.domain.cms.CmsContentRevision", "tb_cms_conts_rvsn"),
            Map.entry("nuri.business.domain.cms.CmsContentRevisionFile", "tb_cms_conts_rvsn_file"),
            Map.entry("nuri.business.domain.code.CommonCodeChange", "tb_com_cd_chg_hstry"),
            Map.entry("nuri.business.domain.informalsanction.InformalSanctionProcess", "tb_ifml_atrz_prcs_hstry"),
            Map.entry("nuri.business.domain.informalsanction.InformalSanctionReference", "tb_ifml_atrz_rfpr"),
            Map.entry("nuri.business.domain.log.SensitiveAuditLog", "tb_sys_adt_log"),
            Map.entry("nuri.business.domain.system.policy.SystemPolicyRevision", "tb_plcy_rvsn"),
            Map.entry("nuri.business.domain.user.entity.PasswordChangeHistory", "tb_pswd_chg_hstry"));

    /** 물리 감사 4컬럼은 있었지만 BaseEntity 상속이 빠졌던 쓰기 모델과 해당 저장소. */
    private static final Map<String, String> CORRECTED_AUDIT_WRITE_ENTITIES = Map.of(
            "nuri.business.domain.board.BoardUse",
                    "nuri.business.domain.board.BoardUseRepository",
            "nuri.business.domain.auth.RefreshToken",
                    "nuri.business.domain.auth.RefreshTokenRepository",
            "nuri.business.domain.sms.SmsRecptn",
                    "nuri.business.domain.sms.SmsRecptnRepository");

    /**
     * 현재 소스에 근거가 명시된 공유 매핑만 허용한다.
     *
     * <ul>
     *   <li>조직: V2_16과 OrganizationManage의 주석이 DeptManage와의 이중 매핑 계약을 명시한다.</li>
     * </ul>
     */
    private static final Map<String, SharedOwnership> INTENTIONAL_SHARED_TABLES = Map.of(
            "tb_ognz_info", new SharedOwnership(
                    "nuri.business.domain.user.entity.DeptManage",
                    "nuri.business.domain.user.repository.DeptManageRepository",
                    "nuri.business.domain.organization.OrganizationManage",
                    "nuri.business.domain.organization.OrganizationManageRepository",
                    // [2026-11-25 V2_155] 낙관적 잠금 버전은 쓰는 엔티티(DeptManage)만 매핑한다 — 조회 전용 쪽은 버전을 쓰지 않는다.
                    Set.of("up_ognz_id", "sort_ordr", "version")));

    @Test
    @DisplayName("활성 Entity와 물리 테이블 census: 공유 테이블은 exact FQCN + 단일 쓰기 소유자다")
    void entityTableOwnershipIsUniqueExceptForExactDocumentedPairs() {
        EntityInventory inventory = scanEntities();

        assertThat(inventory.entitiesByName())
                .as("Entity 스캔 모집단이 바뀌었습니다. 신규/삭제가 의도됐다면 물리 테이블 소유권을 재판정하십시오.")
                .hasSize(ReusableHarnessProfile.current().count("entities", EXPECTED_ENTITY_COUNT));
        assertThat(inventory.entitiesByTable())
                .as("현재 Entity의 distinct @Table 모집단")
                .hasSize(ReusableHarnessProfile.current().count("entityTables", EXPECTED_PHYSICAL_TABLE_COUNT));

        List<String> violations = new ArrayList<>(duplicateOwnershipViolations(
                inventory.entitiesByTable(), expectedSharedMembers()));
        violations.addAll(sharedOwnershipViolations(inventory));

        assertThat(violations)
                .as("의도하지 않은 duplicate @Table 매핑 또는 낡은 예외가 있습니다.%n%s",
                        String.join(System.lineSeparator(), violations))
                .isEmpty();

        log.info("Entity 테이블 소유권 OK — Entity {}종 / distinct table {}종 / read-only 공유 {}종",
                inventory.entitiesByName().size(), inventory.entitiesByTable().size(),
                INTENTIONAL_SHARED_TABLES.size());
    }

    @Test
    @DisplayName("부정 대조군: 미등록 FQCN duplicate와 allowlist 구성원 증가는 모두 위반이다")
    void duplicateDetectorRejectsUnlistedAndExpandedMappings() {
        Map<String, Set<String>> actual = Map.of(
                "tb_unlisted", Set.of("sample.First", "sample.Second"),
                "tb_allowed", Set.of("sample.AllowedA", "sample.AllowedB", "sample.Unexpected"));
        Map<String, Set<String>> allowed = Map.of(
                "tb_allowed", Set.of("sample.AllowedA", "sample.AllowedB"));

        assertThat(duplicateOwnershipViolations(actual, allowed))
                .anyMatch(v -> v.contains("tb_unlisted") && v.contains("미등록"))
                .anyMatch(v -> v.contains("tb_allowed") && v.contains("FQCN 집합 불일치"));
    }

    @Test
    @DisplayName("부정 대조군: 공유 테이블에 mutable Entity가 둘이면 중복 쓰기 소유권 위반이다")
    void sharedOwnershipDetectorRejectsTwoMutableEntities() {
        assertThat(mutableOwnerViolation(
                "tb_sample", Set.of("sample.WriterA", "sample.WriterB"), Set.of()))
                .contains("mutable Entity 2개");
    }

    @Test
    @DisplayName("감사 컬럼: 쓰기 모델 감사 4개와 불변 이력(권한·공통코드·결재 처리·결재 참조·민감 작업) insert 감사 2개가 물리 스키마와 일치한다")
    void auditColumnMappingsMatchFlywayPhysicalColumns() throws IOException {
        EntityInventory inventory = scanEntities();
        Map<String, Map<String, String>> schema = MigrationSchemaReplay.replay();

        List<String> violations = new ArrayList<>();
        Map<AuditShape, Integer> census = new EnumMap<>(AuditShape.class);
        for (Map.Entry<String, Class<?>> entry : inventory.entitiesByName().entrySet()) {
            String fqcn = entry.getKey();
            Class<?> entity = entry.getValue();
            String table = tableNameOf(entity);
            Set<String> entityAudit = mappedAuditColumns(entity);
            AuditShape entityShape = AuditShape.of(entityAudit);
            census.merge(entityShape, 1, Integer::sum);

            String shapeViolation=auditShapeViolation(fqcn,table,entityAudit,entity.isAnnotationPresent(Immutable.class));
            if (shapeViolation!=null) violations.add(shapeViolation);

            Map<String, String> physicalColumns = schema.get(table);
            if (physicalColumns == null) {
                violations.add(fqcn + " → Flyway 재생 결과에 테이블 " + table + " 없음");
                continue;
            }
            Set<String> physicalAudit = new TreeSet<>(physicalColumns.keySet());
            physicalAudit.retainAll(AUDIT_COLUMNS);
            String parityViolation = auditParityViolation(entityAudit, physicalAudit);
            if (parityViolation != null) {
                violations.add(fqcn + " → " + table + " 감사 컬럼 불일치: " + parityViolation);
            }
        }

        // 재사용 투영에서는 그 프로필에 남는 엔티티만 기대한다 — 결재 처리 이력(demo pack)은 core·collaboration 에서 빠진다.
        //   남는지는 투영 계획이 판정하며, 계획에 없는 타입은 '빠진 도메인' 으로 넘기지 않고 예외로 막는다.
        Set<String> insertOnly = retainedInsertOnlyAuditEntities();
        assertThat(inventory.entitiesByName().keySet()).containsAll(insertOnly);
        assertThat(census.getOrDefault(AuditShape.FULL, 0)).as("full audit Entity census").isEqualTo(ReusableHarnessProfile.current().count("entities", EXPECTED_ENTITY_COUNT)-insertOnly.size());
        assertThat(census.getOrDefault(AuditShape.INSERT_ONLY, 0)).as("immutable insert audit Entity census").isEqualTo(insertOnly.size());
        assertThat(census.getOrDefault(AuditShape.TIME_ONLY, 0)).as("time-only Entity는 허용하지 않음").isZero();
        assertThat(census.getOrDefault(AuditShape.NONE, 0)).as("no-audit Entity는 허용하지 않음").isZero();
        assertThat(census.getOrDefault(AuditShape.PARTIAL, 0)).as("partial audit Entity는 허용하지 않음").isZero();
        assertThat(violations)
                .as("Entity ↔ Flyway 감사 컬럼 계약 불일치%n%s",
                        String.join(System.lineSeparator(), violations))
                .isEmpty();

        log.info("감사 컬럼 정합 OK — full {}, time-only {}, none {}, partial {}",
                census.getOrDefault(AuditShape.FULL, 0), census.getOrDefault(AuditShape.TIME_ONLY, 0),
                census.getOrDefault(AuditShape.NONE, 0), census.getOrDefault(AuditShape.PARTIAL, 0));
    }

    private static Set<String> retainedInsertOnlyAuditEntities() {
        Set<String> retained = new TreeSet<>();
        for (String fqcn : INSERT_ONLY_AUDIT_ENTITIES.keySet()) {
            if (ReusableHarnessProfile.current().retainsType(fqcn)) retained.add(fqcn);
        }
        return retained;
    }

    private static String auditShapeViolation(String fqcn,String table,Set<String> columns,boolean immutable) {
        if (INSERT_ONLY_AUDIT_ENTITIES.containsKey(fqcn)) {
            return INSERT_ONLY_AUDIT_ENTITIES.get(fqcn).equals(table) && immutable
                    && columns.equals(Set.of("frst_rgtr_id","crt_dt")) ? null : fqcn+" → 불변 insert 감사 계약 위반";
        }
        return columns.equals(AUDIT_COLUMNS) ? null : fqcn+" → 비표준 감사 형태 "+columns;
    }

    @Test
    void insertAuditRequiresTheExactImmutableAuthorizationHistoryMapping() {
        Set<String> insert=Set.of("frst_rgtr_id","crt_dt");
        String history="nuri.business.domain.auth.AuthorizationChange";
        assertThat(auditShapeViolation(history,"tb_authrt_chg_hstry",insert,true)).isNull();
        assertThat(auditShapeViolation(history,"tb_authrt_chg_hstry",insert,false)).isNotNull();
        assertThat(auditShapeViolation(history,"tb_other",insert,true)).isNotNull();
        assertThat(auditShapeViolation("sample.OtherImmutable","tb_other",insert,true)).isNotNull();
        assertThat(auditShapeViolation(history,"tb_authrt_chg_hstry",Set.of("crt_dt"),true)).isNotNull();
        String sensitive="nuri.business.domain.log.SensitiveAuditLog";
        assertThat(auditShapeViolation(sensitive,"tb_sys_adt_log",insert,true)).isNull();
        assertThat(auditShapeViolation(sensitive,"tb_sys_adt_log",insert,false)).isNotNull();
        assertThat(auditShapeViolation(sensitive,"tb_other",insert,true)).isNotNull();
        assertThat(auditShapeViolation(sensitive,"tb_sys_adt_log",Set.of("crt_dt"),true)).isNotNull();
        // V2_123 결재 참조자 — 추가만 하므로 @Immutable 과 insert 감사 2종이어야 하고, 수정 감사를 달면 위반이다.
        String reference="nuri.business.domain.informalsanction.InformalSanctionReference";
        assertThat(auditShapeViolation(reference,"tb_ifml_atrz_rfpr",insert,true)).isNull();
        assertThat(auditShapeViolation(reference,"tb_ifml_atrz_rfpr",insert,false)).isNotNull();
        assertThat(auditShapeViolation(reference,"tb_ifml_atrz_rfpr",AUDIT_COLUMNS,true)).isNotNull();
        assertThat(auditShapeViolation(reference,"tb_ifml_atrz_tmpr_strg_rfpr",insert,true)).isNotNull();
        // V2_139 게시판 변경 이력(ADR-0040 결정 9) — 추가 전용이라 @Immutable 과 insert 감사 2종이어야 한다.
        String boardChange="nuri.business.domain.board.BoardChange";
        assertThat(auditShapeViolation(boardChange,"tb_bbs_chg_hstry",insert,true)).isNull();
        assertThat(auditShapeViolation(boardChange,"tb_bbs_chg_hstry",insert,false)).isNotNull();
        assertThat(auditShapeViolation(boardChange,"tb_bbs_chg_hstry",AUDIT_COLUMNS,true)).isNotNull();
        assertThat(auditShapeViolation(boardChange,"tb_com_cd_chg_hstry",insert,true)).isNotNull();
    }

    @Test
    @DisplayName("부정 대조군: 물리 감사 컬럼 하나라도 Entity에서 빠지면 parity가 깨진다")
    void auditParityRejectsMissingEntityColumn() {
        assertThat(auditParityViolation(
                Set.of("frst_rgtr_id", "crt_dt", "mdfcn_dt"), AUDIT_COLUMNS))
                .contains("Entity")
                .contains("Flyway");
    }

    @Test
    @DisplayName("감사 상속을 복원한 3종은 BaseEntity + JpaRepository 쓰기 모델로 유지된다")
    void correctedAuditEntitiesRemainWriteModels() throws ReflectiveOperationException, IOException {
        List<String> violations = new ArrayList<>();
        for (Map.Entry<String, String> entry : CORRECTED_AUDIT_WRITE_ENTITIES.entrySet()) {
            if (!ReusableHarnessProfile.current().retainsType(entry.getKey())) continue;
            Class<?> entity = Class.forName(entry.getKey());
            Class<?> repository = Class.forName(entry.getValue());
            if (!BaseEntity.class.isAssignableFrom(entity)) {
                violations.add(entry.getKey() + " → BaseEntity 감사 상속 소실");
            }
            if (!JpaRepository.class.isAssignableFrom(repository)) {
                violations.add(entry.getValue() + " → JpaRepository 쓰기 계약 소실");
            }
        }

        PathEvidence evidence = writePathEvidence();
        if (!evidence.authService().contains("refreshTokenRepository.save(")) {
            violations.add("RefreshToken 실제 save/update 경로 소실");
        }
        if (ReusableHarnessProfile.current().retainsType("SmsService") && !evidence.smsService().contains("smsRecptnRepository.save(")) {
            violations.add("SmsRecptn 생성 save 경로 소실");
        }
        if (ReusableHarnessProfile.current().retainsType("SmsAsyncProcessor")) {
            Method updateResult = Class.forName("nuri.business.service.sms.SmsAsyncProcessor")
                    .getMethod("updateResult", Long.class, String.class, String.class, String.class, String.class);
            if (!requiresNewTransaction(updateResult)) {
                violations.add("SmsRecptn 비동기 결과 갱신 메서드의 REQUIRES_NEW 경계 소실");
            }
            // 실제 managed entity 갱신과 stale/terminal/deleted 무변경은 SmsAsyncProcessorTest의
            // legacyCallbackStillFindsCanonicalAndLegacyStoredKeysUnderLock 및
            // resultCasPreservesTerminalAndNewAttemptAndDeletedRows가 검증한다. 람다 변수명은 계약이 아니다.
        }

        assertThat(violations)
                .as("물리 감사 컬럼을 매핑한 3종의 실제 쓰기 근거가 바뀌었습니다.%n%s",
                        String.join(System.lineSeparator(), violations))
                .isEmpty();
    }

    @Test
    @DisplayName("갱신 메서드의 실제 트랜잭션 속성은 표기와 무관하며 REQUIRED·무애노테이션은 거부한다")
    void requiresNewBoundaryUsesSpringTransactionSemantics() throws NoSuchMethodException {
        assertThat(requiresNewTransaction(TransactionBoundaryFixture.class.getMethod("methodBoundary"))).isTrue();
        assertThat(requiresNewTransaction(TransactionBoundaryFixture.class.getMethod("classBoundary"))).isTrue();
        assertThat(requiresNewTransaction(TransactionBoundaryFixture.class.getMethod("weakenedBoundary"))).isFalse();
        assertThat(requiresNewTransaction(NoTransactionBoundaryFixture.class.getMethod("update"))).isFalse();
    }

    private static boolean requiresNewTransaction(Method method) {
        var attribute = new AnnotationTransactionAttributeSource()
                .getTransactionAttribute(method, method.getDeclaringClass());
        return attribute != null
                && attribute.getPropagationBehavior() == TransactionDefinition.PROPAGATION_REQUIRES_NEW;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    static class TransactionBoundaryFixture {
        @Transactional(readOnly = false, propagation = Propagation.REQUIRES_NEW)
        public void methodBoundary() { }

        public void classBoundary() { }

        @Transactional(propagation = Propagation.REQUIRED)
        public void weakenedBoundary() { }
    }

    static class NoTransactionBoundaryFixture {
        public void update() { }
    }

    private static List<String> duplicateOwnershipViolations(
            Map<String, Set<String>> actualByTable, Map<String, Set<String>> allowedByTable) {
        List<String> violations = new ArrayList<>();
        for (Map.Entry<String, Set<String>> entry : actualByTable.entrySet()) {
            if (entry.getValue().size() < 2) {
                continue;
            }
            Set<String> allowed = allowedByTable.get(entry.getKey());
            if (allowed == null) {
                violations.add(entry.getKey() + " → 미등록 duplicate FQCN " + entry.getValue());
            } else if (!allowed.equals(entry.getValue())) {
                violations.add(entry.getKey() + " → 허용 FQCN 집합 불일치: actual=" + entry.getValue()
                        + ", allowed=" + allowed);
            }
        }
        for (Map.Entry<String, Set<String>> allowed : allowedByTable.entrySet()) {
            Set<String> actual = actualByTable.get(allowed.getKey());
            if (!allowed.getValue().equals(actual)) {
                violations.add(allowed.getKey() + " → 낡거나 변형된 공유 매핑 예외: actual=" + actual
                        + ", allowed=" + allowed.getValue());
            }
        }
        return violations.stream().distinct().sorted().toList();
    }

    private static Map<String, Set<String>> expectedSharedMembers() {
        Map<String, Set<String>> expected = new TreeMap<>();
        INTENTIONAL_SHARED_TABLES.forEach((table, ownership) -> expected.put(table,
                Set.of(ownership.writerEntity(), ownership.readerEntity())));
        return expected;
    }

    private static List<String> sharedOwnershipViolations(EntityInventory inventory) {
        List<String> violations = new ArrayList<>();
        for (Map.Entry<String, SharedOwnership> entry : INTENTIONAL_SHARED_TABLES.entrySet()) {
            String table = entry.getKey();
            SharedOwnership ownership = entry.getValue();
            Class<?> writer = inventory.entitiesByName().get(ownership.writerEntity());
            Class<?> reader = inventory.entitiesByName().get(ownership.readerEntity());
            if (writer == null || reader == null) {
                violations.add(table + " → 공유 소유권 FQCN 로드 실패: writer=" + writer + ", reader=" + reader);
                continue;
            }

            Set<String> immutableEntities = new TreeSet<>();
            for (Class<?> entity : List.of(writer, reader)) {
                if (entity.isAnnotationPresent(Immutable.class)) {
                    immutableEntities.add(entity.getName());
                }
            }
            String mutableViolation = mutableOwnerViolation(
                    table, Set.of(writer.getName(), reader.getName()), immutableEntities);
            if (mutableViolation != null) {
                violations.add(mutableViolation);
            }
            if (writer.isAnnotationPresent(Immutable.class)) {
                violations.add(table + " → writer가 @Immutable입니다: " + writer.getName());
            }
            if (!reader.isAnnotationPresent(Immutable.class)) {
                violations.add(table + " → read model에 @Immutable이 없습니다: " + reader.getName());
            }

            try {
                Class<?> writerRepository = Class.forName(ownership.writerRepository());
                Class<?> readerRepository = Class.forName(ownership.readerRepository());
                if (!JpaRepository.class.isAssignableFrom(writerRepository)) {
                    violations.add(table + " → writer repository가 JpaRepository 쓰기 계약이 아님: "
                            + ownership.writerRepository());
                }
                if (CrudRepository.class.isAssignableFrom(readerRepository)) {
                    violations.add(table + " → read-only repository가 CrudRepository 쓰기 API를 노출: "
                            + ownership.readerRepository());
                }
            } catch (ClassNotFoundException ex) {
                violations.add(table + " → repository FQCN 로드 실패: " + ex.getMessage());
            }

            Map<String, ColumnContract> writerColumns = mappedColumnContracts(writer);
            Map<String, ColumnContract> readerColumns = mappedColumnContracts(reader);
            Set<String> readerOnly = new TreeSet<>(readerColumns.keySet());
            readerOnly.removeAll(writerColumns.keySet());
            Set<String> writerOnly = new TreeSet<>(writerColumns.keySet());
            writerOnly.removeAll(readerColumns.keySet());
            if (!readerOnly.isEmpty()) {
                violations.add(table + " → read model에 writer가 모르는 컬럼 존재: " + readerOnly);
            }
            if (!writerOnly.equals(ownership.writerOnlyColumns())) {
                violations.add(table + " → writer-only 컬럼 차이 변동: actual=" + writerOnly
                        + ", expected=" + ownership.writerOnlyColumns());
            }
            for (String common : readerColumns.keySet()) {
                ColumnContract writerContract = writerColumns.get(common);
                if (writerContract != null && !writerContract.equals(readerColumns.get(common))) {
                    violations.add(table + "." + common + " → 공유 Entity 매핑 계약 불일치: writer="
                            + writerContract + ", reader=" + readerColumns.get(common));
                }
            }
        }
        return violations;
    }

    private static String mutableOwnerViolation(
            String table, Set<String> entities, Set<String> immutableEntities) {
        Set<String> mutable = new TreeSet<>(entities);
        mutable.removeAll(immutableEntities);
        return mutable.size() == 1
                ? null
                : table + " → mutable Entity " + mutable.size() + "개: " + mutable
                        + " (공유 테이블 쓰기 소유자는 정확히 1개여야 함)";
    }

    private static String auditParityViolation(Set<String> entityAudit, Set<String> physicalAudit) {
        return entityAudit.equals(physicalAudit)
                ? null
                : "Entity=" + new TreeSet<>(entityAudit) + ", Flyway=" + new TreeSet<>(physicalAudit);
    }

    private static EntityInventory scanEntities() {
        ClassPathScanningCandidateComponentProvider scanner =
                new ClassPathScanningCandidateComponentProvider(false);
        scanner.addIncludeFilter(new AnnotationTypeFilter(Entity.class));

        Map<String, Class<?>> entitiesByName = new TreeMap<>();
        Map<String, Set<String>> entitiesByTable = new TreeMap<>();
        List<String> loadFailures = new ArrayList<>();
        scanner.findCandidateComponents(ENTITY_SCAN_BASE).stream()
                .map(candidate -> candidate.getBeanClassName())
                .sorted()
                .forEach(fqcn -> {
                    try {
                        Class<?> entity = Class.forName(fqcn);
                        Table table = entity.getAnnotation(Table.class);
                        if (table == null || table.name().isBlank()) {
                            loadFailures.add(fqcn + " → 명시적 @Table(name) 없음");
                            return;
                        }
                        entitiesByName.put(fqcn, entity);
                        entitiesByTable.computeIfAbsent(tableNameOf(entity), ignored -> new TreeSet<>()).add(fqcn);
                    } catch (ClassNotFoundException | LinkageError ex) {
                        loadFailures.add(fqcn + " → 클래스 로드 실패: " + ex.getClass().getSimpleName());
                    }
                });

        assertThat(loadFailures)
                .as("Entity 스캔을 조용히 생략하면 false-green입니다.%n%s",
                        String.join(System.lineSeparator(), loadFailures))
                .isEmpty();
        return new EntityInventory(entitiesByName, entitiesByTable);
    }

    private static String tableNameOf(Class<?> entity) {
        return entity.getAnnotation(Table.class).name().toLowerCase(Locale.ROOT);
    }

    private static Set<String> mappedAuditColumns(Class<?> entity) {
        Set<String> columns = new TreeSet<>();
        for (Class<?> type = entity; type != null && type != Object.class; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (Modifier.isStatic(field.getModifiers()) || Modifier.isTransient(field.getModifiers())
                        || field.isAnnotationPresent(Transient.class)) {
                    continue;
                }
                Column column = field.getAnnotation(Column.class);
                String name = column != null && !column.name().isBlank()
                        ? column.name().toLowerCase(Locale.ROOT)
                        : camelToSnake(field.getName());
                if (AUDIT_COLUMNS.contains(name)) {
                    columns.add(name);
                }
            }
        }
        return columns;
    }

    private static Map<String, ColumnContract> mappedColumnContracts(Class<?> entity) {
        Map<String, ColumnContract> columns = new TreeMap<>();
        for (Class<?> type = entity; type != null && type != Object.class; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (Modifier.isStatic(field.getModifiers()) || Modifier.isTransient(field.getModifiers())
                        || field.isAnnotationPresent(Transient.class)) {
                    continue;
                }
                Column column = field.getAnnotation(Column.class);
                String name = column != null && !column.name().isBlank()
                        ? column.name().toLowerCase(Locale.ROOT)
                        : camelToSnake(field.getName());
                columns.put(name, new ColumnContract(
                        field.getType().getName(),
                        column == null ? 255 : column.length(),
                        column == null || column.nullable(),
                        column == null || column.insertable(),
                        column == null || column.updatable()));
            }
        }
        return columns;
    }

    private static String camelToSnake(String name) {
        return name.replaceAll("([a-z0-9])([A-Z])", "$1_$2").toLowerCase(Locale.ROOT);
    }

    private static PathEvidence writePathEvidence() throws IOException {
        var root = HarnessSourceIndex.repoRoot();
        return new PathEvidence(
                HarnessSourceIndex.read(root.resolve(
                        "business-core/src/main/java/nuri/business/service/auth/impl/AuthServiceImpl.java")),
                readActiveSource(root, "business-app/src/main/java/nuri/business/service/sms/SmsService.java"));
    }

    private static String readActiveSource(java.nio.file.Path root, String path) throws IOException {
        return ReusableHarnessProfile.current().retainsSource(path) ? HarnessSourceIndex.read(root.resolve(path)) : "";
    }

    private enum AuditShape {
        FULL,
        INSERT_ONLY,
        TIME_ONLY,
        NONE,
        PARTIAL;

        static AuditShape of(Set<String> columns) {
            if (columns.equals(AUDIT_COLUMNS)) {
                return FULL;
            }
            if (columns.equals(Set.of("frst_rgtr_id","crt_dt"))) return INSERT_ONLY;
            if (columns.equals(Set.of("crt_dt", "mdfcn_dt"))) {
                return TIME_ONLY;
            }
            if (columns.isEmpty()) {
                return NONE;
            }
            return PARTIAL;
        }
    }

    private record EntityInventory(
            Map<String, Class<?>> entitiesByName,
            Map<String, Set<String>> entitiesByTable) {
        private EntityInventory {
            entitiesByName = new LinkedHashMap<>(entitiesByName);
            Map<String, Set<String>> copy = new LinkedHashMap<>();
            entitiesByTable.forEach((table, entities) -> copy.put(table, new LinkedHashSet<>(entities)));
            entitiesByTable = copy;
        }
    }

    private record SharedOwnership(
            String writerEntity,
            String writerRepository,
            String readerEntity,
            String readerRepository,
            Set<String> writerOnlyColumns) {
    }

    private record ColumnContract(
            String javaType,
            int length,
            boolean nullable,
            boolean insertable,
            boolean updatable) {
    }

    private record PathEvidence(
            String authService,
            String smsService) {
    }
}
